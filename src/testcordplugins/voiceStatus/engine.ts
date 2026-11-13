/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { FluxDispatcher, React, UserStore } from "@webpack/common";

import { activateWrites, cacheStatus, cancelWrites, canSetStatus, consumeEcho, getStatus, setStatus } from "./api";
import { playSound, showBanner, toast } from "./notify";
import { settings } from "./settings";
import { bumpPin, flush, getData, load, patchQueue, removePin, setEnabled, upsertPin, useStore } from "./store";
import { guildName, isGuildVoice, myVoiceChannelId, rawChannel } from "./stores";
import { Pin, PinScope, RawChannel, VoiceState } from "./types";
import { clamp, norm, sleep } from "./util";

const L = new Logger("VoiceStatus");

/* ======================= state ======================= */
let running = false;
let started = false;
let leader = false;
let me = "";
let myChannel: string | null = null;

let qIndex = 0;
let qStartedAt = 0;
let qNextAt = 0;
let qTimer: ReturnType<typeof setTimeout> | undefined;
let applyTimer: ReturnType<typeof setTimeout> | undefined;
let sweepTimer: ReturnType<typeof setTimeout> | undefined;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let generation = 0;

const violations = new Map<string, number[]>();
const cooldown = new Map<string, number>();
const inFlight = new Set<string>();
const lastErrToast = new Map<string, number>();

const listeners = new Set<() => void>();
let ver = 0;
const emitE = () => { ver++; listeners.forEach(f => { try { f(); } catch { /* ignore */ } }); };
const subE = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); };
export const useEngine = () => { useStore(); return React.useSyncExternalStore(subE, () => ver); };

export const getMyChannel = () => myChannel;
export const isLeader = () => leader;
export const getQueueState = () => ({ index: qIndex, startedAt: qStartedAt, nextAt: qNextAt });
const isActive = () => running && started && getData().enabled && leader;

/* ======================= pins / keep empty ======================= */
export function findPin(scope: PinScope, channelId: string | null): Pin | null {
    const target = scope === "channel" ? channelId : null;
    if (scope === "channel" && !target) return null;
    return getData().pins.find(p => p.scope === scope && p.targetId === target) ?? null;
}

/** Active guard for a channel: channel-specific rule takes priority over global. */
export function resolvePin(channelId: string | null): Pin | null {
    return findPin("channel", channelId) ?? findPin("global", null);
}

function guards(pin: Pin, channelId: string) {
    return pin.scope === "channel" ? (settings.store.guardOffline || myChannel === channelId) : myChannel === channelId;
}

/* ======================= status writes ======================= */
async function write(channelId: string, text: string | null): Promise<boolean> {
    if (!isGuildVoice(rawChannel(channelId))) return false;
    if (!canSetStatus(channelId)) {
        if (Date.now() - (lastErrToast.get(channelId) ?? 0) > 600000) {
            lastErrToast.set(channelId, Date.now());
            toast("VoiceStatus: Missing Set Voice Channel Status permission in this channel.", "fail");
        }
        return false;
    }
    if (norm(getStatus(channelId)) === norm(text)) return true;
    const res = await setStatus(channelId, text);
    if (!res.ok && res.reason !== "cancelled" && Date.now() - (lastErrToast.get(channelId) ?? 0) > 60000) {
        lastErrToast.set(channelId, Date.now());
        toast(`VoiceStatus: Failed to update status (${res.message}).`, "fail");
    }
    return res.ok;
}

function notifyRestore(channelId: string, pin: Pin) {
    if (settings.store.notify) {
        const name = rawChannel(channelId)?.name ?? "channel";
        toast(pin.text === null ? `🧹 Cleared status in "${name}".` : `📌 Restored status in "${name}".`, "info");
    }
    playSound();
}

async function handleViolation(channelId: string, pin: Pin) {
    if (!leader || inFlight.has(channelId)) return;
    const now = Date.now();
    if ((cooldown.get(channelId) ?? 0) > now) return;

    // Status war protection: pause for 30 seconds after more than 8 violations in a minute
    const hist = (violations.get(channelId) ?? []).filter(t => now - t < 60000);
    hist.push(now);
    violations.set(channelId, hist);
    if (hist.length > 8) {
        cooldown.set(channelId, now + 30000);
        toast("VoiceStatus: Status is changing too fast, pausing channel guard for 30s.", "fail");
        return;
    }

    inFlight.add(channelId);
    const owner = generation;
    try {
        await sleep(350);
        if (!isActive() || owner !== generation) return;
        if (norm(getStatus(channelId)) === norm(pin.text)) return;
        bumpPin(pin.id);
        if (await write(channelId, pin.text)) notifyRestore(channelId, pin);
    } finally {
        inFlight.delete(channelId);
    }
}

/* ======================= status queue ======================= */
const queueItems = () => getData().queue.items.filter(i => norm(i.text));

function applyQueueItem() {
    const items = queueItems();
    if (!items.length || !myChannel || !isGuildVoice(rawChannel(myChannel))) return;
    if (resolvePin(myChannel)) return;
    void write(myChannel, items[qIndex % items.length].text);
}

function scheduleQueue() {
    clearTimeout(qTimer);
    const q = getData().queue, items = queueItems();
    if (!running || !started || !q.active || !items.length) { qNextAt = 0; qStartedAt = 0; emitE(); return; }
    const item = items[qIndex % items.length];
    const ms = clamp(Number(item.seconds) || q.defaultSeconds, 10, 86400) * 1000;
    qStartedAt = Date.now();
    qNextAt = qStartedAt + ms;
    qTimer = setTimeout(advance, ms);
    emitE();
}

function waitAndRetry() {
    qTimer = setTimeout(advance, 5000);
    qStartedAt = Date.now();
    qNextAt = qStartedAt + 5000;
    emitE();
}

function advance() {
    if (!running || !started) return;
    const q = getData().queue, items = queueItems();
    if (!q.active || !items.length) { scheduleQueue(); return; }
    if (!isActive() || !isGuildVoice(rawChannel(myChannel))) { waitAndRetry(); return; }

    let next = qIndex + 1;
    if (next >= items.length) {
        if (!q.loop) { patchQueue({ active: false }); scheduleQueue(); toast("VoiceStatus: Status queue finished.", "info"); return; }
        next = 0;
    }
    qIndex = next;
    applyQueueItem();
    scheduleQueue();
}

export function startQueue() {
    if (!queueItems().length) { toast("VoiceStatus: Add at least one status to the queue.", "fail"); return; }
    patchQueue({ active: true });
    qIndex = 0;
    applyQueueItem();
    scheduleQueue();
}
export function stopQueue() { patchQueue({ active: false }); scheduleQueue(); }
/** Call after editing the queue list while active */
export function restartQueue() {
    const n = queueItems().length;
    if (n) qIndex %= n;
    scheduleQueue();
}

/* ======================= channel join ======================= */
function applyForChannel(channelId: string) {
    if (!isActive() || myChannel !== channelId || !isGuildVoice(rawChannel(channelId))) return;
    const pin = resolvePin(channelId);
    if (pin) { void write(channelId, pin.text); return; }
    if (getData().queue.active) applyQueueItem();
}

function scheduleApply(channelId: string) {
    clearTimeout(applyTimer);
    applyTimer = setTimeout(() => applyForChannel(channelId), 900);
}

/* ======================= Flux events ======================= */
interface StatusAction { id?: string; status?: string | null; }
interface VoiceStatesAction { voiceStates?: VoiceState[]; }
interface ChannelUpdateAction { channel?: RawChannel; }

function onStatus(a: StatusAction) {
    const { id } = a;
    if (!id) return;
    const status = a.status ? a.status : null;
    const echo = consumeEcho(id, status);
    cacheStatus(id, status);
    emitE();
    if (echo || !running || !getData().enabled) return;
    if (!isGuildVoice(rawChannel(id))) return;
    const pin = resolvePin(id);
    if (pin && guards(pin, id) && norm(status) !== norm(pin.text)) {
        void handleViolation(id, pin).catch(e => L.error("violation", e));
    }
}

function onChannelUpdate(a: ChannelUpdateAction) {
    const c = a.channel;
    if (!c || c.type !== 2) return;
    const s = c.status ?? c.voiceChannelStatus;
    if (s === undefined || norm(s) === norm(getStatus(c.id))) return;
    onStatus({ id: c.id, status: s });
}

function onVoiceStates(a: VoiceStatesAction) {
    if (!a.voiceStates || !me) return;
    for (const vs of a.voiceStates) {
        if (vs.userId !== me) continue;
        const next = vs.channelId ?? null;
        if (next !== myChannel) {
            myChannel = next;
            emitE();
            if (next && isGuildVoice(rawChannel(next))) scheduleApply(next);
        }
    }
}

/* ======================= UI actions ======================= */
function savePin(scope: PinScope, channelId: string, text: string | null) {
    const ch = rawChannel(channelId);
    if (!isGuildVoice(ch)) { toast("VoiceStatus: Select a server voice channel.", "fail"); return null; }
    const pin = upsertPin({
        scope, targetId: scope === "channel" ? channelId : null,
        targetName: scope === "channel" ? `${ch.name} · ${guildName(ch.guild_id)}` : "All my voice channels",
        text
    });
    const apply = scope === "channel" ? channelId : myChannel;
    if (apply && resolvePin(apply)?.id === pin.id) void write(apply, pin.text);
    emitE();
    return pin;
}

/** When text is omitted, pin the current channel status */
export function pinHere(scope: PinScope, channelId: string, text?: string): boolean {
    const value = norm(text !== undefined ? text : getStatus(channelId));
    if (!value) { toast("VoiceStatus: Status is empty. Enter text or enable Keep Empty.", "fail"); return false; }
    return !!savePin(scope, channelId, value);
}
export const cleanHere = (scope: PinScope, channelId: string) => !!savePin(scope, channelId, null);

export function unpin(scope: PinScope, channelId: string | null) {
    const p = findPin(scope, channelId);
    if (p) removePin(p.id);
    emitE();
}
export function unpinById(id: string) { removePin(id); emitE(); }

export function toggleEnabled(v: boolean) {
    setEnabled(v);
    if (!v) cancelWrites();
    else activateWrites();
    if (v && myChannel) scheduleApply(myChannel);
    emitE();
}

/** Startup check: restore channels whose status changed while the client was closed */
function sweepPins() {
    if (!isActive()) return;
    for (const pin of getData().pins) {
        if (pin.scope !== "channel" || !pin.targetId) continue;
        if (isGuildVoice(rawChannel(pin.targetId)) && norm(getStatus(pin.targetId)) !== norm(pin.text)) {
            bumpPin(pin.id);
            void write(pin.targetId, pin.text);
        }
    }
}

/* ======================= leader election (multiple windows on one account) ======================= */
const winId = Math.random().toString(36).slice(2);
const LEADER_KEY = () => `VoiceStatus:leader:${me}`;
function tryLead() {
    try {
        const raw = localStorage.getItem(LEADER_KEY());
        const v = raw ? JSON.parse(raw) as { id: string; ts: number; } : null;
        const now = Date.now();
        if (!v || v.id === winId || now - v.ts > 45000) {
            localStorage.setItem(LEADER_KEY(), JSON.stringify({ id: winId, ts: now }));
            leader = true;
        } else leader = false;
    } catch { leader = true; }
}

/* ======================= start / stop ======================= */
const EVENTS: Array<[string, (a: any) => void]> = [
    ["VOICE_STATE_UPDATES", onVoiceStates],
    ["VOICE_CHANNEL_STATUS_UPDATE", onStatus],
    ["CHANNEL_UPDATE", onChannelUpdate]
];

function begin() {
    if (!running || started) return;
    started = true;
    myChannel = myVoiceChannelId();
    if (myChannel) scheduleApply(myChannel);
    if (settings.store.sweepOnStartup) sweepTimer = setTimeout(sweepPins, 9000);
    scheduleQueue();
    emitE();
}

async function init() {
    const owner = generation;
    const u = UserStore.getCurrentUser();
    if (!u) { FluxDispatcher.subscribe("CONNECTION_OPEN", onOpen); return; }
    me = u.id;
    await load(me);
    if (!running || owner !== generation) return;
    tryLead();
    for (const [e, h] of EVENTS) FluxDispatcher.subscribe(e as any, h);
    tickTimer = setInterval(() => {
        tryLead();
        // Self-healing: queue is enabled but timer is not scheduled (for example after an empty list)
        if (running && started && getData().queue.active && qNextAt === 0 && queueItems().length) scheduleQueue();
        emitE();
    }, 15000);

    if (settings.store.askOnStartup && leader) {
        showBanner("VoiceStatus", "Enable status protection and queue in this window?", [
            { label: "Enable", primary: true, onClick: () => { if (running && owner === generation) begin(); } },
            { label: "Not now", onClick: () => { /* Stay inactive until restart */ } }
        ]);
    } else begin();
    emitE();
}

function onOpen() {
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
    if (running) void init();
}

export function start() { running = true; generation++; activateWrites(); void init(); }

export function stop() {
    running = false; started = false;
    generation++;
    cancelWrites();
    FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
    for (const [e, h] of EVENTS) FluxDispatcher.unsubscribe(e as any, h);
    clearInterval(tickTimer); clearTimeout(applyTimer); clearTimeout(qTimer); clearTimeout(sweepTimer);
    try { if (leader && me) localStorage.removeItem(LEADER_KEY()); } catch { /* ignore */ }
    leader = false;
    listeners.clear();
    void flush();
}

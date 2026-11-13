/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import * as ContextMenuAPI from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { plugins } from "@api/PluginManager";
import { definePluginSettings, migratePluginSettings } from "@api/Settings";
import { openPluginModal } from "@components/settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import * as ModalUtils from "@utils/modal";
import { useForceUpdater } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import {
    ChannelStore,
    FluxDispatcher,
    GuildChannelStore,
    GuildStore,
    Menu,
    NavigationRouter,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    SelectedChannelStore,
    Toasts,
    useEffect,
    UserStore
} from "@webpack/common";

const logger = new Logger("GhostHuing", "#a78bfa");

/* ------------------------------------------------------------------ *
 *  Constants
 * ------------------------------------------------------------------ */

const STORE_KEY = "GhostHuing_activeChannels";

const DEFAULT_INTERVAL_S = 8;
const MIN_INTERVAL_S = 3;
const MAX_INTERVAL_S = 9;
/** Discord clears your typing state whenever you send a message, bring it back right after. */
const REARM_DELAY_MS = 350;
/** Never ping the same channel more often than this. */
const MIN_PING_GAP_MS = 1000;
/** Minimum gap between ANY two typing requests, so many channels never fire in a burst. */
const GLOBAL_GAP_MS = 80;
/** Consecutive 403/404 answers before a channel is dropped automatically. */
const MAX_FATAL_FAILURES = 3;
/** Category, directory, forum, media, no chat box there. */
const NON_TYPABLE_TYPES = new Set([4, 14, 15, 16]);
const MAX_PERSISTED = 200;

const ITEM_ID = "gh-ghost-huing";

/* ------------------------------------------------------------------ *
 *  Settings
 * ------------------------------------------------------------------ */

const settings = definePluginSettings({
    intervalSeconds: {
        type: OptionType.NUMBER,
        description: `How often the typing indicator is refreshed, in seconds (${MIN_INTERVAL_S}-${MAX_INTERVAL_S}, default ${DEFAULT_INTERVAL_S}). Discord expires it after ~10 s. Out-of-range values are clamped.`,
        default: DEFAULT_INTERVAL_S,
    },
    pingMethod: {
        type: OptionType.SELECT,
        description: "How the typing indicator is sent. \"Direct request\" is the most reliable and ignores SilentTyping completely. \"Flux\" goes through Discord's own typing pipeline.",
        options: [
            { label: "Direct request (recommended)", value: "rest", default: true },
            { label: "Discord's own pipeline (Flux)", value: "flux" },
        ],
    },
    maxChannels: {
        type: OptionType.NUMBER,
        description: "Maximum number of channels that may ghost-type at once (1-100). Protects you from hammering the API with server-wide enabling.",
        default: 30,
    },
    autoStopMinutes: {
        type: OptionType.NUMBER,
        description: "Automatically stop ghost typing in a channel after this many minutes. 0 = never.",
        default: 0,
    },
    rearmAfterSend: {
        type: OptionType.BOOLEAN,
        description: "Instantly bring the typing indicator back after you send a message in a ghost channel.",
        default: true,
    },
    rememberChannels: {
        type: OptionType.BOOLEAN,
        description: "Remember active channels and resume them after restarting Discord (stored in IndexedDB and, on desktop, mirrored to ghosthuing.json).",
        default: true,
    },
    showChatIcon: {
        type: OptionType.BOOLEAN,
        description: "Show the Ghost Typing button in the chat bar. Left click: toggle here. Right click: open these settings. Middle click: send typing right now.",
        default: true,
    },
    showContextMenu: {
        type: OptionType.BOOLEAN,
        description: "Add Ghost Typing to the right-click menus of channels, categories, servers, DMs and the message box.",
        default: true,
    },
    notifications: {
        type: OptionType.BOOLEAN,
        description: "Show a small toast when ghost typing is switched on or off. (Errors and auto-stops are always shown.)",
        default: true,
    },
    activeChannelsList: {
        type: OptionType.COMPONENT,
        description: "Channels and servers where Ghost Typing is currently active.",
        component: ActiveChannelsList,
    },
});

/* ------------------------------------------------------------------ *
 *  State
 * ------------------------------------------------------------------ */

interface GhostState {
    timer: ReturnType<typeof setTimeout> | null;
    startedAt: number;
    lastPing: number;
    failures: number;
    inFlight: boolean;
    rearm: boolean;
    blockedUntil: number;
}

type StartResult = "added" | "exists" | "limit" | "invalid";
type MenuPatch = ContextMenuAPI.NavContextMenuPatchCallback;
type MenuChildren = Parameters<MenuPatch>[0];

interface Scope {
    guildId: string;
    categoryId?: string;
}

const ghosts = new Map<string, GhostState>();
const listeners = new Set<() => void>();

let paused = false;
let loaded = false;
let runId = 0;
let nextSlotAt = 0;
let globalBlockedUntil = 0;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/* ------------------------------------------------------------------ *
 *  Small helpers
 * ------------------------------------------------------------------ */

function num(value: unknown, min: number, max: number, fallback: number): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function intervalMs(): number {
    return num(settings.store.intervalSeconds, MIN_INTERVAL_S, MAX_INTERVAL_S, DEFAULT_INTERVAL_S) * 1000;
}

function maxChannels(): number {
    return Math.floor(num(settings.store.maxChannels, 1, 100, 30));
}

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Hands out send slots GLOBAL_GAP_MS apart, returns how long the caller must wait. */
function reserveSlot(): number {
    const now = Date.now();
    const slot = Math.max(nextSlotAt, globalBlockedUntil, now);
    nextSlotAt = slot + GLOBAL_GAP_MS;
    return slot - now;
}

function isTypable(channel: Channel | null | undefined): channel is Channel {
    return !!channel && !NON_TYPABLE_TYPES.has(channel.type);
}

/** 1 = DM, 3 = group DM */
function isDmLike(type: number): boolean {
    return type === 1 || type === 3;
}

function channelLabel(channelId: string): string {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return `unknown channel (${channelId})`;

    if (channel.type === 1) {
        const user = UserStore.getUser(channel.recipients?.[0]);
        return `@${user?.globalName || user?.username || "unknown user"}`;
    }
    if (channel.type === 3) return channel.name || "Group DM";
    return `#${channel.name}`;
}

function describeChannel(channelId: string): string {
    const channel = ChannelStore.getChannel(channelId);
    const label = channelLabel(channelId);
    if (!channel) return label;
    if (isDmLike(channel.type)) return `${label} (DM)`;

    const guild = channel.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
    return guild ? `${label}, ${guild.name}` : label;
}

function silentTypingRunning(): boolean {
    return Boolean((plugins as Record<string, { started?: boolean; } | undefined>).SilentTyping?.started);
}

type ToastKind = "success" | "failure" | "message";

function notify(message: string, kind: ToastKind = "message", force = false): void {
    if (!force && !settings.store.notifications) return;
    try {
        Toasts.show({
            message,
            id: Toasts.genId(),
            type: kind === "success" ? Toasts.Type.SUCCESS : kind === "failure" ? Toasts.Type.FAILURE : Toasts.Type.MESSAGE,
        });
    } catch {
        // toasts are cosmetic, never let them break anything
    }
}

function parseError(err: unknown): { status?: number; retryAfter: number; global: boolean; } {
    const e = err as {
        status?: number;
        statusCode?: number;
        retry_after?: number;
        body?: { retry_after?: number; global?: boolean; };
    } | null | undefined;

    const retryAfter = Number(e?.body?.retry_after ?? e?.retry_after);
    return {
        status: e?.status ?? e?.statusCode,
        retryAfter: Number.isFinite(retryAfter) ? retryAfter : 5,
        global: e?.body?.global === true,
    };
}

/** Re-render everything that shows ghost state. */
function emit(): void {
    for (const listener of listeners) {
        try {
            listener();
        } catch (e) {
            logger.error("listener threw:", e);
        }
    }

    // Not every fork ships this, use it only when it exists, so open menus update instantly.
    const refresh = (ContextMenuAPI as unknown as Record<string, unknown>).refreshContextMenus;
    if (typeof refresh === "function") {
        try {
            refresh();
        } catch {
            // ignore
        }
    }
}

/* ------------------------------------------------------------------ *
 *  Persistence: DataStore (IndexedDB) + native ghosthuing.json, newest wins
 * ------------------------------------------------------------------ */

interface PersistedState {
    v: 1;
    channels: string[];
    updatedAt: number;
}

interface NativeBridge {
    readState(): Promise<{ channels: string[]; updatedAt: number; } | null>;
    writeState(channels: string[], updatedAt: number): Promise<boolean>;
}

function sanitizeIds(input: unknown): string[] {
    if (!Array.isArray(input)) return [];
    const ids = input.filter((id): id is string => typeof id === "string" && /^\d{5,25}$/.test(id));
    return [...new Set(ids)].slice(0, MAX_PERSISTED);
}

function parsePersisted(raw: unknown): PersistedState | null {
    // Older builds stored a plain array.
    if (Array.isArray(raw)) return { v: 1, channels: sanitizeIds(raw), updatedAt: 0 };

    const obj = raw as { channels?: unknown; updatedAt?: unknown; } | null | undefined;
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.channels)) return null;

    return {
        v: 1,
        channels: sanitizeIds(obj.channels),
        updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
    };
}

/** The native half only exists on desktop builds. Anything missing just means "DataStore only". */
function getNative(): NativeBridge | null {
    try {
        const helpers = (VencordNative as unknown as { pluginHelpers?: Record<string, unknown>; }).pluginHelpers;
        const bridge = (helpers?.GhostTyping ?? helpers?.GhostHuing) as Partial<NativeBridge> | undefined;
        if (bridge && typeof bridge.readState === "function" && typeof bridge.writeState === "function") {
            return bridge as NativeBridge;
        }
    } catch {
        // VencordNative is not defined (web build)
    }
    return null;
}

async function writePersisted(channels: string[]): Promise<void> {
    const updatedAt = Date.now();
    const snapshot: PersistedState = { v: 1, channels, updatedAt };

    await Promise.allSettled([
        DataStore.set(STORE_KEY, snapshot),
        Promise.resolve(getNative()?.writeState(channels, updatedAt)),
    ]);
}

function schedulePersist(): void {
    if (!loaded) return; // never overwrite saved data with a half-restored list

    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
        persistTimer = null;
        void writePersisted(settings.store.rememberChannels ? [...ghosts.keys()] : []);
    }, 400);
}

async function loadPersisted(run: number): Promise<void> {
    let fromStore: PersistedState | null = null;
    let fromNative: PersistedState | null = null;

    try {
        fromStore = parsePersisted(await DataStore.get(STORE_KEY));
    } catch (e) {
        logger.warn("DataStore read failed:", e);
    }

    try {
        const native = await getNative()?.readState();
        if (native) fromNative = parsePersisted(native);
    } catch (e) {
        logger.warn("Native read failed:", e);
    }

    if (run !== runId) return; // plugin was stopped/restarted while we were reading

    // Newest copy wins. (Merging both would resurrect channels you removed.)
    const best = [fromStore, fromNative]
        .filter((s): s is PersistedState => s !== null)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];

    loaded = true;

    if (settings.store.rememberChannels && best?.channels.length) {
        const spacing = Math.min(300, intervalMs() / best.channels.length);
        best.channels.slice(0, maxChannels()).forEach((id, i) => {
            startGhost(id, 1500 + i * spacing);
        });
    }

    // Brings both stores in sync (and wipes them when "remember" is off).
    schedulePersist();
    emit();
}

/* ------------------------------------------------------------------ *
 *  Core: the "forever typing" loop (one self-rescheduling timer per channel)
 * ------------------------------------------------------------------ */

async function sendTyping(channelId: string): Promise<void> {
    if (globalBlockedUntil > Date.now()) return;
    if (settings.store.pingMethod === "flux") {
        FluxDispatcher.dispatch({ type: "TYPING_START_LOCAL", channelId });
        return;
    }
    await RestAPI.post({ url: `/channels/${channelId}/typing` });
}

function schedule(channelId: string, state: GhostState, delayMs: number): void {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => void tick(channelId, state), Math.min(2_000_000_000, Math.max(0, delayMs, state.blockedUntil - Date.now(), globalBlockedUntil - Date.now())));
}

async function tick(channelId: string, state: GhostState): Promise<void> {
    state.timer = null;
    if (ghosts.get(channelId) !== state) return;
    const blocked = Math.max(state.blockedUntil, globalBlockedUntil) - Date.now();
    if (blocked > 0) {
        schedule(channelId, state, blocked);
        return;
    }

    const limitMs = num(settings.store.autoStopMinutes, 0, 1440, 0) * 60_000;
    if (limitMs > 0 && Date.now() - state.startedAt >= limitMs) {
        stopMany([channelId]);
        notify(`Ghost Typing auto-stopped · ${describeChannel(channelId)}`, "message", true);
        return;
    }

    const base = intervalMs();
    let nextDelay = base;
    let backedOff = false;
    const startedAt = Date.now();
    state.inFlight = true;

    try {
        // Early startup (not logged in yet) or paused: skip this beat, keep the cadence.
        if (!paused && UserStore.getCurrentUser()) {
            const wait = reserveSlot();
            if (wait > 0) await sleep(wait);
            if (ghosts.get(channelId) !== state) return;
            if (paused || Math.max(state.blockedUntil, globalBlockedUntil) > Date.now()) {
                schedule(channelId, state, base);
                return;
            }

            await sendTyping(channelId);
            state.failures = 0;
            state.lastPing = Date.now();
        }
    } catch (err) {
        const { status, retryAfter, global } = parseError(err);

        if (status === 403 || status === 404) {
            if (++state.failures >= MAX_FATAL_FAILURES) {
                stopMany([channelId]);
                notify(
                    `Ghost Typing stopped · ${describeChannel(channelId)} (${status === 403 ? "no access" : "channel not found"})`,
                    "failure",
                    true
                );
                return;
            }
        } else if (status === 429) {
            nextDelay = Math.max(base, retryAfter * 1000 + 250);
            state.blockedUntil = Date.now() + nextDelay;
            if (global) globalBlockedUntil = Math.max(globalBlockedUntil, state.blockedUntil);
            backedOff = true;
        }
        // Anything else (offline, 5xx, …) is transient, retry on the next beat.
    } finally {
        state.inFlight = false;
    }

    // Stopped while the request was in flight.
    if (ghosts.get(channelId) !== state) return;

    if (backedOff) {
        schedule(channelId, state, nextDelay);
        return;
    }

    if (state.rearm) {
        state.rearm = false;
        schedule(channelId, state, REARM_DELAY_MS);
        return;
    }

    // Rate limited: wait out the full retry_after, no jitter, no shortening.

    // Steady cadence regardless of request duration. The jitter only ever shortens the delay,
    // so we can never drift past Discord's ~10 s expiry.
    schedule(channelId, state, Math.max(1000, nextDelay - (Date.now() - startedAt) - Math.random() * 300));
}

/** Called right after you send a message in a ghost channel. */
function rearm(channelId: string): void {
    const state = ghosts.get(channelId);
    if (!state) return;

    if (state.inFlight) {
        state.rearm = true;
        return;
    }

    schedule(channelId, state, Math.max(REARM_DELAY_MS, MIN_PING_GAP_MS - (Date.now() - state.lastPing)));
}

/** Re-ping everything shortly (reconnects, coming back online, resuming from pause). */
function pingAllSoon(): void {
    if (!ghosts.size || paused) return;

    const spacing = Math.min(250, intervalMs() / ghosts.size);
    let i = 0;
    for (const [id, state] of ghosts) {
        if (!state.inFlight) schedule(id, state, 400 + i * spacing);
        i++;
    }
}

function startGhost(channelId: string, firstDelayMs = 0): StartResult {
    if (ghosts.has(channelId)) return "exists";

    const channel = ChannelStore.getChannel(channelId);
    if (channel && !isTypable(channel)) return "invalid";
    if (ghosts.size >= maxChannels()) return "limit";

    const state: GhostState = {
        timer: null,
        startedAt: Date.now(),
        lastPing: 0,
        failures: 0,
        inFlight: false,
        rearm: false,
        blockedUntil: 0,
    };

    ghosts.set(channelId, state);
    schedule(channelId, state, firstDelayMs);
    schedulePersist();
    emit();
    return "added";
}

/** Removes several channels with a single persist/re-render. */
function stopMany(channelIds: Iterable<string>): number {
    let removed = 0;

    for (const id of channelIds) {
        const state = ghosts.get(id);
        if (!state) continue;

        if (state.timer) clearTimeout(state.timer);
        ghosts.delete(id);
        removed++;
    }

    if (removed) {
        schedulePersist();
        emit();
    }
    return removed;
}

function stopAll(): number {
    return stopMany([...ghosts.keys()]);
}

function setPaused(value: boolean): void {
    if (paused === value) return;
    paused = value;

    if (!paused) pingAllSoon();
    emit();
    notify(paused ? "Ghost Typing paused (your list is kept)" : "Ghost Typing resumed");
}

function toggleGhost(channelId: string): void {
    if (ghosts.has(channelId)) {
        stopMany([channelId]);
        notify(`Ghost Typing off · ${describeChannel(channelId)}`);
        return;
    }

    switch (startGhost(channelId)) {
        case "added":
            notify(`Ghost Typing on · ${describeChannel(channelId)}`, "success");
            break;
        case "limit":
            notify(`Ghost Typing limit reached (${maxChannels()}). Stop a channel first or raise the limit in the plugin settings.`, "failure", true);
            break;
        case "invalid":
            notify("Ghost Typing isn't available in this kind of channel.", "failure", true);
            break;
    }
}

/** One typing pulse right now. In a ghost channel it also restarts the beat. */
function pingNow(channelId: string): void {
    const state = ghosts.get(channelId);

    if (state) {
        if (!state.inFlight) schedule(channelId, state, 0);
        return;
    }

    sendTyping(channelId).catch(e => logger.warn("One-off typing ping failed:", e));
    notify("Typing sent once (~10 s)");
}

function stopEverywhere(): void {
    const count = stopAll();
    notify(count ? `Ghost Typing off in ${plural(count, "channel")}` : "Ghost Typing wasn't active anywhere");
}

/* ------------------------------------------------------------------ *
 *  Servers & categories
 * ------------------------------------------------------------------ */

function canType(channel: Channel): boolean {
    try {
        return PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel);
    } catch {
        return true;
    }
}

/** Text + announcement channels you can see AND write in. Optionally limited to one category. */
function getGuildTextChannels(guildId: string, categoryId?: string): Channel[] {
    const found = new Map<string, Channel>();

    const consider = (candidate: unknown): void => {
        const ch = ((candidate as { channel?: Channel; } | null)?.channel ?? candidate) as Channel | null | undefined;
        if (!ch || typeof ch.id !== "string") return;
        if (ch.type !== 0 && ch.type !== 5) return;
        if (categoryId && ch.parent_id !== categoryId) return;
        if (!canType(ch)) return;
        found.set(ch.id, ch);
    };

    try {
        const grouped = (GuildChannelStore as unknown as { getChannels?(id: string): Record<string, unknown>; }).getChannels?.(guildId);
        if (grouped) {
            for (const value of Object.values(grouped)) {
                if (Array.isArray(value)) value.forEach(consider);
            }
        }
    } catch (e) {
        logger.warn("GuildChannelStore.getChannels failed:", e);
    }

    if (!found.size) {
        try {
            const map = (ChannelStore as unknown as { getMutableGuildChannelsForGuild?(id: string): Record<string, Channel>; }).getMutableGuildChannelsForGuild?.(guildId);
            if (map) Object.values(map).forEach(consider);
        } catch (e) {
            logger.warn("ChannelStore.getMutableGuildChannelsForGuild failed:", e);
        }
    }

    return [...found.values()];
}

function inScope(channelId: string, scope: Scope): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || channel.guild_id !== scope.guildId) return false;
    return !scope.categoryId || channel.parent_id === scope.categoryId;
}

function activeInScope(scope: Scope): string[] {
    return [...ghosts.keys()].filter(id => inScope(id, scope));
}

function enableScope(scope: Scope): { added: number; blocked: number; total: number; } {
    const channels = getGuildTextChannels(scope.guildId, scope.categoryId);
    // Spread the first beats over the interval so a big server doesn't fire all at once.
    const spacing = Math.min(250, intervalMs() / Math.max(channels.length, 1));

    let added = 0;
    let blocked = 0;

    for (const channel of channels) {
        const result = startGhost(channel.id, added * spacing);
        if (result === "added") added++;
        else if (result === "limit") blocked++;
    }

    return { added, blocked, total: channels.length };
}

function enableScopeWithToast(scope: Scope, what: string): void {
    const { added, blocked, total } = enableScope(scope);

    if (!total) {
        notify(`No channels to ghost-type in ${what}`, "failure", true);
    } else if (blocked) {
        notify(`Ghost Typing on in ${added}/${total} channels of ${what}, limit of ${maxChannels()} reached`, "failure", true);
    } else {
        notify(`Ghost Typing on in ${plural(added, "channel")} of ${what}`, "success");
    }
}

function disableScopeWithToast(scope: Scope, what: string): void {
    const removed = stopMany(activeInScope(scope));
    notify(removed ? `Ghost Typing off in ${plural(removed, "channel")} of ${what}` : `Nothing was active in ${what}`);
}

function scopeName(scope: Scope): string {
    if (scope.categoryId) return `category ${ChannelStore.getChannel(scope.categoryId)?.name ?? ""}`.trim();
    return GuildStore.getGuild(scope.guildId)?.name ?? "this server";
}

/* ------------------------------------------------------------------ *
 *  UI: settings list
 * ------------------------------------------------------------------ */

const styles = {
    empty: { color: "var(--text-muted, #949ba4)", fontSize: "14px", padding: "8px 0" },
    wrap: {
        background: "var(--background-secondary, #2b2d31)",
        borderRadius: "8px",
        padding: "12px",
        fontSize: "14px",
        maxHeight: "320px",
        overflowY: "auto",
        color: "var(--text-default, #dbdee1)",
    },
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "10px",
        fontWeight: 600,
    },
    group: { marginBottom: "12px" },
    groupHeader: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        marginBottom: "4px",
        color: "var(--header-primary, #f2f3f5)",
        fontWeight: 600,
    },
    row: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "8px",
        padding: "2px 0 2px 10px",
    },
    buttons: { display: "flex", gap: "6px", flexShrink: 0 },
    button: {
        background: "var(--brand-500, #5865f2)",
        color: "#fff",
        border: "none",
        borderRadius: "4px",
        padding: "2px 8px",
        fontSize: "12px",
        cursor: "pointer",
    },
    danger: {
        background: "var(--status-danger, #da373c)",
        color: "#fff",
        border: "none",
        borderRadius: "4px",
        padding: "2px 8px",
        fontSize: "12px",
        cursor: "pointer",
    },
} as const;

interface ListGroup {
    key: string;
    title: string;
    ids: string[];
}

function collectGroups(): ListGroup[] {
    const groups = new Map<string, ListGroup>();

    for (const id of ghosts.keys()) {
        const channel = ChannelStore.getChannel(id);

        let key = "unknown";
        let title = "Unknown channels";

        if (channel?.guild_id) {
            key = channel.guild_id;
            title = GuildStore.getGuild(channel.guild_id)?.name ?? "Unknown server";
        } else if (channel) {
            key = "dm";
            title = "Direct Messages";
        }

        const group = groups.get(key) ?? { key, title, ids: [] };
        group.ids.push(id);
        groups.set(key, group);
    }

    return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
}

function jumpTo(channelId: string): void {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return;

    const close = (ModalUtils as unknown as Record<string, unknown>).closeAllModals;
    if (typeof close === "function") {
        try {
            close();
        } catch {
            // ignore
        }
    }

    NavigationRouter.transitionTo(`/channels/${channel.guild_id ?? "@me"}/${channelId}`);
}

function ActiveChannelsList() {
    const forceUpdate = useForceUpdater();

    useEffect(() => {
        listeners.add(forceUpdate);
        return () => {
            listeners.delete(forceUpdate);
        };
    }, []);

    const groups = collectGroups();

    if (!groups.length) {
        return <div style={styles.empty}>Ghost Typing is currently off everywhere.</div>;
    }

    return (
        <div style={styles.wrap}>
            <div style={styles.header}>
                <span>{ghosts.size} active{paused ? " · paused" : ""}</span>
                <span style={styles.buttons}>
                    <button type="button" style={styles.button} onClick={() => setPaused(!paused)}>
                        {paused ? "Resume" : "Pause"}
                    </button>
                    <button type="button" style={styles.danger} onClick={() => stopEverywhere()}>
                        Stop all
                    </button>
                </span>
            </div>

            {groups.map(group => (
                <div key={group.key} style={styles.group}>
                    <div style={styles.groupHeader}>
                        <span>{group.title} · {group.ids.length}</span>
                        {group.ids.length > 1 && (
                            <button type="button" style={styles.danger} onClick={() => stopMany(group.ids)}>
                                Stop in all
                            </button>
                        )}
                    </div>

                    {group.ids.map(id => (
                        <div key={id} style={styles.row}>
                            <span>{channelLabel(id)}</span>
                            <span style={styles.buttons}>
                                <button
                                    type="button"
                                    style={{ ...styles.button, opacity: ChannelStore.getChannel(id) ? 1 : 0.4 }}
                                    disabled={!ChannelStore.getChannel(id)}
                                    onClick={() => jumpTo(id)}
                                >
                                    Jump
                                </button>
                                <button type="button" style={styles.danger} onClick={() => stopMany([id])}>
                                    Stop
                                </button>
                            </span>
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

/* ------------------------------------------------------------------ *
 *  UI: chat bar button
 * ------------------------------------------------------------------ */

type IconState = "on" | "paused" | "off";

function GhostIcon({ state = "off" }: { state?: IconState; }) {
    const color = state === "on"
        ? "var(--brand-500, #5865f2)"
        : state === "paused"
            ? "var(--status-warning, #f0b232)"
            : undefined;

    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ color }}>
            <path
                d="M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7.5L7 21.5V18H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
            />
            {[8, 12, 16].map((cx, i) => (
                <circle key={cx} cx={cx} cy="11" r="1.5" fill="currentColor">
                    {state === "on" && (
                        <animate
                            attributeName="opacity"
                            values="1;0.2;1"
                            dur="1.2s"
                            begin={`${i * 0.2}s`}
                            repeatCount="indefinite"
                        />
                    )}
                </circle>
            ))}
        </svg>
    );
}

function GhostChatIcon() {
    return <GhostIcon />;
}

function openGhostSettings(): void {
    try {
        const plugin = plugins.GhostTyping ?? plugins.GhostHuing;
        if (plugin) openPluginModal(plugin);
    } catch (e) {
        logger.error("Failed to open settings:", e);
    }
}

const GhostChatButton: ChatBarButtonFactory = ({ channel, type }) => {
    const { showChatIcon } = settings.use(["showChatIcon"]);
    const forceUpdate = useForceUpdater();

    useEffect(() => {
        listeners.add(forceUpdate);
        return () => {
            listeners.delete(forceUpdate);
        };
    }, []);

    const validChat = type.analyticsName === "normal" || type.analyticsName === "sidebar";
    if (!showChatIcon || !validChat || !isTypable(channel)) return null;

    const on = ghosts.has(channel.id);
    const total = ghosts.size;

    const tooltip = paused
        ? `Paused · ${total} total`
        : `${on ? "On" : "Off"} here${total > (on ? 1 : 0) ? ` · ${total} total` : ""}`;

    return (
        <ChatBarButton
            tooltip={tooltip}
            onClick={() => toggleGhost(channel.id)}
            onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                openGhostSettings();
            }}
            onAuxClick={e => {
                if (e.button === 1) pingNow(channel.id);
            }}
        >
            <GhostIcon state={paused && total ? "paused" : on ? "on" : "off"} />
        </ChatBarButton>
    );
};

/* ------------------------------------------------------------------ *
 *  UI: context menus
 * ------------------------------------------------------------------ */

/** Looks through nested menu children for an id (guards against ever double-injecting). */
function containsMenuId(nodes: unknown, id: string, depth = 0): boolean {
    if (!nodes || depth > 6) return false;

    const list = Array.isArray(nodes) ? nodes : [nodes];
    return list.some(node => {
        const props = (node as { props?: { id?: string; children?: unknown; }; } | null)?.props;
        return !!props && (props.id === id || containsMenuId(props.children, id, depth + 1));
    });
}

function insertMenuItem(children: MenuChildren, anchors: string[], item: MenuChildren[number]): void {
    const asGroupArg = children as unknown as Parameters<typeof ContextMenuAPI.findGroupChildrenByChildId>[1];

    for (const anchor of anchors) {
        const group = ContextMenuAPI.findGroupChildrenByChildId(anchor, asGroupArg);
        if (!group) continue;

        const idx = group.findIndex(c => c?.props?.id === anchor);
        group.splice(idx >= 0 ? idx + 1 : group.length, 0, item);
        return;
    }

    // No known anchor, drop it in its own group right before the last one.
    children.splice(Math.max(children.length - 1, 0), 0, <Menu.MenuGroup>{item}</Menu.MenuGroup>);
}

function channelMenuItem(channelId: string) {
    const on = ghosts.has(channelId);

    return (
        <Menu.MenuItem id={ITEM_ID} label="Ghost Typing">
            <Menu.MenuCheckboxItem
                id={`${ITEM_ID}-toggle`}
                label="Ghost typing in this channel"
                checked={on}
                action={() => toggleGhost(channelId)}
            />
            <Menu.MenuItem
                id={`${ITEM_ID}-ping`}
                label="Send typing now"
                action={() => pingNow(channelId)}
            />
            {ghosts.size > 0 && (
                <Menu.MenuItem
                    id={`${ITEM_ID}-pause`}
                    label={paused ? "Resume all" : "Pause all"}
                    action={() => setPaused(!paused)}
                />
            )}
            {ghosts.size > 0 && (
                <Menu.MenuItem
                    id={`${ITEM_ID}-stop-all`}
                    label={`Stop all (${ghosts.size})`}
                    color="danger"
                    action={() => stopEverywhere()}
                />
            )}
        </Menu.MenuItem>
    );
}

function scopeMenuItem(scope: Scope) {
    const what = scopeName(scope);
    const channels = getGuildTextChannels(scope.guildId, scope.categoryId);
    const active = activeInScope(scope);
    const allOn = channels.length > 0 && channels.every(c => ghosts.has(c.id));

    return (
        <Menu.MenuItem id={ITEM_ID} label={scope.categoryId ? "Ghost Typing (category)" : "Ghost Typing (server)"}>
            <Menu.MenuCheckboxItem
                id={`${ITEM_ID}-scope-all`}
                label={`Enabled in all channels (${channels.length})`}
                checked={allOn}
                action={() => (allOn ? disableScopeWithToast(scope, what) : enableScopeWithToast(scope, what))}
            />
            {/* Always clickable, even when only a single channel is on. */}
            <Menu.MenuItem
                id={`${ITEM_ID}-scope-off`}
                label={`Disable in all channels${active.length ? ` (${active.length})` : ""}`}
                color="danger"
                action={() => disableScopeWithToast(scope, what)}
            />
            {ghosts.size > 0 && (
                <Menu.MenuItem
                    id={`${ITEM_ID}-stop-all`}
                    label={`Stop everywhere (${ghosts.size})`}
                    color="danger"
                    action={() => stopEverywhere()}
                />
            )}
        </Menu.MenuItem>
    );
}

/** Channels, threads, group DMs, and categories, which get the "whole category" submenu. */
const channelContextPatch: MenuPatch = (children, props: { channel?: Channel; }) => {
    if (!settings.store.showContextMenu) return;

    const channel = props?.channel;
    if (!channel || containsMenuId(children, ITEM_ID)) return;

    if (channel.type === 4 && channel.guild_id) {
        insertMenuItem(children, ["mark-channel-read", "mute-channel", "channel-notifications"], scopeMenuItem({ guildId: channel.guild_id, categoryId: channel.id }));
    } else if (isTypable(channel)) {
        insertMenuItem(children, ["mark-channel-read", "mute-channel", "channel-notifications"], channelMenuItem(channel.id));
    }
};

/** Server icon menu and the server-name dropdown (two separate Discord menus). */
const guildContextPatch: MenuPatch = (children, props: { guild?: { id?: string; }; guildId?: string; }) => {
    if (!settings.store.showContextMenu) return;

    const guildId = props?.guild?.id ?? props?.guildId;
    if (!guildId || containsMenuId(children, ITEM_ID)) return;

    insertMenuItem(children, ["mark-guild-read", "guild-notifications", "hide-muted-channels", "privacy"], scopeMenuItem({ guildId }));
};

/** Right-clicking a person outside of a server → their DM. */
const userContextPatch: MenuPatch = (children, props: { user?: { id: string; }; channel?: Channel; guildId?: string; }) => {
    if (!settings.store.showContextMenu || containsMenuId(children, ITEM_ID)) return;

    let channelId: string | null | undefined;

    if (props?.channel && isDmLike(props.channel.type)) {
        channelId = props.channel.id;
    } else if (!props?.guildId && props?.user) {
        channelId = ChannelStore.getDMFromUserId(props.user.id);
    }

    if (channelId) insertMenuItem(children, ["block", "remove-friend", "close-dm"], channelMenuItem(channelId));
};

/** Right-clicking the message box → the channel you're in. */
const textareaContextPatch: MenuPatch = (children, props?: { channel?: Channel; }) => {
    if (!settings.store.showContextMenu || containsMenuId(children, ITEM_ID)) return;

    const channelId = props?.channel?.id ?? SelectedChannelStore.getChannelId();
    if (channelId) insertMenuItem(children, ["submit-button"], channelMenuItem(channelId));
};

/* ------------------------------------------------------------------ *
 *  Plugin
 * ------------------------------------------------------------------ */

function onOnline(): void {
    pingAllSoon();
}

function dropChannel(channelId: string | undefined): void {
    if (channelId) stopMany([channelId]);
}

const GHOST_COMMAND_OPTIONS = [
    {
        name: "action",
        description: "What to do.",
        required: false,
        type: ApplicationCommandOptionType.STRING,
        choices: [
            { name: "Toggle current channel", label: "Toggle current channel", value: "toggle" },
            { name: "Enable current channel", label: "Enable current channel", value: "enable" },
            { name: "Disable current channel", label: "Disable current channel", value: "disable" },
            { name: "Enable whole server", label: "Enable whole server", value: "enable-guild" },
            { name: "Disable whole server", label: "Disable whole server", value: "disable-guild" },
            { name: "Disable everywhere", label: "Disable everywhere", value: "disable-all" },
            { name: "Pause everything", label: "Pause everything", value: "pause" },
            { name: "Resume everything", label: "Resume everything", value: "resume" },
            { name: "List active channels", label: "List active channels", value: "list" },
            { name: "Status", label: "Status", value: "status" },
        ],
    },
];

function executeGhostCommand(args: Parameters<NonNullable<import("@vencord/discord-types").Command["execute"]>>[0], ctx: Parameters<NonNullable<import("@vencord/discord-types").Command["execute"]>>[1]) {
    const channelId = ctx.channel.id;
    const guildId = ctx.channel.guild_id;
    const reply = (content: string): void => {
        sendBotMessage(channelId, { content });
    };

    switch (findOption<string>(args, "action") ?? "toggle") {
        case "enable":
            if (!isTypable(ctx.channel)) return reply("👻 Ghost Typing isn't available in this kind of channel.");
            switch (startGhost(channelId)) {
                case "limit": return reply(`👻 Limit reached (${maxChannels()}), raise it in the plugin settings.`);
                default: return reply("👻 Ghost Typing is on for this channel.");
            }

        case "disable":
            stopMany([channelId]);
            return reply("👻 Ghost Typing is off for this channel. (Others may still see \"typing…\" for up to ~10 s.)");

        case "enable-guild": {
            if (!guildId) return reply("👻 This only works in a server channel.");
            const { added, blocked, total } = enableScope({ guildId });
            return reply(`👻 Enabled in ${added}/${total} channels${blocked ? ` (limit of ${maxChannels()} reached)` : ""}.`);
        }

        case "disable-guild": {
            if (!guildId) return reply("👻 This only works in a server channel.");
            return reply(`👻 Disabled in ${plural(stopMany(activeInScope({ guildId })), "channel")} of this server.`);
        }

        case "disable-all":
            return reply(`👻 Stopped everywhere (${plural(stopAll(), "channel")}).`);

        case "pause":
            setPaused(true);
            return reply("👻 Paused. Your list is kept, use Resume to continue.");

        case "resume":
            setPaused(false);
            return reply("👻 Resumed.");

        case "list": {
            const ids = [...ghosts.keys()];
            return reply(ids.length
                ? `👻 Active in ${plural(ids.length, "channel")}${paused ? " (paused)" : ""}:\n${ids.map(id => `• ${describeChannel(id)}`).join("\n")}`
                : "👻 No channels are ghost-typing.");
        }

        case "status":
            return reply([
                "👻 **GhostTyping**",
                `• Active: ${ghosts.size}/${maxChannels()}${paused ? " (paused)" : ""}`,
                `• Beat: every ${intervalMs() / 1000}s · method: ${settings.store.pingMethod === "flux" ? "Flux" : "direct request"}`,
                `• SilentTyping: ${silentTypingRunning() ? "running ✅, compatible, ghost typing bypasses it" : "not running"}`,
                `• Saved to disk: ${getNative() ? "IndexedDB + ghosthuing.json" : "IndexedDB only"}`,
            ].join("\n"));

        default: {
            if (!isTypable(ctx.channel)) return reply("👻 Ghost Typing isn't available in this kind of channel.");

            if (ghosts.has(channelId)) {
                stopMany([channelId]);
                return reply("👻 Ghost Typing is off for this channel. (Others may still see \"typing…\" for up to ~10 s.)");
            }

            return reply(startGhost(channelId) === "limit"
                ? `👻 Limit reached (${maxChannels()}), raise it in the plugin settings.`
                : "👻 Ghost Typing is on for this channel. It keeps going until you turn it off.");
        }
    }
}

migratePluginSettings("GhostTyping", "GhostHuing");
export default definePlugin({
    id: "GhostTyping",
    name: "GhostTyping",
    description: "Keep the \"is typing…\" indicator permanently visible in chosen channels, servers or categories, even with SilentTyping active everywhere else. Toggle from the chat bar, any right-click menu or /ghosttyping.",
    authors: [TestcordDevs.sirphantom89, TestcordDevs.dsghwww_41599],
    aliases: ["GhostHuing"],
    tags: ["Chat", "Privacy"],
    dependencies: ["CommandsAPI", "ChatInputButtonAPI"],
    settings,

    chatBarButton: {
        icon: GhostChatIcon,
        render: GhostChatButton,
    },

    // Registered ONLY here. (Registering the same patch again by hand is what made items appear twice.)
    contextMenus: {
        "channel-context": channelContextPatch,
        "thread-context": channelContextPatch,
        "gdm-context": channelContextPatch,
        "user-context": userContextPatch,
        "textarea-context": textareaContextPatch,
        "guild-context": guildContextPatch,
        "guild-header-popout": guildContextPatch,
    },

    commands: [
        {
            name: "ghosttyping",
            description: "Keep your typing indicator on non-stop (toggles the current channel by default).",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: GHOST_COMMAND_OPTIONS,
            execute: executeGhostCommand,
        },
        {
            name: "ghosthuing",
            description: "Alias for /ghosttyping.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: GHOST_COMMAND_OPTIONS,
            execute: executeGhostCommand,
        },
    ],

    flux: {
        // The indicator may have lapsed while the connection was down, refresh it right away.
        CONNECTION_OPEN() {
            pingAllSoon();
        },
        CONNECTION_RESUMED() {
            pingAllSoon();
        },

        // Discord clears your typing state whenever you send a message.
        MESSAGE_CREATE({ message, optimistic }: { message?: { channel_id?: string; author?: { id?: string; }; }; optimistic?: boolean; }) {
            if (optimistic || !settings.store.rearmAfterSend) return;

            const channelId = message?.channel_id;
            if (!channelId || !ghosts.has(channelId)) return;
            if (message?.author?.id !== UserStore.getCurrentUser()?.id) return;

            rearm(channelId);
        },

        CHANNEL_DELETE({ channel }: { channel?: { id?: string; }; }) {
            dropChannel(channel?.id);
        },

        THREAD_DELETE({ channel, id }: { channel?: { id?: string; }; id?: string; }) {
            dropChannel(channel?.id ?? id);
        },

        LOGOUT() {
            stopAll();
        },
    },

    start() {
        const run = ++runId;
        loaded = false;
        paused = false;

        window.addEventListener("online", onOnline);
        void loadPersisted(run);
    },

    stop() {
        runId++;
        window.removeEventListener("online", onOnline);

        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = null;

        for (const state of ghosts.values()) {
            if (state.timer) clearTimeout(state.timer);
        }
        ghosts.clear();
        paused = false;
        loaded = false;

        // Switching the plugin off on purpose = forget the list. (A Discord restart never calls stop().)
        void writePersisted([]);
        emit();
    },
});

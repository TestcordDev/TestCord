/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { ChannelStore, Constants, FluxDispatcher, Menu, MessageStore, React, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const Native = VencordNative.pluginHelpers.SpicetifyJam as PluginNative<typeof import("./native")>;

type Msg = { id: string; channel_id: string; content: string; timestamp?: unknown; editedTimestamp?: unknown; author: { id: string; username: string; }; };
interface Payload { v: 1; tr: string | null; n: string; a: string; c: string; pb: 0 | 1; ad: 0 | 1; pu: string[]; au: string[]; p: 0 | 1; pos: number; at: number; q: string[]; end?: 1; }
interface LocalState { tr: string | null; title: string; artist: string; cover: string; playing: boolean; pos: number; at: number; q: string[]; }
interface Member { joined: boolean; play: boolean; add: boolean; }
interface Guest { messageId: string; users: Map<string, Member>; }
interface Hosting { guests: Map<string, Guest>; play: boolean; add: boolean; lastSent: Payload | null; lastSig: string; lastPublish: number; timer: number; }
interface Following { channelId: string; messageId: string; host: string; play: boolean; add: boolean; }

const ACCESSORY_ID = "SpicetifyJam";
const ID = /^[A-Za-z0-9]{22}$/;
const STALE_MS = 30000;
const POLL_ACTIVE_MS = 500;
const POLL_IDLE_MS = 3000;
const CMDS = ["toggle", "next", "prev"];
const REACTIONS = { join: "🎧", leave: "🚪", toggle: "🎶", next: "⏩", prev: "⏪" };
const style = document.createElement("style");
style.textContent = ".vc-jam-hide { display: none !important; } [id^=\"chat-messages-\"]:has([data-jam-card]) [id^=\"message-reactions-\"] { display: none !important; }";
const listeners = new Set<() => void>();
let hosting: Hosting | null = null;
let following: Following | null = null;
let local: LocalState | null = null;
let pollTimer: number | undefined;
let pollDelay = POLL_ACTIVE_MS;
let heartbeat = 0;
const onUnload = () => { if (hosting) endJam(); };

async function uninstall() {
    if (hosting) endJam();
    if (following) leaveJam();
    const { ok, message } = await Native.uninstallExtension();
    showToast(message, ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
}

function ExtensionButtons() {
    const [busy, setBusy] = React.useState(false);
    const [confirming, setConfirming] = React.useState(false);

    const work = async (task: () => Promise<void>) => {
        setBusy(true);
        try {
            await task();
        } finally {
            setBusy(false);
            setConfirming(false);
        }
    };

    return (
        <div style={{ display: "flex", gap: 8 }}>
            <Button
                variant="primary"
                disabled={busy}
                onClick={() => work(async () => {
                    const { port, token } = settings.store;
                    const { ok, message } = await Native.installExtension(port, token, false);
                    showToast(message, ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
                })}
            >
                {busy ? "Working…" : "Install Spicetify extension"}
            </Button>
            <Button
                variant="dangerPrimary"
                disabled={busy}
                onClick={() => {
                    if (!confirming) {
                        setConfirming(true);
                        setTimeout(() => setConfirming(false), 4000);
                        return;
                    }
                    work(uninstall);
                }}
            >
                {confirming ? "Click again to confirm" : "Uninstall"}
            </Button>
        </div>
    );
}

const settings = definePluginSettings({
    installExtension: {
        type: OptionType.COMPONENT,
        component: ExtensionButtons
    },
    autoUpdate: {
        type: OptionType.BOOLEAN,
        description: "Automatically update the installed Spicetify extension when this plugin changes (restarts Spotify when it does)",
        default: true
    },
    port: {
        type: OptionType.NUMBER,
        description: "Local port the Spicetify extension connects to (1024-65535). The extension is reinstalled automatically on the next start",
        default: 47891
    },
    offsetMs: {
        type: OptionType.NUMBER,
        description: "Extra milliseconds added to your position when following a jam",
        default: 0
    },
    token: {
        type: OptionType.STRING,
        description: "Shared secret between this plugin and the Spicetify extension",
        default: "",
        hidden: true
    }
});

const clamp = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
const cleanText = (s: unknown, max: number) => typeof s === "string" ? s.replace(/[\u0000-\u001f@*_`~|<>[\]\\]/g, "").trim().slice(0, max) : "";
const isCover = (x: unknown): x is string => typeof x === "string" && /^[0-9a-f]{40}$/.test(x);
const isId = (x: unknown): x is string => typeof x === "string" && ID.test(x);
const isMove = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && x.every(n => Number.isInteger(n) && n >= 0 && n < 20);
const isPrivate = (channelId: string) => !!ChannelStore.getChannel(channelId)?.isPrivate();
const isEnded = (message: Msg, payload: Payload) => !!payload.end || Date.now() - Number(message.editedTimestamp ?? message.timestamp) > STALE_MS;
const sig = (p: Payload) => `${p.tr}|${p.p}|${p.q.join(",")}`;
const emptyPayload = (): Payload => ({ v: 1, tr: null, n: "", a: "", c: "", pb: 0, ad: 0, pu: [], au: [], p: 0, pos: 0, at: Date.now(), q: [] });
const toPayload = (s: LocalState): Payload => ({ v: 1, tr: s.tr, n: s.title, a: s.artist, c: s.cover, pb: 0, ad: 0, pu: [], au: [], p: s.playing ? 1 : 0, pos: Math.round(s.pos), at: s.at, q: s.q });

function randomToken() {
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join("");
}

const userName = (id: string) => cleanText(UserStore.getUser(id)?.globalName || UserStore.getUser(id)?.username || "Unknown", 40);
const usersOf = (channelId: string, h: Hosting) => new Map<string, Member>((ChannelStore.getChannel(channelId)?.recipients ?? []).map((id: string): [string, Member] => [id, { joined: false, play: h.play, add: h.add }]));
const chatName = (id: string) => {
    const channel = ChannelStore.getChannel(id);
    return cleanText(channel?.name || (channel?.recipients ?? []).map(userName).join(", ") || "Chat", 60);
};
const ids = (x: unknown) => Array.isArray(x) ? x.filter((i): i is string => typeof i === "string" && /^\d{1,25}$/.test(i)).slice(0, 20) : [];
const allowed = (p: Payload, key: "pb" | "ad") => (p[key] === 1) !== (key === "pb" ? p.pu : p.au).includes(UserStore.getCurrentUser().id);

function sendStatus() {
    const h = hosting;
    Native.send(JSON.stringify({
        type: "status",
        role: h ? "host" : following ? "guest" : "idle",
        host: following?.host ?? "",
        play: following?.play ?? false,
        add: following?.add ?? false,
        all: h ? { play: h.play, add: h.add } : null,
        groups: h ? [...h.guests.keys()].map(id => ({ id, name: chatName(id) })) : [],
        members: h ? [...h.guests].flatMap(([chat, g]) => [...g.users].map(([id, u]) => ({ id, chat, name: userName(id), ...u }))) : []
    }));
}

function notify() {
    listeners.forEach(listener => listener());
    sendStatus();
}

function useJamState() {
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    React.useEffect(() => {
        listeners.add(force);
        // Tick only to flip stale invite cards to "ended" (STALE_MS window); all
        // real state changes arrive through notify().
        const timer = setInterval(force, 10_000);
        return () => { listeners.delete(force); clearInterval(timer); };
    }, []);
}

function sanitizePayload(raw: unknown): Payload | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (r.tr !== null && !isId(r.tr)) return null;
    if (!Array.isArray(r.q) || r.q.length > 20 || !r.q.every(isId)) return null;
    if (typeof r.pos !== "number" || !Number.isFinite(r.pos) || typeof r.at !== "number" || !Number.isFinite(r.at)) return null;
    return { v: 1, tr: r.tr as string | null, n: cleanText(r.n, 80), a: cleanText(r.a, 80), c: isCover(r.c) ? r.c : "", pb: r.pb === 1 ? 1 : 0, ad: r.ad === 1 ? 1 : 0, pu: ids(r.pu), au: ids(r.au), p: r.p === 1 ? 1 : 0, pos: clamp(r.pos, 0, 1e8), at: r.at, q: r.q as string[], ...(r.end === 1 ? { end: 1 as const } : {}) };
}

function parse(content: string | undefined): Payload | null {
    const match = /jam\.invalid\/#(eyJ[A-Za-z0-9+/=]{1,4000})/.exec(content ?? "");
    if (!match) return null;
    try {
        return sanitizePayload(decode(match[1]));
    } catch {
        return null;
    }
}

function sanitizeState(raw: unknown): LocalState | null {
    if (!raw || typeof raw !== "object") return null;
    const m = raw as Record<string, unknown>;
    if (m.tr !== null && !isId(m.tr)) return null;
    const now = Date.now();
    const at = typeof m.at === "number" && Math.abs(m.at - now) < 3000 ? m.at : now;
    const q = Array.isArray(m.q) ? m.q.filter(isId).slice(0, 20) : [];
    return { tr: m.tr as string | null, title: cleanText(m.title, 80), artist: cleanText(m.artist, 80), cover: isCover(m.cover) ? m.cover : "", playing: m.playing === true, pos: clamp(m.pos, 0, 1e8), at, q };
}

const encode = (data: object) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data))));
const decode = (text: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), c => c.charCodeAt(0))));
const except = (h: Hosting, g: Guest, key: "play" | "add") => [...g.users].filter(([, u]) => u[key] !== h[key]).map(([id]) => id).slice(0, 10);

const link = (path: string, data: object) => `[Enable the Spicetify Jam plugin to interact with this (Testcord)](<https://jam.invalid/${path}#${encode(data)}>)`;
const contentFor = (h: Hosting, g: Guest, payload: Payload) => link("", { ...payload, pb: h.play ? 1 : 0, ad: h.add ? 1 : 0, pu: except(h, g, "play"), au: except(h, g, "add") });

async function command(channelId: string, c: string, v?: unknown) {
    try {
        const res = await RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: { content: link("c", { c, v }), flags: 4096, allowed_mentions: { parse: [] } }
        });
        setTimeout(() => RestAPI.del({ url: Constants.Endpoints.MESSAGE(channelId, res.body.id) }).catch(() => { }), 2000);
        return true;
    } catch {
        return false;
    }
}

async function react(channelId: string, messageId: string, name: keyof typeof REACTIONS) {
    const url = `${Constants.Endpoints.MESSAGE(channelId, messageId)}/reactions/${encodeURIComponent(REACTIONS[name])}/@me`;
    try {
        await RestAPI.del({ url }).catch(() => { });
        await RestAPI.put({ url });
        setTimeout(() => RestAPI.del({ url }).catch(() => { }), 1500);
    } catch { }
}

async function addSong(channelId: string, id: string) {
    showToast("Adding song to the jam…", Toasts.Type.MESSAGE);
    const ok = await command(channelId, "add", id);
    showToast(ok ? "Song added to the jam" : "Couldn't add the song", ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
}

async function publishTo(h: Hosting, end: boolean) {
    if (!end && !local) return true;
    const payload: Payload = end ? { ...(local ? toPayload(local) : emptyPayload()), p: 0, end: 1 } : toPayload(local!);
    h.lastSent = payload;
    h.lastSig = sig(payload);
    h.lastPublish = Date.now();

    const results = await Promise.all([...h.guests].map(async ([channelId, g]) => {
        try {
            await RestAPI.patch({ url: Constants.Endpoints.MESSAGE(channelId, g.messageId), body: { content: contentFor(h, g, payload), allowed_mentions: { parse: [] } } });
            return true;
        } catch {
            h.guests.delete(channelId);
            return false;
        }
    }));
    return results.every(Boolean);
}

function onLocalState(state: LocalState) {
    local = state;
    const h = hosting;
    if (!h || h.timer) return;

    const last = h.lastSent;
    const predicted = last ? last.pos + (last.p ? state.at - last.at : 0) : -Infinity;
    if (last && sig(toPayload(state)) === h.lastSig && Math.abs(state.pos - predicted) <= 1500) return;

    h.timer = window.setTimeout(() => {
        h.timer = 0;
        if (hosting === h) publishTo(h, false);
    }, Math.max(0, h.lastPublish + 1500 - Date.now()));
}

function applyRemote(p: Payload) {
    Native.send(JSON.stringify({ type: "apply", tr: p.tr, p: p.p, pos: p.pos, at: p.at, q: p.q, offset: clamp(settings.store.offsetMs, -5000, 5000) }));
}

async function joinJam(message: Msg) {
    const payload = parse(message.content);
    if (!payload || isEnded(message, payload)) return showToast("This jam has ended", Toasts.Type.FAILURE);
    if (!(await Native.connected())) {
        return showToast("Spicetify isn't connected. Install the extension from the SpicetifyJam plugin settings.", Toasts.Type.FAILURE);
    }
    if (hosting) endJam();
    following = { channelId: message.channel_id, messageId: message.id, host: cleanText(message.author.username, 40), play: allowed(payload, "pb"), add: allowed(payload, "ad") };
    react(message.channel_id, message.id, "join");
    applyRemote(payload);
    notify();
    showToast("Joined the jam", Toasts.Type.SUCCESS);
}

function leaveJam() {
    if (following) react(following.channelId, following.messageId, "leave");
    following = null;
    notify();
    showToast("Left the jam", Toasts.Type.MESSAGE);
}

function endJam() {
    const h = hosting;
    if (!h) return;
    hosting = null;
    clearTimeout(h.timer);
    notify();
    publishTo(h, true);
    showToast("Jam ended", Toasts.Type.MESSAGE);
}

async function inviteChannel(channelId: string) {
    if (!(await Native.connected())) {
        return showToast("Spicetify isn't connected. Install the extension from the SpicetifyJam plugin settings.", Toasts.Type.FAILURE);
    }
    if (hosting?.guests.has(channelId)) return showToast("This chat is already in your jam", Toasts.Type.MESSAGE);

    if (following) leaveJam();
    const h = hosting ??= { guests: new Map(), play: false, add: false, lastSent: null, lastSig: "", lastPublish: 0, timer: 0 };

    try {
        const payload = local ? toPayload(local) : emptyPayload();
        const guest: Guest = { messageId: "", users: usersOf(channelId, h) };
        const res = await RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: { content: contentFor(h, guest, payload), allowed_mentions: { parse: [] } }
        });

        h.guests.set(channelId, { ...guest, messageId: res.body.id });
        h.lastSent = payload;
        h.lastSig = sig(payload);
        h.lastPublish = Date.now();
        notify();
        showToast(h.guests.size > 1 ? "Invite sent" : "Jam started", Toasts.Type.SUCCESS);
    } catch {
        if (!h.guests.size) hosting = null;
        showToast("Couldn't send the invite", Toasts.Type.FAILURE);
    }
}

function onMessageUpdate({ message }: { message: { id: string; channel_id: string; content?: string; }; }) {
    const f = following;
    if (!f || message.id !== f.messageId || message.channel_id !== f.channelId || typeof message.content !== "string") return;

    const payload = parse(message.content);
    if (!payload) return;
    if (payload.end) {
        following = null;
        notify();
        showToast("The host ended the jam", Toasts.Type.MESSAGE);
        return;
    }
    applyRemote(payload);
    const play = allowed(payload, "pb");
    const add = allowed(payload, "ad");
    if (play !== f.play || add !== f.add) {
        f.play = play;
        f.add = add;
        notify();
    }
}

async function cancelInvite(channelId: unknown) {
    const h = hosting;
    const g = typeof channelId === "string" ? h?.guests.get(channelId) : undefined;
    if (!h || !g || typeof channelId !== "string") return;

    h.guests.delete(channelId);
    if (!h.guests.size) {
        hosting = null;
        clearTimeout(h.timer);
    }
    notify();
    showToast("Invite cancelled", Toasts.Type.MESSAGE);

    const url = Constants.Endpoints.MESSAGE(channelId, g.messageId);
    const payload: Payload = { ...(local ? toPayload(local) : emptyPayload()), p: 0, end: 1 };
    await RestAPI.patch({ url, body: { content: contentFor(h, g, payload), allowed_mentions: { parse: [] } } }).catch(() => { });
    setTimeout(() => RestAPI.del({ url }).catch(() => { }), 2000);
}

async function setPerm(id: unknown, key: unknown, on: boolean) {
    const h = hosting;
    if (!h || (key !== "play" && key !== "add")) return;
    const members = [...h.guests.values()].flatMap(g => [...g.users.values()]);
    const targets: { play: boolean; add: boolean; }[] = id === "*" ? [h, ...members] : [...h.guests.values()].flatMap(g => g.users.get(id as string) ?? []);
    if (!targets.length) return;
    targets.forEach(t => t[key] = on);
    notify();
    showToast("Updating permissions…", Toasts.Type.MESSAGE);
    const ok = await publishTo(h, false);
    showToast(ok ? "Permissions updated" : "Couldn't update permissions for everyone", ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
}

function onAction(m: { action: string; id?: unknown; key?: unknown; on?: unknown; v?: unknown; }) {
    if (m.action === "leave" && following) leaveJam();
    else if (m.action === "end" && hosting) endJam();
    else if (m.action === "uninstall") uninstall();
    else if (m.action === "cancel") cancelInvite(m.id);
    else if (m.action === "perm") setPerm(m.id, m.key, m.on === true);
    else if (m.action === "cmd" && following && CMDS.includes(m.v as string)) react(following.channelId, following.messageId, m.v as keyof typeof REACTIONS);
    else if (m.action === "add" && following && isId(m.v)) addSong(following.channelId, m.v);
    else if (m.action === "move" && following && isMove(m.v)) command(following.channelId, "move", m.v);
}

function onMessageCreate({ message, optimistic }: { message: { channel_id: string; content?: string; author: { id: string; }; }; optimistic?: boolean; }) {
    const h = hosting;
    const g = h?.guests.get(message.channel_id);
    const match = /jam\.invalid\/c#(eyJ[A-Za-z0-9+/=]{1,400})/.exec(message.content ?? "");
    const u = g?.users.get(message.author.id);
    if (!h || !u || !match || optimistic || message.author.id === UserStore.getCurrentUser().id) return;

    let cmd: { c?: unknown; v?: unknown; };
    try { cmd = decode(match[1]) ?? {}; } catch { return; }

    if (cmd.c === "add" && isId(cmd.v) && u.add) {
        Native.send(JSON.stringify({ type: "command", cmd: "add", id: cmd.v }));
    } else if (cmd.c === "move" && isMove(cmd.v) && u.add) {
        Native.send(JSON.stringify({ type: "command", cmd: "move", from: cmd.v[0], to: cmd.v[1] }));
    }
}

function onReaction({ channelId, messageId, userId, emoji, optimistic }: { channelId: string; messageId: string; userId: string; emoji?: { name?: string; }; optimistic?: boolean; }) {
    const h = hosting;
    const g = h?.guests.get(channelId);
    const u = g?.users.get(userId);
    const name = (Object.keys(REACTIONS) as (keyof typeof REACTIONS)[]).find(k => REACTIONS[k] === emoji?.name);
    if (!h || !g || !u || !name || optimistic || g.messageId !== messageId || userId === UserStore.getCurrentUser().id) return;

    if (name === "join" || name === "leave") {
        u.joined = name === "join";
        notify();
    } else if (u.play) {
        Native.send(JSON.stringify({ type: "command", cmd: name }));
    }
}

async function poll() {
    let latest: LocalState | null = null;
    try {
        const { frames, connected } = await Native.poll();
        for (const raw of frames) {
            try {
                const m = JSON.parse(raw);
                if (m.type === "state") latest = sanitizeState(m) ?? latest;
                else if (m.type === "ready") sendStatus();
                else if (m.type === "action") onAction(m);
            } catch { }
        }
        // Poll fast only while a Spicetify client is attached; nothing can
        // arrive while disconnected, so idle installs just watch for reconnects.
        pollDelay = connected ? POLL_ACTIVE_MS : POLL_IDLE_MS;
    } catch {
        pollDelay = POLL_IDLE_MS;
    }
    if (latest) onLocalState(latest);
}

function schedulePoll() {
    pollTimer = window.setTimeout(() => {
        pollTimer = undefined;
        void poll().finally(schedulePoll);
    }, pollDelay);
}

const ICONS: Record<string, string> = {
    Start: "M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z",
    Join: "M11 7L9.6 8.4l2.6 2.6H2v2h10.2l-2.6 2.6L11 17l5-5-5-5zm9 12h-8v2h8c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-8v2h8v14z",
    Leave: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z",
    End: "M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z"
};

const act = (label: string, run: () => void, danger = false) => ({ label, run, danger });

function jamAction(channelId: string, message?: Msg) {
    const mine = hosting?.guests.get(channelId)?.messageId;
    if (following && (!message || following.messageId === message.id)) return act("Leave", leaveJam, true);
    if (mine && (!message || mine === message.id)) return act("End", endJam, true);
    if (!message) return act(hosting ? "Invite to" : "Start", () => inviteChannel(channelId));
    const payload = parse(message.content);
    if (payload && message.author.id !== UserStore.getCurrentUser().id && !isEnded(message, payload)) return act("Join", () => joinJam(message));
    return null;
}

function findInvite(channelId: string): Msg | undefined {
    const messages: Msg[] = MessageStore.getMessages(channelId)?._array ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const payload = parse(messages[i].content);
        if (payload && messages[i].author.id !== UserStore.getCurrentUser().id) return isEnded(messages[i], payload) ? undefined : messages[i];
    }
}

const Stat = ({ on, children }: { on?: boolean; children: React.ReactNode; }) => (
    <span style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
        <i style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: on ? "var(--status-positive-background, #23a559)" : "var(--text-muted)" }} />
        <span>{children}</span>
    </span>
);

function JamAccessory({ message }: { message: Msg; }) {
    useJamState();
    const ref = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => ref.current?.closest('[id^="chat-messages-"]')?.querySelector('[id^="message-content-"]')?.classList.add("vc-jam-hide"));
    const payload = parse(message.content);
    if (!payload || !isPrivate(message.channel_id)) return null;
    const ended = isEnded(message, payload);
    const action = ended ? null : jamAction(message.channel_id, message);
    const playing = !ended && payload.p === 1;
    const head = ended ? "This Jam has ended" : message.author.id === UserStore.getCurrentUser().id ? "You sent an invite to join a Jam" : "You've been invited to join a Jam";

    return (
        <div ref={ref} data-jam-card="" style={{ marginTop: 4, padding: 16, maxWidth: 432, borderRadius: 8, border: "1px solid var(--border-subtle, var(--background-modifier-accent))", background: "var(--background-surface-high, var(--background-secondary))" }}>
            <div style={{ marginBottom: 12, fontSize: 12, fontWeight: 700, lineHeight: "16px", textTransform: "uppercase", letterSpacing: ".02em", color: "var(--text-muted)" }}>{head}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                {payload.c
                    ? <img src={`https://i.scdn.co/image/${payload.c}`} width={50} height={50} style={{ borderRadius: 15, objectFit: "cover", flexShrink: 0 }} />
                    : <div style={{ width: 50, height: 50, borderRadius: 15, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#1ed760" }}><JamIcon path={ICONS.Start} color="#000" /></div>}
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text-strong, var(--header-primary))" }}>{payload.n || "Jam"}</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12, color: "var(--text-muted)" }}>
                        {payload.a && <span>{payload.a}</span>}
                        <Stat on={playing}>{ended ? "Ended" : playing ? "Playing" : "Paused"}</Stat>
                    </div>
                </div>
                {action && <button onClick={action.run} style={{ border: 0, borderRadius: 8, padding: "6px 16px", fontSize: 14, fontWeight: 500, cursor: "pointer", color: "#fff", background: action.danger ? "var(--status-danger-background, #da373c)" : "var(--status-positive-background, #248046)" }}>{action.label}</button>}
            </div>
        </div>
    );
}

function JamIcon({ path, width = 24, height = 24, className, color }: { path: string; width?: number; height?: number; className?: string; color?: string; }) {
    return (
        <svg width={width} height={height} viewBox="0 0 24 24" className={className}>
            <path d={path} fill={color || "currentColor"} />
        </svg>
    );
}

const menuIcons = new Map<string, (props: object) => React.ReactElement>();
const menuIcon = (path: string) => {
    if (!menuIcons.has(path)) menuIcons.set(path, props => <JamIcon path={path} width={20} height={20} {...props} />);
    return menuIcons.get(path)!;
};

const attachMenu: NavContextMenuPatchCallback = (children, props: { channel?: { id: string; }; channelId?: string; }) => {
    const channelId = props?.channel?.id ?? props?.channelId;
    if (!channelId || !isPrivate(channelId)) return;

    const action = jamAction(channelId, findInvite(channelId));
    if (!action) return;

    const actions = [action];
    if (hosting && action.label === "Invite to") actions.push(act("End", endJam, true));

    for (const { label, run, danger } of actions) {
        const Icon = menuIcon(ICONS[label] ?? ICONS.Start);
        children.push(<Menu.MenuItem id={`vc-jam-${label}`} label={`${label} Jam`} icon={Icon} leadingAccessory={{ type: "icon", icon: Icon }} color={danger ? "danger" : undefined} action={run} />);
    }
};

export default definePlugin({
    name: "SpicetifyJam",
    description: "Invite people from Discord to a fake Jam that syncs playback and queue through Spicetify",
    authors: [TestcordDevs.Aviv],
    tags: ["Utility", "Chat", "Friends", "Fun"],
    settings,
    contextMenus: { "channel-attach": attachMenu },

    async start() {
        if (!/^[0-9a-f]{48}$/.test(settings.store.token)) settings.store.token = randomToken();
        const { port, token, autoUpdate } = settings.store;

        document.head.append(style);
        FluxDispatcher.subscribe("MESSAGE_UPDATE", onMessageUpdate);
        FluxDispatcher.subscribe("MESSAGE_CREATE", onMessageCreate);
        FluxDispatcher.subscribe("MESSAGE_REACTION_ADD", onReaction);
        addMessageAccessory(ACCESSORY_ID, props => <JamAccessory message={props.message as unknown as Msg} />);
        schedulePoll();
        heartbeat = window.setInterval(() => {
            if (hosting) publishTo(hosting, false);
            const m = following && MessageStore.getMessage(following.channelId, following.messageId);
            if (m && Date.now() - Number(m.editedTimestamp ?? m.timestamp) > STALE_MS) {
                following = null;
                notify();
                showToast("The jam has ended", Toasts.Type.MESSAGE);
            }
        }, 10000);
        window.addEventListener("beforeunload", onUnload);

        if (!(await Native.start(port, token))) {
            return showToast(`Couldn't open port ${port} for Spicetify Jam. Pick a free port between 1024 and 65535.`, Toasts.Type.FAILURE);
        }

        if (autoUpdate && await Native.needsUpdate(port, token)) {
            showToast("Updating the Spicetify extension…", Toasts.Type.MESSAGE);
            const { ok, message } = await Native.installExtension(port, token, true);
            showToast(message, ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
        }
    },

    stop() {
        if (pollTimer !== undefined) {
            clearTimeout(pollTimer);
            pollTimer = undefined;
        }
        clearInterval(heartbeat);
        window.removeEventListener("beforeunload", onUnload);
        style.remove();
        FluxDispatcher.unsubscribe("MESSAGE_UPDATE", onMessageUpdate);
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessageCreate);
        FluxDispatcher.unsubscribe("MESSAGE_REACTION_ADD", onReaction);
        removeMessageAccessory(ACCESSORY_ID);
        endJam();
        following = null;
        local = null;
        Native.stop();
    }
});

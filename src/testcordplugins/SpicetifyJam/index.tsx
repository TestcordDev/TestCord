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
import { ChannelStore, Constants, Menu, MessageStore, React, RestAPI, showToast, Toasts, UserStore } from "@webpack/common";

const Native = VencordNative.pluginHelpers.SpicetifyJam as PluginNative<typeof import("./native")>;

type Msg = { id: string; channel_id: string; content: string; timestamp?: unknown; editedTimestamp?: unknown; author: { id: string; username: string; }; };
interface Invite { v: 1; code: string; n: string; a: string; c: string; p: 0 | 1; end?: 1; }
interface Payload { v: 1; tr: string | null; n: string; a: string; c: string; pb: 0 | 1; ad: 0 | 1; p: 0 | 1; pos: number; at: number; q: string[]; end?: 1; }
interface LocalState { tr: string | null; title: string; artist: string; cover: string; playing: boolean; pos: number; at: number; q: string[]; }
interface Member { name: string; play: boolean; add: boolean; }
interface GuestAction { t: "cmd" | "add" | "move" | "remove"; v?: unknown; }
interface JamEvent { t: string; id?: string; name?: string; m?: { a?: GuestAction; }; }
interface Hosting { code: string; chats: Map<string, string>; inviteSig: string; members: Map<string, Member>; play: boolean; add: boolean; lastSent: Payload | null; lastSig: string; lastPublish: number; timer: number; }
interface Following { play: boolean; add: boolean; channelId: string; messageId: string; }

const ACCESSORY_ID = "SpicetifyJam";
const ID = /^[A-Za-z0-9]{22}$/;
const STALE_MS = 30000;
const POLL_ACTIVE_MS = 500;
const POLL_IDLE_MS = 3000;
const CMDS = ["toggle", "next", "prev"];
const NO_EXTENSION = "Spicetify isn't connected. Install the extension from the SpicetifyJam plugin settings.";
const style = document.createElement("style");
style.textContent = ".vc-jam-hide { display: none !important; }";
const listeners = new Set<() => void>();
let hosting: Hosting | null = null;
let following: Following | null = null;
let local: LocalState | null = null;
let starting = false;
let pollTimer: number | undefined;
let pollGeneration = 0;
let pollDelay = POLL_ACTIVE_MS;
let heartbeat = 0;
const onUnload = () => { if (hosting) endJam(); };

async function uninstall(removeCloudflared = false) {
    if (hosting) endJam();
    if (following) leaveJam();
    const { ok, message } = await Native.uninstallExtension();
    showToast(message, ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
    if (!removeCloudflared) return;
    await new Promise(resolve => setTimeout(resolve, 1500));
    const removed = await Native.removeCloudflared();
    showToast(removed.message, removed.ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
}

function ExtensionButtons() {
    const [busy, setBusy] = React.useState(false);
    const [step, setStep] = React.useState<"" | "confirm" | "ask">("");

    const work = async (task: () => Promise<void>) => {
        setBusy(true);
        try {
            await task();
        } finally {
            setBusy(false);
            setStep("");
        }
    };

    return (
        <div style={{ display: "flex", gap: 8 }}>
            <Button
                variant="primary"
                disabled={busy}
                onClick={() => work(async () => {
                    const cloudflared = await Native.installCloudflared();
                    showToast(cloudflared.message, cloudflared.ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
                    const { port, token } = settings.store;
                    const { ok, message } = await Native.installExtension(port, token, false);
                    showToast(message, ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE);
                })}
            >
                {busy ? "Working…" : "Install Spicetify extension"}
            </Button>
            {step === "ask" ? <>
                <Button variant="dangerPrimary" disabled={busy} onClick={() => work(() => uninstall(true))}>Uninstall and remove cloudflared</Button>
                <Button variant="secondary" disabled={busy} onClick={() => work(() => uninstall(false))}>Uninstall, keep cloudflared</Button>
            </> : (
                <Button
                    variant="dangerPrimary"
                    disabled={busy}
                    onClick={async () => {
                        if (step === "confirm") return work(() => uninstall(false));
                        setStep(await Native.hasCloudflared() ? "ask" : "confirm");
                        setTimeout(() => setStep(""), 8000);
                    }}
                >
                    {step === "confirm" ? "Click again to confirm" : "Uninstall"}
                </Button>
            )}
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
const isCode = (x: unknown): x is string => typeof x === "string" && x.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+){2,}$/.test(x);
const isPrivate = (channelId: string) => !!ChannelStore.getChannel(channelId)?.isPrivate();
const isEnded = (message: Msg, invite: Invite) => !!invite.end || Date.now() - Number(message.editedTimestamp ?? message.timestamp) > STALE_MS;
const encode = (data: object) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data))));
const decode = (text: string) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text), c => c.charCodeAt(0))));
const link = (data: object) => `[Enable the Spicetify Jam plugin to interact with this (Testcord)](<https://jam.invalid/#${encode(data)}>)`;
const isIndex = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 20;
const sig = (p: Payload) => `${p.tr}|${p.p}|${p.q.join(",")}`;
const emptyPayload = (): Payload => ({ v: 1, tr: null, n: "", a: "", c: "", pb: 0, ad: 0, p: 0, pos: 0, at: Date.now(), q: [] });
const toPayload = (s: LocalState): Payload => ({ v: 1, tr: s.tr, n: s.title, a: s.artist, c: s.cover, pb: 0, ad: 0, p: s.playing ? 1 : 0, pos: Math.round(s.pos), at: s.at, q: s.q });

function randomToken() {
    return Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, "0")).join("");
}

function notify() {
    const h = hosting;
    Native.send(JSON.stringify({
        type: "status",
        role: h ? "host" : following ? "guest" : "idle",
        play: following?.play ?? false,
        add: following?.add ?? false,
        all: h ? { play: h.play, add: h.add } : null,
        members: h ? [...h.members].map(([id, u]) => ({ id, ...u })) : []
    }));
    listeners.forEach(l => l());
}

function parse(content: string | undefined): Invite | null {
    const match = /jam\.invalid\/#(eyJ[A-Za-z0-9+/=]{1,2000})/.exec(content ?? "");
    if (!match) return null;
    try {
        const r = decode(match[1]);
        if (!r || typeof r !== "object" || !isCode(r.code)) return null;
        return { v: 1, code: r.code, n: cleanText(r.n, 80), a: cleanText(r.a, 80), c: isCover(r.c) ? r.c : "", p: r.p === 1 ? 1 : 0, ...(r.end === 1 ? { end: 1 as const } : {}) };
    } catch {
        return null;
    }
}

function sanitizePayload(raw: unknown): Payload | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (r.tr !== null && !isId(r.tr)) return null;
    if (!Array.isArray(r.q) || r.q.length > 20 || !r.q.every(isId)) return null;
    if (typeof r.pos !== "number" || !Number.isFinite(r.pos) || typeof r.at !== "number" || !Number.isFinite(r.at)) return null;
    return { v: 1, tr: r.tr as string | null, n: cleanText(r.n, 80), a: cleanText(r.a, 80), c: isCover(r.c) ? r.c : "", pb: r.pb === 1 ? 1 : 0, ad: r.ad === 1 ? 1 : 0, p: r.p === 1 ? 1 : 0, pos: clamp(r.pos, 0, 1e8), at: r.at, q: r.q as string[], ...(r.end === 1 ? { end: 1 as const } : {}) };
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

const sendTo = (id: string, u: Member, payload: Payload) => Native.hostSend(id, JSON.stringify({ ...payload, pb: u.play ? 1 : 0, ad: u.add ? 1 : 0 }));

function publishTo(h: Hosting, end: boolean) {
    if (!end && !local) return;
    const payload: Payload = end ? { ...(local ? toPayload(local) : emptyPayload()), p: 0, end: 1 } : toPayload(local!);
    h.lastSent = payload;
    h.lastSig = sig(payload);
    h.lastPublish = Date.now();
    h.members.forEach((u, id) => sendTo(id, u, payload));

    const key = `${payload.tr}|${payload.p}`;
    if (!end && key !== h.inviteSig) {
        h.inviteSig = key;
        updateInvites(h);
    }
}

const inviteOf = (h: Hosting, end = false): Invite => ({ v: 1, code: h.code, n: local?.title ?? "", a: local?.artist ?? "", c: local?.cover ?? "", p: !end && local?.playing ? 1 : 0, ...(end ? { end: 1 as const } : {}) });

function updateInvites(h: Hosting, end = false) {
    const content = link(inviteOf(h, end));
    h.chats.forEach((messageId, channelId) => {
        RestAPI.patch({ url: Constants.Endpoints.MESSAGE(channelId, messageId), body: { content, allowed_mentions: { parse: [] } } }).catch(() => { });
    });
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

async function ensureHosting() {
    if (hosting) return hosting;
    if (starting) return null;

    starting = true;
    showToast("Opening the jam… the first time this downloads cloudflared", Toasts.Type.MESSAGE);
    try {
        const { ok, code, message } = await Native.hostStart();
        if (!ok) {
            showToast(message, Toasts.Type.FAILURE);
            return null;
        }
        if (following) leaveJam();
        return hosting = { code, chats: new Map(), inviteSig: "", members: new Map(), play: false, add: false, lastSent: null, lastSig: "", lastPublish: 0, timer: 0 };
    } finally {
        starting = false;
    }
}

async function inviteChannel(channelId: string) {
    if (!(await Native.connected())) return showToast(NO_EXTENSION, Toasts.Type.FAILURE);
    if (hosting?.chats.has(channelId)) return showToast("This chat is already in your jam", Toasts.Type.MESSAGE);

    const h = await ensureHosting();
    if (!h) return;

    try {
        const res = await RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: { content: link(inviteOf(h)), allowed_mentions: { parse: [] } }
        });
        h.chats.set(channelId, res.body.id);
        notify();
        showToast(h.chats.size > 1 ? "Invite sent" : "Jam started", Toasts.Type.SUCCESS);
    } catch {
        if (!h.chats.size && hosting === h) {
            hosting = null;
            clearTimeout(h.timer);
            Native.hostStop();
            notify();
        }
        showToast("Couldn't send the invite", Toasts.Type.FAILURE);
    }
}

function endJam() {
    const h = hosting;
    if (!h) return;
    hosting = null;
    clearTimeout(h.timer);
    publishTo(h, true);
    updateInvites(h, true);
    Native.hostStop();
    notify();
    showToast("Jam ended", Toasts.Type.MESSAGE);
}

async function joinJam(message: Msg) {
    const invite = parse(message.content);
    if (!invite || isEnded(message, invite)) return showToast("This jam has ended", Toasts.Type.FAILURE);
    if (starting || following?.messageId === message.id) return;
    if (!(await Native.connected())) return showToast(NO_EXTENSION, Toasts.Type.FAILURE);
    if (hosting) endJam();

    const user = UserStore.getCurrentUser();
    following = { play: false, add: false, channelId: message.channel_id, messageId: message.id };
    if (!(await Native.guestJoin(invite.code, cleanText(user.globalName || user.username, 40)))) {
        following = null;
        notify();
        return showToast("Couldn't join that jam. It may have ended.", Toasts.Type.FAILURE);
    }
    notify();
    showToast("Joined the jam", Toasts.Type.SUCCESS);
}

function leaveJam() {
    if (!following) return;
    following = null;
    Native.guestLeave();
    notify();
    showToast("Left the jam", Toasts.Type.MESSAGE);
}

function onFollowMessage(raw: unknown) {
    const f = following;
    const payload = sanitizePayload(raw);
    if (!f || !payload) return;
    if (payload.end) {
        following = null;
        Native.guestLeave();
        notify();
        return showToast("The host ended the jam", Toasts.Type.MESSAGE);
    }

    applyRemote(payload);
    const play = payload.pb === 1;
    const add = payload.ad === 1;
    if (play !== f.play || add !== f.add) {
        f.play = play;
        f.add = add;
        notify();
    }
}

const toHost = (a: GuestAction) => Native.guestSend(JSON.stringify({ type: "act", a }));

function setPerm(id: unknown, key: unknown, on: boolean) {
    const h = hosting;
    if (!h || (key !== "play" && key !== "add")) return;
    const u = typeof id === "string" ? h.members.get(id) : undefined;
    const targets: { play: boolean; add: boolean; }[] = id === "*" ? [h, ...h.members.values()] : u ? [u] : [];
    if (!targets.length) return;
    targets.forEach(t => t[key] = on);
    notify();
    publishTo(h, false);
}

function onAction(m: { action: string; id?: unknown; key?: unknown; on?: unknown; v?: unknown; }) {
    if (m.action === "leave") leaveJam();
    else if (m.action === "end") endJam();
    else if (m.action === "uninstall") uninstall();
    else if (m.action === "perm") setPerm(m.id, m.key, m.on === true);
    else if (!following) return;
    else if (m.action === "cmd" && CMDS.includes(m.v as string)) toHost({ t: "cmd", v: m.v });
    else if (m.action === "add" && isId(m.v)) toHost({ t: "add", v: m.v });
    else if (m.action === "move" && isMove(m.v)) toHost({ t: "move", v: m.v });
    else if (m.action === "remove" && isIndex(m.v)) toHost({ t: "remove", v: m.v });
}

function guestAction(u: Member, a: GuestAction) {
    if (a.t === "cmd" && CMDS.includes(a.v as string)) {
        if (u.play) Native.send(JSON.stringify({ type: "command", cmd: a.v }));
    } else if (!u.add) {
        return;
    } else if (a.t === "add" && isId(a.v)) {
        Native.send(JSON.stringify({ type: "command", cmd: "add", id: a.v }));
    } else if (a.t === "move" && isMove(a.v)) {
        Native.send(JSON.stringify({ type: "command", cmd: "move", from: a.v[0], to: a.v[1] }));
    } else if (a.t === "remove" && isIndex(a.v)) {
        Native.send(JSON.stringify({ type: "command", cmd: "remove", index: a.v }));
    }
}

function onHostEvent(h: Hosting, e: JamEvent) {
    if (typeof e.id !== "string") return;
    if (e.t === "join") {
        const u = { name: cleanText(e.name, 40) || "Guest", play: h.play, add: h.add };
        h.members.set(e.id, u);
        notify();
        if (local) sendTo(e.id, u, h.lastSent ?? toPayload(local));
    } else if (e.t === "leave") {
        h.members.delete(e.id);
        notify();
    } else if (e.t === "msg") {
        const u = h.members.get(e.id);
        const a = e.m?.a;
        if (u && a) guestAction(u, a);
    }
}

function onJamEvent(e: JamEvent) {
    if (e.t === "down") {
        if (!hosting) return;
        endJam();
        showToast("The tunnel closed, so the jam ended", Toasts.Type.FAILURE);
    } else if (e.t === "closed") {
        if (!following) return;
        following = null;
        notify();
        showToast("The jam has ended", Toasts.Type.MESSAGE);
    } else if (hosting) {
        onHostEvent(hosting, e);
    } else if (e.t === "msg") {
        onFollowMessage(e.m);
    }
}

async function poll(generation: number) {
    let latest: LocalState | null = null;
    try {
        const { frames, connected } = await Native.poll();
        if (generation !== pollGeneration) return;
        for (const raw of frames) {
            try {
                const m = JSON.parse(raw);
                if (m.type === "state") latest = sanitizeState(m) ?? latest;
                else if (m.type === "ready") notify();
                else if (m.type === "action") onAction(m);
            } catch { }
        }
        const jamFrames = await Native.jamPoll();
        if (generation !== pollGeneration) return;
        for (const raw of jamFrames) {
            try { onJamEvent(JSON.parse(raw)); } catch { }
        }
        // Poll fast only while a Spicetify client is attached; nothing can
        // arrive while disconnected, so idle installs just watch for reconnects.
        pollDelay = connected ? POLL_ACTIVE_MS : POLL_IDLE_MS;
    } catch {
        if (generation !== pollGeneration) return;
        pollDelay = POLL_IDLE_MS;
    }
    if (latest) onLocalState(latest);
}

function schedulePoll() {
    pollTimer = window.setTimeout(() => {
        pollTimer = undefined;
        const generation = pollGeneration;
        void poll(generation).finally(() => {
            if (generation === pollGeneration) schedulePoll();
        });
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
    const mine = hosting?.chats.get(channelId);
    if (following && (!message || following.messageId === message.id)) return act("Leave", leaveJam, true);
    if (mine && (!message || mine === message.id)) return act("End", endJam, true);
    if (!message) return act(hosting ? "Invite to" : "Start", () => inviteChannel(channelId));
    const invite = parse(message.content);
    if (invite && message.author.id !== UserStore.getCurrentUser().id && !isEnded(message, invite)) return act("Join", () => joinJam(message));
    return null;
}

function findInvite(channelId: string): Msg | undefined {
    const messages: Msg[] = MessageStore.getMessages(channelId)?._array ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const invite = parse(messages[i].content);
        if (invite && messages[i].author.id !== UserStore.getCurrentUser().id) return isEnded(messages[i], invite) ? undefined : messages[i];
    }
}

function useJamState(active: boolean) {
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    React.useEffect(() => {
        if (!active) return;
        listeners.add(force);
        // Tick only to flip stale invite cards to "ended" (STALE_MS window); all
        // real state changes arrive through notify().
        const timer = setInterval(force, 10_000);
        return () => { listeners.delete(force); clearInterval(timer); };
    }, [active]);
}

const Stat = ({ on, children }: { on?: boolean; children: React.ReactNode; }) => (
    <span style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
        <i style={{ width: 8, height: 8, borderRadius: "50%", flexShrink: 0, background: on ? "var(--status-positive-background, #23a559)" : "var(--text-muted)" }} />
        <span>{children}</span>
    </span>
);

function JamAccessory({ message }: { message: Msg; }) {
    const invite = parse(message.content);
    const eligible = !!invite && isPrivate(message.channel_id);
    useJamState(eligible);
    const ref = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => ref.current?.closest('[id^="chat-messages-"]')?.querySelector('[id^="message-content-"]')?.classList.add("vc-jam-hide"));
    if (!invite || !eligible) return null;
    const ended = isEnded(message, invite);
    const action = ended ? null : jamAction(message.channel_id, message);
    const playing = !ended && invite.p === 1;
    const head = ended ? "This Jam has ended" : message.author.id === UserStore.getCurrentUser().id ? "You sent an invite to join a Jam" : "You've been invited to join a Jam";

    return (
        <div ref={ref} data-jam-card="" style={{ marginTop: 4, padding: 16, maxWidth: 432, borderRadius: 8, border: "1px solid var(--border-subtle, var(--background-modifier-accent))", background: "var(--background-surface-high, var(--background-secondary))" }}>
            <div style={{ marginBottom: 12, fontSize: 12, fontWeight: 700, lineHeight: "16px", textTransform: "uppercase", letterSpacing: ".02em", color: "var(--text-muted)" }}>{head}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                {invite.c
                    ? <img src={`https://i.scdn.co/image/${invite.c}`} width={50} height={50} style={{ borderRadius: 15, objectFit: "cover", flexShrink: 0 }} />
                    : <div style={{ width: 50, height: 50, borderRadius: 15, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#1ed760" }}><JamIcon path={ICONS.Start} color="#000" /></div>}
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 16, fontWeight: 600, color: "var(--text-strong, var(--header-primary))" }}>{invite.n || "Jam"}</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12, color: "var(--text-muted)" }}>
                        {invite.a && <span>{invite.a}</span>}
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
    id: "SpicetifyJam",
    name: "SpicetifyJam",
    description: "Invite people from Discord to a fake Jam that syncs playback and queue through Spicetify",
    authors: [TestcordDevs.Aviv],
    tags: ["Utility", "Chat", "Friends", "Fun"],
    settings,
    contextMenus: { "channel-attach": attachMenu },

    async start() {
        pollGeneration++;
        if (!/^[0-9a-f]{48}$/.test(settings.store.token)) settings.store.token = randomToken();
        const { port, token, autoUpdate } = settings.store;

        document.head.append(style);
        addMessageAccessory(ACCESSORY_ID, props => <JamAccessory message={props.message as unknown as Msg} />);
        schedulePoll();
        heartbeat = window.setInterval(() => {
            if (hosting) {
                publishTo(hosting, false);
                updateInvites(hosting);
            }
            const m = following && MessageStore.getMessage(following.channelId, following.messageId);
            if (m && Date.now() - Number(m.editedTimestamp ?? m.timestamp) > STALE_MS) {
                following = null;
                Native.guestLeave();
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
        pollGeneration++;
        if (pollTimer !== undefined) {
            clearTimeout(pollTimer);
            pollTimer = undefined;
        }
        clearInterval(heartbeat);
        window.removeEventListener("beforeunload", onUnload);
        style.remove();
        removeMessageAccessory(ACCESSORY_ID);
        endJam();
        following = null;
        local = null;
        Native.stop();
    }
});

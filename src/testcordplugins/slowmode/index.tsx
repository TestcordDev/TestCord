/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MessageSendListener } from "@api/MessageEvents";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { RenderModalProps } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    Button,
    ChannelStore,
    FluxDispatcher,
    MessageStore,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    SelectedChannelStore,
    Text,
    Toasts,
    useEffect,
    UserStore,
    useState
} from "@webpack/common";

type Channel = NonNullable<ReturnType<typeof ChannelStore.getChannel>>;

interface ReplyOptionsLike {
    messageReference?: { guild_id?: string; channel_id: string; message_id: string; };
    allowedMentions?: { parse?: string[]; replied_user?: boolean; };
}

interface QueuedMessage {
    id: number;
    channelId: string;
    content: string;
    reply?: ReplyOptionsLike;
    queuedAt: number;
    userId: string;
    tts: boolean;
    flags?: number;
}

interface RestErrorInfo {
    status?: number;
    code?: number;
    retryAfter?: number;
    message: string;
}

const settings = definePluginSettings({
    marginMs: {
        type: OptionType.NUMBER,
        description: "Extra delay after slowmode expires in milliseconds to account for latency and clock skew.",
        default: 120
    },
    maxQueue: {
        type: OptionType.NUMBER,
        description: "Maximum number of queued messages per channel.",
        default: 5
    },
    unlockInput: {
        type: OptionType.BOOLEAN,
        description: "Allow pressing Enter during slowmode by bypassing the built-in input lock.",
        default: true
    },
    toastOnQueue: {
        type: OptionType.BOOLEAN,
        description: "Show a toast when a message is added to the queue.",
        default: true
    },
    toastOnSent: {
        type: OptionType.BOOLEAN,
        description: "Show a toast when a queued message is sent.",
        default: false
    }
});

// ───────────────────────── state ─────────────────────────

const queues = new Map<string, QueuedMessage[]>();
const timers = new Map<string, number>();
const lastOwnSend = new Map<string, number>();
const blockedUntil = new Map<string, number>();
const localReady = new Map<string, number>();
const uiListeners = new Set<() => void>();
const inFlight = new Map<string, QueuedMessage>();
const logger = new Logger("SlowmodeQueue");
let seq = 0;
let generation = 0;
let running = false;

const SlowmodeStore = findStoreLazy("SlowmodeStore");
const ComponentDispatchModule = findByPropsLazy("ComponentDispatch");
let originalGuessFn: unknown = null;
let unlockInstalled = false;

const notifyUi = () => uiListeners.forEach(fn => fn());

function toast(message: string, type: string = Toasts.Type.MESSAGE) {
    Toasts.show({ message, type, id: Toasts.genId() });
}

// ───────────────────────── permissions and cooldown ─────────────────────────

function permBit(name: string): bigint | null {
    const value: unknown = Reflect.get(PermissionsBits, name);
    return typeof value === "bigint" ? value : null;
}

// Slowmode does not apply to users with MANAGE_MESSAGES, MANAGE_CHANNELS, or BYPASS_SLOWMODE
function canBypass(channel: Channel): boolean {
    return ["MANAGE_MESSAGES", "MANAGE_CHANNELS", "BYPASS_SLOWMODE"].some(name => {
        const bit = permBit(name);
        return bit !== null && PermissionStore.can(bit, channel);
    });
}

function isSlowmodeChannel(channel: Channel | undefined | null): channel is Channel {
    return !!channel && (channel.rateLimitPerUser ?? 0) > 0 && !canBypass(channel);
}

function toTimestamp(value: unknown): number {
    if (typeof value === "string") return Date.parse(value);
    if (value && typeof value === "object") return Number(Reflect.apply(Reflect.get(value, "valueOf"), value, []));
    return 0;
}

function lastOwnFromStore(channelId: string): number {
    try {
        const me = UserStore.getCurrentUser()?.id;
        const list: Array<{ author?: { id?: string; }; timestamp?: unknown; }> =
            MessageStore.getMessages(channelId)?._array ?? [];
        for (let i = list.length - 1; i >= 0; i--) {
            if (list[i].author?.id === me) {
                const ts = toTimestamp(list[i].timestamp);
                if (Number.isFinite(ts) && ts > 0) return ts;
            }
        }
    } catch { /* ignore */ }
    return 0;
}

// Client's built-in cooldown estimate, used only as a hint when the store is available
function storeGuessMs(channelId: string): number {
    try {
        const fn = originalGuessFn;
        if (typeof fn !== "function") return 0;
        const value: unknown = Reflect.apply(fn, SlowmodeStore, [channelId, 0]);
        return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    } catch {
        return 0;
    }
}

function locallyReady(channelId: string): boolean {
    const at = localReady.get(channelId);
    return at !== undefined
        && at >= (lastOwnSend.get(channelId) ?? 0)
        && at >= (blockedUntil.get(channelId) ?? 0);
}

function cooldownRemaining(channel: Channel): number {
    const limit = (channel.rateLimitPerUser ?? 0) * 1000;
    if (limit <= 0) return 0;
    if (locallyReady(channel.id)) return 0;

    const now = Date.now();
    let lastOwn = lastOwnSend.get(channel.id) ?? 0;
    if (!lastOwn) {
        lastOwn = lastOwnFromStore(channel.id);
        if (lastOwn) lastOwnSend.set(channel.id, lastOwn);
    }

    const until = Math.max(
        lastOwn + limit,
        now + Math.min(storeGuessMs(channel.id), limit),
        blockedUntil.get(channel.id) ?? 0
    );
    return Math.max(0, until - now);
}

// ───────────────────────── queue ─────────────────────────

function readReply(value: unknown): ReplyOptionsLike | undefined {
    if (!value || typeof value !== "object") return undefined;
    const ref: unknown = Reflect.get(value, "messageReference");
    const mentions: unknown = Reflect.get(value, "allowedMentions");
    const out: ReplyOptionsLike = {};
    if (ref && typeof ref === "object") {
        const channelId = Reflect.get(ref, "channel_id");
        const messageId = Reflect.get(ref, "message_id");
        if (typeof channelId === "string" && typeof messageId === "string") {
            const guildId = Reflect.get(ref, "guild_id");
            out.messageReference = {
                channel_id: channelId,
                message_id: messageId,
                guild_id: typeof guildId === "string" ? guildId : undefined
            };
        }
    }
    if (mentions && typeof mentions === "object") {
        out.allowedMentions = {
            parse: Array.isArray(Reflect.get(mentions, "parse")) ? Reflect.get(mentions, "parse") : undefined,
            replied_user: typeof Reflect.get(mentions, "repliedUser") === "boolean" ? Reflect.get(mentions, "repliedUser") : undefined
        };
    }
    return out.messageReference || out.allowedMentions ? out : undefined;
}

function parseRestError(e: unknown): RestErrorInfo {
    if (!e || typeof e !== "object") return { message: String(e) };
    const status: unknown = Reflect.get(e, "status");
    const body: unknown = Reflect.get(e, "body");
    const info: RestErrorInfo = { message: "Unknown error" };
    if (typeof status === "number") info.status = status;
    if (body && typeof body === "object") {
        const code: unknown = Reflect.get(body, "code");
        const retry: unknown = Reflect.get(body, "retry_after");
        const message: unknown = Reflect.get(body, "message");
        if (typeof code === "number") info.code = code;
        if (typeof retry === "number") info.retryAfter = retry;
        if (typeof message === "string") info.message = message;
    } else if (typeof Reflect.get(e, "message") === "string") {
        info.message = Reflect.get(e, "message");
    }
    return info;
}

function buildBody(item: QueuedMessage): Record<string, unknown> {
    const body: Record<string, unknown> = { content: item.content, tts: item.tts };
    if (item.flags !== undefined) body.flags = item.flags;
    if (item.reply?.messageReference) {
        body.message_reference = { ...item.reply.messageReference, fail_if_not_exists: false };
    }
    if (item.reply?.allowedMentions) body.allowed_mentions = item.reply.allowedMentions;
    return body;
}

function schedule(channelId: string) {
    const old = timers.get(channelId);
    if (old !== undefined) window.clearTimeout(old);
    timers.delete(channelId);
    if (!running || inFlight.has(channelId)) return;

    const queue = queues.get(channelId);
    if (!queue?.length) {
        queues.delete(channelId);
        notifyUi();
        return;
    }

    const channel = ChannelStore.getChannel(channelId);
    if (!channel) {
        queues.delete(channelId);
        notifyUi();
        return;
    }

    const remaining = cooldownRemaining(channel);
    const wait = remaining > 0 ? remaining + Math.max(0, settings.store.marginMs) : 0;
    timers.set(channelId, window.setTimeout(() => void flush(channelId), wait));
}

async function flush(channelId: string, ignoreCooldown = false) {
    timers.delete(channelId);
    if (!running || inFlight.has(channelId)) return;
    const queue = queues.get(channelId);
    const item = queue?.[0];
    const channel = ChannelStore.getChannel(channelId);
    if (!queue || !item || !channel) {
        queues.delete(channelId);
        notifyUi();
        return;
    }
    if (item.userId !== UserStore.getCurrentUser()?.id) {
        clearQueue(channelId);
        return;
    }

    // Cooldown may have shifted (e.g. another message was sent or slowmode changed), so reschedule
    if (!ignoreCooldown && cooldownRemaining(channel) > 0) {
        schedule(channelId);
        return;
    }

    const owner = generation;
    inFlight.set(channelId, item);
    const removeItem = () => {
        if (queues.get(channelId) !== queue) return;
        const index = queue.indexOf(item);
        if (index !== -1) queue.splice(index, 1);
    };
    try {
        await RestAPI.post({ url: `/channels/${channelId}/messages`, body: buildBody(item) });
        if (owner !== generation || !running) return;
        removeItem();
        lastOwnSend.set(channelId, Date.now());
        if (ignoreCooldown || settings.store.toastOnSent) toast("Queued slowmode message sent.", Toasts.Type.SUCCESS);
    } catch (e) {
        if (owner !== generation || !running) return;
        const err = parseRestError(e);
        if (err.status === 429 || err.code === 20016) {
            const retryMs = (err.retryAfter ?? channel.rateLimitPerUser ?? 1) * 1000;
            blockedUntil.set(channelId, Date.now() + retryMs);
            if (ignoreCooldown) toast(`Still in slowmode. Retry in ${Math.ceil(retryMs / 1000)}s.`, Toasts.Type.FAILURE);
        } else if (err.status && err.status >= 400 && err.status < 500) {
            removeItem();
            toast(`Failed to send queued message: ${err.message}`, Toasts.Type.FAILURE);
        } else {
            blockedUntil.set(channelId, Date.now() + 5000);
            toast("Network error. Message kept in queue.", Toasts.Type.FAILURE);
        }
    } finally {
        if (inFlight.get(channelId) === item) inFlight.delete(channelId);
    }

    if (owner !== generation || !running) return;
    if (!queue.length && queues.get(channelId) === queue) queues.delete(channelId);
    notifyUi();
    schedule(channelId);
}

function removeFromQueue(channelId: string, id: number) {
    const queue = queues.get(channelId);
    if (!queue) return;
    const idx = queue.findIndex(m => m.id === id);
    if (idx !== -1) queue.splice(idx, 1);
    schedule(channelId);
}

function clearQueue(channelId: string) {
    queues.delete(channelId);
    schedule(channelId);
}

function resetCooldown(channelId: string) {
    localReady.set(channelId, Date.now());
    blockedUntil.delete(channelId);
    notifyUi();
    schedule(channelId);
    toast("Cooldown cleared locally. You can send now.", Toasts.Type.SUCCESS);
}

// ───────────────────────── send interception ─────────────────────────

function clearComposer(channelId: string) {
    try { FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId }); } catch { /* ignore */ }
    try { FluxDispatcher.dispatch({ type: "DRAFT_CLEAR", channelId, draftType: 0 }); } catch { /* ignore */ }
    try { ComponentDispatchModule.ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT"); } catch { /* ignore */ }
}

const preSend: MessageSendListener = (channelId, msg, extra) => {
    if (!running) return;
    const channel = ChannelStore.getChannel(channelId);
    if (!isSlowmodeChannel(channel)) return;

    const queue = queues.get(channelId);
    const remaining = cooldownRemaining(channel);

    if (remaining <= 0 && (!queue?.length || locallyReady(channelId))) {
        // No active cooldown, let the message send normally and start tracking slowmode immediately
        localReady.delete(channelId);
        lastOwnSend.set(channelId, Date.now());
        return;
    }

    const content = msg.content ?? "";
    if (!content.trim()) return;

    if (extra.uploads?.length || extra.stickerIds?.length || extra.stickers?.length || extra.alsoForwardToChannelId || extra.scheduledTimestamp) {
        toast("Attachments cannot be queued. Wait for slowmode to end.", Toasts.Type.FAILURE);
        return { cancel: true };
    }

    if ((queue?.length ?? 0) >= Math.max(1, settings.store.maxQueue)) {
        toast(`Queue is full (${settings.store.maxQueue}).`, Toasts.Type.FAILURE);
        return { cancel: true };
    }

    const userId = UserStore.getCurrentUser()?.id;
    if (!userId) return { cancel: true };
    const flags: unknown = Reflect.get(msg, "flags");
    const item: QueuedMessage = {
        id: ++seq,
        channelId,
        content,
        reply: readReply(extra),
        queuedAt: Date.now(),
        userId,
        tts: msg.tts,
        flags: typeof flags === "number" ? flags : undefined
    };
    const list = queue ?? [];
    list.push(item);
    queues.set(channelId, list);

    clearComposer(channelId);
    schedule(channelId);
    notifyUi();

    if (settings.store.toastOnQueue) {
        toast(`Queued (${list.length}), sending in ${(remaining / 1000).toFixed(1)}s.`, Toasts.Type.SUCCESS);
    }
    return { cancel: true };
};

// ───────────────────────── Flux subscriptions ─────────────────────────

function onMessageCreate(data: { channelId?: string; optimistic?: boolean; message?: { author?: { id?: string; }; }; }) {
    if (data.optimistic || !data.channelId) return;
    if (data.message?.author?.id !== UserStore.getCurrentUser()?.id) return;
    lastOwnSend.set(data.channelId, Date.now());
    notifyUi();
}

function onChannelUpdate() {
    for (const channelId of queues.keys()) schedule(channelId);
}

// ───────────────────────── input lock bypass ─────────────────────────

function installUnlock() {
    try {
        const fn: unknown = Reflect.get(SlowmodeStore, "getSlowmodeCooldownGuess");
        if (typeof fn !== "function") {
            logger.warn("SlowmodeStore.getSlowmodeCooldownGuess not found. Enter unlock is unavailable.");
            return;
        }
        originalGuessFn = fn;
        Reflect.set(SlowmodeStore, "getSlowmodeCooldownGuess", function (this: unknown, channelId: string, ...rest: unknown[]) {
            if (settings.store.unlockInput) {
                const channel = ChannelStore.getChannel(channelId);
                if (isSlowmodeChannel(channel)) return 0;
            }
            return Reflect.apply(fn, SlowmodeStore, [channelId, ...rest]);
        });
        unlockInstalled = true;
    } catch (e) {
        logger.warn("Failed to install Enter unlock.", e);
    }
}

function uninstallUnlock() {
    if (!unlockInstalled || typeof originalGuessFn !== "function") return;
    try { Reflect.set(SlowmodeStore, "getSlowmodeCooldownGuess", originalGuessFn); } catch { /* ignore */ }
    unlockInstalled = false;
    originalGuessFn = null;
}

// ───────────────────────── UI ─────────────────────────

function useTick(intervalMs = 250) {
    const [, setN] = useState(0);
    useEffect(() => {
        const bump = () => setN(n => n + 1);
        uiListeners.add(bump);
        const timer = window.setInterval(bump, intervalMs);
        return () => {
            uiListeners.delete(bump);
            window.clearInterval(timer);
        };
    }, []);
}

const fmtRemaining = (ms: number) => (ms <= 0 ? "ready" : `${(ms / 1000).toFixed(1)}s`);

function QueueModal({ modalProps, channelId }: { modalProps: RenderModalProps; channelId: string; }) {
    useTick();
    const channel = ChannelStore.getChannel(channelId);
    const queue = queues.get(channelId) ?? [];
    const remaining = channel ? cooldownRemaining(channel) : 0;

    return (
        <ModalRoot {...modalProps} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>
                    Slowmode Queue{channel ? ` · #${channel.name}` : ""}
                </Text>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent>
                <div style={{ padding: "12px 0", display: "flex", flexDirection: "column", gap: 10 }}>
                    <Text variant="text-md/normal">
                        Slowmode: {channel?.rateLimitPerUser ?? 0}s · Next send: <b>{fmtRemaining(remaining)}</b>
                    </Text>
                    {queue.length === 0 && (
                        <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>
                            Queue is empty. Send messages as usual and they will be queued while slowmode is active.
                        </Text>
                    )}
                    {queue.map((m, i) => (
                        <div
                            key={m.id}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                                padding: "8px 10px",
                                borderRadius: 8,
                                background: "var(--background-secondary)"
                            }}
                        >
                            <Text variant="text-sm/semibold" style={{ color: "var(--text-muted)", minWidth: 20 }}>
                                {i + 1}
                            </Text>
                            <Text
                                variant="text-md/normal"
                                style={{ flexGrow: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                            >
                                {m.reply ? "↩ " : ""}{m.content}
                            </Text>
                            <Button
                                size={Button.Sizes.SMALL}
                                color={Button.Colors.RED}
                                disabled={inFlight.get(channelId)?.id === m.id}
                                onClick={() => removeFromQueue(channelId, m.id)}
                            >
                                Remove
                            </Button>
                        </div>
                    ))}
                    <div style={{ display: "flex", gap: 8 }}>
                        {queue.length > 0 && (
                            <Button
                                size={Button.Sizes.SMALL}
                                disabled={inFlight.has(channelId)}
                                onClick={() => void flush(channelId, true)}
                            >
                                Try sending now
                            </Button>
                        )}
                        <Button
                            size={Button.Sizes.SMALL}
                            onClick={() => resetCooldown(channelId)}
                        >
                            Reset cooldown
                        </Button>
                        {queue.length > 0 && (
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => clearQueue(channelId)}>
                                Clear Queue
                            </Button>
                        )}
                    </div>
                </div>
            </ModalContent>
        </ModalRoot>
    );
}

// ───────────── indicator next to native "Slowmode is enabled" ─────────────

let badge: HTMLSpanElement | null = null;
let badgeHost: HTMLElement | null = null;
let indicatorTimer: number | undefined;
let warnedNoHost = false;
let indicatorChannelId: string | undefined;
let nextHostDiscovery = 0;
let hostDiscoveryDelay = 500;

const fmtShort = (ms: number) => (ms >= 10000 ? `${Math.ceil(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

// Find the native slowmode indicator (locale-independent):
// 1) by class name, 2) heuristic: icon + short text on the right above the chat input
function findIndicatorHost(): HTMLElement | null {
    const editor = document.querySelector<HTMLElement>('form [role="textbox"]');
    if (!editor) return null;
    const form = editor.closest("form");
    const scope = form?.parentElement ?? form;
    if (!scope) return null;

    const byClass = [...scope.querySelectorAll<HTMLElement>('[class*="slowmode" i]')]
        .filter(el => !el.contains(editor) && !!el.querySelector("svg") && (el.textContent ?? "").trim().length > 0)
        .sort((a, b) => (a.textContent ?? "").length - (b.textContent ?? "").length);
    if (byClass.length) return byClass[0];

    const root = scope.parentElement ?? scope;
    const editorRect = editor.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let bestBottom = -Infinity;

    for (const svg of root.querySelectorAll("svg")) {
        let el = svg.parentElement;
        for (let i = 0; i < 2 && el; i++, el = el.parentElement) {
            if (el.contains(editor)) break;
            const len = (el.textContent ?? "").trim().length;
            if (len < 3 || len > 160) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.bottom > editorRect.top + 6 || r.top < editorRect.top - 70) continue;
            if (r.left < editorRect.left + editorRect.width * 0.4) continue;
            if (r.bottom > bestBottom) {
                best = el;
                bestBottom = r.bottom;
            }
            break;
        }
    }
    return best;
}

function ensureBadge(): HTMLSpanElement {
    if (badge) return badge;
    const el = document.createElement("span");
    el.style.marginLeft = "8px";
    el.style.fontWeight = "600";
    el.style.cursor = "pointer";
    el.style.whiteSpace = "nowrap";
    el.title = "Slowmode queue (click to open)";
    el.addEventListener("click", e => {
        e.stopPropagation();
        const id = el.dataset.channelId;
        if (id) openModal(props => <QueueModal modalProps={props} channelId={id} />);
    });
    badge = el;
    return el;
}

function detachBadge() {
    badge?.remove();
    badgeHost = null;
}

function indicatorTick() {
    const channelId = SelectedChannelStore.getChannelId();
    if (channelId !== indicatorChannelId) {
        indicatorChannelId = channelId;
        nextHostDiscovery = 0;
        hostDiscoveryDelay = 500;
    }
    const channel = channelId ? ChannelStore.getChannel(channelId) : undefined;
    if (!channelId || !isSlowmodeChannel(channel)) {
        detachBadge();
        return;
    }

    if (!badgeHost || !badgeHost.isConnected) {
        const now = Date.now();
        if (now < nextHostDiscovery) return;
        badgeHost = findIndicatorHost();
        if (!badgeHost) {
            badge?.remove();
            if (!warnedNoHost) {
                warnedNoHost = true;
                logger.warn("Slowmode indicator element not found. Countdown hidden.");
            }
            nextHostDiscovery = now + hostDiscoveryDelay;
            hostDiscoveryDelay = Math.min(hostDiscoveryDelay * 2, 4000);
            return;
        }
        nextHostDiscovery = 0;
        hostDiscoveryDelay = 500;
    }

    const el = ensureBadge();
    if (el.parentElement !== badgeHost) badgeHost.appendChild(el);

    const remaining = cooldownRemaining(channel);
    const queued = queues.get(channelId)?.length ?? 0;
    let text = remaining > 0 ? `· ${fmtShort(remaining)}` : "· ready";
    if (queued) text += ` · queued: ${queued}`;

    if (el.textContent !== text) el.textContent = text;
    el.dataset.channelId = channelId;
    el.style.color = queued
        ? "var(--text-brand, var(--brand-500))"
        : remaining > 0 ? "var(--text-muted)" : "var(--status-positive)";
}

// ───────────────────────── plugin ─────────────────────────

export default definePlugin({
    name: "SlowmodeQueue",
    description: "Queues messages during slowmode and sends them automatically as soon as the cooldown expires.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,
    onBeforeMessageSend: preSend,

    start() {
        running = true;
        generation++;
        installUnlock();
        indicatorTimer = window.setInterval(indicatorTick, 250);
        FluxDispatcher.subscribe("MESSAGE_CREATE", onMessageCreate);
        FluxDispatcher.subscribe("CHANNEL_UPDATE", onChannelUpdate);
    },

    stop() {
        running = false;
        generation++;
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", onMessageCreate);
        FluxDispatcher.unsubscribe("CHANNEL_UPDATE", onChannelUpdate);
        window.clearInterval(indicatorTimer);
        detachBadge();
        badge = null;
        warnedNoHost = false;
        indicatorChannelId = undefined;
        nextHostDiscovery = 0;
        hostDiscoveryDelay = 500;
        uninstallUnlock();
        for (const timer of timers.values()) window.clearTimeout(timer);
        timers.clear();
        queues.clear();
        lastOwnSend.clear();
        blockedUntil.clear();
        localReady.clear();
        notifyUi();
    }
});

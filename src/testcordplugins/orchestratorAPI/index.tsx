/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { type GlobalContextMenuPatchCallback, globalPatches, type NavContextMenuPatchCallback, navPatches } from "@api/ContextMenu";
import { isPluginEnabled, plugins as Plugins } from "@api/PluginManager";
import { RuntimeInterposition, RuntimeInterpositionPriority } from "@api/RuntimeInterposition";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { FluxDispatcher } from "@webpack/common";

const logger = new Logger("OrchestratorAPI");

type FluxHandler = (event: any) => void;

const settings = definePluginSettings({
    fluxBus: {
        type: OptionType.BOOLEAN,
        description: "Coalesce duplicate Flux event subscriptions into a single dispatch. Reduces event-loop overhead when many plugins listen to the same events.",
        default: true,
    },
    presenceCoalesce: {
        type: OptionType.BOOLEAN,
        description: "Merge rapid PRESENCE_UPDATES bursts into a single Flux dispatch every 250ms (1000ms when hidden), keeping the latest state for every user without dropping updates.",
        default: true,
        onChange(value: boolean) {
            if (!pluginRunning) return;
            if (value) startPresenceCoalesce();
            else stopPresenceCoalesce();
        },
    },
    messageCoalesce: {
        type: OptionType.BOOLEAN,
        description: "Batch rapid MESSAGE_CREATE events per-channel: only dispatch the latest message from each channel within a 100ms window. Drastically cuts React re-render storms in busy channels. Safe because intermediate messages settle into the store anyway via bulk fetch.",
        default: false,
    },
    contextMenuHardening: {
        type: OptionType.BOOLEAN,
        description: "Wrap context menu patches so a patch that repeatedly throws is auto-disabled instead of taxing every menu open.",
        default: true,
    },
});

let originalSubscribe: typeof FluxDispatcher.subscribe | null = null;
let originalUnsubscribe: typeof FluxDispatcher.unsubscribe | null = null;
const fluxSubscribers = new Map<string, Set<FluxHandler>>();
const fluxFans = new Map<string, FluxHandler>();
let fluxBusActive = false;

const COALESCE_HIDDEN_MS = 50;
// Every swallowed event is queued, never dropped. Dropping intermediates silently
// broke every plugin watching MESSAGE_CREATE (snipers, loggers, autoresponders)
// whenever two messages landed in the same channel within the window.
const pendingCoalesce = new Map<string, any[]>();
let coalesceRafId: number | null = null;
let coalesceTimer: ReturnType<typeof setTimeout> | null = null;

function dispatchCoalesced(actionType: string, event: any) {
    const set = fluxSubscribers.get(actionType);
    if (!set) return;
    for (const handler of set) {
        try { handler(event); } catch (e) { logger.error(`Flux handler for ${actionType} errored,`, e); }
    }
}

function flushCoalescedMessages() {
    coalesceRafId = null;
    coalesceTimer = null;
    if (pendingCoalesce.size === 0) return;

    const batches = Array.from(pendingCoalesce.values());
    pendingCoalesce.clear();

    for (const queued of batches) {
        for (const ev of queued) {
            dispatchCoalesced("MESSAGE_CREATE", ev);
        }
    }
}

function scheduleCoalesceFlush() {
    if (coalesceRafId !== null || coalesceTimer !== null) return;
    if (typeof requestAnimationFrame === "function" && (typeof document === "undefined" || !document.hidden)) {
        coalesceRafId = requestAnimationFrame(flushCoalescedMessages);
    } else {
        coalesceTimer = setTimeout(flushCoalescedMessages, COALESCE_HIDDEN_MS);
    }
}

// Leading-edge throttle per channel. The first message of a burst goes through
// immediately (no added latency). Later messages inside the same frame are held
// and replayed together on the next animation frame (or 50ms timer when hidden),
// syncing React batching to the display refresh rate without dropping events.
function maybeCoalesceMessageCreate(event: any): boolean {
    if (!settings.store.messageCoalesce) return false;
    const channelId = event.message?.channel_id;
    if (!channelId) return false;

    const queued = pendingCoalesce.get(channelId);
    if (queued) {
        queued.push(event);
        return true;
    }

    pendingCoalesce.set(channelId, []);
    scheduleCoalesceFlush();
    return false;
}

function clearAllCoalesce() {
    if (coalesceRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(coalesceRafId);
        coalesceRafId = null;
    }
    if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer);
        coalesceTimer = null;
    }
    pendingCoalesce.clear();
}

function fluxFan(actionType: string): FluxHandler {
    if (actionType === "MESSAGE_CREATE") {
        return event => {
            if (maybeCoalesceMessageCreate(event)) return;
            const set = fluxSubscribers.get(actionType);
            if (!set) return;
            for (const handler of set) {
                try {
                    handler(event);
                } catch (e) {
                    logger.error(`Flux handler for ${actionType} errored,`, e);
                }
            }
        };
    }

    return event => {
        const set = fluxSubscribers.get(actionType);
        if (!set) return;
        for (const handler of set) {
            try {
                handler(event);
            } catch (e) {
                logger.error(`Flux handler for ${actionType} errored,`, e);
            }
        }
    };
}

function wrappedSubscribe(this: typeof FluxDispatcher, actionType: any, handler: FluxHandler) {
    if (!fluxBusActive || !originalSubscribe) {
        return originalSubscribe!.call(FluxDispatcher, actionType, handler);
    }
    let set = fluxSubscribers.get(actionType);
    if (!set) {
        set = new Set();
        fluxSubscribers.set(actionType, set);
    }
    set.add(handler);
    if (set.size === 1) {
        const fan = fluxFan(actionType);
        fluxFans.set(actionType, fan);
        originalSubscribe.call(FluxDispatcher, actionType, fan);
    }
    return handler;
}

function wrappedUnsubscribe(this: typeof FluxDispatcher, actionType: any, handler: FluxHandler) {
    if (!fluxBusActive || !originalUnsubscribe) {
        return originalUnsubscribe!.call(FluxDispatcher, actionType, handler);
    }
    const set = fluxSubscribers.get(actionType);
    if (!set || !set.has(handler)) {
        originalUnsubscribe.call(FluxDispatcher, actionType, handler);
        return;
    }
    set.delete(handler);
    if (set.size === 0) {
        const fan = fluxFans.get(actionType);
        if (fan) {
            originalUnsubscribe.call(FluxDispatcher, actionType, fan);
            fluxFans.delete(actionType);
        }
        fluxSubscribers.delete(actionType);
    }
}

function startFluxBus() {
    if (fluxBusActive) return;
    originalSubscribe = FluxDispatcher.subscribe.bind(FluxDispatcher) as typeof FluxDispatcher.subscribe;
    originalUnsubscribe = FluxDispatcher.unsubscribe.bind(FluxDispatcher) as typeof FluxDispatcher.unsubscribe;
    fluxBusActive = true;
    (FluxDispatcher as any).subscribe = wrappedSubscribe;
    (FluxDispatcher as any).unsubscribe = wrappedUnsubscribe;

    for (const name in Plugins) {
        const p = Plugins[name];
        if (!p?.flux || !isPluginEnabled(name)) continue;
        for (const event of Object.keys(p.flux)) {
            const handler = p.flux[event] as FluxHandler | undefined;
            if (!handler) continue;
            try {
                originalUnsubscribe.call(FluxDispatcher, event, handler);
            } catch { /* not subscribed yet */ }
            wrappedSubscribe.call(FluxDispatcher, event, handler);
        }
    }
}

export function wrapFluxHandlers(wrapper: (handler: FluxHandler) => FluxHandler) {
    for (const [actionType, set] of fluxSubscribers) {
        const newSet = new Set<FluxHandler>();
        for (const handler of set) {
            newSet.add(wrapper(handler));
        }
        fluxSubscribers.set(actionType, newSet);
    }
}

function stopFluxBus() {
    if (!fluxBusActive || !originalSubscribe || !originalUnsubscribe) return;
    fluxBusActive = false;
    (FluxDispatcher as any).subscribe = originalSubscribe;
    (FluxDispatcher as any).unsubscribe = originalUnsubscribe;

    for (const [actionType, set] of fluxSubscribers) {
        const fan = fluxFans.get(actionType);
        if (fan) {
            try {
                originalUnsubscribe.call(FluxDispatcher, actionType, fan);
            } catch { /* already gone */ }
        }
        for (const handler of set) {
            try {
                originalSubscribe.call(FluxDispatcher, actionType, handler);
            } catch (e) {
                logger.error(`Failed to re-subscribe handler for ${actionType},`, e);
            }
        }
    }
    fluxSubscribers.clear();
    fluxFans.clear();
    clearAllCoalesce();
    originalSubscribe = null;
    originalUnsubscribe = null;
}

let hardeningActive = false;
const HOOK_CALL_RE = /\buse[A-Z]\w*\s*\(|\.use\s*\(/;
const REACT_HOOK_ERROR_RE = /invalid hook call|should have a queue|rendered (?:more|fewer) hooks|minified react error #(?:300|310|311|321)/i;

type AnyContextMenuPatch = NavContextMenuPatchCallback | GlobalContextMenuPatchCallback;

const wrappedToOriginal = new Map<AnyContextMenuPatch, AnyContextMenuPatch>();
const failCounts = new Map<AnyContextMenuPatch, number>();
const pendingDisable = new Set<AnyContextMenuPatch>();
const disabledPatches = new Set<AnyContextMenuPatch>();

function patchUsesHooks(fn: AnyContextMenuPatch): boolean {
    try {
        return HOOK_CALL_RE.test(Function.prototype.toString.call(fn));
    } catch {
        return true;
    }
}

function isReactHookError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return REACT_HOOK_ERROR_RE.test(msg);
}

function getPatchLabel(fn: AnyContextMenuPatch): string {
    const named = fn as AnyContextMenuPatch & { __name?: string };
    return fn.name || named.__name || "anonymous";
}

function flushPendingDisabledPatches() {
    if (pendingDisable.size === 0) return;
    for (const fn of pendingDisable) {
        disabledPatches.add(fn);
    }
    pendingDisable.clear();
}

function handlePatchFailure(fn: AnyContextMenuPatch, err: unknown, navId?: string) {
    if (isReactHookError(err)) {
        throw err;
    }
    const patchName = getPatchLabel(fn);
    const context = navId ? `global context menu patch [${patchName}] on "${navId}"` : `context menu patch [${patchName}]`;
    if (patchUsesHooks(fn)) {
        logger.error(`Hook-based ${context} errored,`, err);
        return;
    }
    const count = (failCounts.get(fn) ?? 0) + 1;
    failCounts.set(fn, count);
    if (count >= 5) {
        pendingDisable.add(fn);
        logger.warn(`Scheduled disable for ${context} after ${count} failures.`, err);
    } else {
        logger.error(`Context menu patch [${patchName}]${navId ? ` on "${navId}"` : ""} errored,`, err);
    }
}

function invokeHardened(fn: (...args: any[]) => any, args: IArguments) {
    switch (args.length) {
        case 1: return fn(args[0]);
        case 2: return fn(args[0], args[1]);
        case 3: return fn(args[0], args[1], args[2]);
        case 4: return fn(args[0], args[1], args[2], args[3]);
        default: return Reflect.apply(fn, undefined, args);
    }
}

function makeHardenedNav(fn: NavContextMenuPatchCallback): NavContextMenuPatchCallback {
    const wrapped: NavContextMenuPatchCallback = function () {
        if (!hardeningActive) {
            return invokeHardened(fn, arguments);
        }
        if (disabledPatches.size > 0 && disabledPatches.has(fn)) {
            return;
        }
        try {
            invokeHardened(fn, arguments);
            if (failCounts.size > 0) failCounts.delete(fn);
        } catch (e) {
            handlePatchFailure(fn, e);
        }
    };
    wrappedToOriginal.set(wrapped, fn);
    return wrapped;
}

function makeHardenedGlobal(fn: GlobalContextMenuPatchCallback): GlobalContextMenuPatchCallback {
    const wrapped: GlobalContextMenuPatchCallback = function (navId) {
        if (!hardeningActive) {
            return invokeHardened(fn, arguments);
        }
        if (disabledPatches.size > 0 && disabledPatches.has(fn)) {
            return;
        }
        try {
            invokeHardened(fn, arguments);
            if (failCounts.size > 0) failCounts.delete(fn);
        } catch (e) {
            handlePatchFailure(fn, e, navId);
        }
    };
    wrappedToOriginal.set(wrapped, fn);
    return wrapped;
}

function startContextMenuHardening() {
    if (hardeningActive) return;
    hardeningActive = true;
    FluxDispatcher.subscribe("CONTEXT_MENU_CLOSE", flushPendingDisabledPatches);
    for (const set of navPatches.values()) {
        const originals = [...set];
        for (const fn of originals) {
            if (typeof fn !== "function" || wrappedToOriginal.has(fn) || patchUsesHooks(fn)) continue;
            set.delete(fn);
            set.add(makeHardenedNav(fn));
        }
    }
    const globals = [...globalPatches];
    for (const fn of globals) {
        if (typeof fn !== "function" || wrappedToOriginal.has(fn) || patchUsesHooks(fn)) continue;
        globalPatches.delete(fn);
        globalPatches.add(makeHardenedGlobal(fn));
    }
}

function stopContextMenuHardening() {
    if (!hardeningActive) return;
    hardeningActive = false;
    FluxDispatcher.unsubscribe("CONTEXT_MENU_CLOSE", flushPendingDisabledPatches);
    for (const set of navPatches.values()) {
        const wrappers = [...set];
        for (const fn of wrappers) {
            const original = wrappedToOriginal.get(fn);
            if (!original) continue;
            set.delete(fn);
            set.add(original as NavContextMenuPatchCallback);
        }
    }
    const globals = [...globalPatches];
    for (const fn of globals) {
        const original = wrappedToOriginal.get(fn);
        if (!original) continue;
        globalPatches.delete(fn);
        globalPatches.add(original as GlobalContextMenuPatchCallback);
    }
    wrappedToOriginal.clear();
    failCounts.clear();
    pendingDisable.clear();
    disabledPatches.clear();
}

let pluginRunning = false;

const PRESENCE_COALESCE_VISIBLE_MS = 250;
const PRESENCE_COALESCE_HIDDEN_MS = 1000;
const PRESENCE_COALESCE_MAX_PENDING = 250;
const PRESENCE_INPUT_QUIET_MS = 220;
const PRESENCE_INPUT_DEFER_MS = 150;
const PRESENCE_MAX_WAIT_MS = 1500;

const pendingPresenceByKey = new Map<string, any>();
const pendingPresenceUnkeyed: any[] = [];
let pendingPresenceTemplate: Record<string, any> | null = null;
let presenceFirstQueuedAt = 0;
let lastUserInputAt = 0;
let presenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
let disposePresenceDispatchHook: (() => void) | null = null;
let presenceNextDispatch: typeof FluxDispatcher.dispatch | null = null;
let presenceVisibilityListener: (() => void) | null = null;
let presenceInputListener: (() => void) | null = null;

function flushPendingPresenceUpdates() {
    if (presenceFlushTimer !== null) {
        clearTimeout(presenceFlushTimer);
        presenceFlushTimer = null;
    }
    if (pendingPresenceByKey.size === 0 && pendingPresenceUnkeyed.length === 0) {
        pendingPresenceTemplate = null;
        presenceFirstQueuedAt = 0;
        return;
    }

    const updates: any[] = [];
    for (const update of pendingPresenceByKey.values()) updates.push(update);
    for (let i = 0; i < pendingPresenceUnkeyed.length; i++) updates.push(pendingPresenceUnkeyed[i]);
    const template = pendingPresenceTemplate;

    pendingPresenceByKey.clear();
    pendingPresenceUnkeyed.length = 0;
    pendingPresenceTemplate = null;
    presenceFirstQueuedAt = 0;

    const merged = template
        ? { ...template, type: "PRESENCE_UPDATES", updates }
        : { type: "PRESENCE_UPDATES", updates };

    try {
        const dispatch = presenceNextDispatch ?? FluxDispatcher.dispatch.bind(FluxDispatcher);
        dispatch(merged as any);
    } catch (e) {
        logger.error("Failed to dispatch coalesced PRESENCE_UPDATES,", e);
    }
}

function onPresenceFlushTimer() {
    presenceFlushTimer = null;
    if (pendingPresenceByKey.size === 0 && pendingPresenceUnkeyed.length === 0) {
        pendingPresenceTemplate = null;
        presenceFirstQueuedAt = 0;
        return;
    }
    if (typeof document !== "undefined" && !document.hidden) {
        const now = performance.now();
        const waited = presenceFirstQueuedAt > 0 ? now - presenceFirstQueuedAt : 0;
        const inputActive = (now - lastUserInputAt) < PRESENCE_INPUT_QUIET_MS
            || Boolean((navigator as any)?.scheduling?.isInputPending?.());
        if (inputActive && waited < PRESENCE_MAX_WAIT_MS) {
            presenceFlushTimer = setTimeout(onPresenceFlushTimer, PRESENCE_INPUT_DEFER_MS);
            return;
        }
    }
    flushPendingPresenceUpdates();
}

function schedulePresenceFlush() {
    if (presenceFlushTimer !== null) return;
    const delay = (typeof document !== "undefined" && document.hidden)
        ? PRESENCE_COALESCE_HIDDEN_MS
        : PRESENCE_COALESCE_VISIBLE_MS;
    presenceFlushTimer = setTimeout(onPresenceFlushTimer, delay);
}

function queuePresenceUpdates(event: any): boolean {
    if (!event) return false;
    const { type } = event;
    if (type !== "PRESENCE_UPDATES") {
        if (type === "CHANNEL_SELECT" || type === "GUILD_SELECT") {
            lastUserInputAt = performance.now();
        }
        return false;
    }
    const { updates } = event;
    if (!Array.isArray(updates) || updates.length === 0) return false;

    if (presenceFirstQueuedAt === 0) presenceFirstQueuedAt = performance.now();
    pendingPresenceTemplate = event;
    for (let i = 0; i < updates.length; i++) {
        const update = updates[i];
        const userId = update?.user?.id;
        if (typeof userId === "string" && userId.length > 0) {
            const guildId = typeof update.guildId === "string"
                ? update.guildId
                : typeof update.guild_id === "string"
                    ? update.guild_id
                    : "";
            const key = guildId ? `${guildId}:${userId}` : userId;
            pendingPresenceByKey.set(key, update);
        } else {
            pendingPresenceUnkeyed.push(update);
        }
    }

    if (pendingPresenceByKey.size + pendingPresenceUnkeyed.length >= PRESENCE_COALESCE_MAX_PENDING) {
        flushPendingPresenceUpdates();
    } else {
        schedulePresenceFlush();
    }
    return true;
}

function startPresenceCoalesce() {
    if (disposePresenceDispatchHook) return;
    if (!FluxDispatcher?.dispatch) return;

    disposePresenceDispatchHook = RuntimeInterposition.register({
        owner: "OrchestratorAPI",
        hook: "fluxDispatch",
        priority: RuntimeInterpositionPriority.BEHAVIOR,
        wrap: next => {
            presenceNextDispatch = next.bind(FluxDispatcher);
            return function (this: typeof FluxDispatcher, event: any) {
                if (queuePresenceUpdates(event)) {
                    return Promise.resolve();
                }
                return next.call(this, event);
            } as typeof FluxDispatcher.dispatch;
        },
    });

    if (typeof document !== "undefined") {
        if (!presenceVisibilityListener) {
            presenceVisibilityListener = () => {
                if (!document.hidden && (pendingPresenceByKey.size > 0 || pendingPresenceUnkeyed.length > 0)) {
                    flushPendingPresenceUpdates();
                }
            };
            document.addEventListener("visibilitychange", presenceVisibilityListener);
        }
        if (!presenceInputListener) {
            presenceInputListener = () => {
                lastUserInputAt = performance.now();
            };
            const opts: AddEventListenerOptions = { capture: true, passive: true };
            document.addEventListener("pointerdown", presenceInputListener, opts);
            document.addEventListener("pointermove", presenceInputListener, opts);
            document.addEventListener("keydown", presenceInputListener, opts);
            document.addEventListener("wheel", presenceInputListener, opts);
        }
    }
}

function stopPresenceCoalesce() {
    if (typeof document !== "undefined") {
        if (presenceVisibilityListener) {
            document.removeEventListener("visibilitychange", presenceVisibilityListener);
            presenceVisibilityListener = null;
        }
        if (presenceInputListener) {
            document.removeEventListener("pointerdown", presenceInputListener, true);
            document.removeEventListener("pointermove", presenceInputListener, true);
            document.removeEventListener("keydown", presenceInputListener, true);
            document.removeEventListener("wheel", presenceInputListener, true);
            presenceInputListener = null;
        }
    }
    flushPendingPresenceUpdates();
    disposePresenceDispatchHook?.();
    disposePresenceDispatchHook = null;
    presenceNextDispatch = null;
}

export default definePlugin({
    id: "OrchestratorAPI",
    name: "OrchestratorAPI",
    description: "Transparent performance orchestrator. Coalesces duplicate Flux subscriptions and hardens context menu patches so the client stays smooth under heavy plugin load. Opt-in via TestcordHelper.",
    authors: [TestcordDevs.x2b],
    tags: ["Utility"],
    hidden: true,
    settings,

    start() {
        pluginRunning = true;
        try {
            if (settings.store.fluxBus) startFluxBus();
        } catch (e) {
            logger.error("Failed to start FluxDispatcherBus,", e);
        }
        try {
            if (settings.store.presenceCoalesce) startPresenceCoalesce();
        } catch (e) {
            logger.error("Failed to start PresenceCoalesce,", e);
        }
        try {
            if (settings.store.contextMenuHardening) startContextMenuHardening();
        } catch (e) {
            logger.error("Failed to start ContextMenuHardening,", e);
        }
        if (settings.store.messageCoalesce) {
            logger.info("MESSAGE_CREATE coalescing active (rAF when visible, hidden fallback:", COALESCE_HIDDEN_MS, "ms)");
        }
    },

    stop() {
        pluginRunning = false;
        try {
            stopPresenceCoalesce();
        } catch (e) {
            logger.error("Failed to stop PresenceCoalesce,", e);
        }
        try {
            stopContextMenuHardening();
        } catch (e) {
            logger.error("Failed to stop ContextMenuHardening,", e);
        }
        try {
            stopFluxBus();
        } catch (e) {
            logger.error("Failed to stop FluxDispatcherBus,", e);
        }
    },
});

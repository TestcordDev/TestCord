/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GlobalContextMenuPatchCallback, globalPatches, NavContextMenuPatchCallback, navPatches } from "@api/ContextMenu";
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
    messageCoalesce: {
        type: OptionType.BOOLEAN,
        description: "Batch rapid MESSAGE_CREATE events per-channel: only dispatch the latest message from each channel within a 100ms window. Drastically cuts React re-render storms in busy channels. Safe because intermediate messages settle into the store anyway via bulk fetch.",
        default: false,
        onChange(value) {
            if (!value) flushAllCoalesce();
        },
    },
    contextMenuHardening: {
        type: OptionType.BOOLEAN,
        description: "Wrap context menu patches so a patch that repeatedly throws is auto-disabled instead of taxing every menu open.",
        default: true,
    },
});

let nextSubscribe: typeof FluxDispatcher.subscribe | null = null;
let nextUnsubscribe: typeof FluxDispatcher.unsubscribe | null = null;
let disposeFluxDispatch: (() => void) | null = null;
let disposeFluxSubscribe: (() => void) | null = null;
let disposeFluxUnsubscribe: (() => void) | null = null;
const fluxSubscribers = new Map<string, Set<FluxHandler>>();
const fluxFans = new Map<string, FluxHandler>();
let originalToWrappedFlux = new WeakMap<FluxHandler, FluxHandler>();
let wrappedToOriginalFlux = new WeakMap<FluxHandler, FluxHandler>();
let fluxBusActive = false;
let coalescingAllowed = false;

const COALESCE_MS = 50;

interface CoalesceBatch {
    queued: any[];
    timer: ReturnType<typeof setTimeout> | null;
    flushing: boolean;
}

// Every swallowed event is queued, never dropped. Dropping intermediates silently
// broke every plugin watching MESSAGE_CREATE (snipers, loggers, autoresponders)
// whenever two messages landed in the same channel within the window.
const pendingCoalesce = new Map<string, CoalesceBatch>();

function dispatchCoalesced(actionType: string, event: any) {
    const set = fluxSubscribers.get(actionType);
    if (!set || set.size === 0) return;
    for (const handler of [...set]) {
        try {
            handler(event);
        } catch (e) {
            logger.error(`Flux handler for ${actionType} errored,`, e);
        }
    }
}

function flushChannelCoalesce(channelId: string) {
    const batch = pendingCoalesce.get(channelId);
    if (!batch) return;
    if (batch.timer !== null) {
        clearTimeout(batch.timer);
        batch.timer = null;
    }
    if (batch.flushing) {
        while (batch.queued.length > 0) {
            dispatchCoalesced("MESSAGE_CREATE", batch.queued.shift());
        }
        return;
    }
    batch.flushing = true;
    try {
        while (batch.queued.length > 0) {
            const ev = batch.queued.shift();
            dispatchCoalesced("MESSAGE_CREATE", ev);
        }
    } finally {
        batch.flushing = false;
        if (batch.queued.length === 0) {
            pendingCoalesce.delete(channelId);
        }
    }
}

function flushAllCoalesce() {
    if (pendingCoalesce.size === 0) return;
    for (const channelId of [...pendingCoalesce.keys()]) {
        flushChannelCoalesce(channelId);
    }
}

function flushCausalDependencies(actionType: string, event: any) {
    if (pendingCoalesce.size === 0) return;
    switch (actionType) {
        case "MESSAGE_UPDATE":
        case "MESSAGE_DELETE":
        case "MESSAGE_DELETE_BULK": {
            const channelId = event?.channelId ?? event?.message?.channel_id ?? event?.channel_id;
            if (channelId) flushChannelCoalesce(channelId);
            break;
        }
        case "CHANNEL_DELETE": {
            const channelId = event?.channel?.id ?? event?.channelId ?? event?.id;
            if (channelId) flushChannelCoalesce(channelId);
            break;
        }
        case "LOGOUT":
            flushAllCoalesce();
            break;
    }
}

// Leading-edge throttle per channel. The first message of a burst goes through
// immediately (no added latency). Later messages inside the window are held and
// replayed together in one synchronous task when the timer fires, so React batches
// the re-renders instead of paying one render pass per message.
function maybeCoalesce(actionType: string, event: any): boolean {
    if (actionType !== "MESSAGE_CREATE" || !settings.store.messageCoalesce) return false;
    const channelId = event?.channelId ?? event?.message?.channel_id ?? event?.channel_id;
    if (!channelId) return false;

    const pending = pendingCoalesce.get(channelId);
    if (pending) {
        pending.queued.push(event);
        return true;
    }

    if (!coalescingAllowed) return false;

    const entry: CoalesceBatch = {
        queued: [],
        flushing: false,
        timer: setTimeout(() => {
            flushChannelCoalesce(channelId);
        }, COALESCE_MS)
    };
    pendingCoalesce.set(channelId, entry);
    return false;
}

function fluxFan(actionType: string): FluxHandler {
    return event => {
        flushCausalDependencies(actionType, event);
        if (maybeCoalesce(actionType, event)) return;
        dispatchCoalesced(actionType, event);
    };
}

function busSubscribe(actionType: string, handler: FluxHandler, subscribeNext: typeof FluxDispatcher.subscribe) {
    let set = fluxSubscribers.get(actionType);
    if (!set) {
        set = new Set();
        fluxSubscribers.set(actionType, set);
    }
    const orig = wrappedToOriginalFlux.get(handler) ?? handler;
    const stored = originalToWrappedFlux.get(orig) ?? handler;
    if (stored !== orig) set.delete(orig);
    set.add(stored);

    if (!fluxFans.has(actionType)) {
        const fan = fluxFan(actionType);
        fluxFans.set(actionType, fan);
        subscribeNext.call(FluxDispatcher, actionType as any, fan);
    }
    return handler;
}

function busUnsubscribe(actionType: string, handler: FluxHandler, unsubscribeNext: typeof FluxDispatcher.unsubscribe) {
    const set = fluxSubscribers.get(actionType);
    if (!set) {
        unsubscribeNext.call(FluxDispatcher, actionType as any, handler);
        return;
    }
    const orig = wrappedToOriginalFlux.get(handler) ?? handler;
    const wrapped = originalToWrappedFlux.get(orig);
    const removedOrig = set.delete(orig);
    const removedWrapped = wrapped ? set.delete(wrapped) : false;
    if (!removedOrig && !removedWrapped) {
        unsubscribeNext.call(FluxDispatcher, actionType as any, handler);
        return;
    }
    if (set.size === 0) {
        const fan = fluxFans.get(actionType);
        if (fan) {
            unsubscribeNext.call(FluxDispatcher, actionType as any, fan);
            fluxFans.delete(actionType);
        }
        fluxSubscribers.delete(actionType);
    }
}

function isAlreadySubscribedOnDispatcher(event: string, handler: FluxHandler): boolean | undefined {
    const rawSubs = (FluxDispatcher as any)?._subscriptions;
    if (!rawSubs || typeof rawSubs !== "object") return undefined;
    const eventSubs = rawSubs[event];
    if (eventSubs instanceof Set) return eventSubs.has(handler);
    if (Array.isArray(eventSubs)) return eventSubs.includes(handler);
    return false;
}

function startFluxBus() {
    if (fluxBusActive) return;
    fluxBusActive = true;
    coalescingAllowed = true;

    try {
        disposeFluxDispatch = RuntimeInterposition.register({
            owner: "OrchestratorAPI",
            hook: "fluxDispatch",
            priority: RuntimeInterpositionPriority.BEHAVIOR,
            wrap: next => function (this: typeof FluxDispatcher, payload: any) {
                if (fluxBusActive && payload && typeof payload.type === "string") {
                    flushCausalDependencies(payload.type, payload);
                }
                return next.call(this ?? FluxDispatcher, payload);
            }
        });

        disposeFluxSubscribe = RuntimeInterposition.register({
            owner: "OrchestratorAPI",
            hook: "fluxSubscribe",
            priority: RuntimeInterpositionPriority.BEHAVIOR,
            wrap: next => {
                nextSubscribe = next;
                return function (this: typeof FluxDispatcher, actionType: any, handler: FluxHandler) {
                    if (!fluxBusActive || typeof handler !== "function") {
                        return next.call(this ?? FluxDispatcher, actionType, handler);
                    }
                    return busSubscribe(String(actionType), handler, next);
                };
            }
        });

        disposeFluxUnsubscribe = RuntimeInterposition.register({
            owner: "OrchestratorAPI",
            hook: "fluxUnsubscribe",
            priority: RuntimeInterpositionPriority.BEHAVIOR,
            wrap: next => {
                nextUnsubscribe = next;
                return function (this: typeof FluxDispatcher, actionType: any, handler: FluxHandler) {
                    if (!fluxBusActive || typeof handler !== "function") {
                        return next.call(this ?? FluxDispatcher, actionType, handler);
                    }
                    busUnsubscribe(String(actionType), handler, next);
                };
            }
        });

        if (!nextSubscribe || !nextUnsubscribe) throw new Error("Flux interposition did not initialize");

        for (const name in Plugins) {
            const p = Plugins[name];
            if (!p?.flux || !isPluginEnabled(name)) continue;
            for (const event of Object.keys(p.flux)) {
                const handler = p.flux[event] as FluxHandler | undefined;
                if (typeof handler !== "function") continue;
                const subscribed = isAlreadySubscribedOnDispatcher(event, handler);
                if (subscribed === false || (subscribed === undefined && !p.started)) continue;
                try {
                    nextUnsubscribe.call(FluxDispatcher, event as any, handler);
                } catch { /* not subscribed yet */ }
                busSubscribe(event, handler, nextSubscribe);
            }
        }
    } catch (e) {
        stopFluxBus();
        throw e;
    }
}

export function trackFluxHandlerWrapper(original: FluxHandler, wrapped: FluxHandler) {
    originalToWrappedFlux.set(original, wrapped);
    wrappedToOriginalFlux.set(wrapped, original);
}

export function wrapFluxHandlers(wrapper: (handler: FluxHandler) => FluxHandler) {
    for (const [actionType, set] of fluxSubscribers) {
        const newSet = new Set<FluxHandler>();
        for (const handler of [...set]) {
            const orig = wrappedToOriginalFlux.get(handler) ?? handler;
            const wrapped = wrapper(orig);
            if (wrapped !== orig) {
                trackFluxHandlerWrapper(orig, wrapped);
                newSet.add(wrapped);
            } else {
                newSet.add(handler);
            }
        }
        fluxSubscribers.set(actionType, newSet);
    }
}

function stopFluxBus() {
    if (!fluxBusActive) return;
    coalescingAllowed = false;
    fluxBusActive = false;
    flushAllCoalesce();

    const underlyingUnsubscribe = nextUnsubscribe;
    disposeFluxDispatch?.();
    disposeFluxSubscribe?.();
    disposeFluxUnsubscribe?.();
    disposeFluxDispatch = null;
    disposeFluxSubscribe = null;
    disposeFluxUnsubscribe = null;
    nextSubscribe = null;
    nextUnsubscribe = null;

    const unsub = underlyingUnsubscribe ?? FluxDispatcher.unsubscribe.bind(FluxDispatcher);
    for (const [actionType, set] of fluxSubscribers) {
        const fan = fluxFans.get(actionType);
        if (fan) {
            try {
                unsub.call(FluxDispatcher, actionType as any, fan);
            } catch { /* already gone */ }
        }
        for (const handler of [...set]) {
            const orig = wrappedToOriginalFlux.get(handler) ?? handler;
            try {
                FluxDispatcher.subscribe(actionType as any, orig);
            } catch (e) {
                logger.error(`Failed to re-subscribe handler for ${actionType},`, e);
            }
        }
    }
    fluxSubscribers.clear();
    fluxFans.clear();
    originalToWrappedFlux = new WeakMap();
    wrappedToOriginalFlux = new WeakMap();
}

const nativeSetAdd = Set.prototype.add;
const nativeSetDelete = Set.prototype.delete;
const nativeSetHas = Set.prototype.has;
const nativeSetClear = Set.prototype.clear;
const nativeMapSet = Map.prototype.set;

let hardeningActive = false;
const navOrigToHardened = new Map<NavContextMenuPatchCallback, NavContextMenuPatchCallback>();
const navHardenedToOrig = new Map<NavContextMenuPatchCallback, NavContextMenuPatchCallback>();
const globalOrigToHardened = new Map<GlobalContextMenuPatchCallback, GlobalContextMenuPatchCallback>();
const globalHardenedToOrig = new Map<GlobalContextMenuPatchCallback, GlobalContextMenuPatchCallback>();
const instrumentedSets = new Map<Set<any>, {
    add?: PropertyDescriptor;
    delete?: PropertyDescriptor;
    has?: PropertyDescriptor;
}>();
let prevNavPatchesSetDesc: PropertyDescriptor | undefined;

const failCounts = new Map<Function, number>();
const disabledPatches = new Set<Function>();

type NavPatch = NavContextMenuPatchCallback;
type GlobalPatch = GlobalContextMenuPatchCallback;

function getOrCreateHardenedNav(fn: NavPatch): NavPatch {
    if (navHardenedToOrig.has(fn)) return fn;
    const existing = navOrigToHardened.get(fn);
    if (existing) return existing;

    const wrapped: NavPatch = function (children, ...args) {
        if (!hardeningActive) {
            return fn(children, ...args);
        }
        if (disabledPatches.has(fn)) {
            return;
        }
        try {
            fn(children, ...args);
            failCounts.delete(fn);
        } catch (e) {
            const count = (failCounts.get(fn) ?? 0) + 1;
            failCounts.set(fn, count);
            const patchName = fn.name || (fn as any).__name || "anonymous";
            if (count >= 5) {
                disabledPatches.add(fn);
                logger.warn(`Disabled context menu patch [${patchName}] after ${count} failures.`, e);
            } else {
                logger.error(`Context menu patch [${patchName}] errored,`, e);
            }
        }
    };
    navOrigToHardened.set(fn, wrapped);
    navHardenedToOrig.set(wrapped, fn);
    return wrapped;
}

function getOrCreateHardenedGlobal(fn: GlobalPatch): GlobalPatch {
    if (globalHardenedToOrig.has(fn)) return fn;
    const existing = globalOrigToHardened.get(fn);
    if (existing) return existing;

    const wrapped: GlobalPatch = function (navId, children, ...args) {
        if (!hardeningActive) {
            return fn(navId, children, ...args);
        }
        if (disabledPatches.has(fn)) {
            return;
        }
        try {
            fn(navId, children, ...args);
            failCounts.delete(fn);
        } catch (e) {
            const count = (failCounts.get(fn) ?? 0) + 1;
            failCounts.set(fn, count);
            const patchName = fn.name || (fn as any).__name || "anonymous";
            if (count >= 5) {
                disabledPatches.add(fn);
                logger.warn(`Disabled global context menu patch [${patchName}] after ${count} failures.`, e);
            } else {
                logger.error(`Global context menu patch [${patchName}] on "${navId}" errored,`, e);
            }
        }
    };
    globalOrigToHardened.set(fn, wrapped);
    globalHardenedToOrig.set(wrapped, fn);
    return wrapped;
}

function instrumentPatchSet<T extends Function>(
    set: Set<T>,
    getHardened: (fn: T) => T,
    origToHardened: Map<T, T>,
    hardenedToOrig: Map<T, T>
) {
    if (instrumentedSets.has(set)) return;

    instrumentedSets.set(set, {
        add: Object.getOwnPropertyDescriptor(set, "add"),
        delete: Object.getOwnPropertyDescriptor(set, "delete"),
        has: Object.getOwnPropertyDescriptor(set, "has"),
    });

    const current = [...set];
    nativeSetClear.call(set);
    for (const item of current) {
        nativeSetAdd.call(set, typeof item === "function" ? getHardened(item) : item);
    }

    Object.defineProperties(set, {
        add: {
            configurable: true,
            writable: true,
            enumerable: false,
            value(this: Set<T>, value: T) {
                if (!hardeningActive || typeof value !== "function") {
                    return nativeSetAdd.call(this, value);
                }
                return nativeSetAdd.call(this, getHardened(value));
            }
        },
        delete: {
            configurable: true,
            writable: true,
            enumerable: false,
            value(this: Set<T>, value: T): boolean {
                if (typeof value !== "function") {
                    return nativeSetDelete.call(this, value);
                }
                const hardened = origToHardened.get(value);
                const orig = hardenedToOrig.get(value);
                let deleted = nativeSetDelete.call(this, value);
                if (hardened && nativeSetDelete.call(this, hardened)) deleted = true;
                if (orig && nativeSetDelete.call(this, orig)) deleted = true;
                if (deleted) {
                    const targetOrig = orig ?? value;
                    failCounts.delete(targetOrig);
                    disabledPatches.delete(targetOrig);
                }
                return deleted;
            }
        },
        has: {
            configurable: true,
            writable: true,
            enumerable: false,
            value(this: Set<T>, value: T): boolean {
                if (nativeSetHas.call(this, value)) return true;
                if (typeof value === "function") {
                    const hardened = origToHardened.get(value);
                    if (hardened && nativeSetHas.call(this, hardened)) return true;
                    const orig = hardenedToOrig.get(value);
                    if (orig && nativeSetHas.call(this, orig)) return true;
                }
                return false;
            }
        }
    });
}

function restoreDescriptor(target: object, key: string, desc: PropertyDescriptor | undefined) {
    if (desc) {
        Object.defineProperty(target, key, desc);
    } else {
        delete (target as any)[key];
    }
}

function startContextMenuHardening() {
    if (hardeningActive) return;
    hardeningActive = true;

    for (const set of navPatches.values()) {
        instrumentPatchSet(set, getOrCreateHardenedNav, navOrigToHardened, navHardenedToOrig);
    }
    instrumentPatchSet(globalPatches, getOrCreateHardenedGlobal, globalOrigToHardened, globalHardenedToOrig);

    prevNavPatchesSetDesc = Object.getOwnPropertyDescriptor(navPatches, "set");
    Object.defineProperty(navPatches, "set", {
        configurable: true,
        writable: true,
        enumerable: false,
        value(this: Map<string, Set<NavPatch>>, navId: string, set: Set<NavPatch>) {
            if (hardeningActive && set instanceof Set) {
                instrumentPatchSet(set, getOrCreateHardenedNav, navOrigToHardened, navHardenedToOrig);
            }
            return nativeMapSet.call(this, navId, set);
        }
    });
}

function stopContextMenuHardening() {
    if (!hardeningActive) return;
    hardeningActive = false;

    restoreDescriptor(navPatches, "set", prevNavPatchesSetDesc);
    prevNavPatchesSetDesc = undefined;

    for (const [set, prevDescs] of instrumentedSets) {
        restoreDescriptor(set, "add", prevDescs.add);
        restoreDescriptor(set, "delete", prevDescs.delete);
        restoreDescriptor(set, "has", prevDescs.has);

        const current = [...set];
        nativeSetClear.call(set);
        for (const item of current) {
            const orig = navHardenedToOrig.get(item) ?? globalHardenedToOrig.get(item) ?? item;
            nativeSetAdd.call(set, orig);
        }
    }

    instrumentedSets.clear();
    navOrigToHardened.clear();
    navHardenedToOrig.clear();
    globalOrigToHardened.clear();
    globalHardenedToOrig.clear();
    failCounts.clear();
    disabledPatches.clear();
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
        try {
            if (settings.store.fluxBus) startFluxBus();
        } catch (e) {
            logger.error("Failed to start FluxDispatcherBus,", e);
        }
        try {
            if (settings.store.contextMenuHardening) startContextMenuHardening();
        } catch (e) {
            logger.error("Failed to start ContextMenuHardening,", e);
        }
        if (settings.store.messageCoalesce) {
            logger.info("MESSAGE_CREATE coalescing active (window:", COALESCE_MS, "ms)");
        }
    },

    stop() {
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

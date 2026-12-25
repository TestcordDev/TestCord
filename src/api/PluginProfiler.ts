/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PluginHealth } from "@api/PluginHealth";
import { Logger } from "@utils/Logger";
import type { Plugin } from "@utils/types";

import { type RuntimeHookOwnership, RuntimeInterposition, RuntimeInterpositionPriority } from "./RuntimeInterposition";

const logger = new Logger("PluginProfiler", "#3498db");

export const PROFILE_WINDOW_MS = 60_000;

export interface SurfaceStats {
    calls: number;
    totalMs: number;
    maxMs: number;
    slowCalls: number;
    asyncMs: number;
}

export interface SourceSnippet {
    surface: string;
    label: string;
    code: string;
    readonly fn?: (...args: never[]) => unknown;
    fnRef?: WeakRef<(...args: never[]) => unknown>;
}

export type ProfileScope = "window" | "session";

export interface PluginProfileData {
    pluginName: string;
    totalCpuTimeMs: number;
    callCount: number;
    maxCallMs: number;
    slowSpikes: number;
    asyncTimeMs: number;
    activeResources: number;
    activeIntervals: number;
    pendingTimeouts: number;
    animationFrames: number;
    activeListeners: number;
    activeHookLayers: number;
    hookOwnership: RuntimeHookOwnership[];
    heapBytes: number;
    heapMB: number;
    lastHeapDeltaMB: number;
    extraRAMMB: number;
    sampleWindowMs: number;
    impactScore: number;
    signals: SignalFlag[];
    advisory: string | null;
    surfaces: Record<string, SurfaceStats>;
    hotSurface: string;
    snippets: SourceSnippet[];
    /** Which scope the counters above were read from. */
    scope: ProfileScope;
    /** Session-lifetime totals, always present regardless of `scope`. */
    sessionTotalCpuTimeMs: number;
    sessionCallCount: number;
    sessionMaxCallMs: number;
    sessionSlowSpikes: number;
    /** Time since the plugin's session counters started or were reset. */
    sessionAgeSeconds: number;
}

export type SignalFlag = "Noticeable CPU" | "Slow spike" | "Slow calls" | "Active listeners";

interface SessionTotals {
    startedAt: number;
    cpuTimeMs: number;
    callCount: number;
    maxCallMs: number;
    slowSpikes: number;
    asyncTimeMs: number;
    surfaces: Record<string, SurfaceStats>;
}

interface RawPluginMetrics {
    windowStartedAt: number;
    windowGen: number;
    totalCpuTimeMs: number;
    callCount: number;
    maxCallMs: number;
    slowSpikes: number;
    asyncTimeMs: number;
    activeIntervals: Set<number>;
    allocatedHeapBytes: number;
    lastHeapBytes: number;
    lastHeapDeltaMB: number;
    /** Slow-call log lines already emitted in the current window, so the budget resets with it. */
    warnedSlowCalls: number;
    surfaces: Record<string, SurfaceStats>;
    /**
     * Lifetime totals for the whole session. The windowed counters above are wiped every
     * PROFILE_WINDOW_MS, which left the diagnostics able to answer "what is slow right
     * now" but never "what was slow today". These accumulate for the life of the renderer
     * and are only cleared by an explicit reset, so a slow plugin that ran once during
     * boot is still attributable long after its window rolled over.
     */
    session: SessionTotals;
}

export interface ProfilerSurfaceHandle {
    pluginName: string;
    category: string;
    metrics: RawPluginMetrics;
    windowGen: number;
    surfaceStat: SurfaceStats;
    sessionSurfaceStat: SurfaceStats;
}

const metricsRegistry = new Map<string, RawPluginMetrics>();
const listeners = new Set<() => void>();
// Plugin name of the frame currently executing, innermost last. A plain string
// stack rather than an array of context objects: `profileExecution` runs for
// every flux handler, message decoration, member list row and lifecycle call, so
// the `{pluginName, surface}` literal it used to allocate was one throwaway
// object per rendered row. Nothing ever read `surface`, so this is all it needs.
const activeStack: string[] = [];
const SLOW_CALL_WARN_LIMIT = 5;
let heapTrackingEnabled = false;

let slowCallThresholdMs = 32; // configurable threshold for slow call spikes

// ─── Auto-instrumentation state ─────────────────────────────
let instrumented = false;
let originalSetInterval: typeof window.setInterval | null = null;
let originalClearInterval: typeof window.clearInterval | null = null;
let disposeAddEventListener: (() => void) | null = null;
let disposeRemoveEventListener: (() => void) | null = null;

type ListenerOwnerEntry = string | { pluginName: string; cleanupAbort: () => void; };

const intervalOwners = new Map<number, string>();
const listenerOwners = new WeakMap<EventTarget, Map<string, Map<EventListenerOrEventListenerObject, ListenerOwnerEntry>>>();
const trackedListenerFns = new WeakSet<EventListenerOrEventListenerObject>();
let totalTrackedListeners = 0;
const listenerCountByPlugin = new Map<string, number>();
const sourceSnippets = new Map<string, SourceSnippet[]>();
const pendingPatchSnippetPlugins = new Map<string, Plugin>();
const measuredFunctions = new WeakSet<object>();

/**
 * Attribution for a timer or listener created outside an active plugin frame.
 *
 * There is deliberately no stack inspection here. The renderer ships as a single
 * script (`//# sourceURL=file:///VencordRenderer`) and every webpack module gets
 * `file:///WebpackModule<id>`, so no frame in a captured stack ever contains a
 * `testcordplugins/<name>/` style segment. The previous implementation built a full
 * `new Error().stack` and ran four regexes over it on *every* `addEventListener` and
 * `setInterval` call in the whole client, and could only ever return null.
 */
function emptySession(startedAt: number): SessionTotals {
    return { startedAt, cpuTimeMs: 0, callCount: 0, maxCallMs: 0, slowSpikes: 0, asyncTimeMs: 0, surfaces: {} };
}

function ensureMetrics(pluginName: string): RawPluginMetrics {
    let metrics = metricsRegistry.get(pluginName);
    if (!metrics) {
        const now = performance.now();
        metrics = {
            windowStartedAt: now,
            windowGen: 0,
            totalCpuTimeMs: 0,
            callCount: 0,
            maxCallMs: 0,
            slowSpikes: 0,
            asyncTimeMs: 0,
            activeIntervals: new Set(),
            allocatedHeapBytes: 0,
            lastHeapBytes: 0,
            lastHeapDeltaMB: 0,
            warnedSlowCalls: 0,
            surfaces: {},
            session: emptySession(now)
        };
        metricsRegistry.set(pluginName, metrics);
    }
    return metrics;
}

function resetPerformanceWindow(metrics: RawPluginMetrics, now: number, clearSession = false) {
    metrics.windowStartedAt = now;
    metrics.windowGen++;
    metrics.totalCpuTimeMs = 0;
    metrics.callCount = 0;
    metrics.maxCallMs = 0;
    metrics.slowSpikes = 0;
    metrics.asyncTimeMs = 0;
    metrics.allocatedHeapBytes = 0;
    metrics.lastHeapBytes = 0;
    metrics.lastHeapDeltaMB = 0;
    metrics.warnedSlowCalls = 0;
    metrics.surfaces = {};
    if (clearSession)
        metrics.session = emptySession(now);
}

function rollPerformanceWindow(metrics: RawPluginMetrics, now: number) {
    if (now - metrics.windowStartedAt >= PROFILE_WINDOW_MS) {
        resetPerformanceWindow(metrics, now);
    }
}

/** Folds one finished call into the plugin's session totals, independent of the window. */
function addSessionCall(metrics: RawPluginMetrics, category: string, duration: number, isSlow: boolean) {
    const s = metrics.session;
    s.cpuTimeMs += duration;
    s.callCount++;
    if (duration > s.maxCallMs) s.maxCallMs = duration;
    if (isSlow) s.slowSpikes++;

    const surf = s.surfaces[category] ??= { calls: 0, totalMs: 0, maxMs: 0, slowCalls: 0, asyncMs: 0 };
    surf.calls++;
    surf.totalMs += duration;
    if (duration > surf.maxMs) surf.maxMs = duration;
    if (isSlow) surf.slowCalls++;
}

function addSessionAsync(metrics: RawPluginMetrics, category: string, duration: number) {
    metrics.session.asyncTimeMs += duration;
    const surf = metrics.session.surfaces[category] ??= { calls: 0, totalMs: 0, maxMs: 0, slowCalls: 0, asyncMs: 0 };
    surf.asyncMs += duration;
}

function ensureSurface(metrics: RawPluginMetrics, surface: string): SurfaceStats {
    return metrics.surfaces[surface] ??= {
        calls: 0,
        totalMs: 0,
        maxMs: 0,
        slowCalls: 0,
        asyncMs: 0
    };
}

let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function notifySubscribers(immediate = false) {
    if (listeners.size === 0) return;

    if (immediate) {
        if (notifyTimer) {
            clearTimeout(notifyTimer);
            notifyTimer = null;
        }
        for (const listener of listeners) {
            try {
                listener();
            } catch {
                // Ignore subscriber errors
            }
        }
        return;
    }

    if (notifyTimer) return;
    notifyTimer = setTimeout(() => {
        notifyTimer = null;
        if (listeners.size === 0) return;
        for (const listener of listeners) {
            try {
                listener();
            } catch {
                // Ignore subscriber errors
            }
        }
    }, 500);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    if (value === null) return false;
    const valueType = typeof value;
    if (valueType !== "object" && valueType !== "function") return false;
    // Fast-path skip React elements (the most common return value on render surfaces)
    // to avoid a prototype-chain miss on `.then` for every decorated row.
    if ((value as { $$typeof?: unknown }).$$typeof !== undefined) return false;
    const { then } = (value as { then?: unknown });
    return typeof then === "function";
}

function normalizeCodeSnippet(code: string) {
    return code.trim().replace(/\n{3,}/g, "\n\n").slice(0, 6000);
}

function stringifyCodePart(value: unknown) {
    if (typeof value === "function") return normalizeCodeSnippet(value.toString());
    if (value instanceof RegExp) return value.toString();
    if (typeof value === "string") return value;
    return String(value);
}

export function rememberSourceSnippet(pluginName: string, surface: string, label: string, source: unknown) {
    if (typeof source !== "function") {
        const code = normalizeCodeSnippet(stringifyCodePart(source));
        if (!code) return;
        const snippets = sourceSnippets.get(pluginName) ?? [];
        if (snippets.some(s => s.surface === surface && s.label === label)) return;
        snippets.push({ surface, label, code });
        if (snippets.length > 30) snippets.shift();
        sourceSnippets.set(pluginName, snippets);
        return;
    }

    const snippets = sourceSnippets.get(pluginName) ?? [];
    if (snippets.some(s => s.surface === surface && s.fnRef?.deref() === source)) return;

    const fnRef = new WeakRef(source as (...args: never[]) => unknown);
    const snippet: SourceSnippet = {
        surface,
        label,
        code: "",
        fnRef,
        get fn() {
            return fnRef.deref();
        }
    };
    snippets.push(snippet);
    if (snippets.length > 30) snippets.shift();
    sourceSnippets.set(pluginName, snippets);
}

function rememberPatchSnippets(plugin: Plugin) {
    if (!plugin?.patches) return;
    for (const [patchIndex, patch] of plugin.patches.entries()) {
        if (!patch?.replacement) continue;
        const replacements = Array.isArray(patch.replacement) ? patch.replacement : [patch.replacement];

        for (const [replacementIndex, replacement] of replacements.entries()) {
            if (!replacement) continue;
            rememberSourceSnippet(
                plugin.name,
                "patch",
                `patch ${patchIndex + 1}.${replacementIndex + 1}`,
                [
                    `find: ${stringifyCodePart(patch.find)}`,
                    `match: ${stringifyCodePart(replacement.match)}`,
                    `replace: ${stringifyCodePart(replacement.replace)}`
                ].join("\n")
            );
        }
    }
}

function ensurePatchSnippets(pluginName: string) {
    const plugin = pendingPatchSnippetPlugins.get(pluginName);
    if (!plugin) return;
    pendingPatchSnippetPlugins.delete(pluginName);
    rememberPatchSnippets(plugin);
}

function asRecord(value: unknown) {
    return value && typeof value === "object" ? value as Record<PropertyKey, unknown> : null;
}

function createSurfaceHandle(pluginName: string, category: string): ProfilerSurfaceHandle {
    const metrics = ensureMetrics(pluginName);
    return {
        pluginName,
        category,
        metrics,
        windowGen: metrics.windowGen,
        surfaceStat: ensureSurface(metrics, category),
        sessionSurfaceStat: metrics.session.surfaces[category] ??= {
            calls: 0,
            totalMs: 0,
            maxMs: 0,
            slowCalls: 0,
            asyncMs: 0
        }
    };
}

function syncSurfaceHandle(handle: ProfilerSurfaceHandle, now: number): void {
    const { metrics } = handle;
    if (now - metrics.windowStartedAt >= PROFILE_WINDOW_MS) {
        resetPerformanceWindow(metrics, now);
    }
    if (handle.windowGen !== metrics.windowGen) {
        handle.windowGen = metrics.windowGen;
        handle.surfaceStat = ensureSurface(metrics, handle.category);
        handle.sessionSurfaceStat = metrics.session.surfaces[handle.category] ??= {
            calls: 0,
            totalMs: 0,
            maxMs: 0,
            slowCalls: 0,
            asyncMs: 0
        };
    }
}

function wrapObjectMethod(owner: Record<PropertyKey, unknown>, key: string, pluginName: string, surface: string) {
    try {
        const original = owner[key];
        if (typeof original !== "function" || measuredFunctions.has(original)) return;

        rememberSourceSnippet(pluginName, surface, `${surface} callback`, original);
        const handle = createSurfaceHandle(pluginName, surface);
        const fn = original as (...args: any[]) => unknown;
        const wrapped = function (this: unknown) {
            return PluginProfiler.profileHandleApply(handle, fn, this, arguments);
        };
        measuredFunctions.add(wrapped);
        owner[key] = wrapped;
    } catch {
        // Ignore non-configurable or frozen properties
    }
}

function getListenerSource(listener: EventListenerOrEventListenerObject) {
    if (typeof listener === "function") return listener;
    const record = asRecord(listener);
    const handleEvent = record?.handleEvent;
    return typeof handleEvent === "function" ? handleEvent : undefined;
}

function getEventKey(type: string, options?: boolean | AddEventListenerOptions) {
    const capture = typeof options === "boolean" ? options : options?.capture === true;
    return `${type}:${capture}`;
}

function changeListenerCount(pluginName: string, delta: 1 | -1) {
    const count = Math.max(0, (listenerCountByPlugin.get(pluginName) ?? 0) + delta);
    if (count === 0) listenerCountByPlugin.delete(pluginName);
    else listenerCountByPlugin.set(pluginName, count);
}

const reactRootContainers = new WeakSet<EventTarget>();

/**
 * React 18+ `createRoot(container)` synchronously attaches ~138 delegated event listeners
 * directly onto its container element and never calls `removeEventListener` on unmount
 * (relying on GC of the detached element). Counting those internal listeners inflates
 * a plugin's activeResources by +138 and leaks the count permanently.
 */
function isReactRootContainer(target: EventTarget): boolean {
    if (target === window || target === document || typeof target !== "object" || target === null) return false;
    if (reactRootContainers.has(target)) return true;
    for (const key of Object.keys(target)) {
        if (key.startsWith("__reactContainer$") || key.startsWith("_reactListening")) {
            reactRootContainers.add(target);
            return true;
        }
    }
    return false;
}

function rememberListener(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, pluginName: string, options?: boolean | AddEventListenerOptions) {
    if (isReactRootContainer(target)) return;
    if (typeof options === "object" && options !== null) {
        if (options.once) return;
        if (options.signal?.aborted) return;
    }

    const key = getEventKey(type, options);
    let targetListeners = listenerOwners.get(target);

    if (!targetListeners) {
        targetListeners = new Map();
        listenerOwners.set(target, targetListeners);
    }

    let listenersForType = targetListeners.get(key);
    if (!listenersForType) {
        listenersForType = new Map();
        targetListeners.set(key, listenersForType);
    }

    if (listenersForType.has(listener)) return;

    const signal = typeof options === "object" ? options?.signal : undefined;
    if (signal) {
        const targetRef = new WeakRef(target);
        const listenerRef = new WeakRef(listener);
        const onAbort = () => {
            const liveTarget = targetRef.deref();
            const liveListener = listenerRef.deref();
            if (liveTarget && liveListener) {
                forgetListener(liveTarget, type, liveListener, options);
            } else {
                if (totalTrackedListeners > 0) totalTrackedListeners--;
                changeListenerCount(pluginName, -1);
                if (metricsRegistry.has(pluginName)) notifySubscribers();
            }
        };
        const cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        listenersForType.set(listener, { pluginName, cleanupAbort });
        signal.addEventListener("abort", onAbort, { once: true });
    } else {
        listenersForType.set(listener, pluginName);
    }

    trackedListenerFns.add(listener);
    totalTrackedListeners++;
    rememberSourceSnippet(pluginName, `event listener ${type}`, `event listener ${type}`, getListenerSource(listener));
    changeListenerCount(pluginName, 1);
    notifySubscribers();
}

function forgetListener(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
    const targetListeners = listenerOwners.get(target);
    if (!targetListeners) return;

    const key = getEventKey(type, options);
    const listenersForType = targetListeners.get(key);
    if (!listenersForType) return;

    const ownerEntry = listenersForType.get(listener);
    if (!ownerEntry) return;

    let pluginName: string;
    if (typeof ownerEntry === "string") {
        pluginName = ownerEntry;
    } else {
        pluginName = ownerEntry.pluginName;
        ownerEntry.cleanupAbort();
    }

    listenersForType.delete(listener);
    if (listenersForType.size === 0) {
        targetListeners.delete(key);
        if (targetListeners.size === 0) listenerOwners.delete(target);
    }
    if (totalTrackedListeners > 0) totalTrackedListeners--;
    changeListenerCount(pluginName, -1);

    if (metricsRegistry.has(pluginName)) notifySubscribers();
}

/**
 * Estimates lag impact on a 0 to 100 scale. Short samples are not extrapolated to a full minute.
 */
export function calculateImpactScore(
    cpuMs: number,
    slowSpikes: number,
    maxCallMs: number,
    elapsedMs: number
): number {
    const minutes = Math.max(elapsedMs / 60_000, 1);
    const cpuScore = Math.min(cpuMs / minutes / 20, 60);
    const spikeScore = Math.min(slowSpikes / minutes * 4, 20);
    const peakScore = Math.min(Math.max(maxCallMs - 16, 0) / 4, 20);
    return Math.round((cpuScore + spikeScore + peakScore) * 10) / 10;
}

/**
 * Calculates signal flags and automated lag advisories
 */
export function computeAdvisoriesAndSignals(
    cpuMs: number,
    slowSpikes: number,
    maxCallMs: number,
    callCount: number,
    activeResources: number
): { signals: SignalFlag[]; advisory: string | null } {
    const signals: SignalFlag[] = [];

    if (cpuMs > 50) signals.push("Noticeable CPU");
    if (slowSpikes >= 3) signals.push("Slow spike");
    if (maxCallMs > 50 || callCount > 200) signals.push("Slow calls");
    if (activeResources > 5) signals.push("Active listeners");

    let advisory: string | null = null;
    if (signals.includes("Slow spike") || cpuMs > 100) {
        advisory = "Temporarily disabling this plugin is recommended to compare client smoothness.";
    } else if (signals.length >= 2) {
        advisory = "Moderate overhead detected; monitor performance during intensive UI actions.";
    } else if (signals.length === 1) {
        advisory = "Minor overhead flag logged; plugin is performing within reasonable margins.";
    }

    return { signals, advisory };
}

export const PluginProfiler = {
    /**
     * Patch global timer and event-listener APIs so that intervals, timeouts,
     * animation frames, and event listeners created by plugins are attributed automatically.
     * Uses zero-overhead activeStack context tracking, working in both Dev and Production.
     */
    init() {
        if (instrumented || typeof window === "undefined") return;
        instrumented = true;

        originalSetInterval = window.setInterval;
        originalClearInterval = window.clearInterval;

        const setIntervalOrig = originalSetInterval;
        const clearIntervalOrig = originalClearInterval;

        window.setInterval = ((handler: string | ((...args: unknown[]) => void), timeout?: number, ...args: unknown[]) => {
            if (activeStack.length === 0 || typeof handler !== "function") {
                return setIntervalOrig(handler as any, timeout, ...args);
            }
            const pluginName = activeStack[activeStack.length - 1];

            let id = 0;
            const wrapped = (...callbackArgs: unknown[]) =>
                PluginProfiler.profileExecution(pluginName, "interval", () => handler(...callbackArgs));

            rememberSourceSnippet(pluginName, "interval", "setInterval callback", handler);
            id = setIntervalOrig(wrapped, timeout, ...args);
            intervalOwners.set(id, pluginName);
            const metrics = ensureMetrics(pluginName);
            metrics.activeIntervals.add(id);
            notifySubscribers();
            return id;
        }) as typeof window.setInterval;

        window.clearInterval = ((id?: number) => {
            if (id !== undefined && intervalOwners.size !== 0) {
                const pluginName = intervalOwners.get(id);
                if (pluginName) {
                    intervalOwners.delete(id);
                    const metrics = metricsRegistry.get(pluginName);
                    if (metrics) {
                        metrics.activeIntervals.delete(id);
                        notifySubscribers();
                    }
                }
            }
            return clearIntervalOrig(id);
        }) as typeof window.clearInterval;

        disposeAddEventListener = RuntimeInterposition.register({
            owner: "PluginProfiler",
            hook: "addEventListener",
            priority: RuntimeInterpositionPriority.DIAGNOSTICS,
            wrap: next => function (
                this: EventTarget,
                type: string,
                listener: EventListenerOrEventListenerObject | null,
                options?: boolean | AddEventListenerOptions
            ) {
                if (activeStack.length !== 0 && listener) {
                    rememberListener(this, type, listener, activeStack[activeStack.length - 1], options);
                }
                return next.call(this, type, listener, options);
            }
        });

        disposeRemoveEventListener = RuntimeInterposition.register({
            owner: "PluginProfiler",
            hook: "removeEventListener",
            priority: RuntimeInterpositionPriority.DIAGNOSTICS,
            wrap: next => function (
                this: EventTarget,
                type: string,
                listener: EventListenerOrEventListenerObject | null,
                options?: boolean | EventListenerOptions
            ) {
                if (totalTrackedListeners !== 0 && listener && trackedListenerFns.has(listener)) {
                    forgetListener(this, type, listener, options);
                }
                return next.call(this, type, listener, options);
            }
        });
    },

    /**
     * Restore the original global APIs and stop auto-instrumenting.
     */
    teardown() {
        if (!instrumented || typeof window === "undefined") return;
        if (originalSetInterval) window.setInterval = originalSetInterval;
        if (originalClearInterval) window.clearInterval = originalClearInterval;
        disposeAddEventListener?.();
        disposeRemoveEventListener?.();
        disposeAddEventListener = null;
        disposeRemoveEventListener = null;
        instrumented = false;
    },

    setSlowCallThreshold(ms: number) {
        slowCallThresholdMs = ms;
    },

    getSlowCallThreshold(): number {
        return slowCallThresholdMs;
    },

    /**
     * Instruments all surfaces of a plugin (message hooks, renders, commands, menus)
     * so execution times, spikes, and active resources are attributed accurately.
     */
    instrumentPlugin(plugin: Plugin) {
        try {
            if (!plugin || !plugin.name) return;
            const pluginRecord = asRecord(plugin);
            if (!pluginRecord) return;

            if (plugin.patches?.length) {
                pendingPatchSnippetPlugins.set(plugin.name, plugin);
            }

            wrapObjectMethod(pluginRecord, "onBeforeMessageSend", plugin.name, "message send");
            wrapObjectMethod(pluginRecord, "onBeforeMessageEdit", plugin.name, "message edit");
            wrapObjectMethod(pluginRecord, "onMessageClick", plugin.name, "message click");
            wrapObjectMethod(pluginRecord, "renderMessageAccessory", plugin.name, "message accessory");
            wrapObjectMethod(pluginRecord, "renderMessageDecoration", plugin.name, "message decoration");
            wrapObjectMethod(pluginRecord, "renderMemberListDecorator", plugin.name, "member list decorator");
            wrapObjectMethod(pluginRecord, "renderNicknameIcon", plugin.name, "nickname icon");

            for (const command of plugin.commands ?? []) {
                const commandRecord = asRecord(command);
                if (commandRecord) wrapObjectMethod(commandRecord, "execute", plugin.name, "command");
            }

            const contextMenuRecord = asRecord(plugin.contextMenus);
            if (contextMenuRecord) {
                for (const menu of Object.keys(contextMenuRecord)) {
                    wrapObjectMethod(contextMenuRecord, menu, plugin.name, `context menu ${menu}`);
                }
            }

            const renderFields = [
                ["chatBarButton", "render", "chat bar button"],
                ["chatBarButtonWrapper", "wrapper", "chat bar wrapper"],
                ["messagePopoverButton", "render", "message popover"],
                ["headerBarButton", "render", "header bar button"],
                ["userAreaButton", "render", "user area button"],
                ["renderProfileCollection", "render", "profile collection"],
                ["renderProfileSection", "render", "profile section"]
            ] as const;

            for (const [field, key, surface] of renderFields) {
                const owner = asRecord(pluginRecord[field]);
                if (owner) wrapObjectMethod(owner, key, plugin.name, surface);
            }

            wrapObjectMethod(pluginRecord, "audioProcessor", plugin.name, "audio processor");

            if (typeof plugin.toolboxActions === "function") {
                wrapObjectMethod(pluginRecord, "toolboxActions", plugin.name, "toolbox actions");
            } else {
                const toolboxRecord = asRecord(plugin.toolboxActions);
                if (toolboxRecord) {
                    for (const label of Object.keys(toolboxRecord)) {
                        wrapObjectMethod(toolboxRecord, label, plugin.name, `toolbox ${label}`);
                    }
                }
            }
        } catch {
            // Profiler auto-instrumentation must never block plugin execution
        }
    },

    /**
     * Measure synchronous execution time of a plugin callback (lifecycle, listener, command, surface)
     */
    profileExecution<T>(pluginName: string, category: string, fn: () => T): T {
        if (!pluginName) return fn();
        return this.profileApply(pluginName, category, fn, undefined, undefined);
    },

    getSurfaceHandle(pluginName: string, category: string): ProfilerSurfaceHandle {
        return createSurfaceHandle(pluginName, category);
    },

    profileHandle1<T>(
        handle: ProfilerSurfaceHandle,
        fn: (arg0: any) => T,
        thisArg: unknown,
        arg0: unknown
    ): T {
        const trackHeap = heapTrackingEnabled;
        const beforeHeap = trackHeap ? (performance as any)?.memory?.usedJSHeapSize : undefined;
        const start = performance.now();
        const { metrics } = handle;
        if (start - metrics.windowStartedAt >= PROFILE_WINDOW_MS || handle.windowGen !== metrics.windowGen) {
            syncSurfaceHandle(handle, start);
        }
        activeStack.push(handle.pluginName);

        try {
            const result = fn.call(thisArg, arg0);

            if (result != null && isPromiseLike(result)) {
                const asyncStart = performance.now();
                void Promise.resolve(result).finally(() => {
                    const duration = performance.now() - asyncStart;
                    syncSurfaceHandle(handle, asyncStart);
                    metrics.asyncTimeMs += duration;
                    metrics.session.asyncTimeMs += duration;
                    handle.surfaceStat.asyncMs += duration;
                    handle.sessionSurfaceStat.asyncMs += duration;
                    if (listeners.size > 0) notifySubscribers();
                });
            }

            return result;
        } finally {
            activeStack.pop();
            const duration = performance.now() - start;
            const s = metrics.session;
            const surf = handle.surfaceStat;
            const sSurf = handle.sessionSurfaceStat;

            metrics.totalCpuTimeMs += duration;
            metrics.callCount++;
            if (duration > metrics.maxCallMs) metrics.maxCallMs = duration;

            s.cpuTimeMs += duration;
            s.callCount++;
            if (duration > s.maxCallMs) s.maxCallMs = duration;

            surf.calls++;
            surf.totalMs += duration;
            if (duration > surf.maxMs) surf.maxMs = duration;

            sSurf.calls++;
            sSurf.totalMs += duration;
            if (duration > sSurf.maxMs) sSurf.maxMs = duration;

            if (duration >= slowCallThresholdMs) {
                metrics.slowSpikes++;
                s.slowSpikes++;
                surf.slowCalls++;
                sSurf.slowCalls++;
                if (metrics.warnedSlowCalls < SLOW_CALL_WARN_LIMIT) {
                    const last = metrics.warnedSlowCalls === SLOW_CALL_WARN_LIMIT - 1;
                    metrics.warnedSlowCalls++;
                    logger.warn(last
                        ? `[Slow Call Spike] ${handle.pluginName} (${handle.category}): further spikes this window suppressed (still counted).`
                        : `[Slow Call Spike] ${handle.pluginName} (${handle.category}): ${duration.toFixed(2)}ms (threshold: ${slowCallThresholdMs}ms)`);
                }
            }

            if (trackHeap) {
                const afterHeap = (performance as any)?.memory?.usedJSHeapSize;
                if (typeof beforeHeap === "number" && typeof afterHeap === "number") {
                    const delta = afterHeap - beforeHeap;
                    metrics.lastHeapBytes = afterHeap;
                    metrics.lastHeapDeltaMB = Math.round((delta / (1024 * 1024)) * 100) / 100;
                    if (delta > 0) metrics.allocatedHeapBytes = Math.max(metrics.allocatedHeapBytes, delta);
                }
            }

            if (listeners.size > 0) notifySubscribers();
        }
    },

    profileHandleApply<T>(
        handle: ProfilerSurfaceHandle,
        fn: (...args: any[]) => T,
        thisArg: unknown,
        args: ArrayLike<unknown> | undefined
    ): T {
        if (!args || args.length <= 1) {
            return this.profileHandle1(handle, fn, thisArg, args ? args[0] : undefined);
        }
        const trackHeap = heapTrackingEnabled;
        const beforeHeap = trackHeap ? (performance as any)?.memory?.usedJSHeapSize : undefined;
        const start = performance.now();
        const { metrics } = handle;
        if (start - metrics.windowStartedAt >= PROFILE_WINDOW_MS || handle.windowGen !== metrics.windowGen) {
            syncSurfaceHandle(handle, start);
        }
        activeStack.push(handle.pluginName);

        try {
            const result = fn.apply(thisArg, args as unknown[]);

            if (result != null && isPromiseLike(result)) {
                const asyncStart = performance.now();
                void Promise.resolve(result).finally(() => {
                    const duration = performance.now() - asyncStart;
                    syncSurfaceHandle(handle, asyncStart);
                    metrics.asyncTimeMs += duration;
                    metrics.session.asyncTimeMs += duration;
                    handle.surfaceStat.asyncMs += duration;
                    handle.sessionSurfaceStat.asyncMs += duration;
                    if (listeners.size > 0) notifySubscribers();
                });
            }

            return result;
        } finally {
            activeStack.pop();
            const duration = performance.now() - start;
            const s = metrics.session;
            const surf = handle.surfaceStat;
            const sSurf = handle.sessionSurfaceStat;

            metrics.totalCpuTimeMs += duration;
            metrics.callCount++;
            if (duration > metrics.maxCallMs) metrics.maxCallMs = duration;

            s.cpuTimeMs += duration;
            s.callCount++;
            if (duration > s.maxCallMs) s.maxCallMs = duration;

            surf.calls++;
            surf.totalMs += duration;
            if (duration > surf.maxMs) surf.maxMs = duration;

            sSurf.calls++;
            sSurf.totalMs += duration;
            if (duration > sSurf.maxMs) sSurf.maxMs = duration;

            if (duration >= slowCallThresholdMs) {
                metrics.slowSpikes++;
                s.slowSpikes++;
                surf.slowCalls++;
                sSurf.slowCalls++;
                if (metrics.warnedSlowCalls < SLOW_CALL_WARN_LIMIT) {
                    const last = metrics.warnedSlowCalls === SLOW_CALL_WARN_LIMIT - 1;
                    metrics.warnedSlowCalls++;
                    logger.warn(last
                        ? `[Slow Call Spike] ${handle.pluginName} (${handle.category}): further spikes this window suppressed (still counted).`
                        : `[Slow Call Spike] ${handle.pluginName} (${handle.category}): ${duration.toFixed(2)}ms (threshold: ${slowCallThresholdMs}ms)`);
                }
            }

            if (trackHeap) {
                const afterHeap = (performance as any)?.memory?.usedJSHeapSize;
                if (typeof beforeHeap === "number" && typeof afterHeap === "number") {
                    const delta = afterHeap - beforeHeap;
                    metrics.lastHeapBytes = afterHeap;
                    metrics.lastHeapDeltaMB = Math.round((delta / (1024 * 1024)) * 100) / 100;
                    if (delta > 0) metrics.allocatedHeapBytes = Math.max(metrics.allocatedHeapBytes, delta);
                }
            }

            if (listeners.size > 0) notifySubscribers();
        }
    },

    /**
     * Measure synchronous execution time while invoking `fn` with `(thisArg, args)` directly,
     * avoiding per-call closure and rest-array allocations on hot render and Flux surfaces.
     */
    profileApply<T>(
        pluginName: string,
        category: string,
        fn: (...args: any[]) => T,
        thisArg: unknown,
        args: ArrayLike<unknown> | undefined
    ): T {
        if (!pluginName) {
            return args ? fn.apply(thisArg, args as unknown[]) : fn.call(thisArg);
        }

        // `performance.memory.usedJSHeapSize` materialises V8 heap statistics on every read.
        // Only sample it while an active profiler subscriber is watching so closing the Health
        // tab stops paying 2× C++ heap queries on every hot render/Flux callback; previously
        // recorded `lastHeapBytes`/`allocatedHeapBytes` stay intact on `metrics`.
        const trackHeap = heapTrackingEnabled;
        const beforeHeap = trackHeap ? (performance as any)?.memory?.usedJSHeapSize : undefined;
        const start = performance.now();
        const metrics = ensureMetrics(pluginName);
        rollPerformanceWindow(metrics, start);
        activeStack.push(pluginName);

        try {
            const result = args ? fn.apply(thisArg, args as unknown[]) : fn.call(thisArg);

            if (isPromiseLike(result)) {
                const asyncStart = performance.now();
                void Promise.resolve(result).finally(() => {
                    const duration = performance.now() - asyncStart;
                    rollPerformanceWindow(metrics, asyncStart);
                    metrics.asyncTimeMs += duration;
                    addSessionAsync(metrics, category, duration);
                    const surf = ensureSurface(metrics, category);
                    surf.asyncMs += duration;
                    notifySubscribers();
                });
            }

            return result;
        } finally {
            activeStack.pop();
            const duration = performance.now() - start;

            metrics.totalCpuTimeMs += duration;
            metrics.callCount++;
            if (duration > metrics.maxCallMs) {
                metrics.maxCallMs = duration;
            }

            const isSlow = duration >= slowCallThresholdMs;
            if (isSlow) {
                metrics.slowSpikes++;
                // The counter stays exact; only the log line is thinned. A surface that is
                // permanently over the threshold used to emit one warn per call, and each
                // of those went back out through the console wrappers. The budget lives on
                // the metrics so it resets with the performance window.
                if (metrics.warnedSlowCalls < SLOW_CALL_WARN_LIMIT) {
                    const last = metrics.warnedSlowCalls === SLOW_CALL_WARN_LIMIT - 1;
                    metrics.warnedSlowCalls++;
                    logger.warn(last
                        ? `[Slow Call Spike] ${pluginName} (${category}): further spikes this window suppressed (still counted).`
                        : `[Slow Call Spike] ${pluginName} (${category}): ${duration.toFixed(2)}ms (threshold: ${slowCallThresholdMs}ms)`);
                }
            }

            const surfaceStat = ensureSurface(metrics, category);
            surfaceStat.calls++;
            surfaceStat.totalMs += duration;
            surfaceStat.maxMs = Math.max(surfaceStat.maxMs, duration);
            if (isSlow) {
                surfaceStat.slowCalls++;
            }

            addSessionCall(metrics, category, duration, isSlow);

            const afterHeap = trackHeap ? (performance as any)?.memory?.usedJSHeapSize : undefined;
            if (typeof beforeHeap === "number" && typeof afterHeap === "number") {
                const delta = afterHeap - beforeHeap;
                metrics.lastHeapBytes = afterHeap;
                metrics.lastHeapDeltaMB = Math.round((delta / (1024 * 1024)) * 100) / 100;
                if (delta > 0) metrics.allocatedHeapBytes = Math.max(metrics.allocatedHeapBytes, delta);
            }

            notifySubscribers();
        }
    },

    /**
     * Profile asynchronous execution or promise callbacks
     */
    async profileAsyncExecution<T>(pluginName: string, category: string, promiseFn: () => Promise<T>): Promise<T> {
        if (!pluginName) return promiseFn();

        const start = performance.now();
        const metrics = ensureMetrics(pluginName);
        rollPerformanceWindow(metrics, start);
        try {
            return await promiseFn();
        } finally {
            const duration = performance.now() - start;
            metrics.asyncTimeMs += duration;
            addSessionAsync(metrics, category, duration);
            const surf = ensureSurface(metrics, category);
            surf.asyncMs += duration;
            notifySubscribers();
        }
    },

    registerInterval(pluginName: string, intervalId: number) {
        if (!pluginName) return;
        intervalOwners.set(intervalId, pluginName);
        const metrics = ensureMetrics(pluginName);
        metrics.activeIntervals.add(intervalId);
        notifySubscribers();
    },

    registerPlugin(pluginName: string) {
        if (!pluginName) return;
        ensureMetrics(pluginName);
        notifySubscribers();
    },

    unregisterInterval(pluginName: string, intervalId: number) {
        if (!pluginName) return;
        intervalOwners.delete(intervalId);
        const metrics = metricsRegistry.get(pluginName);
        if (metrics) {
            metrics.activeIntervals.delete(intervalId);
            notifySubscribers();
        }
    },

    registerEventListener(pluginName: string, target: EventTarget, type: string, listener: EventListenerOrEventListenerObject) {
        if (!pluginName) return;
        rememberListener(target, type, listener, pluginName);
    },

    unregisterEventListener(pluginName: string, target: EventTarget, type: string, listener: EventListenerOrEventListenerObject) {
        if (!pluginName) return;
        forgetListener(target, type, listener);
    },

    getSourceSnippets(pluginName: string): SourceSnippet[] {
        ensurePatchSnippets(pluginName);
        const snippets = sourceSnippets.get(pluginName);
        if (!snippets) return [];
        const live = snippets.filter(s => s.code || s.fnRef?.deref());
        if (live.length !== snippets.length) {
            if (live.length === 0) sourceSnippets.delete(pluginName);
            else sourceSnippets.set(pluginName, live);
        }
        return live;
    },

    /**
     * Get compiled diagnostic profile for a specific plugin.
     *
     * `scope` selects which counters describe the plugin. "window" is the rolling
     * PROFILE_WINDOW_MS view, which answers "what is slow right now". "session" reads the
     * lifetime totals instead, which is the only way to see something that was expensive
     * during boot and has since gone quiet. Live resource counts are unaffected either way.
     */
    getProfile(pluginName: string, scope: ProfileScope = "window"): PluginProfileData {
        const metrics = metricsRegistry.get(pluginName);
        const now = performance.now();
        if (metrics) rollPerformanceWindow(metrics, now);

        const session = metrics?.session;
        const useSession = scope === "session";
        const sessionAgeMs = session ? now - session.startedAt : 0;

        const heapBytes = metrics?.lastHeapBytes ?? 0;
        const heapMB = Math.round((heapBytes / (1024 * 1024)) * 100) / 100;
        const extraRAMMB = Math.round(((metrics?.allocatedHeapBytes ?? 0) / (1024 * 1024)) * 100) / 100;

        const cpuMs = (useSession ? session?.cpuTimeMs : metrics?.totalCpuTimeMs) ?? 0;
        const callCount = (useSession ? session?.callCount : metrics?.callCount) ?? 0;
        const maxCallMs = (useSession ? session?.maxCallMs : metrics?.maxCallMs) ?? 0;
        const slowSpikes = (useSession ? session?.slowSpikes : metrics?.slowSpikes) ?? 0;
        const asyncTimeMs = Math.round((useSession ? session?.asyncTimeMs : metrics?.asyncTimeMs) ?? 0) * 10 / 10;
        const activeIntervals = metrics?.activeIntervals.size ?? 0;
        const activeListeners = listenerCountByPlugin.get(pluginName) ?? 0;
        const hookOwnership = RuntimeInterposition.getActiveHooks(pluginName);
        const activeHookLayers = hookOwnership.length;
        const activeResources = activeIntervals + activeListeners + activeHookLayers;
        const lastHeapDeltaMB = metrics?.lastHeapDeltaMB ?? 0;

        const impactScore = calculateImpactScore(cpuMs, slowSpikes, maxCallMs, useSession ? sessionAgeMs : PROFILE_WINDOW_MS);
        const { signals, advisory } = computeAdvisoriesAndSignals(
            cpuMs, slowSpikes, maxCallMs, callCount, activeResources
        );

        const surfaces = (useSession ? session?.surfaces : metrics?.surfaces) ?? {};
        const [hotSurface] = Object.entries(surfaces)
            .sort(([, a], [, b]) => b.totalMs - a.totalMs)[0] ?? [];

        return {
            pluginName,
            totalCpuTimeMs: cpuMs,
            callCount,
            maxCallMs,
            slowSpikes,
            asyncTimeMs,
            activeResources,
            activeIntervals,
            pendingTimeouts: 0,
            animationFrames: 0,
            activeListeners,
            activeHookLayers,
            hookOwnership,
            heapBytes,
            heapMB,
            lastHeapDeltaMB,
            extraRAMMB,
            sampleWindowMs: metrics
                ? Math.min(PROFILE_WINDOW_MS, Math.round(now - metrics.windowStartedAt))
                : 0,
            impactScore,
            signals,
            advisory,
            surfaces,
            hotSurface: hotSurface ?? "No samples",
            snippets: this.getSourceSnippets(pluginName),
            scope,
            sessionTotalCpuTimeMs: Math.round((session?.cpuTimeMs ?? 0) * 10) / 10,
            sessionCallCount: session?.callCount ?? 0,
            sessionMaxCallMs: Math.round((session?.maxCallMs ?? 0) * 10) / 10,
            sessionSlowSpikes: session?.slowSpikes ?? 0,
            sessionAgeSeconds: Math.round(sessionAgeMs / 1000)
        };
    },

    /**
     * Get compiled diagnostic profiles for all monitored plugins
     */
    getAllProfiles(scope: ProfileScope = "window"): PluginProfileData[] {
        const profiles: PluginProfileData[] = [];
        for (const pluginName of metricsRegistry.keys()) {
            profiles.push(this.getProfile(pluginName, scope));
        }
        return profiles;
    },

    /**
     * Reset recorded performance metrics
     */
    resetMetrics() {
        const now = performance.now();
        for (const metrics of metricsRegistry.values()) {
            resetPerformanceWindow(metrics, now, true);
        }
        notifySubscribers(true);
    },

    /**
     * Reset metrics for a single plugin
     */
    resetPluginMetrics(pluginName: string) {
        const metrics = metricsRegistry.get(pluginName);
        if (!metrics) return;
        resetPerformanceWindow(metrics, performance.now(), true);
        notifySubscribers(true);
    },

    /**
     * Subscribe to profiler metric updates
     */
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        heapTrackingEnabled = true;
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) {
                heapTrackingEnabled = false;
                if (notifyTimer) {
                    clearTimeout(notifyTimer);
                    notifyTimer = null;
                }
            }
        };
    }
};

PluginHealth.setActivePluginProvider(() => activeStack.length > 0 ? activeStack[activeStack.length - 1] : null);

// Global inspection binding
if (typeof globalThis !== "undefined") {
    (globalThis as any).__pluginProfiler = PluginProfiler;
}

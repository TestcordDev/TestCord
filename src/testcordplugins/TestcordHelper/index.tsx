/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, sendBotMessage } from "@api/Commands";
import { decoratorsFactories, MemberListDecoratorFactory } from "@api/MemberListDecorators";
import { accessories, MessageAccessoryFactory } from "@api/MessageAccessories";
import { addMessageDecoration, decorationsFactories, MessageDecorationFactory, removeMessageDecoration } from "@api/MessageDecorations";
import { PluginHealth } from "@api/PluginHealth";
import { isPluginEnabled, isPluginRequired, plugins as Plugins, pluginStartTimings, startPlugin, stopPlugin } from "@api/PluginManager";
import { RuntimeInterposition, RuntimeInterpositionPriority } from "@api/RuntimeInterposition";
import { definePluginSettings, Settings, SettingsStore, useSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { BaseText } from "@components/BaseText";
import ErrorBoundary from "@components/ErrorBoundary";
import { WarningIcon } from "@components/Icons";
import { AddonCard } from "@components/settings";
import { ExcludedReasons, PluginDependencyList } from "@components/settings/tabs/plugins";
import { PluginCard } from "@components/settings/tabs/plugins/PluginCard";
import { TooltipContainer } from "@components/TooltipContainer";
import { getRepoSourceUrl } from "@shared/repo";
import { gitHashShort } from "@shared/vencordUserAgent";
import { TESTCORD_GUILD_ID } from "@utils/constants";
import { fetchUserProfile, openUserProfile } from "@utils/discord";
import { buildPronounsWithMarkers } from "@utils/installDate";
import { Logger } from "@utils/Logger";
import { isTestcordOG,sleep, tryOrElse } from "@utils/misc";
import { storeJoinTimestamp } from "@utils/ogBadge";
import { isTestcordModified } from "@utils/testcordIcons";
import { makeCodeblock } from "@utils/text";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Message, User } from "@vencord/discord-types";
import { wreq } from "@webpack";
import { Avatar, Button, ChannelStore, ColorPicker, Constants, FluxDispatcher, GuildMemberStore, GuildStore, MessageActions, RestAPI, SelectedChannelStore, showToast, TextInput, Toasts, Tooltip, useEffect, useMemo, UserProfileStore, UserStore, useStateFromStores } from "@webpack/common";
import { patches as allPatches, patchTimings } from "@webpack/patcher";
import { JSX } from "react";

import { trackFluxHandlerWrapper, wrapFluxHandlers } from "../orchestratorAPI";

const NativeHelper = VencordNative.pluginHelpers.TestcordHelper as PluginNative<typeof import("./native")>;

import plugins, { ExcludedPlugins, PluginMeta } from "~plugins";

import { describeConsoleArg } from "./consoleArgs";
import { installFixDiscordCssExperimental, uninstallFixDiscordCssExperimental } from "./fixDiscordCssExperimental";
import { hexToInt, ICON_COLOR_FALLBACK, IconColorSettingKey, IconColorSettings, intToHex, isIconColorInputValid } from "./iconColors";
import { cleanupTcpAutocomplete, initTcpAutocomplete } from "./tcpAutocomplete";

const logger = new Logger("TestcordHelper");

let prevOnerror: ((...args: any[]) => any) | null = null;
let crashGuardsActive = false;

function crashRejectionHandler(e: PromiseRejectionEvent) {
    e.preventDefault();
    logger.warn("Suppressed unhandled promise rejection:", e.reason);
}

let contentVisibilityStyleEl: HTMLStyleElement | null = null;

function installContentVisibility() {
    if (contentVisibilityStyleEl) return;
    contentVisibilityStyleEl = document.createElement("style");
    contentVisibilityStyleEl.id = "vc-tc-content-visibility";
    // Skip rendering/painting offscreen message rows. contain-intrinsic-size gives
    // the browser a height estimate so the scrollbar stays stable until real height is known.
    contentVisibilityStyleEl.textContent = [
        "[class*=\"messageListItem_\"] {",
        "  content-visibility: auto;",
        "  contain-intrinsic-size: auto 5rem;",
        "}",
    ].join("\n");
    document.head.appendChild(contentVisibilityStyleEl);
    logger.info("Content-visibility optimization enabled.");
}

function uninstallContentVisibility() {
    if (!contentVisibilityStyleEl) return;
    contentVisibilityStyleEl.remove();
    contentVisibilityStyleEl = null;
    logger.info("Content-visibility optimization disabled.");
}

function installCrashGuards() {
    if (crashGuardsActive) return;
    crashGuardsActive = true;
    prevOnerror = window.onerror;
    window.onerror = (_msg, _src, _line, _col, error) => {
        logger.warn("Suppressed unhandled error:", error ?? _msg);
        return true;
    };
    window.addEventListener("unhandledrejection", crashRejectionHandler);
}

function uninstallCrashGuards() {
    if (!crashGuardsActive) return;
    crashGuardsActive = false;
    window.onerror = prevOnerror;
    prevOnerror = null;
    window.removeEventListener("unhandledrejection", crashRejectionHandler);
}

// Discord's Timestamp component formats message dates with Intl. Restored log
// records (e.g. from MessageLogger) can carry invalid dates, and Intl throws
// "RangeError: Invalid time value", killing the whole channel render. This
// wraps the formatters so invalid dates render as "Invalid Date" instead of
// crashing. Valid dates are untouched.
let invalidDateGuardsInstalled = false;
let origDtfFormatDesc: PropertyDescriptor | undefined;
let origDtfFormatToPartsDesc: PropertyDescriptor | undefined;
let origToLocaleString: typeof Date.prototype.toLocaleString | undefined;
let origToLocaleDateString: typeof Date.prototype.toLocaleDateString | undefined;
let origToLocaleTimeString: typeof Date.prototype.toLocaleTimeString | undefined;

function isInvalidDate(this: Date) {
    return !(this instanceof Date) || Number.isNaN(this.getTime());
}

// Intl.DateTimeFormat.prototype.format is an accessor returning a bound
// formatter, so we re-wrap the getter rather than replacing the function.
function installInvalidDateGuards(enabled: boolean) {
    if (enabled) {
        if (invalidDateGuardsInstalled) return;
        invalidDateGuardsInstalled = true;

        const dtfProto = (Intl as any).DateTimeFormat?.prototype;
        origDtfFormatDesc = dtfProto && Object.getOwnPropertyDescriptor(dtfProto, "format");
        if (origDtfFormatDesc?.get) {
            const getBound = origDtfFormatDesc.get;
            Object.defineProperty(dtfProto, "format", {
                configurable: true,
                enumerable: origDtfFormatDesc.enumerable,
                get() {
                    const bound = getBound.call(this);
                    return (...args: any[]) => {
                        try { return bound(...args); }
                        catch (e) { if (e instanceof RangeError) return "Invalid Date"; throw e; }
                    };
                }
            });
        }

        origDtfFormatToPartsDesc = dtfProto && Object.getOwnPropertyDescriptor(dtfProto, "formatToParts");
        if (origDtfFormatToPartsDesc?.value) {
            const orig = origDtfFormatToPartsDesc.value as (...a: any[]) => any;
            Object.defineProperty(dtfProto, "formatToParts", {
                configurable: true,
                enumerable: origDtfFormatToPartsDesc.enumerable,
                writable: true,
                value(...args: any[]) {
                    try { return orig.apply(this, args); }
                    catch (e) { if (e instanceof RangeError) return [{ type: "literal", value: "Invalid Date" }]; throw e; }
                }
            });
        }

        origToLocaleString = Date.prototype.toLocaleString;
        origToLocaleDateString = Date.prototype.toLocaleDateString;
        origToLocaleTimeString = Date.prototype.toLocaleTimeString;
        (Date.prototype as any).toLocaleString = function (this: Date, ...args: any[]) {
            if (isInvalidDate.call(this)) return "Invalid Date";
            try { return (origToLocaleString as any).apply(this, args); }
            catch (e) { if (e instanceof RangeError) return "Invalid Date"; throw e; }
        };
        (Date.prototype as any).toLocaleDateString = function (this: Date, ...args: any[]) {
            if (isInvalidDate.call(this)) return "Invalid Date";
            try { return (origToLocaleDateString as any).apply(this, args); }
            catch (e) { if (e instanceof RangeError) return "Invalid Date"; throw e; }
        };
        (Date.prototype as any).toLocaleTimeString = function (this: Date, ...args: any[]) {
            if (isInvalidDate.call(this)) return "Invalid Date";
            try { return (origToLocaleTimeString as any).apply(this, args); }
            catch (e) { if (e instanceof RangeError) return "Invalid Date"; throw e; }
        };
        return;
    }

    if (!invalidDateGuardsInstalled) return;
    invalidDateGuardsInstalled = false;
    const dtfProto = (Intl as any).DateTimeFormat?.prototype;
    if (dtfProto && origDtfFormatDesc) Object.defineProperty(dtfProto, "format", origDtfFormatDesc);
    if (dtfProto && origDtfFormatToPartsDesc) Object.defineProperty(dtfProto, "formatToParts", origDtfFormatToPartsDesc);
    if (origToLocaleString) Date.prototype.toLocaleString = origToLocaleString;
    if (origToLocaleDateString) Date.prototype.toLocaleDateString = origToLocaleDateString;
    if (origToLocaleTimeString) Date.prototype.toLocaleTimeString = origToLocaleTimeString;
    origDtfFormatDesc = origDtfFormatToPartsDesc = undefined;
    origToLocaleString = origToLocaleDateString = origToLocaleTimeString = undefined;
}

// Harmless Discord-internal errors that spam the console but don't affect functionality.
// Install once on module load so they are suppressed even without preventCrashes enabled.
(function installHarmlessErrorFilters() {
    const isHarmless = (text: string) =>
        (text.includes("EADDRINUSE") && text.includes("6463")) ||
        text.includes("Sentry successfully disabled") ||
        text.includes("NoiseCancellerError") || text.includes("noise-canceller-error") ||
        (text.includes("url parse") && text.includes("libdiscore")) ||
        text.includes("referrals/eligibility") ||
        text.includes("getCurrentUser does not have a value");

    window.addEventListener("error", e => {
        const text = `${e.message} ${String((e as any).error?.message ?? "")} ${String((e as any).error?.stack ?? "")}`;
        if (isHarmless(text)) e.preventDefault();
    }, true);

    window.addEventListener("unhandledrejection", e => {
        const text = String((e.reason as any)?.message ?? e.reason ?? "");
        if (isHarmless(text)) e.preventDefault();
    });

    // Intercept console methods for the same patterns so the Webpack "AVError" etc don't flood.
    // Hot path: every console call in the client runs through here, so never
    // serialize. Only string args and Error message/stack are inspected; objects
    // are skipped (the harmless patterns only ever appear in message text).
    const origError = console.error.bind(console);
    const origWarn = console.warn.bind(console);
    const origLog = console.log.bind(console);
    const wrapConsole = (orig: (...a: any[]) => void) => (...args: any[]) => {
        for (const a of args) {
            let text: string | undefined;
            if (typeof a === "string") text = a;
            else if (a && typeof a === "object") {
                const { message, stack } = a as any;
                if (typeof message === "string" && message) text = message;
                else if (typeof stack === "string" && stack) text = stack;
                else continue;
            } else continue;
            if (isHarmless(text)) return;
        }
        return orig(...args);
    };
    console.error = wrapConsole(origError);
    console.warn = wrapConsole(origWarn);
    console.log = wrapConsole(origLog);

    try {
        const proc = (globalThis as any).process;
        if (proc?.on) {
            const origOn = proc.on.bind(proc);
            // Swallow EADDRINUSE 6463 at process level (Electron main/renderer)
            proc.on("uncaughtException", (err: any) => {
                if (isHarmless(String(err?.message ?? "") + String(err?.stack ?? ""))) return;
                origError(err);
            });
        }
    } catch { }
})();

let origDispatch: ((payload: any) => void) | null = null;
let origSubscribe: ((event: string, handler: (...args: any[]) => void) => void) | null = null;
let disposeDispatch: (() => void) | null = null;
let disposeSubscribe: (() => void) | null = null;
const dispatchStats = new Map<string, { count: number; totalMs: number; maxMs: number; }>();
const pluginDispatchStats = new Map<string, { count: number; totalMs: number; maxMs: number; }>();
let channelSwitchStart = 0;

const SLOW_DISPATCH_MS = 16;
const RECENT_EVENTS_LIMIT = 200;
const recentSlowEvents: Array<{ at: number; type: string; ms: number; plugins: string[]; }> = [];
let pluginFluxMap: Map<string, string[]> | undefined;
const handlerPluginMap = new Map<(...args: any[]) => void, string>();
const handlerWrappers = new Map<(...args: any[]) => void, (...args: any[]) => void>();
/** Whether the wrappers installed by `installDebugInstrumentation` should do their timing work. */
let debugInstrumentationActive = false;

function getPluginFluxMap() {
    if (pluginFluxMap) return pluginFluxMap;
    pluginFluxMap = new Map();
    for (const name in plugins) {
        const { flux } = plugins[name];
        if (!flux) continue;
        for (const eventType in flux) {
            const list = pluginFluxMap.get(eventType) ?? [];
            list.push(name);
            pluginFluxMap.set(eventType, list);
        }
    }
    return pluginFluxMap;
}

function getPluginsForEvent(type: string): string[] {
    return getPluginFluxMap().get(type) ?? [];
}

function buildHandlerPluginMap() {
    handlerPluginMap.clear();
    for (const name in plugins) {
        const { flux } = plugins[name];
        if (!flux) continue;
        for (const eventType in flux) {
            const handler = flux[eventType];
            if (typeof handler !== "function") continue;
            handlerPluginMap.set(handler as (...args: any[]) => void, name);
        }
    }
}

/** Per-plugin milliseconds spent inside each active dispatch frame on the stack. */
const dispatchCostStack: Array<Map<string, number>> = [];

function wrapHandlerTiming(handler: (...args: any[]) => void): (...args: any[]) => void {
    const wrapped = function (this: any, ...args: any[]) {
        // Handlers are wrapped once and stay wrapped, because unwrapping them again is
        // not possible from here: the flux bus owns its subscriber sets, and a handler
        // can reach Discord's dispatcher directly if the bus was stopped in between. That
        // left every plugin paying two performance.now() calls plus three Map operations
        // on every dispatch for the rest of the session. Gating on the flag makes the
        // residue a single boolean test, and it cannot desynchronise the bus.
        if (!debugInstrumentationActive) return handler.apply(this, args);

        const t0 = performance.now();
        try {
            return handler.apply(this, args);
        } finally {
            const dt = performance.now() - t0;
            const plugin = handlerPluginMap.get(handler) ?? "unknown";
            const stat = pluginDispatchStats.get(plugin) ?? { count: 0, totalMs: 0, maxMs: 0 };
            stat.count++;
            stat.totalMs += dt;
            stat.maxMs = Math.max(stat.maxMs, dt);
            pluginDispatchStats.set(plugin, stat);
            const activeCost = dispatchCostStack[dispatchCostStack.length - 1];
            if (activeCost) activeCost.set(plugin, (activeCost.get(plugin) ?? 0) + dt);
        }
    };
    handlerWrappers.set(handler, wrapped);
    trackFluxHandlerWrapper(handler, wrapped);
    return wrapped;
}

/**
 * What a slow dispatch actually cost, per plugin. Listing everything subscribed to the event
 * instead blamed all 36 MESSAGE_CREATE subscribers for time that is mostly Discord's own
 * stores and React, which sent several perf investigations after the wrong plugin.
 */
function describeDispatchBlame(type: string, totalMs: number, costMap: Map<string, number>) {
    if (costMap.size === 0) {
        const subscribed = getPluginsForEvent(type);
        return {
            plugins: subscribed,
            text: subscribed.length
                ? ` — no per-plugin timing (enable debugMode); ${subscribed.length} plugins subscribed`
                : ""
        };
    }

    const measured = [...costMap.entries()]
        .filter(([, ms]) => ms >= 0.5)
        .sort((a, b) => b[1] - a[1]);
    const pluginMs = [...costMap.values()].reduce((a, b) => a + b, 0);
    const top = measured.slice(0, 5).map(([name, ms]) => `${name} ${ms.toFixed(1)}ms`);

    return {
        plugins: measured.map(([name]) => name),
        text: ` — plugins ${pluginMs.toFixed(1)}ms of ${totalMs.toFixed(1)}ms`
            + (top.length ? ` (${top.join(", ")})` : " (none individually significant)")
            + ", rest is Discord"
    };
}

function dumpPatchDiagnostics() {
    const all = PluginHealth.getAll();
    console.group("%c[TestcordHelper] Patch Diagnostics", "color: #ff4f4f; font-weight: bold; font-size: 14px;");
    if (all.size === 0) {
        console.log("%cNo patch failures detected.", "color: #4fff4f;");
    } else {
        let totalFailures = 0;
        for (const [plugin, entry] of all) {
            totalFailures += entry.patchFailures.length;
            console.group(`%c${plugin} (${entry.patchFailures.length} patch failures, ${entry.runtimeErrors.length} runtime errors)`, "color: #ffaa00; font-weight: bold;");
            for (const f of entry.patchFailures) {
                const parts = [`[${f.kind}]`, `find: ${f.find}`];
                if (f.match) parts.push(`match: ${f.match}`);
                if (f.moduleId !== undefined) parts.push(`moduleId: ${String(f.moduleId)}`);
                if (f.error) parts.push(`error: ${f.error}`);
                console.log(parts.join(" | "));
                if (f.sourceContext) console.log(`sourceContext: ${f.sourceContext}`);
            }
            for (const e of entry.runtimeErrors) {
                console.log(`[runtime:${e.source}] ${e.error}`);
            }
            console.groupEnd();
        }
        console.log(`%cTotal: ${all.size} unhealthy plugins, ${totalFailures} patch failures`, "color: #ff4f4f; font-weight: bold;");
    }
    console.log(`Total patches registered: ${allPatches.length}`);
    if (allPatches.length) {
        console.group("Pending patches / missing modules");
        for (const patch of allPatches) {
            console.log(`${patch.plugin} | find: ${String(patch.find)} | replacements: ${(patch.replacement as Array<{ match: string | RegExp; }>).map(r => String(r.match)).join(" ; ")}`);
        }
        console.groupEnd();
    }
    console.groupEnd();
}

function dumpPluginStartTimings() {
    console.group("%cPlugin Startup Timings", "color: #ff4f4f; font-weight: bold;");
    const sorted = [...pluginStartTimings].sort((a, b) => b[1].duration - a[1].duration);
    for (const [plugin, timing] of sorted) {
        console.log(`${plugin}: ${timing.duration.toFixed(2)}ms${timing.success ? "" : " | FAILED"}`);
    }
    console.log(`${sorted.length} plugins | ${sorted.reduce((total, [, timing]) => total + timing.duration, 0).toFixed(2)}ms total`);
    console.groupEnd();
}

function dumpPatchTimings() {
    if (patchTimings.length === 0) {
        console.log("%cNo patch timing data.", "color: #888;");
        return;
    }
    console.group("%cPatch Timings (top 30 slowest)", "color: #ff4f4f; font-weight: bold;");
    const sorted = [...patchTimings].sort((a, b) => b[3] - a[3]).slice(0, 30);
    for (const [plugin, moduleId, match, totalTime] of sorted) {
        console.log(`${plugin} | moduleId ${String(moduleId)} | ${String(match).slice(0, 80)} | ${totalTime.toFixed(2)}ms`);
    }
    console.groupEnd();
}

function dumpDispatchStats() {
    console.warn("%cFlux Dispatch Timings", "color: #ff4f4f; font-weight: bold;");
    if (dispatchStats.size === 0) {
        console.warn("No dispatch data. Enable debug mode and interact with Discord first.");
    } else {
        const sorted = [...dispatchStats.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs);
        for (const [type, stat] of sorted) {
            const avg = stat.totalMs / stat.count;
            const flag = stat.maxMs > 16 ? " !! SLOW" : "";
            console.warn(`${type}: ${stat.count}x | avg ${avg.toFixed(1)}ms | max ${stat.maxMs.toFixed(1)}ms | total ${stat.totalMs.toFixed(1)}ms${flag}`);
        }
    }
    console.warn("%cPer-Plugin Dispatch Timings", "color: #ff4f4f; font-weight: bold;");
    if (pluginDispatchStats.size === 0) {
        console.warn("No per-plugin dispatch data. Enable debug mode and interact with Discord first.");
    } else {
        const sorted = [...pluginDispatchStats.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs);
        for (const [plugin, stat] of sorted) {
            const avg = stat.totalMs / stat.count;
            const flag = stat.maxMs > 16 ? " !! SLOW" : "";
            console.warn(`${plugin}: ${stat.count}x | avg ${avg.toFixed(1)}ms | max ${stat.maxMs.toFixed(1)}ms | total ${stat.totalMs.toFixed(1)}ms${flag}`);
        }
    }
}

function dumpFullReport() {
    const health = [...PluginHealth.getAll()].map(([plugin, entry]) => ({
        plugin,
        patchFailures: entry.patchFailures,
        runtimeErrors: entry.runtimeErrors
    }));
    const snapshot = {
        generatedAt: new Date().toISOString(),
        pluginStartTimings: [...pluginStartTimings].map(([plugin, timing]) => ({ plugin, ...timing })),
        dispatchStats: [...dispatchStats].map(([type, stat]) => ({ type, ...stat, averageMs: stat.totalMs / stat.count })),
        patchTimings: patchTimings.map(([plugin, moduleId, match, duration]) => ({ plugin, moduleId: String(moduleId), match: String(match), duration })),
        pendingPatches: allPatches.map(patch => ({
            plugin: patch.plugin,
            find: String(patch.find),
            matches: (patch.replacement as Array<{ match: string | RegExp; }>).map(replacement => String(replacement.match))
        })),
        health,
        memory: getMemoryUsage()
    };
    console.log("[TestcordHelper] DEBUG_SNAPSHOT " + JSON.stringify(snapshot));
    console.group("%c[TestcordHelper] Full Debug Report", "color: #5865f2; font-weight: bold; font-size: 16px;");
    dumpPatchDiagnostics();
    dumpPluginStartTimings();
    console.warn(`[TestcordHelper] === DISPATCH STATS: ${dispatchStats.size} types, ${pluginDispatchStats.size} plugins ===`);
    try {
        dumpDispatchStats();
    } catch (e) {
        console.warn("[TestcordHelper ERROR] dumpDispatchStats threw:", e);
    }
    try {
        dumpPatchTimings();
    } catch (e) {
        console.warn("[TestcordHelper ERROR] dumpPatchTimings threw:", e);
    }
    console.group("%cMemory", "color: #ff4f4f; font-weight: bold;");
    console.log(getMemoryUsage());
    console.groupEnd();
    console.groupEnd();
}

function installDebugInstrumentation() {
    if (origDispatch) return;

    pluginDispatchStats.clear();
    dispatchStats.clear();
    dumpPatchDiagnostics();
    dumpPatchTimings();
    buildHandlerPluginMap();
    debugInstrumentationActive = true;

    if (!FluxDispatcher?.dispatch) return;
    disposeDispatch = RuntimeInterposition.register({
        owner: "TestcordHelper",
        hook: "fluxDispatch",
        priority: RuntimeInterpositionPriority.DIAGNOSTICS,
        wrap: next => {
            origDispatch = next as (payload: any) => void;
            return function (payload: any) {
                const costMap = new Map<string, number>();
                dispatchCostStack.push(costMap);
                const t0 = performance.now();
                let result: any;
                let dt = 0;
                try {
                    result = next.call(FluxDispatcher, payload);
                } finally {
                    dt = performance.now() - t0;
                    dispatchCostStack.pop();
                }

                const stat = dispatchStats.get(payload.type) ?? { count: 0, totalMs: 0, maxMs: 0 };
                stat.count++;
                stat.totalMs += dt;
                stat.maxMs = Math.max(stat.maxMs, dt);
                dispatchStats.set(payload.type, stat);

                if (dt > SLOW_DISPATCH_MS) {
                    const blame = describeDispatchBlame(payload.type, dt, costMap);
                    recentSlowEvents.push({ at: Date.now(), type: payload.type, ms: Math.round(dt * 10) / 10, plugins: blame.plugins });
                    if (recentSlowEvents.length > RECENT_EVENTS_LIMIT) recentSlowEvents.shift();
                    console.warn(`%c[TestcordHelper] Slow dispatch: %c${payload.type}%c took ${dt.toFixed(1)}ms${blame.text}`, "color: #ff4f4f;", "color: #ffaa00; font-weight: bold;", "color: inherit;");
                }

                if (payload.type === "CHANNEL_SELECT") {
                    channelSwitchStart = t0;
                } else if (channelSwitchStart && payload.type === "LOAD_MESSAGES_SUCCESS") {
                    // Only LOAD_MESSAGES_SUCCESS means "the messages are here". Stopping the clock on
                    // MESSAGE_CREATE measured how long until somebody happened to send a message,
                    // which reported multi-second channel loads that never happened.
                    const elapsed = t0 - channelSwitchStart;
                    logger.info(`Channel load took ${elapsed.toFixed(1)}ms`);
                    channelSwitchStart = 0;
                }

                return result;
            };
        }
    });

    try {
        disposeSubscribe = RuntimeInterposition.register({
            owner: "TestcordHelper",
            hook: "fluxSubscribe",
            priority: RuntimeInterpositionPriority.DIAGNOSTICS,
            wrap: next => {
                origSubscribe = next as (event: string, handler: (...args: any[]) => void) => void;
                return function (event: any, handler: (...args: any[]) => void) {
                    const name = handlerPluginMap.get(handler);
                    if (name && !handlerWrappers.has(handler)) handler = wrapHandlerTiming(handler);
                    return next.call(FluxDispatcher, event, handler);
                };
            }
        });
    } catch (error) {
        disposeDispatch();
        disposeDispatch = null;
        origDispatch = null;
        logger.error("Failed to install debug instrumentation:", error);
        return;
    }

    let wrappedCount = 0;
    try {
        wrapFluxHandlers(handler => {
            const name = handlerPluginMap.get(handler);
            if (name && !handlerWrappers.has(handler)) {
                wrappedCount++;
                return wrapHandlerTiming(handler);
            }
            return handler;
        });
        logger.info(`Wrapped ${wrappedCount} flux handlers via orchestrator API.`);
    } catch (e) {
        logger.error("Failed to wrap orchestrator flux handlers:", e);
    }

    logger.info("Debug instrumentation installed. Tracking dispatches and patch diagnostics. Use /tdebug to dump the full report.");
    showToast("Debug mode enabled. Check console for diagnostics.", Toasts.Type.MESSAGE);
}

function uninstallDebugInstrumentation() {
    disposeDispatch?.();
    disposeSubscribe?.();
    disposeDispatch = null;
    disposeSubscribe = null;
    origDispatch = null;
    origSubscribe = null;

    // Wrappers already swapped into the flux bus stay in place, so flip them inert
    // instead of trying to put the originals back (see wrapHandlerTiming).
    debugInstrumentationActive = false;

    dispatchStats.clear();
    pluginDispatchStats.clear();
    recentSlowEvents.length = 0;
    dispatchCostStack.length = 0;
    handlerPluginMap.clear();
    handlerWrappers.clear();
    channelSwitchStart = 0;
    logger.info("Debug instrumentation removed.");
}

const renderStats = new Map<string, { count: number; totalMs: number; maxMs: number; }>();
// Original render functions keyed by "kind:identifier" so we can restore them.
const renderOriginals = new Map<string, MessageAccessoryFactory | MessageDecorationFactory | MemberListDecoratorFactory>();
let renderInstrumented = false;

function recordRender(key: string, dt: number) {
    const stat = renderStats.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
    stat.count++;
    stat.totalMs += dt;
    stat.maxMs = Math.max(stat.maxMs, dt);
    renderStats.set(key, stat);
}

function wrapRenderFn<T extends (...args: any[]) => any>(key: string, fn: T): T {
    return function (this: any, ...args: any[]) {
        const t0 = performance.now();
        try {
            return fn.apply(this, args);
        } finally {
            recordRender(key, performance.now() - t0);
        }
    } as T;
}

function installRenderInstrumentation() {
    if (renderInstrumented) return;
    renderInstrumented = true;

    // Message accessories: Map<string, { render, position }>
    for (const [id, accessory] of accessories) {
        const key = `accessory:${id}`;
        renderOriginals.set(key, accessory.render);
        accessory.render = wrapRenderFn(key, accessory.render);
    }

    // Message decorations: Map<string, factory>
    for (const [id, factory] of decorationsFactories) {
        const key = `msgDecoration:${id}`;
        renderOriginals.set(key, factory);
        decorationsFactories.set(id, wrapRenderFn(key, factory));
    }

    // Member list decorators: Map<string, { render, onlyIn }>
    for (const [id, decorator] of decoratorsFactories) {
        const key = `memberDecorator:${id}`;
        renderOriginals.set(key, decorator.render);
        decorator.render = wrapRenderFn(key, decorator.render);
    }

    logger.info("Render instrumentation installed on", renderOriginals.size, "render functions.");
}

function uninstallRenderInstrumentation() {
    for (const [key, fn] of renderOriginals) {
        const sep = key.indexOf(":");
        const kind = key.slice(0, sep);
        const id = key.slice(sep + 1);
        if (kind === "accessory") {
            const a = accessories.get(id);
            if (a) a.render = fn as MessageAccessoryFactory;
        } else if (kind === "msgDecoration") {
            decorationsFactories.set(id, fn as MessageDecorationFactory);
        } else if (kind === "memberDecorator") {
            const d = decoratorsFactories.get(id);
            if (d) d.render = fn as MemberListDecoratorFactory;
        }
    }
    renderOriginals.clear();
    renderStats.clear();
    renderInstrumented = false;
}

interface ProfileTheme {
    themeColors?: number[] | null;
}

const ShowCurrentGame = getUserSettingLazy<boolean>("status", "showCurrentGame")!;
const RenderEmbeds = getUserSettingLazy<boolean>("textAndImages", "renderEmbeds")!;

const MESSAGE_LIMIT = 1900;
const MB = 1024 * 1024;

// Second word is optional and only kept when the resolver claims it, so trailing
// prose ("tcp:AntiDelete later") is never swallowed into the link.
const PLUGIN_PREFIX_SOURCE = "testcordplugin|tcp|vencordplugin|vcp|equicordplugin|eqp|plugins?|plg|testcordmodified|tcm";
const PLUGIN_WORD_SOURCE = `(?!https?:\\/\\/|(?:${PLUGIN_PREFIX_SOURCE}|dcp):|[\\\`[<])[^\\s,;\\n\\\`]+`;
const PLUGIN_PATTERN = new RegExp(`(?:^|(?<=\\s))(?:${PLUGIN_PREFIX_SOURCE}):(${PLUGIN_WORD_SOURCE}(?:\\s+${PLUGIN_WORD_SOURCE})?)`, "gi");
const PLUGIN_MATCH_PATTERN = new RegExp(`^(${PLUGIN_PREFIX_SOURCE}):([\\s\\S]+)$`, "i");
const PLUGIN_LINK_PATTERN = /\[([^\]]+)]\(<?https:\/\/(?:github\.com\/TestcordDev\/Testcord\/tree\/main|codeberg\.org\/Testcord\/TestCord\/(?:src\/branch|tree)\/main)\/src\/(?:plugins|equicordplugins|testcordplugins)\/[^>)]+>?\)/gi;
const PLUGIN_CARD_MARKER_PATTERN = new RegExp(`(?:^|(?<=\\s))(?:${PLUGIN_PREFIX_SOURCE}):|(?:github\\.com\\/TestcordDev\\/Testcord\\/tree\\/main|codeberg\\.org\\/Testcord\\/TestCord\\/(?:src\\/branch|tree)\\/main)\\/src\\/(?:plugins|equicordplugins|testcordplugins)\\/`, "i");
const PLUGIN_CODE_PATTERN = /```[\s\S]*?```|``[\s\S]*?``|`[^`]+`/g;
const PLUGIN_REPLACE_PATTERN = new RegExp(
    "```[\\s\\S]*?```|``[\\s\\S]*?``|`[^`]+`|\\[(?:\\\\.|[^\\]\\n])*\\]\\((?:<[^>\\n]*>|[^)\\s]+|\\([^)\\s]*\\))*\\)|<?https?:\\/\\/\\S+|" +
    `(?:^|(?<=\\s))(${PLUGIN_PREFIX_SOURCE}):(${PLUGIN_WORD_SOURCE}(?:\\s+${PLUGIN_WORD_SOURCE})?)`,
    "gi"
);
const PLUGIN_RESOLVE_CACHE_LIMIT = 500;
const pluginResolveCache = new Map<string, ResolvedPlugin | null>();
const USER_PATTERN = /dcp:([^\s,;\n]+)/gi;
const USER_MATCH_PATTERN = /dcp:([^\s,;\n]+)/i;
const USER_LINK_PATTERN = /\[[^\]]+]\(<?https:\/\/discord\.com\/users\/(\d{17,20})>?\)/gi;
const USER_CARD_MARKER_PATTERN = /dcp:|discord\.com\/users\/\d{17,20}/i;
const USER_MENTION_PATTERN = /^<@!?(\d{17,20})>$/;
const USER_ID_PATTERN = /^\d{17,20}$/;
const USER_RESOLVE_CACHE_LIMIT = 500;
const userResolveCache = new Map<string, string | null>();

function IconColorRow({ settingKey }: { settingKey: IconColorSettingKey; }) {
    const { label, description } = IconColorSettings[settingKey];
    const value = settings.store[settingKey] ?? "";

    return (
        <div style={{ display: "grid", gap: 8 }}>
            <BaseText size="md" weight="medium">{label}</BaseText>
            <BaseText size="sm">{description}</BaseText>
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "center" }}>
                <TextInput
                    value={value}
                    placeholder="Theme default"
                    onChange={newValue => settings.store[settingKey] = newValue}
                />
                <ColorPicker
                    color={hexToInt(value) ?? hexToInt(ICON_COLOR_FALLBACK) ?? 0xb5bac1}
                    onChange={color => {
                        if (color != null) settings.store[settingKey] = intToHex(color);
                    }}
                    showEyeDropper={true}
                />
            </div>
        </div>
    );
}

function IconColorSettingsComponent() {
    return (
        <div style={{ display: "grid", gap: 16 }}>
            <BaseText size="lg" weight="bold">Default Plugin Icon Colors</BaseText>
            <BaseText size="sm">Leave a field empty to use Discord's theme color.</BaseText>
            {(Object.keys(IconColorSettings) as IconColorSettingKey[]).map(settingKey => (
                <IconColorRow key={settingKey} settingKey={settingKey} />
            ))}
        </div>
    );
}

interface PluginSearchEntry {
    name: string;
    normalized: string;
    acronym: string;
    searchTerms?: string[];
    description?: string;
    folderName?: string;
}

let pluginSearchData: PluginSearchEntry[] | undefined;
let pluginSearchDataSize = 0;

function round2(n: number) {
    return Math.floor(n * 100) / 100;
}

function getMemoryUsage(): string {
    const mem = (window as any).performance?.memory;
    if (!mem) return "N/A (API blocked)";
    return `${round2(mem.usedJSHeapSize / MB)}MB used / ${round2(mem.totalJSHeapSize / MB)}MB total (limit: ${round2(mem.jsHeapSizeLimit / MB)}MB)`;
}

export const settings = definePluginSettings({
    tcpAutocomplete: {
        type: OptionType.BOOLEAN,
        description: "Show an extend-up autocomplete panel when typing tcp:, vcp:, eqp:, plg:, or tcm: in chat to reference plugins",
        default: true,
        onChange: (val: boolean) => {
            if (val) {
                cancelScheduledAutocomplete();
                initTcpAutocomplete();
            } else {
                cancelScheduledAutocomplete();
                cleanupTcpAutocomplete();
            }
        }
    },
    enableCustomBadges: {
        type: OptionType.BOOLEAN,
        description: "Enable custom testcord badges from tbadges repository",
        default: true,
    },
    pronounsBadge: {
        type: OptionType.BOOLEAN,
        description: "Show the Testcord badge by adding an invisible marker to your pronouns. Turn off to remove it. Never replaces your pronouns.",
        default: true,
    },
    enabledOGIcon: {
        type: OptionType.BOOLEAN,
        description: "Show the OG icon next to the username in chat for users who joined before 2027.",
        default: true,
        onChange(value) {
            if (value) {
                addMessageDecoration("og-icon", ({ message }: { message: any; }) => {
                    const userId = message?.author?.id;
                    if (!userId) return null;
                    if (!isTestcordOG(userId)) return null;
                    return <span className="og-icon" title="OG (joined before 2027)">⚔️</span>;
                });
            } else {
                removeMessageDecoration("og-icon");
            }
        },
    },
    CarefulNetwork: {
        type: OptionType.BOOLEAN,
        description: "Dedupe and briefly cache repeated Testcord plugin network requests.",
        default: false,
    },
    iconColorSettings: {
        type: OptionType.COMPONENT,
        component: IconColorSettingsComponent
    },
    userAreaButtonIconColor: {
        type: OptionType.STRING,
        description: "Default icon color for buttons next to mute, deafen, and settings.",
        default: "",
        hidden: true,
        isValid: isIconColorInputValid
    },
    chatBoxButtonIconColor: {
        type: OptionType.STRING,
        description: "Default icon color for plugin buttons in the chat input.",
        default: "",
        hidden: true,
        isValid: isIconColorInputValid
    },
    topBarButtonIconColor: {
        type: OptionType.STRING,
        description: "Default icon color for plugin buttons in Discord's top title bar.",
        default: "",
        hidden: true,
        isValid: isIconColorInputValid
    },
    headerBarButtonIconColor: {
        type: OptionType.STRING,
        description: "Default icon color for plugin buttons in channel headers.",
        default: "",
        hidden: true,
        isValid: isIconColorInputValid
    },
    performanceMode: {
        type: OptionType.BOOLEAN,
        description: "Show optional performance features. Nothing here is enabled unless its own toggle is on.",
        default: false,
    },
    fixDiscordCssExperimental: {
        type: OptionType.BOOLEAN,
        description: "Remove Discord's experimental debug CSS rules that paint box-shadows on over a thousand elements. Experimental.",
        default: false,
        onChange(value) {
            if (value) installFixDiscordCssExperimental();
            else uninstallFixDiscordCssExperimental();
        }
    },
    performanceCarefulNetwork: {
        type: OptionType.BOOLEAN,
        description: "Use Testcord's request coordinator for supported plugin requests without changing Discord payloads.",
        default: false,
    },
    performanceBoundRequestCache: {
        type: OptionType.BOOLEAN,
        description: "Limit the request coordinator cache and remove expired entries to reduce memory usage.",
        default: false,
    },
    performanceRequestCacheEntries: {
        type: OptionType.SLIDER,
        description: "Maximum request coordinator cache entries when the cache limit is enabled.",
        markers: [50, 100, 250, 500, 1000],
        default: 250,
    },
    performanceDisablePluginCards: {
        type: OptionType.BOOLEAN,
        description: "Do not render Testcord plugin cards under chat messages.",
        default: false,
    },
    disableProfilePopoutEmbeds: {
        type: OptionType.BOOLEAN,
        description: "Do not convert dcp:user shortcuts or render Discord profile cards.",
        default: false,
    },
    useUsernameInProfileLinks: {
        type: OptionType.BOOLEAN,
        description: "Use usernames instead of display names in dcp:user links.",
        default: false,
    },
    performanceCachePluginCards: {
        type: OptionType.BOOLEAN,
        description: "Cache plugin name lookups and skip plugin-card scans for messages that cannot contain plugin links.",
        default: false,
    },
    performanceNetworkOptimizations: {
        type: OptionType.BOOLEAN,
        description: "Reduce network requests across Testcord plugins: share and dedupe repeated message fetches, cache immutable resources, warm up the connection, and parallelize independent requests. No change to what Discord receives.",
        default: false,
    },
    performanceAggressiveNetwork: {
        type: OptionType.BOOLEAN,
        description: "Aggressive network mode for supported plugins (e.g. AutoRedeem skip-precheck and higher concurrency). Faster, but may increase captcha and rate-limit risk. Requires the network optimizations toggle above.",
        default: false,
    },
    orchestrator: {
        type: OptionType.BOOLEAN,
        description: "Enable the performance orchestrator. Coalesces duplicate Flux event subscriptions into a single dispatch and hardens context menu patches so a throwing patch is auto-disabled instead of lagging every right-click. Applies live, no restart needed.",
        default: true,
        onChange(value) {
            const p = Plugins.OrchestratorAPI;
            if (!p) return;
            Settings.plugins.OrchestratorAPI ??= {} as any;
            if (value) {
                Settings.plugins.OrchestratorAPI.enabled = true;
                if (!p.started) startPlugin(p);
            } else {
                if (p.started) stopPlugin(p);
                Settings.plugins.OrchestratorAPI.enabled = false;
            }
        }
    },
    messageCoalesce: {
        type: OptionType.BOOLEAN,
        description: "Batch rapid MESSAGE_CREATE events per-channel: only dispatch the latest message from each channel within a 100ms window. Drastically cuts React re-render storms in busy channels. Applies live, no restart needed.",
        default: true,
        onChange(value) {
            const p = Plugins.OrchestratorAPI;
            if (!p) return;
            Settings.plugins.OrchestratorAPI ??= {} as any;
            if (value) {
                Settings.plugins.OrchestratorAPI.enabled = true;
                Settings.plugins.OrchestratorAPI.messageCoalesce = true;
                if (!p.started) {
                    Settings.plugins.OrchestratorAPI.fluxBus = true;
                    startPlugin(p);
                }
            } else {
                Settings.plugins.OrchestratorAPI.messageCoalesce = false;
            }
        }
    },
    deferredStartup: {
        type: OptionType.BOOLEAN,
        description: "Start UI-only plugins after the client is idle instead of at boot. Only plugins without patches, live event handlers, startup code, or dependents qualify. Loggers and core features always start immediately. Needs a reload to apply.",
        default: false,
        restartNeeded: true,
    },
    bigChatMode: {
        type: OptionType.BOOLEAN,
        description: "Enable a bundle of aggressive optimizations for large busy servers: freeze member list, force passive scroll listeners, disable unread badge DOM updates, optimize chat input, apply paint containment to message attachments, and skip react-spring animations. Reload recommended.",
        default: false,
        onChange(value) {
            const p = Plugins.TestcordOptimizer;
            Settings.plugins.TestcordOptimizer ??= {} as any;
            const op = Settings.plugins.TestcordOptimizer;
            if (!op) return;
            op.freezeMemberList = value;
            op.forcePassiveListeners = value;
            op.disableUnreadBadges = value;
            op.optimizeChatInput = value;
            op.optimizeLargeAttachments = value;
            op.containAttachmentImages = value;
            op.disableSpringAnimations = value;
            if (value && p && !p.started) {
                Settings.plugins.TestcordOptimizer.enabled = true;
                startPlugin(p);
            }
        }
    },
    preventCrashes: {
        type: OptionType.BOOLEAN,
        description: "Swallow all unhandled errors and promise rejections to keep Discord running no matter what. Errors are logged to console instead of crashing. Applies live, no restart needed.",
        default: false,
        onChange(value) {
            if (value) installCrashGuards();
            else uninstallCrashGuards();
        }
    },
    guardInvalidDates: {
        type: OptionType.BOOLEAN,
        description: "Stop stale/invalid timestamps (e.g. restored message logs) from crashing Discord's timestamp renderer. Leaves valid dates unchanged. Applies live.",
        default: true,
        onChange(value) {
            installInvalidDateGuards(value);
        }
    },
    debugMode: {
        type: OptionType.BOOLEAN,
        description: "Log broken patches and slow Flux dispatches. This can reduce performance and should only be enabled temporarily.",
        default: false,
        onChange(value) {
            if (value) installDebugInstrumentation();
            else uninstallDebugInstrumentation();
        }
    },
    liveFix: {
        type: OptionType.BOOLEAN,
        description: "Start a local HTTP server (port 18963) for opencode to search webpack modules, read source code, and test patch patterns in real time.",
        default: false,
        onChange(value) {
            liveFixDesired = value;
            if (value) void startLiveFixServer();
            else {
                void stopLiveFixServer();
                uninstallLoafRecorder();
            }
        }
    },
    liveFixRequireToken: {
        type: OptionType.BOOLEAN,
        description: "Require the per-session auth token on LiveFix requests. Leave this on unless your tooling cannot send it.",
        default: true
    },
    splitPluginNames: {
        type: OptionType.BOOLEAN,
        description: "Split plugin names in the Plugins tab for readability (e.g., PanelLayout → Panel Layout). Disable to show raw names.",
        default: true,
    },
    configFolder: {
        type: OptionType.SELECT,
        description: "Choose whether Testcord uses one shared config folder or separate folders per Discord client variant. Requires a restart.",
        options: [
            { label: "Shared (single TestCord folder)", value: "shared", default: true },
            { label: "Per-client (testcord-stable, testcord-ptb, ...)", value: "per-client" },
        ],
        restartNeeded: true,
    },
    customConfigDir: {
        type: OptionType.STRING,
        description: "Optional custom config folder name. When set, it overrides the shared/per-client selection above. Requires a restart.",
        default: "",
        placeholder: "testcord-custom",
        restartNeeded: true,
        isValid(value: string) {
            const name = value.trim();
            if (!name) return true;
            if (name.includes("\0")) return false;
            if (name.split(/[\\/]/).some(part => part === ".." || part === "." || part === ""))
                return "Folder names cannot contain path traversal segments (e.g. '..')";
            if (name.length > 255) return "Folder name is too long";
            return true;
        },
    },
});

function isPerformanceEnabled() {
    return settings.store.performanceMode === true;
}

function getPluginSearchData() {
    // Rebuild when the plugin set changes (userplugins can load at runtime).
    // Same-count swaps leave harmless stale entries: unknown names fall through
    // to the "not on this version" card, exactly like a failed lookup.
    const size = Object.keys(plugins).length;
    if (!pluginSearchData || pluginSearchDataSize !== size) {
        pluginSearchDataSize = size;
        pluginSearchData = Object.keys(plugins).map(name => ({
            name,
            normalized: name.toLowerCase().replace(/\s+/g, ""),
            acronym: name.match(/[A-Z]/g)?.join("").toLowerCase() ?? "",
            searchTerms: plugins[name].searchTerms?.map(t => t.toLowerCase()),
            description: plugins[name].description?.toLowerCase(),
            folderName: PluginMeta[name]?.folderName ?? "",
        }));
    }

    return pluginSearchData;
}

let depMapCache: Record<string, string[]> | null = null;
let depMapCacheSize = 0;

function getDepMap() {
    // Built once per plugin set, not once per chat card. Previously every card
    // mentioning a plugin re-walked all plugins and their dependencies.
    const size = Object.keys(plugins).length;
    if (!depMapCache || depMapCacheSize !== size) {
        const o = {} as Record<string, string[]>;
        for (const plugin in plugins) {
            const deps = plugins[plugin].dependencies;
            if (deps) {
                for (const dep of deps) {
                    o[dep] ??= [];
                    o[dep].push(plugin);
                }
            }
        }
        depMapCache = o;
        depMapCacheSize = size;
    }
    return depMapCache;
}

function getClient() {
    if (IS_DISCORD_DESKTOP) return `Discord Desktop v${DiscordNative.app.getVersion()}`;
    if (IS_VESKTOP) return `Vesktop v${VesktopNative.app.getVersion()}`;
    if (IS_EQUIBOP) {
        const hash = tryOrElse(() => VesktopNative.app.getGitHash?.(), null);
        const dev = tryOrElse(() => VesktopNative.app.isDevBuild?.(), false);
        const spoof = tryOrElse(() => VesktopNative.app.getPlatformSpoofInfo?.(), null);
        return `Equibop v${VesktopNative.app.getVersion()} [${hash?.slice(0, 7) ?? "?"}]${dev ? " DEV" : ""}${spoof?.spoofed ? ` (spoof: ${spoof.originalPlatform})` : ""}`;
    }
    if ("legcord" in window) return `LegCord v${(window as any).legcord.version}`;
    if ("goofcord" in window) return `GoofCord v${(window as any).goofcord.version}`;
    return typeof (window as any).unsafeWindow !== "undefined" ? "UserScript" : "Web";
}

async function buildDebugReport() {
    const { RELEASE_CHANNEL } = (window as any).GLOBAL_ENV;
    const client = getClient();
    const user = UserStore.getCurrentUser();
    const platform = IS_DISCORD_DESKTOP ? "Windows" : IS_WEB ? "Web" : "Unknown";

    const info = {
        Testcord: `v${(globalThis as any).VERSION} • ${gitHashShort} — ${Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format((globalThis as any).BUILD_TIMESTAMP)}`,
        Client: `${RELEASE_CHANNEL} ~ ${client}`,
        Platform: platform,
        "JS Memory": getMemoryUsage(),
    };

    const problematic = ["NoRPC", "NoProfileThemes", "NoMosaic", "NoRoleHeaders", "Ingtoninator", "NeverPausePreviews", "IdleAutoRestart"].filter(isPluginEnabled).sort();

    const flags = {
        "Activity Sharing Disabled": tryOrElse(() => !ShowCurrentGame.getSetting(), false),
        "Link Embeds Disabled": tryOrElse(() => !RenderEmbeds.getSetting(), false),
        "TestCord DevBuild": !IS_STANDALONE,
        "Equibop DevBuild": IS_EQUIBOP && tryOrElse(() => VesktopNative.app.isDevBuild?.(), false),
        "Platform Spoofed": (IS_EQUIBOP && tryOrElse(() => VesktopNative.app.getPlatformSpoofInfo?.(), null)?.spoofed) ?? false,
        ">2 Weeks Outdated": (globalThis as any).BUILD_TIMESTAMP < Date.now() - 12096e5,
    };

    let out = `>>> ${Object.entries(info).map(([k, v]) => `**${k}**: ${v}`).join("\n")}`;
    const activeFlags = Object.entries(flags).filter(([, v]) => v).map(([k]) => `\u26a0\ufe0f ${k}`).join("\n");
    if (activeFlags) out += "\n" + activeFlags;
    if (problematic.length) out += `\n\n**Potentially Problematic Plugins**: ${problematic.join(", ")}\n-# note, those plugins are just common issues and might not be the problem`;
    if (user) out += `\n\n**User**: ${user.username}#${user.discriminator} (\`${user.id}\`)`;

    return out.trim();
}

function chunkByLines(text: string, limit: number): string[] {
    const lines = text.split("\n");
    const chunks: string[] = [];
    let current: string[] = [];
    let currentLen = 0;

    for (const line of lines) {
        const addedLen = currentLen + (current.length ? 1 : 0) + line.length;
        if (addedLen > limit && current.length) {
            chunks.push(current.join("\n"));
            current = [line];
            currentLen = line.length;
        } else {
            current.push(line);
            currentLen = addedLen;
        }
    }
    if (current.length) chunks.push(current.join("\n"));
    return chunks;
}

async function sendMessage(channelId: string, content: string) {
    MessageActions.sendMessage(channelId, { content, invalidEmojis: [] }, undefined, {});
    await sleep(1000);
}

async function sendDebugReport() {
    const channelId = SelectedChannelStore.getChannelId();
    if (!channelId) {
        showToast("No channel selected. Open a text channel first.", Toasts.Type.FAILURE);
        return;
    }
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || ![0, 1, 3].includes(channel.type)) {
        showToast("Cannot send messages in this channel type.", Toasts.Type.FAILURE);
        return;
    }

    const report = await buildDebugReport();

    if (report.length > MESSAGE_LIMIT) {
        const chunks = chunkByLines(report, MESSAGE_LIMIT);
        for (let i = 0; i < chunks.length; i++) {
            await sendMessage(channelId, `**Debug Report [${i + 1}/${chunks.length}]**\n${chunks[i]}`);
        }
    } else {
        await sendMessage(channelId, report);
    }

    const isApi = (name: string) => name.endsWith("API") || plugins[name]?.required;
    const enabled = Object.keys(PluginMeta).filter(p => isPluginEnabled(p) && !isApi(p));
    const stock = enabled.filter(p => !PluginMeta[p].userPlugin).sort();
    const user = enabled.filter(p => PluginMeta[p].userPlugin).sort();

    for (const [header, list] of [
        [`**Enabled Stock Plugins (${stock.length}):**`, stock],
        [`**Enabled User Plugins (${user.length}):**`, user],
    ] as const) {
        if (!list.length) continue;
        const max = MESSAGE_LIMIT - header.length - makeCodeblock("").length;
        let batch: string[] = [];
        let batchLen = 0;
        for (const name of list) {
            const piece = name + ", ";
            if (batchLen + piece.length > max && batch.length) {
                await sendMessage(channelId, `${header}\n${makeCodeblock(batch.join(", "))}`);
                batch = [name];
                batchLen = name.length;
            } else {
                batch.push(name);
                batchLen += piece.length;
            }
        }
        if (batch.length) await sendMessage(channelId, `${header}\n${makeCodeblock(batch.join(", "))}`);
    }

    showToast("Debug report sent!", Toasts.Type.SUCCESS);
}

function ChatPluginCard({ pluginName, description }: { pluginName: string; description?: string; }) {
    // Memoize the key array: a fresh literal resubscribes to the settings store
    // on every render, churning subscriptions for every card in chat.
    const settingsKey = `plugins.${pluginName ?? ""}.enabled` as `plugins.${string}.enabled`;
    const settingsKeys = useMemo(() => [settingsKey], [settingsKey]);
    useSettings(settingsKeys);

    if (!pluginName) return null;

    const p = plugins[pluginName];
    const excludedPlugin = ExcludedPlugins[pluginName];

    if (excludedPlugin || !p) {
        const toolTipText = excludedPlugin
            ? `${pluginName} is only available on the ${ExcludedReasons[ExcludedPlugins[pluginName]]}`
            : "This plugin is not on this version of Testcord. Try updating!";

        const card = (
            <AddonCard
                name={pluginName}
                description={description || toolTipText}
                enabled={false}
                setEnabled={() => { }}
                disabled={true}
                infoButton={<WarningIcon />}
            />
        );

        return description
            ? <TooltipContainer text={toolTipText}>{card}</TooltipContainer>
            : card;
    }

    const onRestartNeeded = () => showToast("A restart is required for the change to take effect!");

    const depMap = getDepMap();

    const required = isPluginRequired(pluginName);
    const dependents = depMap[p.name]?.filter(d => isPluginEnabled(d));

    if (required) {
        const tooltipText = p.required || !dependents.length
            ? "This plugin is required for Testcord to function."
            : <PluginDependencyList deps={dependents} />;

        return (
            <Tooltip text={tooltipText} key={p.name}>
                {({ onMouseLeave, onMouseEnter }) =>
                    <PluginCard
                        key={p.name}
                        onMouseLeave={onMouseLeave}
                        onMouseEnter={onMouseEnter}
                        onRestartNeeded={onRestartNeeded}
                        plugin={p}
                        disabled
                    />
                }
            </Tooltip>
        );
    }

    return (
        <PluginCard
            key={p.name}
            onRestartNeeded={onRestartNeeded}
            plugin={p}
        />
    );
}

function getCategoryFolders(prefix?: string): string[] | undefined {
    if (!prefix) return undefined;
    const lower = prefix.toLowerCase();
    if (lower === "tcp" || lower === "testcordplugin") return ["src/testcordplugins/"];
    if (lower === "vcp" || lower === "vencordplugin") return ["src/plugins/"];
    if (lower === "eqp" || lower === "equicordplugin") return ["src/equicordplugins/"];
    if (lower === "plg" || lower === "plugin" || lower === "plugins") return ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"];
    if (lower === "tcm" || lower === "testcordmodified") return ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"];
    return undefined;
}

// "words" is how many leading words of the query actually formed the name, so
// callers can leave trailing prose alone ("tcp:AntiDelete later" must only link
// "tcp:AntiDelete").
interface ResolvedPlugin {
    name: string;
    words: number;
}

function resolvePluginName(search: string, prefix?: string): ResolvedPlugin | undefined {
    // Always the cached path: the uncached scan lowercased every plugin name,
    // description and searchTerms per message, which dominated accessory cost in
    // busy channels. Matching semantics are identical to the old scan.
    const cacheKey = `${prefix ? prefix.toLowerCase() + ":" : ""}${search.toLowerCase()}`;
    if (pluginResolveCache.has(cacheKey)) return pluginResolveCache.get(cacheKey) ?? undefined;

    const resolved = resolvePluginNameCached(search, prefix);
    pluginResolveCache.set(cacheKey, resolved ?? null);
    if (pluginResolveCache.size > PLUGIN_RESOLVE_CACHE_LIMIT) {
        const oldest = pluginResolveCache.keys().next().value;
        if (oldest !== undefined) pluginResolveCache.delete(oldest);
    }

    return resolved;
}

function resolvePluginNameCached(search: string, prefix?: string): ResolvedPlugin | undefined {
    const categoryFolders = getCategoryFolders(prefix);
    const allData = getPluginSearchData();
    const words = search.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return undefined;

    const findInData = (data: PluginSearchEntry[]) => {
        for (let i = words.length; i > 0; i--) {
            const query = words.slice(0, i).join(" ").replace(/[.!?)]*$/, "").toLowerCase();
            const normalizedQuery = query.replace(/\s+/g, "");
            if (!normalizedQuery) continue;

            const pluginName = data.find(p => p.normalized === normalizedQuery)?.name
                ?? data.find(p => p.normalized.startsWith(normalizedQuery))?.name
                ?? data.find(p => p.acronym.includes(normalizedQuery))?.name
                ?? data.find(p => p.normalized.includes(normalizedQuery))?.name
                ?? data.find(p => p.searchTerms?.some(t => t.includes(query)))?.name;

            if (pluginName) return { name: pluginName, words: i };
        }
    };

    if (categoryFolders) {
        const isModifiedPrefix = prefix?.toLowerCase() === "tcm" || prefix?.toLowerCase() === "testcordmodified";
        const categoryData = allData.filter(p => {
            const folder = p.folderName;
            if (!folder || !categoryFolders.some(f => folder.startsWith(f))) return false;
            if (isModifiedPrefix) return isTestcordModified(plugins[p.name], folder);
            return true;
        });
        const matched = findInData(categoryData);
        if (matched) return matched;
    }

    return findInData(allData);
}

function getPluginLink(pluginName: string) {
    const folderName = PluginMeta[pluginName]?.folderName;
    return folderName ? getRepoSourceUrl(folderName) : undefined;
}

function getDisplayName(user: User) {
    return settings.store.useUsernameInProfileLinks ? user.username : user.globalName || user.username;
}

function getUserSubtitle(user: User) {
    return user.discriminator === "0" ? `@${user.username}` : user.tag;
}

function escapeLinkLabel(label: string) {
    return label.replaceAll("\\", "\\\\").replaceAll("]", "\\]").replaceAll("[", "\\[");
}

let cachedUserList: User[] | null = null;
let cachedUserListAt = 0;

function getCachedUsers() {
    // Object.values over the whole user store per lookup copied thousands of
    // entries per message in busy servers. Reuse the snapshot briefly instead.
    const now = Date.now();
    if (cachedUserList && now - cachedUserListAt < 2000) return cachedUserList;
    const users = (UserStore as typeof UserStore & { getUsers?: () => Record<string, User>; }).getUsers?.();

    cachedUserList = users ? Object.values(users) : [];
    cachedUserListAt = now;
    return cachedUserList;
}

function cacheUserResolve(key: string, id: string | null) {
    userResolveCache.set(key, id);
    if (userResolveCache.size > USER_RESOLVE_CACHE_LIMIT) {
        const oldest = userResolveCache.keys().next().value;
        if (oldest !== undefined) userResolveCache.delete(oldest);
    }
}

function resolveUser(search: string) {
    const query = search.trim().replace(/[.!?)]*$/, "");
    if (!query) return;

    const mentionId = USER_MENTION_PATTERN.exec(query)?.[1];
    const userId = mentionId ?? (USER_ID_PATTERN.test(query) ? query : undefined);

    if (userId) return UserStore.getUser(userId) ?? undefined;

    const cacheKey = query.toLowerCase();
    if (userResolveCache.has(cacheKey)) {
        const cachedId = userResolveCache.get(cacheKey);
        return cachedId ? UserStore.getUser(cachedId) ?? undefined : undefined;
    }

    const users = getCachedUsers();
    const user = users.find(user => user.username.toLowerCase() === cacheKey || user.globalName?.toLowerCase() === cacheKey || user.tag.toLowerCase() === cacheKey)
        ?? users.find(user => user.username.toLowerCase().startsWith(cacheKey) || user.globalName?.toLowerCase().startsWith(cacheKey) || user.tag.toLowerCase().startsWith(cacheKey))
        ?? users.find(user => user.username.toLowerCase().includes(cacheKey) || user.globalName?.toLowerCase().includes(cacheKey) || user.tag.toLowerCase().includes(cacheKey));

    // Cache misses too: an unknown dcp: name previously re-scanned the whole
    // user store on every message that mentioned it.
    cacheUserResolve(cacheKey, user?.id ?? null);

    return user;
}

function getUserLink(user: User) {
    return `https://discord.com/users/${user.id}`;
}

function colorToHex(color: number) {
    return `#${color.toString(16).padStart(6, "0")}`;
}

function getColorBrightness(color: number) {
    const red = (color >> 16) & 0xff;
    const green = (color >> 8) & 0xff;
    const blue = color & 0xff;

    return (red * 299 + green * 587 + blue * 114) / 1000;
}

function darkenColor(color: number) {
    const red = Math.round(((color >> 16) & 0xff) * 0.65);
    const green = Math.round(((color >> 8) & 0xff) * 0.65);
    const blue = Math.round((color & 0xff) * 0.65);

    return colorToHex((red << 16) | (green << 8) | blue);
}

const fetchingProfiles = new Set<string>();

function getProfileCardTheme(profile: ProfileTheme | undefined) {
    const colors = profile?.themeColors?.filter(color => Number.isFinite(color)) ?? [];

    if (colors.length >= 2) {
        const averageBrightness = colors.reduce((total, color) => total + getColorBrightness(color), 0) / colors.length;
        const darkText = averageBrightness >= 160;

        return {
            background: `linear-gradient(135deg, ${colorToHex(colors[0])}, ${colorToHex(colors[1])})`,
            border: darkenColor(colors[0]),
            text: darkText ? "#111214" : "#fff",
            muted: darkText ? "rgba(17, 18, 20, 0.72)" : "rgba(255, 255, 255, 0.78)",
            shadow: darkText ? "none" : "0 1px 2px rgb(0 0 0 / 45%)",
        };
    }

    return {
        background: "var(--background-secondary)",
        border: "var(--background-modifier-accent)",
        text: "var(--text-default)",
        muted: "var(--text-muted)",
        shadow: "none",
    };
}

function ChatProfileCard({ user }: { user: User; }) {
    const profile = useStateFromStores([UserProfileStore], () => UserProfileStore.getUserProfile(user.id) as ProfileTheme | undefined, [user.id]);
    const displayName = user.globalName || user.username;
    const cardTheme = getProfileCardTheme(profile);

    useEffect(() => {
        // Dedupe in-flight fetches: the same mentioned user can render in many
        // messages at once, and each card previously fired its own fetch.
        if (!profile && !user.bot && !fetchingProfiles.has(user.id)) {
            fetchingProfiles.add(user.id);
            void fetchUserProfile(user.id).catch(() => { }).finally(() => fetchingProfiles.delete(user.id));
        }
    }, [profile, user.bot, user.id]);

    return (
        <div style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: 12,
            borderRadius: 8,
            background: cardTheme.background,
            border: `1px solid ${cardTheme.border}`,
            minWidth: 280,
            maxWidth: 420,
            boxShadow: "0 2px 8px rgb(0 0 0 / 18%)",
        }}>
            <Avatar
                src={user.getAvatarURL(null, 80, true)}
                size="SIZE_56"
            />
            <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, color: cardTheme.text, textShadow: cardTheme.shadow, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {displayName}
                </div>
                <div style={{ color: cardTheme.muted, textShadow: cardTheme.shadow, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {getUserSubtitle(user)}
                </div>
                <div style={{ color: cardTheme.muted, textShadow: cardTheme.shadow, fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {user.id}
                </div>
            </div>
            <Button
                size={Button.Sizes.SMALL}
                onClick={() => openUserProfile(user.id)}
            >
                Profile
            </Button>
        </div>
    );
}

function replacePluginAliases(content: string) {
    return content.replace(PLUGIN_REPLACE_PATTERN, (match, prefix?: string, query?: string) => {
        if (!prefix || !query) return match;

        const resolved = resolvePluginName(query, prefix);
        if (!resolved) return match;

        const link = getPluginLink(resolved.name);
        if (!link) return match;

        let endIdx = query.length;
        const wordRe = /\S+/g;
        for (let i = 0; i < resolved.words; i++) {
            const tok = wordRe.exec(query);
            if (!tok) break;
            endIdx = tok.index + tok[0].length;
        }
        const consumed = query.slice(0, endIdx);
        const trailing = consumed.match(/[.!?)]*$/)?.[0] ?? "";
        const rest = query.slice(endIdx);

        return `[${resolved.name}](<${link}>)${trailing}${rest}`;
    });
}

function replaceUserAliases(content: string) {
    if (settings.store.disableProfilePopoutEmbeds) return content;

    return content.replace(USER_PATTERN, match => {
        const [, query] = USER_MATCH_PATTERN.exec(match) ?? [];
        const user = query ? resolveUser(query) : undefined;

        if (!user) return match;

        return `[${escapeLinkLabel(getDisplayName(user))}](<${getUserLink(user)}>)${query?.match(/[.!?)]*$/)?.[0] ?? ""}`;
    });
}

function replaceAliases(content: string) {
    return replaceUserAliases(replacePluginAliases(content));
}

const PluginCards = ErrorBoundary.wrap(function PluginCards({ message }: { message: Message; }) {
    if (isPerformanceEnabled() && settings.store.performanceDisablePluginCards) return null;
    const content = message.content.replace(PLUGIN_CODE_PATTERN, match => " ".repeat(match.length));
    if (!PLUGIN_CARD_MARKER_PATTERN.test(content)) return null;

    const seenPlugins = new Set<string>();
    const pluginCards: JSX.Element[] = [];

    PLUGIN_PATTERN.lastIndex = 0;

    let match;
    while ((match = PLUGIN_PATTERN.exec(content)) !== null) {
        const [, prefix, pluginNameFromMessage] = PLUGIN_MATCH_PATTERN.exec(match[0]) ?? [];
        const actualPluginName = pluginNameFromMessage ? resolvePluginName(pluginNameFromMessage, prefix)?.name : undefined;
        const pluginName = actualPluginName || pluginNameFromMessage;

        if (!pluginName || seenPlugins.has(pluginName)) continue;
        seenPlugins.add(pluginName);

        pluginCards.push(
            <ChatPluginCard
                key={pluginName}
                pluginName={pluginName}
            />
        );
    }

    PLUGIN_LINK_PATTERN.lastIndex = 0;

    while ((match = PLUGIN_LINK_PATTERN.exec(content)) !== null) {
        const pluginNameFromMessage = match[1]?.trim();
        const actualPluginName = pluginNameFromMessage ? resolvePluginName(pluginNameFromMessage)?.name : undefined;
        const pluginName = actualPluginName || pluginNameFromMessage;

        if (!pluginName || seenPlugins.has(pluginName)) continue;
        seenPlugins.add(pluginName);

        pluginCards.push(
            <ChatPluginCard
                key={pluginName}
                pluginName={pluginName}
            />
        );
    }

    if (pluginCards.length === 0) return null;

    return (
        <div className="vc-plugins-management-cards vc-plugins-grid" style={{ marginTop: "0px" }}>
            {pluginCards}
        </div>
    );
}, { noop: true });

const ProfileCards = ErrorBoundary.wrap(function ProfileCards({ message }: { message: Message; }) {
    if (settings.store.disableProfilePopoutEmbeds) return null;
    if (!USER_CARD_MARKER_PATTERN.test(message.content)) return null;

    const seenUsers = new Set<string>();
    const profileCards: JSX.Element[] = [];

    USER_PATTERN.lastIndex = 0;

    let match;
    while ((match = USER_PATTERN.exec(message.content)) !== null) {
        const user = match[1] ? resolveUser(match[1].trim()) : undefined;

        if (!user || seenUsers.has(user.id)) continue;
        seenUsers.add(user.id);

        profileCards.push(
            <ChatProfileCard
                key={user.id}
                user={user}
            />
        );
    }

    USER_LINK_PATTERN.lastIndex = 0;

    while ((match = USER_LINK_PATTERN.exec(message.content)) !== null) {
        const user = match[1] ? UserStore.getUser(match[1]) : undefined;

        if (!user || seenUsers.has(user.id)) continue;
        seenUsers.add(user.id);

        profileCards.push(
            <ChatProfileCard
                key={user.id}
                user={user}
            />
        );
    }

    if (profileCards.length === 0) return null;

    return (
        <div style={{ display: "grid", gap: 8, marginTop: 0 }}>
            {profileCards}
        </div>
    );
}, { noop: true });

let liveFixInterval: ReturnType<typeof setTimeout> | null = null;
let liveFixStartPromise: Promise<void> | null = null;
let liveFixGeneration = 0;
let liveFixDesired = false;
let autocompleteScheduled: number | null = null;
let autocompleteUsesIdleCallback = false;

function cancelScheduledAutocomplete() {
    if (autocompleteScheduled === null) return;
    if (autocompleteUsesIdleCallback) {
        (window as any).cancelIdleCallback?.(autocompleteScheduled);
    } else {
        clearTimeout(autocompleteScheduled);
    }
    autocompleteScheduled = null;
}

interface LiveFixRequest {
    id: string;
    action: "search" | "readModule" | "eval" | "testPattern" | "listPending" | "patchHealth"
    | "dispatchStats" | "slowEvents" | "pluginTimings" | "patchTimings" | "memory" | "profile" | "reset"
    | "consoleDump" | "loaf" | "hoverProbe";
    query?: string;
    moduleId?: number;
    code?: string;
    pattern?: string;
    flags?: string;
    limit?: number;
    pluginLimit?: number;
}

// Circular console buffer — last 500 entries, each with level, text, and timestamp
const CONSOLE_BUF_MAX = 500;
const consoleBuf: Array<{ level: string; msg: string; time: number; }> = [];
let origConsole: Record<string, (...args: any[]) => void> = {};
let consoleOverridesInstalled = false;

interface LoafScript {
    dur: number;
    invoker: string;
    src: string;
    fn: string;
}

interface LoafFrame {
    dur: number;
    blocking: number;
    scripts: LoafScript[];
}

const LOAF_BUF_MAX = 40;
const loafBuf: LoafFrame[] = [];
let loafObserver: PerformanceObserver | null = null;
let loafObserverInstalled = false;

function installLoafRecorder() {
    if (loafObserverInstalled || typeof PerformanceObserver === "undefined") return;
    interface LoafEntry extends PerformanceEntry {
        scripts?: Array<{
            duration: number;
            invokerType?: string;
            invoker?: string;
            sourceURL?: string;
            sourceFunctionName?: string;
        }>;
        blockingDuration?: number;
    }
    try {
        const observer = new PerformanceObserver(list => {
            for (const entry of list.getEntries() as LoafEntry[]) {
                const scripts = (entry.scripts ?? [])
                    .map(s => ({
                        dur: Math.round(s.duration),
                        invoker: s.invokerType && s.invoker ? `${s.invokerType}:${String(s.invoker).slice(0, 80)}` : "",
                        src: (s.sourceURL || "").split("/").pop() + ":" + (s.sourceFunctionName || ""),
                        fn: ""
                    }))
                    .sort((a, b) => b.dur - a.dur)
                    .slice(0, 6);
                loafBuf.push({
                    dur: Math.round(entry.duration),
                    blocking: Math.round(entry.blockingDuration ?? 0),
                    scripts
                });
                if (loafBuf.length > LOAF_BUF_MAX) loafBuf.shift();
            }
        });
        observer.observe({ type: "long-animation-frame", durationThreshold: 50 } as PerformanceObserverInit);
        loafObserver = observer;
        loafObserverInstalled = true;
    } catch {
        // Long Animation Frames API unavailable on this Chromium
    }
}

function uninstallLoafRecorder() {
    loafObserver?.disconnect();
    loafObserver = null;
    loafObserverInstalled = false;
    loafBuf.length = 0;
}

function installConsoleCapture() {
    if (consoleOverridesInstalled) return;
    consoleOverridesInstalled = true;

    const levels = ["log", "warn", "error", "info", "debug"];
    for (const level of levels) {
        origConsole[level] = (console as any)[level].bind(console);
        (console as any)[level] = function (...args: any[]) {
            const msg = args.map(describeConsoleArg).join(" ").slice(0, 2000);
            consoleBuf.push({ level, msg, time: Date.now() });
            if (consoleBuf.length > CONSOLE_BUF_MAX) consoleBuf.shift();
            return origConsole[level](...args);
        };
    }
}

function uninstallConsoleCapture() {
    if (!consoleOverridesInstalled) return;
    consoleOverridesInstalled = false;
    for (const level of Object.keys(origConsole)) {
        (console as any)[level] = origConsole[level];
    }
    origConsole = {};
}

function handleLiveFixRequest(req: LiveFixRequest): any {
    const { id, action } = req;

    try {
        switch (action) {
            case "search": {
                if (!req.query) return { id, error: "Missing query" };
                const factories = wreq?.m;
                if (!factories) return { id, error: "Webpack factories not available" };

                const results: Array<{ id: number; snippet: string; }> = [];
                const query = req.query.toLowerCase();

                for (const moduleId in factories) {
                    const src = String(factories[moduleId]);
                    const at = src.toLowerCase().indexOf(query);
                    if (at === -1) continue;

                    results.push({ id: Number(moduleId), snippet: src.slice(Math.max(0, at - 100), at + 200) });
                    if (results.length >= 20) break;
                }
                return { id, results, truncated: results.length >= 20 };
            }

            case "readModule": {
                if (req.moduleId === undefined) return { id, error: "Missing moduleId" };
                const factory = wreq?.m?.[req.moduleId];
                if (!factory) return { id, error: `Module ${req.moduleId} not found` };
                return { id, source: String(factory) };
            }

            case "eval": {
                if (!req.code) return { id, error: "Missing code" };
                const result = (0, eval)(req.code);
                return { id, result: typeof result === "object" ? JSON.stringify(result, null, 2) : String(result) };
            }

            case "testPattern": {
                if (!req.pattern || !req.code) return { id, error: "Missing pattern or code" };
                const flags = req.flags ?? "";
                const regex = new RegExp(req.pattern, flags);
                const match = regex.exec(req.code);
                if (match) {
                    return {
                        id,
                        matched: true,
                        match: match[0],
                        groups: match.slice(1),
                        index: match.index,
                        input: match.input?.slice(Math.max(0, match.index - 50), match.index + match[0].length + 50)
                    };
                }
                return { id, matched: false };
            }

            case "listPending": {
                const pending = allPatches.map(patch => ({
                    plugin: patch.plugin,
                    find: String(patch.find),
                    matches: (patch.replacement as Array<{ match: string | RegExp; }>).map(r => String(r.match))
                }));
                return { id, pending };
            }

            case "patchHealth": {
                const health = [...PluginHealth.getAll()].map(([plugin, entry]) => ({
                    plugin,
                    patchFailures: entry.patchFailures,
                    runtimeErrors: entry.runtimeErrors
                }));
                return { id, health };
            }

            case "dispatchStats": {
                if (!origDispatch) return { id, error: "Dispatch profiling is off. Send {action:'profile'} first, then interact with the client." };
                const stats = [...dispatchStats.entries()]
                    .map(([type, s]) => ({
                        type,
                        count: s.count,
                        avgMs: +(s.totalMs / s.count).toFixed(2),
                        maxMs: +s.maxMs.toFixed(2),
                        totalMs: +s.totalMs.toFixed(2),
                        plugins: getPluginsForEvent(type)
                    }))
                    .sort((a, b) => b.totalMs - a.totalMs)
                    .slice(0, req.limit ?? 50);
                const pluginStats = [...pluginDispatchStats.entries()]
                    .map(([plugin, s]) => ({
                        plugin,
                        count: s.count,
                        avgMs: +(s.totalMs / s.count).toFixed(2),
                        maxMs: +s.maxMs.toFixed(2),
                        totalMs: +s.totalMs.toFixed(2),
                    }))
                    .sort((a, b) => b.totalMs - a.totalMs)
                    .slice(0, req.pluginLimit ?? 50);
                return { id, profiling: true, stats, pluginStats };
            }

            case "slowEvents": {
                if (!origDispatch) return { id, error: "Dispatch profiling is off. Send {action:'profile'} first." };
                const events = recentSlowEvents.slice(-(req.limit ?? 50)).reverse();
                const pluginStats = [...pluginDispatchStats.entries()]
                    .map(([plugin, s]) => ({
                        plugin,
                        count: s.count,
                        avgMs: +(s.totalMs / s.count).toFixed(2),
                        maxMs: +s.maxMs.toFixed(2),
                        totalMs: +s.totalMs.toFixed(2),
                    }))
                    .sort((a, b) => b.totalMs - a.totalMs)
                    .slice(0, req.pluginLimit ?? 50);
                return { id, profiling: true, slowThresholdMs: SLOW_DISPATCH_MS, events, pluginStats };
            }

            case "pluginTimings": {
                const timings = [...pluginStartTimings]
                    .map(([plugin, t]) => ({ plugin, durationMs: +t.duration.toFixed(2), success: t.success }))
                    .sort((a, b) => b.durationMs - a.durationMs)
                    .slice(0, req.limit ?? 100);
                const totalMs = +timings.reduce((sum, t) => sum + t.durationMs, 0).toFixed(2);
                return { id, timings, totalMs };
            }

            case "patchTimings": {
                const timings = patchTimings
                    .map(([plugin, moduleId, match, duration]) => ({
                        plugin,
                        moduleId: String(moduleId),
                        match: String(match).slice(0, 120),
                        durationMs: +duration.toFixed(2)
                    }))
                    .sort((a, b) => b.durationMs - a.durationMs)
                    .slice(0, req.limit ?? 50);
                return { id, timings };
            }

            case "memory": {
                const mem = (window as any).performance?.memory;
                if (!mem) return { id, memory: null, note: "performance.memory unavailable" };
                return {
                    id,
                    memory: {
                        usedMB: round2(mem.usedJSHeapSize / MB),
                        totalMB: round2(mem.totalJSHeapSize / MB),
                        limitMB: round2(mem.jsHeapSizeLimit / MB)
                    }
                };
            }

            case "profile": {
                if (origDispatch) return { id, profiling: true, note: "Already profiling." };
                installDebugInstrumentation();
                return { id, profiling: true, note: "Dispatch profiling started. Interact with the client, then query dispatchStats/slowEvents." };
            }

            case "consoleDump": {
                const count = req.limit ?? consoleBuf.length;
                return { id, entries: consoleBuf.slice(-count) };
            }

            case "loaf": {
                const frames = loafBuf.slice();
                const totalMs = frames.reduce((a, f) => a + f.dur, 0);
                const byInvoker: Record<string, number> = {};
                for (const f of frames) {
                    for (const s of f.scripts) {
                        if (!s.invoker) continue;
                        byInvoker[s.invoker] = (byInvoker[s.invoker] ?? 0) + s.dur;
                    }
                }
                const top = Object.entries(byInvoker)
                    .map(([invoker, ms]) => ({ invoker, ms }))
                    .sort((a, b) => b.ms - a.ms)
                    .slice(0, 15);
                return { id, frameCount: frames.length, totalMs, topInvokers: top, frames: frames.slice(-10) };
            }

            case "hoverProbe": {
                const buttons = Array.from(
                    document.querySelectorAll<HTMLElement>("[class*=listItem] [class*=avatar], [class*=sidebar] button")
                ).slice(0, 14);
                if (buttons.length < 4) return { id, error: "Not enough sidebar buttons visible for probe." };
                const run = () => {
                    const t0 = performance.now();
                    for (const b of buttons) {
                        b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
                        b.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
                    }
                    return Math.round((performance.now() - t0) * 10) / 10;
                };
                run();
                const runs: number[] = [];
                for (let i = 0; i < 7; i++) runs.push(run());
                runs.sort((a, b) => a - b);
                return {
                    id,
                    medianMs: runs[3],
                    runs,
                    healthyBelowMs: 20,
                    note: "Median hover cost over 14 buttons. High values mean style recalc or handler lag; pair with loaf to attribute."
                };
            }

            case "reset": {
                dispatchStats.clear();
                recentSlowEvents.length = 0;
                renderStats.clear();
                channelSwitchStart = 0;
                return { id, ok: true };
            }

            default:
                return { id, error: `Unknown action: ${action}` };
        }
    } catch (e) {
        return { id, error: String(e) };
    }
}

async function startLiveFixServer() {
    if (!liveFixDesired || liveFixInterval) return;
    if (liveFixStartPromise) {
        await liveFixStartPromise;
        if (liveFixDesired && !liveFixInterval) await startLiveFixServer();
        return;
    }

    const generation = ++liveFixGeneration;
    const startPromise = (async () => {
        try {
            const token = await NativeHelper.startLiveFixServer();
            if (generation !== liveFixGeneration || !liveFixDesired) return;

            installLoafRecorder();
            let idleCycles = 0;
            const poll = async () => {
                if (generation !== liveFixGeneration || !liveFixDesired) return;
                let cmd: string | null = null;
                let reqId = "unknown";
                try {
                    cmd = await NativeHelper.getCommand();
                    if (generation !== liveFixGeneration || !liveFixDesired) return;
                    if (!cmd) {
                        idleCycles++;
                        liveFixInterval = setTimeout(poll, idleCycles > 3 ? 5000 : 500);
                        return;
                    }

                    idleCycles = 0;
                    const req: LiveFixRequest = JSON.parse(cmd);
                    reqId = req.id;
                    const response = handleLiveFixRequest(req);
                    await NativeHelper.writeResponse(JSON.stringify(response));
                } catch (e) {
                    logger.error("LiveFix loop failed:", e);
                    try {
                        await NativeHelper.writeResponse(JSON.stringify({ id: reqId, error: String(e) }));
                    } catch { /* ignore */ }
                }
                if (generation === liveFixGeneration && liveFixDesired) {
                    liveFixInterval = setTimeout(poll, 500);
                }
            };
            liveFixInterval = setTimeout(poll, 500);

            const requireToken = settings.store.liveFixRequireToken !== false;
            logger.info(requireToken
                ? `LiveFix integration started — HTTP server on port 18963, auth token: ${token}`
                : "LiveFix integration started — HTTP server on port 18963, auth token disabled");
            showToast(requireToken
                ? `LiveFix started on port 18963 (token ${token.slice(0, 8)}…, full token in console)`
                : "LiveFix started on port 18963 — auth token disabled", Toasts.Type.SUCCESS);
        } catch (e) {
            logger.error("Failed to start LiveFix server:", e);
            showToast(`LiveFix failed: ${e}`, Toasts.Type.FAILURE);
        }
    })();

    liveFixStartPromise = startPromise;
    try {
        await startPromise;
    } finally {
        if (liveFixStartPromise === startPromise) liveFixStartPromise = null;
    }
}

async function stopLiveFixServer() {
    liveFixGeneration++;
    const pendingStart = liveFixStartPromise;
    if (liveFixInterval) {
        clearTimeout(liveFixInterval);
        liveFixInterval = null;
    }

    if (pendingStart) await pendingStart;
    try {
        await NativeHelper.stopLiveFixServer();
        logger.info("LiveFix integration stopped");
    } catch {
        // ignore
    }
}

let hotkeyHandler: ((e: KeyboardEvent) => void) | null = null;

export default definePlugin({
    id: "TestcordHelper",
    name: "TestcordHelper",
    description: "Helper plugin for Testcord features, including custom badge management, debug reporting, and plugin info cards.",
    tags: ["Utility", "Developers"],
    authors: [{ name: "x2b", id: 996137713432530976n }],
    required: true,
    settings,
    patches: [
        {
            find: "AUDIO_RESET:function(){",
            predicate: () => Settings.plugins.TestcordOptimizer?.preventAudioResetReload !== false,
            replacement: {
                match: /(?<=AUDIO_RESET:function\(\).{0,300}?)location\.reload\(\)/,
                replace: "$self.onAudioReset()"
            }
        },
    ],
    flux: {
        GUILD_MEMBER_ADD(event: { member?: { guildId?: string; userId?: string; joinedAt?: string } | null; user?: { id?: string }; userId?: string; guildId?: string; }) {
            const member = event?.member;
            const guildId = event?.guildId ?? member?.guildId;
            const userId = event?.user?.id ?? event?.userId ?? member?.userId;
            const joinedAt = member?.joinedAt;
            if (!guildId || !userId || !joinedAt) return;
            // Only track Testcord guild joins so the badge is based on the
            // stored Testcord join timestamp.
            if (guildId !== TESTCORD_GUILD_ID) return;
            storeJoinTimestamp(userId, Date.parse(joinedAt));
        },
    },
    dependencies: ["MessageAccessoriesAPI", "MessageEventsAPI"],

    commands: [{
        name: "tdebug",
        description: "Dump complete performance and patch diagnostics to the browser console.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        execute(_, ctx) {
            dumpFullReport();
            const dSize = dispatchStats.size;
            const pSize = pluginDispatchStats.size;
            const toastMsg = `Debug report → console. Dispatch events tracked: ${dSize} types, per-plugin: ${pSize} plugins${dSize === 0 ? " ⚠️ Enable Debug Mode in settings first!" : ""}`;
            showToast(toastMsg, Toasts.Type.SUCCESS);
            sendBotMessage(ctx.channel.id, { content: `Debug report dumped to console (F12). ${dSize} dispatch types, ${pSize} plugins tracked.` });
        }
    }],

    onBeforeMessageSend(_, msg) {
        msg.content = replaceAliases(msg.content);
    },

    onBeforeMessageEdit(_, __, msg) {
        msg.content = replaceAliases(msg.content);
    },

    onAudioReset() {
        logger.warn("Audio engine reset, skipped Discord's auto reload");
        showToast("Audio engine reset, skipped reload", Toasts.Type.MESSAGE);
    },

    renderMessageAccessory(props) {
        const { content } = props.message;
        if (content.length < 5) return null;
        const showPluginCards = !(isPerformanceEnabled() && settings.store.performanceDisablePluginCards) && PLUGIN_CARD_MARKER_PATTERN.test(content);
        const showProfileCards = !settings.store.disableProfilePopoutEmbeds && USER_CARD_MARKER_PATTERN.test(content);

        if (!showPluginCards && !showProfileCards) return null;

        return (
            <>
                {showPluginCards ? <PluginCards message={props.message} /> : null}
                {showProfileCards ? <ProfileCards message={props.message} /> : null}
            </>
        );
    },

    /**
     * syncPronounsBadge: ensure the invisible Testcord markers are present in
     * our own pronouns. The user's real pronouns are always preserved and the
     * markers are appended at the end (heart marker, then install-date marker),
     * never replacing anything. Runs on every startup, so a missing marker is
     * re-added on the next restart; when everything is already present the
     * string is unchanged and no API call is made.
     */
    async syncPronounsBadge() {
        const selfId = UserStore.getCurrentUser()?.id;
        if (!selfId) return;

        // The profile store is empty right after boot, so fetch it before
        // computing the desired pronouns: writing blind would drop the user's
        // real pronouns and re-stamp on every startup.
        const profile = UserProfileStore?.getUserProfile?.(selfId)
            ?? await fetchUserProfile(selfId, {}, false).catch(() => undefined);
        if (!profile) return;

        const current: string | undefined = profile.pronouns;
        const desired = buildPronounsWithMarkers(current, settings.store.pronounsBadge);
        if (current === desired) return;

        RestAPI?.patch?.({
            url: Constants.Endpoints.USER_PROFILE("@me"),
            body: { pronouns: desired }
        })?.then(() => fetchUserProfile(selfId, {}, false)).catch(() => undefined);
    },

    syncOGIcon() {
        if (settings.store.enabledOGIcon) {
            addMessageDecoration("og-icon", ({ message }: { message: any; }) => {
                const userId = message?.author?.id;
                if (!userId) return null;
                if (!isTestcordOG(userId)) return null;
                return <span className="og-icon" title="OG (joined before 2027)">⚔️</span>;
            });
        } else {
            removeMessageDecoration("og-icon");
        }
    },

    /** Backfill stored join timestamps for all current members of the Testcord guild. */
    backfillJoinTimestamps() {
        if (!TESTCORD_GUILD_ID) return;
        const guilds = GuildStore.getGuilds?.();
        if (!guilds) return;
        const members = GuildMemberStore.getMembers(TESTCORD_GUILD_ID);
        if (!members) return;
        for (const member of Object.values(members)) {
            const userId = member?.userId;
            const joinedAt = member?.joinedAt;
            if (!userId || !joinedAt) continue;
            storeJoinTimestamp(userId, Date.parse(joinedAt));
        }
    },

    start() {
        liveFixDesired = settings.store.liveFix;
        if (settings.store.fixDiscordCssExperimental) installFixDiscordCssExperimental();
        if (settings.store.preventCrashes) installCrashGuards();
        installInvalidDateGuards(settings.store.guardInvalidDates !== false);
        if (settings.store.liveFix) {
            installConsoleCapture();
            void startLiveFixServer();
        }
        if (settings.store.debugMode) settings.store.debugMode = false;
        this.syncPronounsBadge();
        this.syncOGIcon();
        this.backfillJoinTimestamps();
        if (settings.store.orchestrator || settings.store.messageCoalesce) {
            const p = Plugins.OrchestratorAPI;
            if (p) {
                const wasEnabled = isPluginEnabled("OrchestratorAPI");
                Settings.plugins.OrchestratorAPI ??= {} as any;
                const orch = Settings.plugins.OrchestratorAPI;
                if (orch.enabled !== true) orch.enabled = true;
                if (settings.store.messageCoalesce && orch.messageCoalesce !== true) {
                    orch.messageCoalesce = true;
                }
                if (!wasEnabled && !p.started) {
                    startPlugin(p);
                }
            }
        }
        if (settings.store.bigChatMode) {
            const p = Plugins.TestcordOptimizer;
            if (p) {
                const wasEnabled = isPluginEnabled("TestcordOptimizer");
                Settings.plugins.TestcordOptimizer ??= {} as any;
                const opt = Settings.plugins.TestcordOptimizer;
                const bigChatKeys = [
                    "enabled",
                    "freezeMemberList",
                    "forcePassiveListeners",
                    "disableUnreadBadges",
                    "optimizeChatInput",
                    "optimizeLargeAttachments",
                    "containAttachmentImages",
                    "disableSpringAnimations",
                ] as const;
                for (const key of bigChatKeys) {
                    if (opt[key] !== true) opt[key] = true;
                }
                if (!wasEnabled && !p.started) {
                    startPlugin(p);
                }
            }
        }
        hotkeyHandler = (e: KeyboardEvent) => {
            // Capture-phase listener on document: bail before touching e.key so
            // ordinary typing pays two boolean reads, not string work.
            if (!e.ctrlKey || !e.shiftKey || e.key.toLowerCase() !== "h") return;
            e.preventDefault();
            e.stopPropagation();
            showToast("Sending debug report to channel...", Toasts.Type.MESSAGE);
            sendDebugReport().catch(err => {
                logger.error("Failed to send debug report:", err);
                showToast(`Failed to send debug report: ${err.message}`, Toasts.Type.FAILURE);
            });
        };
        document.addEventListener("keydown", hotkeyHandler, true);

        this.pronounsBadgeListener = () => this.syncPronounsBadge();
        SettingsStore.addChangeListener("plugins.TestcordHelper.pronounsBadge", this.pronounsBadgeListener);

        cancelScheduledAutocomplete();
        // Deferred past startup: initTcpAutocomplete does a synchronous full
        // webpack scan that measured as a ~12ms start spike. Autocomplete is
        // only needed once the user starts typing, long after this has run.
        // The setting is re-read then, so toggles in the meantime are honored.
        const initAutocomplete = () => {
            autocompleteScheduled = null;
            try {
                if (settings.store.tcpAutocomplete !== false) initTcpAutocomplete();
            } catch { /* autocomplete simply stays off */ }
        };
        const ric = (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout: number; }) => number) | undefined;
        if (typeof ric === "function") {
            autocompleteUsesIdleCallback = true;
            autocompleteScheduled = ric(initAutocomplete, { timeout: 2000 });
        } else {
            autocompleteUsesIdleCallback = false;
            autocompleteScheduled = window.setTimeout(initAutocomplete, 500);
        }
    },

    stop() {
        liveFixDesired = false;
        uninstallFixDiscordCssExperimental();
        uninstallCrashGuards();
        installInvalidDateGuards(false);
        uninstallDebugInstrumentation();
        uninstallConsoleCapture();
        uninstallLoafRecorder();
        void stopLiveFixServer();
        cancelScheduledAutocomplete();
        cleanupTcpAutocomplete();
        pluginResolveCache.clear();
        userResolveCache.clear();
        cachedUserList = null;
        pluginSearchData = undefined;
        depMapCache = null;
        if (hotkeyHandler) {
            document.removeEventListener("keydown", hotkeyHandler, true);
            hotkeyHandler = null;
        }
        if (this.pronounsBadgeListener) {
            SettingsStore.removeChangeListener("plugins.TestcordHelper.pronounsBadge", this.pronounsBadgeListener);
            this.pronounsBadgeListener = null;
        }
        removeMessageDecoration("og-icon");
    }
});

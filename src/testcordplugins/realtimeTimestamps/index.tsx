/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Nightcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { moment, useEffect, useReducer } from "@webpack/common";

// ─── Settings ────────────────────────────────────────────────────────────────

const settings = definePluginSettings({
    format: {
        type: OptionType.SELECT,
        description: "Seconds format displayed on every message timestamp",
        default: "HH:mm:ss",
        options: [
            { label: "15:34:21  (24h)", value: "HH:mm:ss", default: true },
            { label: "3:34:21 PM  (12h)", value: "h:mm:ss A" },
        ],
        onChange: () => notifyScopeListeners(),
    },
    showInTooltip: {
        type: OptionType.BOOLEAN,
        description: "Show seconds in the hover tooltip",
        default: true,
        onChange: () => notifyScopeListeners(),
    },
    showInCompact: {
        type: OptionType.BOOLEAN,
        description: "Show seconds in compact mode",
        default: true,
        onChange: () => notifyScopeListeners(),
    },
});

// ─── Scoped updates (midnight rollover / settings) + on-demand 1s live tick ──

let pluginActive = false;
let tickInterval: ReturnType<typeof setInterval> | null = null;
let midnightTimeout: ReturnType<typeof setTimeout> | null = null;
const scopeListeners = new Set<() => void>();
const liveTickListeners = new Set<() => void>();

function notifyScopeListeners() {
    formatCache.clear();
    for (const listener of scopeListeners) listener();
}

function notifyLiveTickListeners() {
    for (const listener of liveTickListeners) listener();
}

function ensureLiveTick() {
    if (!pluginActive || tickInterval !== null || liveTickListeners.size === 0) return;
    tickInterval = setInterval(() => {
        if (liveTickListeners.size === 0) {
            if (tickInterval !== null) {
                clearInterval(tickInterval);
                tickInterval = null;
            }
            return;
        }
        notifyLiveTickListeners();
    }, 1000);
}

function scheduleMidnightRollover() {
    if (midnightTimeout !== null) {
        clearTimeout(midnightTimeout);
        midnightTimeout = null;
    }
    if (!pluginActive) return;
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
    const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
    midnightTimeout = setTimeout(() => {
        midnightTimeout = null;
        if (!pluginActive) return;
        notifyScopeListeners();
        scheduleMidnightRollover();
    }, delay);
}

function startTick() {
    pluginActive = true;
    scheduleMidnightRollover();
    ensureLiveTick();
}

function stopTick() {
    pluginActive = false;
    if (tickInterval !== null) {
        clearInterval(tickInterval);
        tickInterval = null;
    }
    if (midnightTimeout !== null) {
        clearTimeout(midnightTimeout);
        midnightTimeout = null;
    }
    scopeListeners.clear();
    liveTickListeners.clear();
    formatCache.clear();
}

function subscribeTick(callback: () => void, isLive = false): () => void {
    scopeListeners.add(callback);
    if (isLive) {
        liveTickListeners.add(callback);
        ensureLiveTick();
    }
    return () => {
        scopeListeners.delete(callback);
        if (isLive) {
            liveTickListeners.delete(callback);
            if (liveTickListeners.size === 0 && tickInterval !== null) {
                clearInterval(tickInterval);
                tickInterval = null;
            }
        }
    };
}

function isLiveRelativeNode(node: { format?: string; timestamp?: number; } | null | undefined): boolean {
    if (!node || node.format !== "R" || typeof node.timestamp !== "number") return false;
    return Math.abs(Date.now() - node.timestamp * 1000) <= 65_000;
}

// ─── Hook that re-renders only when scope or live relative seconds change ────

function useGlobalTick(isLive = false) {
    const [, forceUpdate] = useReducer((n: number) => n + 1, 0);
    useEffect(() => subscribeTick(forceUpdate, isLive), [isLive]);
}

// ─── Renderers called by the patches ─────────────────────────────────────────

const formatCache = new Map<string, string>();
const FORMAT_CACHE_MAX = 512;

function isSameDay(a: Date, b: Date): boolean {
    return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

function formatCached(date: Date, type: "cozy" | "compact" | "tooltip", fmt: string): string {
    const { showInCompact, showInTooltip } = settings.store;
    const time = date.getTime();
    if (Number.isNaN(time)) return "";
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
    const second = Math.floor(time / 1000);
    const key = `${type}|${second}|${todayKey}|${fmt}|${showInCompact ? 1 : 0}|${showInTooltip ? 1 : 0}`;

    const cached = formatCache.get(key);
    if (cached !== undefined) return cached;

    let out: string;
    switch (type) {
        case "cozy": {
            const m = moment(date);
            if (isSameDay(date, now)) {
                out = m.format(fmt);
            } else {
                const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
                if (isSameDay(date, yesterday)) {
                    const cal = moment.localeData().calendar("lastDay", m, moment(now));
                    out = cal && cal.includes("LT") ? m.format(cal.replace(/LT/g, fmt)) : m.format(`[Yesterday at] ${fmt}`);
                } else {
                    out = m.format(`L ${fmt}`);
                }
            }
            break;
        }
        case "compact":
            out = showInCompact ? moment(date).format(fmt) : moment(date).format("LT");
            break;
        case "tooltip":
            out = showInTooltip
                ? moment(date).format(`dddd, MMMM D, YYYY [at] ${fmt}`)
                : moment(date).format("LLLL");
            break;
    }

    if (formatCache.size >= FORMAT_CACHE_MAX) {
        const oldest = formatCache.keys().next().value;
        if (oldest !== undefined) formatCache.delete(oldest);
    }
    formatCache.set(key, out);
    return out;
}

function toDate(input: unknown): Date | null {
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
    if (typeof input === "number" && Number.isFinite(input)) {
        const ms = input > 1e9 && input < 1e11 ? input * 1000 : input;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof input === "string") {
        const d = new Date(input);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    try {
        const maybe = input as { toDate?: unknown; valueOf?: unknown; };
        if (typeof maybe?.toDate === "function") {
            const d = (maybe.toDate as () => unknown)();
            if (d instanceof Date && !Number.isNaN(d.getTime())) return d;
        }
        if (typeof maybe?.valueOf === "function") {
            const ms = Number((maybe.valueOf as () => unknown)());
            if (Number.isFinite(ms)) {
                const normalized = ms > 1e9 && ms < 1e11 ? ms * 1000 : ms;
                const d = new Date(normalized);
                if (!Number.isNaN(d.getTime())) return d;
            }
        }
    } catch { }
    return null;
}

function renderTimestamp(input: unknown, type: "cozy" | "compact" | "tooltip"): string {
    const date = toDate(input);
    if (!date) return "";

    const fmt = settings.store.format ?? "HH:mm:ss";
    return formatCached(date, type, fmt);
}

// ─── Plugin ──────────────────────────────────────────────────────────────────

export default definePlugin({
    id: "RealtimeTimestamps",
    name: "RealtimeTimestamps",
    description: "Replaces Discord timestamps (e.g. 15:31) with live seconds (e.g. 15:34:21), updated every second.",
    tags: ["Appearance", "Chat", "Utility", "Nightcord"],
    authors: [{ name: "Nightcord", id: 253979869n }],
    settings,

    useGlobalTick,
    isLiveRelativeNode,
    renderTimestamp,

    patches: [
        // ─── Main Timestamp component (cozy + compact messages + hover tooltip) ─
        {
            find: "#{intl::MESSAGE_EDITED_TIMESTAMP_A11Y_LABEL}",
            predicate: () => !isPluginEnabled("CustomTimestamps"),
            replacement: [
                {
                    // Subscribe component to midnight/settings scope updates only
                    match: /(?<=\.memo\(function\(\i\)\{)/,
                    replace: "$self.useGlobalTick();",
                },
                {
                    // Message timestamps (both compact & cozy modes)
                    match: /\i\.useMemo\(\(\)=>null!=\i\?.{0,80}?"LT".{0,40}\]\)/,
                    replace: "$self.renderTimestamp(arguments[0].timestamp,arguments[0].compact?'compact':'cozy')",
                },
                {
                    // Tooltip shown when hovering a message timestamp
                    match: /(__unsupportedReactNodeAsText:).{0,100}?"LLLL"\)/,
                    replace: "$1$self.renderTimestamp(arguments[0].timestamp,'tooltip')",
                },
            ],
        },

        // ─── Timestamp markdown <t:unix:t> — hover tooltip ────────────────────
        {
            find: ".MINUTE],[45*",
            predicate: () => !isPluginEnabled("CustomTimestamps"),
            replacement: [
                {
                    match: /(?<=function \i\(\i\)\{)(?=let\{node:\i)/,
                    replace: "$self.useGlobalTick($self.isLiveRelativeNode(arguments[0]?.node));",
                },
                {
                    match: /(__unsupportedReactNodeAsText:).{0,50}?\.full/,
                    replace: "$1$self.renderTimestamp(new Date(arguments[0].node.timestamp*1000),'tooltip')",
                },
            ],
        },
    ],

    start() {
        startTick();
    },

    stop() {
        stopTick();
    },
});

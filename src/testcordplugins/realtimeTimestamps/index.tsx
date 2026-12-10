/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Nightcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { moment, React } from "@webpack/common";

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
        onChange: () => notifyTickListeners(),
    },
    showInTooltip: {
        type: OptionType.BOOLEAN,
        description: "Show seconds in the hover tooltip",
        default: true,
        onChange: () => notifyTickListeners(),
    },
    showInCompact: {
        type: OptionType.BOOLEAN,
        description: "Show seconds in compact mode",
        default: true,
        onChange: () => notifyTickListeners(),
    },
});

// ─── Settings-change subscription (timestamps are fixed dates, no 1s polling needed) ───

let tickVersion = 0;
const tickListeners = new Set<() => void>();

function notifyTickListeners() {
    tickVersion++;
    formatCache.clear();
    for (const listener of tickListeners) listener();
}

function stopTick() {
    tickListeners.clear();
    formatCache.clear();
    dayPrefixCache.clear();
}

function subscribeTick(callback: () => void): () => void {
    tickListeners.add(callback);
    return () => { tickListeners.delete(callback); };
}

function getTickVersion(): number {
    return tickVersion;
}

// ─── Hook that re-renders when display settings change ───────────────────────

function useGlobalTick() {
    React.useSyncExternalStore(subscribeTick, getTickVersion);
}

// ─── Renderers called by the patches ─────────────────────────────────────────

const formatCache = new Map<string, string>();
const FORMAT_CACHE_MAX = 512;
const dayPrefixCache = new Map<number, string>();
const DAY_PREFIX_CACHE_MAX = 64;

function pad2(n: number): string {
    return n < 10 ? "0" + n : String(n);
}

function formatTimeFast(date: Date, fmt: string): string | null {
    if (fmt === "HH:mm:ss") {
        return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
    }
    if (fmt === "h:mm:ss A") {
        const h24 = date.getHours();
        const h12 = h24 % 12 || 12;
        return `${h12}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())} ${h24 >= 12 ? "PM" : "AM"}`;
    }
    return null;
}

function getDayPrefix(date: Date): string {
    const dayKey = date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
    let prefix = dayPrefixCache.get(dayKey);
    if (prefix !== undefined) return prefix;
    prefix = moment(date).format("dddd, MMMM D, YYYY [at] ");
    if (dayPrefixCache.size >= DAY_PREFIX_CACHE_MAX) {
        const oldest = dayPrefixCache.keys().next().value;
        if (oldest !== undefined) dayPrefixCache.delete(oldest);
    }
    dayPrefixCache.set(dayKey, prefix);
    return prefix;
}

function formatCached(date: Date, type: "cozy" | "compact" | "tooltip", fmt: string): string {
    const { showInCompact, showInTooltip } = settings.plain;
    const time = date.getTime();
    if (Number.isNaN(time)) return "";
    const second = Math.floor(time / 1000);
    const key = `${type[0]}|${second}|${fmt}|${showInCompact ? 1 : 0}|${showInTooltip ? 1 : 0}`;

    const cached = formatCache.get(key);
    if (cached !== undefined) return cached;

    let out: string;
    switch (type) {
        case "cozy":
            out = formatTimeFast(date, fmt) ?? moment(date).format(fmt);
            break;
        case "compact":
            out = showInCompact
                ? (formatTimeFast(date, fmt) ?? moment(date).format(fmt))
                : moment(date).format("LT");
            break;
        case "tooltip":
            if (showInTooltip) {
                const fastTime = formatTimeFast(date, fmt);
                out = fastTime !== null
                    ? getDayPrefix(date) + fastTime
                    : moment(date).format(`dddd, MMMM D, YYYY [at] ${fmt}`);
            } else {
                out = moment(date).format("LLLL");
            }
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
    if (typeof input === "object" && input !== null) {
        const internalDate = (input as { _d?: unknown; })._d;
        if (internalDate instanceof Date) {
            return Number.isNaN(internalDate.getTime()) ? null : internalDate;
        }
    }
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

    const fmt = settings.plain.format ?? "HH:mm:ss";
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
    renderTimestamp,

    patches: [
        // ─── Main Timestamp component (cozy + compact messages + hover tooltip) ─
        {
            find: "#{intl::MESSAGE_EDITED_TIMESTAMP_A11Y_LABEL}",
            predicate: () => !isPluginEnabled("CustomTimestamps"),
            replacement: [
                {
                    // Subscribe component to settings changes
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
            find: ".full,ariaHidden:!0",
            predicate: () => !isPluginEnabled("CustomTimestamps"),
            replacement: [
                {
                    match: /(?<=function(?:\s+\i)?\(\i\)\{)(?=let\{node:\i)/,
                    replace: "$self.useGlobalTick();",
                },
                {
                    match: /(__unsupportedReactNodeAsText:).{0,50}?\.full/,
                    replace: "$1$self.renderTimestamp(new Date(arguments[0].node.timestamp*1000),'tooltip')",
                },
            ],
        },
    ],

    start() {
        formatCache.clear();
        dayPrefixCache.clear();
    },

    stop() {
        stopTick();
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { useEffect, useState } from "@webpack/common";
import type { CSSProperties } from "react";

const GatewayConnectionStore = findStoreLazy("GatewayConnectionStore");
const SETTING_KEYS = ["showClock", "showDate", "showPing", "showSeconds", "timeFormat", "separator"] as const;

const settings = definePluginSettings({
    showClock: {
        type: OptionType.BOOLEAN,
        description: "Show the current time.",
        default: true,
    },
    showDate: {
        type: OptionType.BOOLEAN,
        description: "Show the current date.",
        default: true,
    },
    showPing: {
        type: OptionType.BOOLEAN,
        description: "Show Discord gateway latency while connected.",
        default: true,
    },
    showSeconds: {
        type: OptionType.BOOLEAN,
        description: "Include seconds in the clock.",
        default: false,
    },
    timeFormat: {
        type: OptionType.SELECT,
        description: "Clock format.",
        options: [
            { label: "12-hour", value: "12", default: true },
            { label: "24-hour", value: "24" },
        ],
    },
    separator: {
        type: OptionType.STRING,
        description: "Text placed between widgets.",
        default: " · ",
        placeholder: " · ",
    },
});

function getGatewayPing(): number | null {
    try {
        if (!GatewayConnectionStore?.isConnected?.()) return null;

        const reported = GatewayConnectionStore.getPing?.();
        if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) return Math.round(reported);

        const socket = GatewayConnectionStore.getSocket?.();
        const sent = socket?.lastHeartbeatTime;
        const acked = socket?.lastHeartbeatAckTime;
        if (typeof sent !== "number" || typeof acked !== "number" || sent <= 0 || acked < sent) return null;

        const elapsed = acked - sent;
        return elapsed < 60_000 && Date.now() - acked < 90_000 ? Math.round(elapsed) : null;
    } catch {
        return null;
    }
}

const style: CSSProperties & { WebkitAppRegion?: "no-drag"; } = {
    alignItems: "center",
    color: "var(--interactive-text-default, var(--interactive-icon-default, var(--text-default, var(--vc-plugin-icon-color, #b5bac1))))",
    display: "flex",
    flexShrink: 0,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    fontWeight: 500,
    lineHeight: "20px",
    padding: "0 6px",
    userSelect: "none",
    WebkitAppRegion: "no-drag",
    whiteSpace: "nowrap",
};

function TopBarWidgets() {
    const [now, setNow] = useState(() => Date.now());
    const [ping, setPing] = useState<number | null>(() => getGatewayPing());
    const { showClock, showDate, showPing, showSeconds, timeFormat, separator } = settings.use(SETTING_KEYS);

    useEffect(() => {
        const tick = () => {
            setNow(Date.now());
            setPing(getGatewayPing());
        };
        const timer = window.setInterval(tick, 1_000);
        return () => window.clearInterval(timer);
    }, []);

    const date = new Date(now);
    const pieces: string[] = [];
    if (showClock) {
        pieces.push(date.toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
            second: showSeconds ? "2-digit" : undefined,
            hour12: timeFormat === "12",
        }));
    }
    if (showDate) pieces.push(date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
    if (showPing && ping !== null) pieces.push(`${ping} ms`);

    if (pieces.length === 0) return null;

    const label = pieces.join(separator);
    return <div className="vc-topbar-widgets" aria-label={label} title={label} style={style}>{label}</div>;
}

function TopBarIcon() {
    return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            <path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 3v2h16V7H4Zm2 5v4h4v-4H6Zm6 0v4h6v-4h-6Z" />
        </svg>
    );
}

export default definePlugin({
    name: "TopBar",
    description: "Add customizable, Linux-inspired clock, date, and latency widgets to Discord's top bar.",
    authors: [{ name: "f3tch", id: 1016388460929626174n }],
    tags: ["Appearance", "Fun"],
    enabledByDefault: false,
    dependencies: ["HeaderBarAPI"],
    settings,

    headerBarButton: {
        icon: TopBarIcon,
        render: () => <TopBarWidgets />,
        priority: 1_000,
    },
});

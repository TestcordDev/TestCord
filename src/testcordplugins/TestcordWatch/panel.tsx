/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openUserProfile } from "@utils/discord";
import { React, useEffect } from "@webpack/common";
import type { CSSProperties, ReactNode } from "react";

import * as core from "./core";

const S: Record<string, CSSProperties> = {
    wrap: { display: "flex", flexDirection: "column", gap: 10 },
    box: {
        padding: 10, borderRadius: 6, fontSize: 13, color: "var(--text-default, #dbdee1)",
        background: "var(--background-secondary, #2b2d31)", border: "1px solid var(--background-modifier-accent, #4e5058)"
    },
    row: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" },
    user: {
        display: "flex", gap: 10, alignItems: "center", padding: 8, borderRadius: 6,
        background: "var(--background-secondary, #2b2d31)"
    },
    name: { fontWeight: 600, color: "var(--text-default, #dbdee1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    sub: { fontSize: 12, color: "var(--text-muted, #949ba4)" },
    btn: {
        height: 32, padding: "0 12px", borderRadius: 4, border: "none", fontSize: 14, fontWeight: 500,
        color: "var(--text-default, #dbdee1)", background: "var(--background-modifier-accent, #4e5058)"
    },
    primary: { color: "#fff", background: "var(--brand-500, #5865f2)" },
    warn: { color: "var(--status-warning, #f0b232)", fontSize: 12 }
};

const STATUS_COLOR: Record<core.WatchStatus, string> = {
    waiting: "var(--text-muted, #949ba4)",
    found: "var(--status-danger, #f23f43)",
    confirmed: "var(--status-positive, #23a55a)",
    unavailable: "var(--status-warning, #f0b232)",
    error: "var(--status-warning, #f0b232)"
};

export function formatAgo(ts?: number, now = Date.now()): string {
    if (!ts) return "never";
    const s = Math.max(0, Math.round((now - ts) / 1000));
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h} hr ago`;
    const d = Math.floor(h / 24);
    return d === 1 ? "1 day ago" : `${d} days ago`;
}

function formatIn(ts: number, now = Date.now()): string {
    const m = Math.max(0, Math.ceil((ts - now) / 60000));
    return m <= 1 ? "less than a minute" : `${m} min`;
}

function statusText(id: string, st: core.WatchStatus): string {
    const r = core.state.records.get(id);
    switch (st) {
        case "found": return "Badge found: awaiting confirmation";
        case "confirmed": return "Confirmed, checks paused for this user";
        case "unavailable": return "Profile unavailable (no mutual servers or friends?). Still checking";
        case "error": return `Error: ${r?.lastError ?? "?"}`;
        default: return r?.lastChecked ? "No badge" : "Not checked yet";
    }
}

function Btn(props: { onClick: () => void; children: ReactNode; primary?: boolean; disabled?: boolean; }) {
    const { onClick, children, primary, disabled } = props;
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            style={{ ...S.btn, ...(primary ? S.primary : null), opacity: disabled ? 0.5 : 1, cursor: disabled ? "not-allowed" : "pointer" }}
        >
            {children}
        </button>
    );
}

function useWatchState() {
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    useEffect(() => {
        const off = core.subscribe(() => (force as () => void)());
        const t = setInterval(() => (force as () => void)(), 30000); // keeps "X min ago" fresh
        return () => { off(); clearInterval(t); };
    }, []);
    return core.state;
}

export function WatchPanel({ onTestSound, onShowBanner }: { onTestSound(): void; onShowBanner(): void; }) {
    const st = useWatchState();
    const { ids } = st;

    return (
        <div style={S.wrap}>
            <div style={S.box}>
                <div>
                    {st.running
                        ? (st.message || "Checking…")
                        : st.lastCycleAt
                            ? `Last check: ${formatAgo(st.lastCycleAt)}`
                            : "First check will start after logging in"}
                </div>
                {st.nextAt > 0 && !st.running && (
                    <div style={S.sub}>Next check in {formatIn(st.nextAt)}</div>
                )}
            </div>

            <div style={S.row}>
                <Btn primary disabled={st.running || ids.length === 0} onClick={() => { void core.checkNow(); }}>Check Now</Btn>
                <Btn onClick={onTestSound}>Test Sound</Btn>
                {st.pending.size > 0 && <Btn onClick={onShowBanner}>Show Banner ({st.pending.size})</Btn>}
            </div>

            {st.invalid.length > 0 && (
                <div style={S.warn}>Unrecognized entries (numeric IDs required): {st.invalid.join(", ")}</div>
            )}

            {ids.length === 0 ? (
                <div style={S.sub}>Watch list is empty. Enter user IDs in the field above (enable Developer Mode → right-click a user → Copy User ID).</div>
            ) : ids.map(id => {
                const status = core.statusOf(id);
                const rec = st.records.get(id);
                return (
                    <div key={id} style={S.user}>
                        <img src={core.avatarUrl(id, rec?.avatar)} alt="" width={36} height={36} style={{ borderRadius: "50%", flex: "0 0 auto" }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={S.name}>{core.displayName(id)}</div>
                            <div style={S.sub}>{id} · checked: {formatAgo(rec?.lastChecked)}</div>
                            <div style={{ fontSize: 12, color: STATUS_COLOR[status] }}>{statusText(id, status)}</div>
                        </div>
                        <Btn onClick={() => { void Promise.resolve(openUserProfile(id)).catch(() => { }); }}>Profile</Btn>
                        {status === "confirmed" && <Btn onClick={() => core.rearm(id)}>Watch Again</Btn>}
                    </div>
                );
            })}
        </div>
    );
}

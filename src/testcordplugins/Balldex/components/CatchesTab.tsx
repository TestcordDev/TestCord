/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SettingsTab, wrapTab } from "@components/settings";
import { ChannelStore, NavigationRouter, React, Select, TextInput, useEffect, useMemo, useState } from "@webpack/common";

import { type CatchLog,clearCatches, getCatches, loadCatches, subscribe } from "../store";

type FilterType = "all" | "regular" | "shiny" | "special";

const filterOptions = [
    { label: "All Types", value: "all" },
    { label: "Regular Only", value: "regular" },
    { label: "Shinies Only", value: "shiny" },
    { label: "Special Only", value: "special" }
];

function CatchesTab() {
    const [catches, setCatches] = useState<CatchLog[]>(getCatches());
    const [filterType, setFilterType] = useState<FilterType>("all");
    const [searchQuery, setSearchQuery] = useState("");

    useEffect(() => {
        void loadCatches();
        return subscribe(() => setCatches([...getCatches()]));
    }, []);

    const stats = useMemo(() => {
        const total = catches.length;
        let shinies = 0;
        let specials = 0;
        const uniqueBalls = new Set<string>();

        for (const item of catches) {
            if (item.isShiny) shinies++;
            if (item.isSpecial) specials++;
            uniqueBalls.add(item.ballName.toLowerCase());
        }

        return {
            total,
            shinies,
            specials,
            unique: uniqueBalls.size
        };
    }, [catches]);

    const filtered = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return catches.filter(item => {
            if (filterType === "regular" && (item.isShiny || item.isSpecial)) return false;
            if (filterType === "shiny" && !item.isShiny) return false;
            if (filterType === "special" && !item.isSpecial) return false;

            if (q) {
                const matchName = item.ballName.toLowerCase().includes(q);
                const matchGuild = item.guildName?.toLowerCase().includes(q);
                const matchChannel = item.channelName?.toLowerCase().includes(q);
                const matchStats = item.cardStats?.toLowerCase().includes(q);
                if (!matchName && !matchGuild && !matchChannel && !matchStats) return false;
            }

            return true;
        });
    }, [catches, filterType, searchQuery]);

    return (
        <SettingsTab>
            <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(4, 1fr)",
                gap: "12px",
                marginBottom: "20px"
            }}>
                <div style={{
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    padding: "14px 16px",
                    border: "1px solid var(--background-modifier-accent)"
                }}>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)", textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>
                        Total Sniped
                    </div>
                    <div style={{ fontSize: "24px", fontWeight: 700, color: "var(--header-primary)", marginTop: "4px" }}>
                        {stats.total}
                    </div>
                </div>

                <div style={{
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    padding: "14px 16px",
                    border: "1px solid rgba(245, 178, 35, 0.3)"
                }}>
                    <div style={{ fontSize: "12px", color: "#f5b223", textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>
                        Shinies
                    </div>
                    <div style={{ fontSize: "24px", fontWeight: 700, color: "#f5b223", marginTop: "4px" }}>
                        {stats.shinies}
                    </div>
                </div>

                <div style={{
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    padding: "14px 16px",
                    border: "1px solid rgba(168, 85, 247, 0.3)"
                }}>
                    <div style={{ fontSize: "12px", color: "#c084fc", textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>
                        Specials
                    </div>
                    <div style={{ fontSize: "24px", fontWeight: 700, color: "#c084fc", marginTop: "4px" }}>
                        {stats.specials}
                    </div>
                </div>

                <div style={{
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    padding: "14px 16px",
                    border: "1px solid rgba(59, 130, 246, 0.3)"
                }}>
                    <div style={{ fontSize: "12px", color: "#60a5fa", textTransform: "uppercase", fontWeight: 700, letterSpacing: "0.5px" }}>
                        Unique
                    </div>
                    <div style={{ fontSize: "24px", fontWeight: 700, color: "#60a5fa", marginTop: "4px" }}>
                        {stats.unique}
                    </div>
                </div>
            </div>

            <div style={{ display: "flex", gap: "12px", marginBottom: "16px", alignItems: "center" }}>
                <div style={{ flex: 1 }}>
                    <TextInput
                        placeholder="Search by ball name, server, or stats..."
                        value={searchQuery}
                        onChange={setSearchQuery}
                    />
                </div>
                <div style={{ width: "170px" }}>
                    <Select
                        options={filterOptions}
                        isSelected={v => v === filterType}
                        select={v => setFilterType(v as FilterType)}
                        serialize={v => v}
                        placeholder="Type Filter"
                    />
                </div>
                <button
                    className="vc-btn-base vc-btn-small vc-settings-theme-links-reset"
                    style={{ marginLeft: "auto" }}
                    onClick={() => {
                        if (confirm("Clear all sniped countryball history?")) {
                            void clearCatches();
                        }
                    }}
                >
                    Clear History
                </button>
            </div>

            {filtered.length === 0 ? (
                <div style={{
                    textAlign: "center",
                    color: "var(--text-muted)",
                    padding: "48px 16px",
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    border: "1px dashed var(--background-modifier-accent)"
                }}>
                    <div style={{ fontSize: "16px", fontWeight: 600, color: "var(--header-secondary)", marginBottom: "6px" }}>
                        {catches.length === 0 ? "No sniped countryballs yet" : "No results match your search"}
                    </div>
                    <div style={{ fontSize: "13px" }}>
                        {catches.length === 0
                            ? "Countryballs caught by you will automatically appear here with their stats, rarity, and server location."
                            : "Try searching with a different keyword or resetting your filters."}
                    </div>
                </div>
            ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {filtered.map(item => (
                        <div
                            key={item.id}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "12px",
                                padding: "10px 14px",
                                borderRadius: "8px",
                                background: "var(--background-secondary)",
                                border: item.isShiny
                                    ? "1px solid rgba(245, 178, 35, 0.4)"
                                    : item.isSpecial
                                    ? "1px solid rgba(168, 85, 247, 0.4)"
                                    : "1px solid var(--background-modifier-accent)",
                                transition: "background 0.15s ease"
                            }}
                        >
                            <span style={{
                                padding: "3px 8px",
                                borderRadius: "4px",
                                fontSize: "11px",
                                fontWeight: 700,
                                background: "var(--status-positive-background)",
                                color: "var(--status-positive-text)",
                                letterSpacing: "0.5px"
                            }}>
                                SNIPED
                            </span>

                            <span style={{
                                fontSize: "15px",
                                fontWeight: 600,
                                color: "var(--header-primary)"
                            }}>
                                {item.ballName}
                            </span>

                            {item.rarity !== undefined && (
                                <span style={{
                                    fontSize: "11px",
                                    padding: "2px 6px",
                                    borderRadius: "4px",
                                    background: "var(--background-tertiary)",
                                    color: "var(--text-muted)",
                                    fontWeight: 600
                                }}>
                                    #{item.rarity}
                                </span>
                            )}

                            {item.isShiny && (
                                <span style={{
                                    fontSize: "11px",
                                    padding: "2px 7px",
                                    borderRadius: "4px",
                                    background: "rgba(245, 178, 35, 0.15)",
                                    color: "#f5b223",
                                    border: "1px solid rgba(245, 178, 35, 0.35)",
                                    fontWeight: 600
                                }}>
                                    Shiny
                                </span>
                            )}

                            {item.isSpecial && (
                                <span style={{
                                    fontSize: "11px",
                                    padding: "2px 7px",
                                    borderRadius: "4px",
                                    background: "rgba(168, 85, 247, 0.15)",
                                    color: "#c084fc",
                                    border: "1px solid rgba(168, 85, 247, 0.35)",
                                    fontWeight: 600
                                }}>
                                    Special
                                </span>
                            )}

                            {item.cardStats && (
                                <code style={{
                                    fontSize: "11px",
                                    padding: "2px 6px",
                                    borderRadius: "4px",
                                    background: "var(--background-tertiary)",
                                    color: "var(--text-normal)",
                                    fontFamily: "var(--font-code)"
                                }}>
                                    {item.cardStats}
                                </code>
                            )}

                            <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: "12px" }}>
                                <span
                                    style={{
                                        fontSize: "12px",
                                        color: (item.channelId && item.messageId) ? "var(--text-link)" : "var(--text-muted)",
                                        cursor: (item.channelId && item.messageId) ? "pointer" : "default",
                                        textDecoration: (item.channelId && item.messageId) ? "underline" : "none"
                                    }}
                                    onClick={() => {
                                        if (!item.channelId || !item.messageId) return;
                                        const channel = ChannelStore.getChannel(item.channelId);
                                        const guildId = channel?.guild_id ?? "@me";
                                        NavigationRouter.transitionTo(`/channels/${guildId}/${item.channelId}/${item.messageId}`);
                                    }}
                                >
                                    {item.guildName ? `${item.guildName} • #${item.channelName}` : `#${item.channelName ?? "chat"}`}
                                </span>

                                <span style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                                    {new Date(item.timestamp).toLocaleString(undefined, {
                                        month: "short",
                                        day: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit"
                                    })}
                                </span>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </SettingsTab>
    );
}

export default wrapTab(CatchesTab, "Ballsdex Catches");

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { wrapTab } from "@components/settings";
import { copyWithToast } from "@utils/discord";
import { React, Select, Switch, TextInput, useEffect, useMemo, useState } from "@webpack/common";

import { type BallEntry,BALLS_DATA } from "../ballsData";

const PREFS_KEY = "Balldex_identifier_prefs";

const COLOUR_FILTERS: Array<{ value: string; label: string; hex: string; }> = [
    { value: "black", label: "Black", hex: "#000000" },
    { value: "white", label: "White", hex: "#ffffff" },
    { value: "red", label: "Red", hex: "#ff4d4d" },
    { value: "orange", label: "Orange", hex: "#ff9422" },
    { value: "yellow", label: "Yellow", hex: "#ffd622" },
    { value: "green", label: "Green", hex: "#33cc44" },
    { value: "blue", label: "Blue", hex: "#3b66ff" },
    { value: "purple", label: "Purple", hex: "#a833ff" }
];

const SYMBOL_FILTERS: Array<{ value: string; label: string; glyph: string; }> = [
    { value: "star", label: "Star(s)", glyph: "★" },
    { value: "moon", label: "Moon", glyph: "☾" },
    { value: "sun", label: "Sun", glyph: "☀" },
    { value: "animal", label: "Animal", glyph: "🐦" },
    { value: "text", label: "Text", glyph: "A" },
    { value: "shield", label: "Shield", glyph: "⛨" }
];

const FEATURE_FILTERS: Array<{ value: string; label: string; glyph: string; }> = [
    { value: "horizontal", label: "Horizontal Stripe(s)", glyph: "▬" },
    { value: "vertical", label: "Vertical Stripe(s)", glyph: "▮" },
    { value: "diagonal", label: "Diagonal Stripe(s)", glyph: "✕" },
    { value: "triangle", label: "Triangle(s)", glyph: "▲" },
    { value: "circle", label: "Circle", glyph: "●" }
];

type SortType = "rarity" | "alphabetical" | "fewestColors";

const COLOUR_HEX: Record<string, string> = Object.fromEntries(COLOUR_FILTERS.map(c => [c.value, c.hex]));

const SYMBOL_GLYPHS: Record<string, string> = Object.fromEntries(
    [...SYMBOL_FILTERS, ...FEATURE_FILTERS].map(s => [s.value, s.glyph])
);

function artUrl(entry: BallEntry, ext: "webp" | "png"): string {
    return `https://ballsdexutilities.app/flag_images/${encodeURIComponent(entry.filename)}.${ext}`;
}

function BallArt({ entry }: { entry: BallEntry; }) {
    const [step, setStep] = useState(0);
    const src = step === 0 ? artUrl(entry, "webp") : artUrl(entry, "png");

    if (step >= 2) {
        return (
            <div style={{
                width: "100%", height: "110px", display: "flex", alignItems: "center",
                justifyContent: "center", color: "var(--text-muted)", fontSize: "11px"
            }}>
                no artwork
            </div>
        );
    }

    return (
        <img
            src={src}
            alt={entry.name}
            loading="lazy"
            onError={() => setStep(s => s + 1)}
            style={{ maxHeight: "110px", maxWidth: "100%", objectFit: "contain" }}
        />
    );
}

interface Prefs {
    wave8Only: boolean;
    sort: SortType;
}

function loadDefaultPrefs(): Prefs {
    return { wave8Only: false, sort: "rarity" };
}

function BallIdentifier() {
    const [prefs, setPrefs] = useState<Prefs>(loadDefaultPrefs);
    const [prefsLoaded, setPrefsLoaded] = useState(false);
    const [activeColours, setActiveColours] = useState<Set<string>>(new Set());
    const [activeSymbols, setActiveSymbols] = useState<Set<string>>(new Set());
    const [activeFeatures, setActiveFeatures] = useState<Set<string>>(new Set());
    const [search, setSearch] = useState("");

    useEffect(() => {
        void DataStore.get<Prefs>(PREFS_KEY).then(saved => {
            if (saved && typeof saved === "object") {
                setPrefs({ wave8Only: Boolean(saved.wave8Only), sort: saved.sort ?? "rarity" });
            }
            setPrefsLoaded(true);
        });
    }, []);

    useEffect(() => {
        if (prefsLoaded) void DataStore.set(PREFS_KEY, prefs);
    }, [prefs, prefsLoaded]);

    const toggleSet = (set: Set<string>, value: string, apply: (s: Set<string>) => void) => {
        const next = new Set(set);
        if (next.has(value)) next.delete(value);
        else next.add(value);
        apply(next);
    };

    const filtered = useMemo(() => {
        const list = BALLS_DATA.filter(ball => {
            if (prefs.wave8Only && ball.wave !== 8) return false;

            for (const c of activeColours) {
                if (!ball.colours?.includes(c)) return false;
            }
            for (const s of activeSymbols) {
                if (!ball.symbols?.includes(s)) return false;
            }
            for (const f of activeFeatures) {
                if (!ball.symbols?.includes(f)) return false;
            }

            const q = search.trim().toLowerCase();
            if (q && !ball.name.toLowerCase().includes(q)) return false;

            return true;
        });

        const sorted = [...list];
        switch (prefs.sort) {
            case "rarity":
                sorted.sort((a, b) => (a.rarity - b.rarity) || a.name.localeCompare(b.name));
                break;
            case "fewestColors":
                sorted.sort((a, b) => (a.colours.length - b.colours.length) || a.name.localeCompare(b.name));
                break;
            case "alphabetical":
            default:
                sorted.sort((a, b) => a.name.localeCompare(b.name));
        }
        return sorted;
    }, [prefs.wave8Only, prefs.sort, activeColours, activeSymbols, activeFeatures, search]);

    const clearFilters = () => {
        setActiveColours(new Set());
        setActiveSymbols(new Set());
        setActiveFeatures(new Set());
        setSearch("");
    };

    const anyFilter = activeColours.size + activeSymbols.size + activeFeatures.size > 0 || search.trim() !== "";

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                Identify countryballs by their colours, symbols and features.
            </div>

            <div style={{
                display: "flex",
                flexDirection: "column",
                gap: "10px",
                padding: "14px 16px",
                borderRadius: "8px",
                background: "var(--background-secondary)",
                border: "1px solid var(--background-modifier-accent)"
            }}>
                <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase" }}>
                    Colours
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {COLOUR_FILTERS.map(c => (
                        <FilterChip
                            key={c.value}
                            label={c.label}
                            active={activeColours.has(c.value)}
                            onClick={() => toggleSet(activeColours, c.value, setActiveColours)}
                            dotHex={c.hex}
                        />
                    ))}
                </div>

                <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", marginTop: "4px" }}>
                    Symbols
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {SYMBOL_FILTERS.map(s => (
                        <FilterChip
                            key={s.value}
                            label={s.label}
                            glyph={s.glyph}
                            active={activeSymbols.has(s.value)}
                            onClick={() => toggleSet(activeSymbols, s.value, setActiveSymbols)}
                        />
                    ))}
                </div>

                <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", marginTop: "4px" }}>
                    Geometric Features
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {FEATURE_FILTERS.map(f => (
                        <FilterChip
                            key={f.value}
                            label={f.label}
                            glyph={f.glyph}
                            active={activeFeatures.has(f.value)}
                            onClick={() => toggleSet(activeFeatures, f.value, setActiveFeatures)}
                        />
                    ))}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", marginTop: "4px" }}>
                    {React.createElement(Switch as any, {
                        value: prefs.wave8Only,
                        onChange: (v: boolean) => setPrefs(p => ({ ...p, wave8Only: v }))
                    })}
                    <span style={{ fontSize: "13px" }}>Only show latest wave (wave 8) balls</span>
                    <div style={{ flex: 1, minWidth: "180px" }}>
                        <TextInput
                            placeholder="Search by name..."
                            value={search}
                            onChange={setSearch}
                        />
                    </div>
                    <button
                        className="vc-btn-base vc-btn-small vc-settings-theme-links-reset"
                        onClick={clearFilters}
                        disabled={!anyFilter}
                    >
                        Clear filters
                    </button>
                </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
                <span style={{ fontSize: "13px", fontWeight: 600 }}>
                    {filtered.length} ball{filtered.length === 1 ? "" : "s"}
                </span>
                <div style={{ width: "190px" }}>
                    <Select
                        options={[
                            { label: "Sort: Rarity", value: "rarity" },
                            { label: "Sort: Alphabetical", value: "alphabetical" },
                            { label: "Sort: Fewest Colours", value: "fewestColors" }
                        ]}
                        isSelected={v => v === prefs.sort}
                        select={v => setPrefs(p => ({ ...p, sort: v as SortType }))}
                        serialize={v => String(v)}
                        placeholder="Sort"
                    />
                </div>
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
                    <div style={{ fontSize: "15px", fontWeight: 600, color: "var(--header-secondary)", marginBottom: "6px" }}>
                        No balls match these filters
                    </div>
                    <div style={{ fontSize: "12px" }}>
                        Hints: try removing some filters to widen the search.
                    </div>
                </div>
            ) : (
                <div style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                    gap: "10px"
                }}>
                    {filtered.map(ball => (
                        <div
                            key={ball.name}
                            onClick={() => void copyWithToast(ball.name, `Ballsdex: copied ${ball.name}!`)}
                            style={{
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                gap: "4px",
                                padding: "10px 8px",
                                borderRadius: "8px",
                                background: "var(--background-secondary)",
                                border: "1px solid var(--background-modifier-accent)",
                                cursor: "pointer",
                                textAlign: "center"
                            }}
                        >
                            <div style={{ height: "112px", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                <BallArt entry={ball} />
                            </div>
                            <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--header-primary)" }}>
                                {ball.name}
                            </div>
                            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                                Rarity: {ball.rarity === 999 ? "n/a" : `#${ball.rarity}`}
                            </div>
                            {ball.artist && (
                                <div style={{ fontSize: "10px", color: "var(--text-muted)", fontStyle: "italic" }}>
                                    Artwork: {ball.artist}
                                </div>
                            )}
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "3px", justifyContent: "center", marginTop: "2px" }}>
                                {ball.colours?.map(c => (
                                    <span
                                        key={c}
                                        title={c}
                                        style={{
                                            width: "10px",
                                            height: "10px",
                                            borderRadius: "50%",
                                            background: COLOUR_HEX[c] ?? "transparent",
                                            border: c === "white" ? "1px solid var(--background-modifier-accent)" : "none",
                                            display: "inline-block"
                                        }}
                                    />
                                ))}
                                {ball.symbols?.map(s => (
                                    <span key={s} title={s} style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                                        {SYMBOL_GLYPHS[s] ?? ""}
                                    </span>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <div style={{ fontSize: "11px", color: "var(--text-muted)", textAlign: "center" }}>
                Artwork & metadata from <a href="https://ballsdexutilities.app/" target="_blank" rel="noreferrer">Ballsdex Utilities</a>. Not affiliated with the BallsDex Team.
            </div>
        </div>
    );
}

function FilterChip({ label, glyph, dotHex, active, onClick }: {
    label: string;
    glyph?: string;
    dotHex?: string;
    active: boolean;
    onClick: () => void;
}) {
    return (
        <button
            className="vc-btn-base vc-btn-small vc-settings-theme-links-reset"
            onClick={onClick}
            style={{
                opacity: active ? 1 : 0.5,
                fontWeight: active ? 700 : 400,
                display: "inline-flex",
                alignItems: "center",
                gap: "6px"
            }}
        >
            {dotHex && (
                <span style={{
                    width: "10px",
                    height: "10px",
                    borderRadius: "50%",
                    background: dotHex,
                    border: dotHex === "#ffffff" ? "1px solid var(--background-modifier-accent)" : "none",
                    display: "inline-block"
                }} />
            )}
            {glyph && <span>{glyph}</span>}
            {label}
        </button>
    );
}

export default wrapTab(BallIdentifier, "Ballsdex Identifier");

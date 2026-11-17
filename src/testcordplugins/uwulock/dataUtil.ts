/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** Splits "a|b|c" into an array */
export const L = (s: string): string[] =>
    s.split("|").map(x => x.trim()).filter(Boolean);

/**
 * Mini-DSL for dictionaries:
 *   key1, key2 = variant1 | variant2 | variant3
 * Lines starting with # are comments. Keys with spaces are multi-word phrases.
 */
export function dict(src: string): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const raw of src.split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const i = line.indexOf("=");
        if (i < 0) continue;
        const variants = L(line.slice(i + 1));
        if (!variants.length) continue;
        for (const key of line.slice(0, i).split(",")) {
            const k = key.trim().toLowerCase().replace(/\u0451/g, "\u0435").replace(/’/g, "'");
            if (k) out[k] = variants;
        }
    }
    return out;
}

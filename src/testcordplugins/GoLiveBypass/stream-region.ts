/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** Resolve an optional configured stream region, preserving Discord's fallback. */
export function pickConfiguredStreamRegion(configured: unknown, fallback: string | null): string | null {
    if (typeof configured !== "string") return fallback;
    const selected = configured.trim();
    return selected && selected !== "" ? selected : fallback;
}

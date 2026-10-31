/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ZWSP } from "@utils/text";

/**
 * Invisible install-date marker embedded in the user's pronouns.
 *
 * Format: ZWSP + "TCI:" + base36 ms-timestamp + ZWSP. The ZWSP padding makes
 * the whole token invisible in Discord's UI so it does not change what the
 * user sees, but is machine-readable so OG logic can key off "when they
 * installed Testcord" instead of "when they joined the Discord guild"
 * (which they may never do).
 *
 * Stamped exactly once (first install). `getInstallDateMarker` returns ""
 * when a marker is already present so we never rewrite or erase it.
 */

const MARKER_PREFIX = `${ZWSP}TCI:`;
const MARKER_SUFFIX = ZWSP;

/**
 * Extract the install timestamp (ms) from a pronouns string, if present.
 */
export function getInstallDate(pronouns?: string): number | undefined {
    if (!pronouns?.includes("TCI:")) return undefined;
    const m = new RegExp(`${ZWSP}TCI:([0-9a-z]+)${ZWSP}`).exec(pronouns);
    if (!m?.[1]) return undefined;
    const ts = parseInt(m[1], 36);
    return Number.isFinite(ts) ? ts : undefined;
}

/** True if the pronouns string already carries an install-date marker. */
export function hasInstallDateMarker(pronouns?: string): boolean {
    return getInstallDate(pronouns) !== undefined;
}

/**
 * Return the install-date marker to append to pronouns.
 * Returns "" if a marker already exists (never stamp twice).
 * Otherwise returns the marker carrying the current time.
 */
export function getInstallDateMarker(pronouns?: string): string {
    if (hasInstallDateMarker(pronouns)) return "";
    return `${MARKER_PREFIX}${Date.now().toString(36)}${MARKER_SUFFIX}`;
}

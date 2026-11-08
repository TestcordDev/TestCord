/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ZWSP } from "@utils/text";

/**
 * Invisible install-date marker embedded in the user's pronouns.
 *
 * The marker is FULLY invisible: the timestamp is encoded as runs of
 * zero-width characters (ZWJ U+200D) separated by ZWNJ (U+200C), so nothing
 * is ever visible in Discord's UI. Prefix/suffix are ZWNJ so the marker is
 * disjoint from the single-ZWSP heart-badge marker and never interferes with
 * it (and never gets stripped by the heart-badge toggle).
 *
 * Stamped exactly once (first install). `getInstallDateMarker` returns "" when
 * a marker is already present so we never rewrite or erase it, and it never
 * touches the user's actual pronouns (it is appended, not replaced).
 */

const ZWNJ = "\u200c";
const ZWJ = "\u200d";

/** Back-compat regex for the old visible "TCI:base36" marker. */
const OLD_MARKER_RE = new RegExp(`${ZWSP}TCI:([0-9a-z]+)${ZWSP}`);

/**
 * Extract the install timestamp (ms) from a pronouns string, if present.
 * Supports both the new invisible marker and the legacy visible one.
 */
export function getInstallDate(pronouns?: string): number | undefined {
    if (!pronouns) return undefined;

    // Legacy visible marker: ZWSP + "TCI:" + base36 + ZWSP
    if (pronouns.includes("TCI:")) {
        const m = OLD_MARKER_RE.exec(pronouns);
        if (m?.[1]) {
            const ts = parseInt(m[1], 36);
            if (Number.isFinite(ts)) return ts;
        }
    }

    // New invisible marker: ZWNJ + runs of ZWJ separated by ZWNJ + ZWNJ
    const m = /(\u200c)([\u200d\u200c]+)\u200c/.exec(pronouns);
    if (!m?.[2]) return undefined;
    const parts = m[2].split(ZWNJ);
    if (parts.length === 0) return undefined;
    const digits: string[] = [];
    for (const part of parts) {
        if (!part || part.length > 36 || !/^\u200d+$/.test(part)) return undefined;
        digits.push((part.length - 1).toString(36));
    }
    const ts = parseInt(digits.join(""), 36);
    return Number.isFinite(ts) ? ts : undefined;
}

/** True if the pronouns string already carries an install-date marker. */
export function hasInstallDateMarker(pronouns?: string): boolean {
    return getInstallDate(pronouns) !== undefined;
}

/**
 * Return the install-date marker to append to pronouns.
 * Returns "" if a marker already exists (never stamp twice).
 * Otherwise returns a fully invisible marker carrying the current time.
 */
export function getInstallDateMarker(pronouns?: string): string {
    if (hasInstallDateMarker(pronouns)) return "";
    const ts = Date.now().toString(36);
    const runs = ts.split("").map(ch => ZWJ.repeat(parseInt(ch, 36) + 1));
    return `${ZWNJ}${runs.join(ZWNJ)}${ZWNJ}`;
}

/** Regex matching an install-date marker: a ZWNJ-delimited run of ZWJ/ZWNJ. */
const DATE_MARKER_RE = /(\u200c)([\u200d\u200c]+)\u200c/;

/** Return the existing install-date marker substring, or "" if none. */
export function extractInstallDateMarker(pronouns?: string): string {
    if (!pronouns) return "";
    const m = DATE_MARKER_RE.exec(pronouns);
    return m ? m[0] : "";
}

/** Remove every install-date marker from a string. */
export function stripInstallDateMarkers(s: string): string {
    return s.replace(new RegExp(DATE_MARKER_RE.source, "g"), "");
}

/**
 * Build the desired pronouns string: the user's real (visible) pronouns, then
 * (optionally) the invisible heart marker (ZWSP), then the invisible
 * install-date marker. Markers are always APPENDED at the end, so the user's
 * real pronouns are never overwritten. The install-date marker is stamped
 * exactly once (preserved verbatim when present); the heart marker follows
 * `wantHeart`. Fully invisible — no visible glyphs are ever introduced.
 * Idempotent: re-running on an already-correct string returns it unchanged.
 */
export function buildPronounsWithMarkers(currentPronouns: string | undefined, wantHeart: boolean): string {
    const real = stripInstallDateMarkers((currentPronouns ?? "").replaceAll(ZWSP, ""));
    const dateMarker = hasInstallDateMarker(currentPronouns)
        ? extractInstallDateMarker(currentPronouns)
        : getInstallDateMarker(currentPronouns);
    const desired = real + (wantHeart ? ZWSP : "") + dateMarker;
    if (desired.length > 40) {
        return currentPronouns ?? "";
    }
    return desired;
}

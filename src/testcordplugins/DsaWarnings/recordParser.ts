/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { DsaAction } from "./types";

/**
 * Regex matching Discord's old DSA record identifier format:
 * [Action/Report ID]-[Actioned/Target ID]-[Type]
 * Example: 100000000000000000-111111111111111111-user
 */
export const OLD_DSA_RECORD_REGEX = /^(\d{17,20})-(\d{17,20})-(user|guild|server)$/i;

/**
 * Regex matching a standard snowflake ID (17-20 digits):
 * New DSA record format: 100000000000000000
 */
export const SNOWFLAKE_REGEX = /^\d{17,20}$/;

export const DEFAULT_DSA_BROWSE_BASE_URL = "https://dsa.discord.food";

export interface ParsedDsaRecordInfo {
    rawId: string;
    actionId?: string;
    targetId?: string;
    targetType?: string;
    isOldRecord: boolean;
    searchId: string;
}

/**
 * Parses a DSA record ID or search query to determine whether it is an old composite record
 * or a new action-only record, and resolves the search ID accordingly.
 *
 * - Old records: Discord included the Actioned on ID (e.g. 100000000000000000-111111111111111111-user).
 *   Old records in DSA Lookup stay the same and are searched by the target user/guild ID (111111111111111111).
 * - New records: Discord removed the Actioned on ID (e.g. 100000000000000000).
 *   New records in DSA Lookup are searched by the Action ID (100000000000000000).
 */
export function parseDsaRecordId(recordOrId: string, fallbackTargetId?: string): ParsedDsaRecordInfo {
    const raw = (recordOrId || "").trim();

    // Old format: <action_id>-<target_id>-<type> (e.g. 100000000000000000-111111111111111111-user)
    const oldMatch = raw.match(OLD_DSA_RECORD_REGEX);
    if (oldMatch) {
        return {
            rawId: raw,
            actionId: oldMatch[1],
            targetId: oldMatch[2],
            targetType: oldMatch[3].toLowerCase(),
            isOldRecord: true,
            // Old records stay the same: searched by target user/server ID
            searchId: oldMatch[2]
        };
    }

    // Generic hyphenated format where middle segment is snowflake
    const segments = raw.split("-");
    if (segments.length >= 3 && SNOWFLAKE_REGEX.test(segments[1])) {
        return {
            rawId: raw,
            actionId: segments[0],
            targetId: segments[1],
            targetType: segments[2].toLowerCase(),
            isOldRecord: true,
            searchId: segments[1]
        };
    }

    // New format (single snowflake / action ID, e.g. 100000000000000000)
    if (SNOWFLAKE_REGEX.test(raw)) {
        return {
            rawId: raw,
            actionId: raw,
            targetId: undefined,
            isOldRecord: false,
            // This is the way it will search from now on: by the action ID
            searchId: raw
        };
    }

    // Fallback: use fallback target ID if available
    return {
        rawId: raw,
        actionId: undefined,
        targetId: fallbackTargetId,
        isOldRecord: false,
        searchId: fallbackTargetId || raw
    };
}

export function resolveDsaSearchId(input: string, fallbackTargetId?: string): string {
    const parsed = parseDsaRecordId(input, fallbackTargetId);
    return parsed.searchId || input;
}

export function buildDsaBrowseUrlString(recordOrId: string, baseUrl = DEFAULT_DSA_BROWSE_BASE_URL, fallbackTargetId?: string): string {
    const searchId = resolveDsaSearchId(recordOrId, fallbackTargetId);
    const url = new URL("/browse", baseUrl);
    if (searchId) {
        url.searchParams.set("parsedId", searchId);
    }
    url.searchParams.set("sort", "applicationDate");
    url.searchParams.set("order", "desc");
    return url.toString();
}

export function getDsaActionBrowseUrlString(action: DsaAction, baseUrl = DEFAULT_DSA_BROWSE_BASE_URL): string {
    // For old records, search by target/user ID so old records stay the same
    if (action.isOldRecord && action.targetId) {
        return buildDsaBrowseUrlString(action.targetId, baseUrl);
    }
    // For new records, search by action ID (this is the way it will search from now on)
    if (!action.isOldRecord && (action.actionId || action.uuid)) {
        return buildDsaBrowseUrlString(action.actionId || action.uuid, baseUrl);
    }
    return buildDsaBrowseUrlString(action.searchId || action.parsedId, baseUrl);
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { PluginNative } from "@utils/types";

import {
    buildDsaBrowseUrlString,
    DEFAULT_DSA_BROWSE_BASE_URL,
    getDsaActionBrowseUrlString,
    OLD_DSA_RECORD_REGEX,
    ParsedDsaRecordInfo,
    parseDsaRecordId,
    resolveDsaSearchId,
    SNOWFLAKE_REGEX
} from "./recordParser";
import { settings } from "./settings";
import type { BreachRecord, CordCatUserInfo, DsaAction, DsaLookupResult, NativeCordCatResult } from "./types";

const logger = new Logger("DsaWarnings");
const SUCCESS_CACHE_TTL_MS = 5 * 60 * 1000;
const ERROR_CACHE_TTL_MS = 60 * 1000;
const RESULT_CACHE_MAX = 200;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
// Undefined on web builds, where the IPC bridge does not exist.
const Native = VencordNative.pluginHelpers.DsaWarnings as PluginNative<typeof import("./native")> | undefined;

const resultCache = new Map<string, { expiresAt: number; result: DsaLookupResult; }>();
let cachedApiKey = "";

export function isLikelyTruncatedCordCatKey(key: string) {
    return key.startsWith("cc_") && /^[0-9a-f]+$/i.test(key.slice(3)) && key.slice(3).length % 2 !== 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getString(record: Record<string, unknown>, key: string) {
    return typeof record[key] === "string" ? record[key] : "";
}

function getNullableString(record: Record<string, unknown>, key: string) {
    const v = record[key];
    return v == null || typeof v === "string" ? (v as string | null) : null;
}

function isBreachRecord(value: unknown): value is BreachRecord {
    if (!isRecord(value) || typeof value.source !== "string") return false;
    return value.categories == null || Array.isArray(value.categories) && value.categories.every(item => typeof item === "string");
}

function parseStringArray(value: unknown) {
    if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === "string" && item.length > 0);
    }
    if (value == null || typeof value !== "string" || value.length === 0) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0)
            : [];
    } catch {
        return [];
    }
}

function asNonEmptyString(value: string | null | undefined) {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function parseUserInfo(payload: Record<string, unknown>): CordCatUserInfo | null {
    const raw = payload.userInfo;
    if (!isRecord(raw)) return null;

    const parseGuildIdentity = (v: unknown) => {
        if (!isRecord(v)) return null;
        if (typeof v.tag !== "string" || typeof v.identity_guild_id !== "string") return null;
        return {
            tag: v.tag,
            identity_guild_id: v.identity_guild_id,
            identity_enabled: v.identity_enabled === true
        };
    };

    return {
        id: getString(raw, "id"),
        username: asNonEmptyString(getString(raw, "username")) ?? undefined,
        global_name: asNonEmptyString(getNullableString(raw, "global_name")) ?? undefined,
        discriminator: asNonEmptyString(getString(raw, "discriminator")) ?? undefined,
        avatar: asNonEmptyString(getNullableString(raw, "avatar")) ?? undefined,
        banner: asNonEmptyString(getNullableString(raw, "banner")) ?? undefined,
        public_flags: typeof raw.public_flags === "number" ? raw.public_flags : undefined,
        accent_color: typeof raw.accent_color === "number" ? raw.accent_color : null,
        clan: parseGuildIdentity(raw.clan),
        primary_guild: parseGuildIdentity(raw.primary_guild),
    };
}

export {
    buildDsaBrowseUrlString,
    DEFAULT_DSA_BROWSE_BASE_URL,
    getDsaActionBrowseUrlString,
    OLD_DSA_RECORD_REGEX,
    parseDsaRecordId,
    resolveDsaSearchId,
    SNOWFLAKE_REGEX
};
export type { ParsedDsaRecordInfo };

function normalizeCordCatStatement(value: unknown, parsedId: string): DsaAction | null {
    if (!isRecord(value)) return null;

    const category = getString(value, "category");
    const decisionProvision = getNullableString(value, "decision_provision");
    if (!category && !decisionProvision) return null;

    const rawId = getString(value, "uuid") || getString(value, "id");
    const rawParsedId = getString(value, "parsedId") || getString(value, "parsed_id");
    const recordInfo = parseDsaRecordId(rawId || rawParsedId, parsedId);

    // Dummy "100000000000000000" in parsedId indicates Actioned ID was missing in new transparency reports
    const isNewFormatDummy = rawParsedId === "100000000000000000" || rawId === "100000000000000000";
    const isOldRecord = recordInfo.isOldRecord && !isNewFormatDummy;

    const actionId = recordInfo.actionId || (isNewFormatDummy ? rawId : undefined);
    const targetId = isOldRecord ? (recordInfo.targetId || parsedId) : undefined;
    // New records search by action ID from now on; old records stay the same (searched by target ID)
    const searchId = isOldRecord ? (targetId || parsedId) : (actionId || rawId || parsedId);
    const uuid = rawId || actionId || `${parsedId}-${category}-${getString(value, "application_date")}`;

    return {
        uuid,
        parsedId: searchId,
        actionId,
        targetId,
        targetType: recordInfo.targetType,
        searchId,
        isOldRecord,
        decisionVisibility: getNullableString(value, "decision_visibility"),
        endDateVisibilityRestriction: getNullableString(value, "end_date_visibility_restriction"),
        decisionMonetary: getNullableString(value, "decision_monetary"),
        endDateMonetaryRestriction: getNullableString(value, "end_date_monetary_restriction"),
        decisionProvision,
        endDateServiceRestriction: getNullableString(value, "end_date_service_restriction"),
        decisionAccount: getNullableString(value, "decision_account"),
        endDateAccountRestriction: getNullableString(value, "end_date_account_restriction"),
        decisionGround: getString(value, "decision_ground") || getString(value, "incompatible_content_ground"),
        incompatibleContentGround: getString(value, "incompatible_content_ground"),
        incompatibleContentExplanation: getString(value, "incompatible_content_explanation"),
        incompatibleContentIllegal: value.incompatible_content_illegal as string | boolean | null,
        category,
        categorySpecification: (value.category_specification ?? null) as string | string[] | null,
        categorySpecificationOther: getNullableString(value, "category_specification_other"),
        contentType: (value.content_type ?? value.decision_provision ?? "") as string | string[],
        applicationDate: getString(value, "application_date"),
        decisionFacts: getString(value, "decision_facts"),
        automatedDetection: (value.automated_detection ?? "") as string | boolean,
        sourceType: getString(value, "source_type"),
        createdAt: getString(value, "created_at") || getString(value, "application_date")
    };
}

function isRestrictionActive(endDate: string | null) {
    if (endDate == null || endDate.length === 0) return true;
    const parsed = Date.parse(endDate);
    if (Number.isNaN(parsed)) return true;
    return parsed > Date.now();
}

export function getActiveRestrictionLabels(action: DsaAction) {
    const labels: string[] = [];
    const decisionVisibility: string[] = Array.isArray(action.decisionVisibility)
        ? action.decisionVisibility.filter((v): v is string => typeof v === "string" && v.length > 0)
        : asNonEmptyString(action.decisionVisibility)
            ? [asNonEmptyString(action.decisionVisibility)!]
            : [];

    if (action.decisionAccount && isRestrictionActive(action.endDateAccountRestriction)) {
        labels.push(action.decisionAccount);
    }
    if (action.decisionProvision && isRestrictionActive(action.endDateServiceRestriction)) {
        labels.push(action.decisionProvision);
    }
    if (action.decisionMonetary && isRestrictionActive(action.endDateMonetaryRestriction)) {
        labels.push(action.decisionMonetary);
    }
    if (decisionVisibility.length && isRestrictionActive(action.endDateVisibilityRestriction)) {
        labels.push(...decisionVisibility);
    }

    return Array.from(new Set(labels.filter(Boolean)));
}

export function getActionTags(action: DsaAction) {
    const specs = parseStringArray(action.categorySpecification);
    if (specs.length > 0) return specs;
    const other = parseStringArray(action.categorySpecificationOther);
    return other;
}

function setCache(parsedId: string, result: DsaLookupResult) {
    const ttl = result.kind === "ready" ? SUCCESS_CACHE_TTL_MS : ERROR_CACHE_TTL_MS;
    const now = Date.now();
    for (const [key, entry] of resultCache) {
        if (entry.expiresAt <= now) resultCache.delete(key);
    }
    resultCache.set(parsedId, { expiresAt: Date.now() + ttl, result });
    while (resultCache.size > RESULT_CACHE_MAX) {
        const oldest = resultCache.keys().next().value;
        if (!oldest) break;
        resultCache.delete(oldest);
    }
    return result;
}

export function invalidateWarnings(parsedId?: string) {
    if (parsedId) {
        resultCache.delete(parsedId);
        return;
    }
    resultCache.clear();
}

export function buildCordCatUrl(parsedId?: string) {
    // Public site, not the API host — browsers can't use api.cord.cat.
    return parsedId ? `https://cord.cat/${encodeURIComponent(parsedId)}` : "https://cord.cat/query";
}

export function hasCustomDsaBrowseUrl() {
    const base = settings.store.dsaBrowseBaseUrl.trim().replace(/\/+$/, "");
    return base.length > 0 && base !== DEFAULT_DSA_BROWSE_BASE_URL;
}

export function buildDsaBrowseUrl(recordOrId: string, fallbackTargetId?: string) {
    const base = settings.store.dsaBrowseBaseUrl.trim() || DEFAULT_DSA_BROWSE_BASE_URL;
    return buildDsaBrowseUrlString(recordOrId, base, fallbackTargetId);
}

export function getDsaActionBrowseUrl(action: DsaAction): string {
    // For old records, search by target/user ID so old records stay the same
    if (action.isOldRecord && action.targetId) {
        return buildDsaBrowseUrl(action.targetId);
    }
    // For new records, search by action ID (this is the way it will search from now on)
    if (!action.isOldRecord && (action.actionId || action.uuid)) {
        return buildDsaBrowseUrl(action.actionId || action.uuid);
    }
    return buildDsaBrowseUrl(action.searchId || action.parsedId);
}

export function buildProfileLookupUrl(userId: string, action?: DsaAction): string {
    if (hasCustomDsaBrowseUrl()) {
        return action ? getDsaActionBrowseUrl(action) : buildDsaBrowseUrl(userId);
    }
    return buildCordCatUrl(userId);
}

async function readCappedText(response: Response) {
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error("Response was too large.");

    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw new Error("Response was too large.");
    return text;
}

async function webFetchCordCatQuery(parsedId: string): Promise<NativeCordCatResult> {
    const apiKey = settings.store.cordCatApiKey.trim();
    if (!apiKey) {
        return {
            ok: false,
            authError: true,
            error: "No CordCat API key configured. Open plugin settings and add your key from https://cord.cat/dashboard."
        };
    }

    const url = new URL(`/api/v2/query/${encodeURIComponent(parsedId)}`, settings.store.cordCatApiBaseUrl);
    if (url.protocol !== "https:") return { ok: false, error: "CordCat API URL must use https." };

    // The browser extension injects the CORS response headers and strips the Origin header that
    // CordCat answers with a 500. Builds without that (userscript, standalone web) cannot reach it.
    try {
        const response = await fetch(url, {
            headers: { "Accept": "application/json", "X-API-Key": apiKey },
            redirect: "error",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        return { ok: true, status: response.status, body: await readCappedText(response) };
    } catch (error) {
        // fetch only rejects with a TypeError when the request never completed, which for a
        // cross-origin call means CordCat's CORS answer never reached us.
        if (error instanceof TypeError) {
            return {
                ok: false,
                error: "CordCat blocked the browser request. DSA lookups need the TestCord browser extension with its network rules loaded, or the desktop app."
            };
        }
        const reason = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `Could not reach CordCat: ${reason}` };
    }
}

function parseReadyResponse(parsedId: string, body: string): DsaLookupResult | null {
    const payload: unknown = JSON.parse(body);
    if (!isRecord(payload)) return null;

    const userInfo = parseUserInfo(payload);

    const statements: unknown[] = Array.isArray(payload.statements) ? payload.statements : [];
    const allActions = statements
        .map(s => normalizeCordCatStatement(s, parsedId))
        .filter((a): a is DsaAction => a !== null)
        .sort((a, b) => Date.parse(b.applicationDate) - Date.parse(a.applicationDate));

    const activeActions = allActions.filter(a => getActiveRestrictionLabels(a).length > 0);

    const breachObj = isRecord(payload.breach) ? payload.breach : null;
    const breachSuccess = breachObj?.success === true;
    const breachFailed = breachObj?.success === false;

    let breaches: BreachRecord[] = [];
    let breachError: string | null = null;
    let breachCount = 0;

    if (breachSuccess) {
        const breachData = isRecord(breachObj!.data) ? breachObj!.data : null;
        const results = Array.isArray(breachData?.results) ? breachData!.results : [];
        breaches = results.filter(isBreachRecord);
        breachCount = typeof breachObj!.resultsCount === "number" ? breachObj!.resultsCount : breaches.length;
    } else if (breachFailed && isRecord(breachObj!.error)) {
        const errObj = breachObj!.error as Record<string, unknown>;
        breachError = `${errObj.status ?? "unknown"}: ${errObj.message ?? "unknown error"}`;
    }

    const breachStatus = breachSuccess ? "ready" as const
        : breachFailed ? "error" as const
        : "unavailable" as const;

    return {
        kind: "ready",
        userInfo,
        actions: activeActions,
        breaches,
        breachStatus,
        breachError,
        breachCount
    };
}

export async function fetchActiveWarnings(parsedId: string): Promise<DsaLookupResult> {
    const currentApiKey = settings.store.cordCatApiKey.trim();
    if (currentApiKey !== cachedApiKey) {
        resultCache.clear();
        cachedApiKey = currentApiKey;
    }

    const cached = resultCache.get(parsedId);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.result;
    }

    try {
        const fetchQuery = Native?.fetchCordCatQuery ?? webFetchCordCatQuery;
        const nativeResult = await fetchQuery(parsedId);

        if (!nativeResult?.ok) {
            const msg = nativeResult ? nativeResult.error : "Native fetch returned no result.";
            if (!msg.includes("No CordCat API key")) {
                logger.warn("Native call failed:", msg);
            }
            return setCache(parsedId, { kind: "error", error: msg, authError: nativeResult?.authError });
        }

        if (nativeResult.status === 503) {
            const msg = `CordCat returned 503: ${(nativeResult.body ?? "").slice(0, 200)}`;
            logger.warn(msg);
            return setCache(parsedId, { kind: "unavailable", error: msg });
        }

        if (nativeResult.status === 401 || nativeResult.status === 403) {
            const hint = isLikelyTruncatedCordCatKey(currentApiKey)
                ? " Your saved key appears truncated (odd hex length). Copy the full key again from https://cord.cat/dashboard."
                : " Check or regenerate your key at https://cord.cat/dashboard.";
            const msg = `CordCat API key was rejected (HTTP ${nativeResult.status}).${hint}`;
            logger.warn(msg);
            return setCache(parsedId, { kind: "error", error: msg, authError: true });
        }

        if (nativeResult.status < 200 || nativeResult.status >= 300) {
            const msg = `CordCat returned HTTP ${nativeResult.status}: ${(nativeResult.body ?? "").slice(0, 200)}`;
            logger.warn(msg);
            return setCache(parsedId, { kind: "error", error: msg });
        }

        const parsed = parseReadyResponse(parsedId, nativeResult.body);
        if (parsed) return setCache(parsedId, parsed);

        const msg = "CordCat response is not a valid JSON object";
        logger.warn(msg);
        return setCache(parsedId, { kind: "error", error: msg });
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Failed to fetch CordCat data for ${parsedId}`, error);
        return setCache(parsedId, { kind: "error", error: msg });
    }
}

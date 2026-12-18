/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { Logger } from "@utils/Logger";
import { runAfterFirstRender } from "@utils/startup";
import type { Channel, Message, MessageJSON } from "@vencord/discord-types";
import { ChannelStore, FluxDispatcher, MessageStore, SelectedChannelStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

import { applyBatch, clearLogs, clearUnprotectedLogs, getAllHistoryForChannel, getChannelLogsAfter, getDatabase, getGuildLogs, getLogById, repairEditedRecords, runMaintenance, stripUncloneable } from "./db";
import { indexRecords, upsertInPlace } from "./mirrorIndex";
import { invalidateMessageClassCache } from "./render";
import { ensureAttachmentSaved, pruneSavedAttachments } from "./saveImage";
import { settings } from "./settings";
import { EditRecord, LoggedMessage, LogRecord, LogStatus, MessageCreatePayload, MessageDeleteBulkPayload, MessageDeletePayload, MessageUpdatePayload } from "./types";
import { deepClone, embedFingerprint, embedHasBody, withValidEmbedTimestamps } from "./utils";

const log = new Logger("MessageLoggerTestcord");
const recentMessages = new Map<string, LoggedMessage>();
const channelMessageCache = new Map<string, LoggedMessage>();
const pendingWrites = new Map<string, LogRecord>();
const pendingDeletes = new Set<string>();
const pendingUnknownDeletes = new Map<string, { payload: MessageDeletePayload; ts: number; }>();
// Edit-history revisions are immutable once recorded, so the same plain object can be
// carried across updates. Only legacy cache entries from before plain copies are ever
// cloned and stripped, once, before they are marked clean here.
const cleanEditRecords = new WeakSet<object>();
const PENDING_DELETE_TTL = 15_000;
const STATUS_PRIORITY: Record<LogStatus, number> = {
    [LogStatus.EDITED]: 0,
    [LogStatus.DELETED]: 1,
    [LogStatus.GHOST_PINGED]: 2
};
const EPHEMERAL = 64;

let flushTimer: ReturnType<typeof setTimeout> | undefined;
let maintenanceInterval: ReturnType<typeof setInterval> | undefined;
let flushChain = Promise.resolve();
let active = false;
let lastMaintenance = 0;
let maintenanceRunning = false;

interface MessageWithToJS {
    toJS(): MessageJSON;
}

type SnapshotMessage = Message | MessageJSON | LoggedMessage;

function hasToJS(message: SnapshotMessage): message is (Message | LoggedMessage) & MessageWithToJS {
    return "toJS" in message && typeof message.toJS === "function";
}

function snapshotMessage(message: SnapshotMessage): LoggedMessage {
    const raw = hasToJS(message) ? message.toJS() : message;
    const copy = deepClone(raw) as LoggedMessage;
    const rawAny = raw as any;
    const copyAny = copy as any;
    const { timestamp } = copy;
    const parsedTs = timestamp ? new Date(timestamp) : null;
    copy.timestamp = (parsedTs && !Number.isNaN(parsedTs.getTime()))
        ? parsedTs.toISOString()
        : new Date().toISOString();
    copy.attachments ??= [];
    copy.embeds ??= [];
    copy.mentions ??= [];
    copy.editHistory ??= [];
    // Normalize snake_case vs camelCase fields Discord may emit in different payloads
    copyAny.webhookId = copyAny.webhookId ?? rawAny.webhook_id ?? copyAny.webhook_id ?? null;
    copyAny.webhook_id = copyAny.webhookId;
    copyAny.guildId = copyAny.guildId ?? rawAny.guild_id ?? rawAny.guildId ?? copyAny.guild_id;
    copyAny.guild_id = copyAny.guildId;
    copyAny.channel_id = copyAny.channel_id ?? rawAny.channel_id ?? rawAny.channelId ?? copyAny.channelId;
    if (copy.author) {
        delete copy.author.email;
        delete copy.author.phone;
    }
    delete copy.customRenderedContent;
    delete copy.__messageloggerDiff;
    delete copy.__messageloggerDiffKey;
    delete copy.__messageloggerAggregated;
    delete copy.__messageloggerLastAppliedKey;
    // deepClone already drops function and symbol values during the copy pass,
    // so the result is natively structured-cloneable for IndexedDB without a
    // second full-tree stripUncloneable traversal.
    return copy;
}

/**
 * Flatten a payload's media into plain, prototype-less data.
 *
 * A stored copy of a message is plain JSON, but an update payload carries Discord's own
 * embed/attachment/component objects. Comparing the two directly never matches, so every
 * update looked like a change and a paginated bot filled its history with revisions that
 * differ from nothing. Storing the payload as it arrives is the other half: those objects
 * hold their data behind a prototype that IndexedDB drops on write, so the embed comes
 * back out with none of its fields left and every revision after the first reads as an
 * empty husk. Copying own enumerable data into bare objects makes what is compared and
 * what is logged the same plain shape the rest of the record is stored in. Cycles and
 * functions are dropped because structured clone rejects them.
 */
function toPlainMedia<T>(value: T, seen = new WeakSet<object>()): T {
    if (value == null || typeof value !== "object") return typeof value === "function" ? undefined as never : value;
    if (value instanceof Date) return value;
    if (seen.has(value)) return undefined as never;
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            const out: unknown[] = [];
            for (const item of value) {
                const mapped = toPlainMedia(item, seen);
                if (mapped !== undefined) out.push(mapped);
            }
            return out as never;
        }
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            const mapped = toPlainMedia((value as Record<string, unknown>)[key], seen);
            if (mapped !== undefined) out[key] = mapped;
        }
        return out as never;
    } finally {
        seen.delete(value);
    }
}

function getChannelCacheLimit(): number {
    const base = Number(settings.store.memoryCacheLimit) || 500;
    return Math.min(1500, Math.max(250, base * 2));
}

function remember(message: LoggedMessage) {
    while (!recentMessages.has(message.id) && recentMessages.size >= settings.store.memoryCacheLimit) {
        const oldestId = recentMessages.keys().next().value;
        if (!oldestId) break;
        recentMessages.delete(oldestId);
    }

    recentMessages.delete(message.id);
    recentMessages.set(message.id, message);
    // Keep channel cache in sync for per-channel DB fallback (supports reduced global cache)
    if (message.channel_id) {
        const limit = getChannelCacheLimit();
        channelMessageCache.delete(message.id);
        channelMessageCache.set(message.id, message);
        while (channelMessageCache.size > limit) {
            const first = channelMessageCache.keys().next().value;
            if (!first) break;
            channelMessageCache.delete(first);
        }
    }
}

export function getCachedLoggedMessage(id: string) {
    return recentMessages.get(id) ?? channelMessageCache.get(id);
}

export function isHistoryNewer(incoming: LoggedMessage["editHistory"], current: LoggedMessage["editHistory"]) {
    if (!Array.isArray(incoming) || incoming.length === 0) return false;
    if (!Array.isArray(current) || current.length === 0) return true;
    if (incoming.length !== current.length) return incoming.length > current.length;

    const incomingLast = incoming[incoming.length - 1];
    const currentLast = current[current.length - 1];
    if (!incomingLast || !currentLast) return false;

    const incomingTime = Date.parse(String(incomingLast.timestamp));
    const currentTime = Date.parse(String(currentLast.timestamp));
    if (Number.isFinite(incomingTime) && Number.isFinite(currentTime)) {
        return incomingTime > currentTime || incomingTime === currentTime && incomingLast.content !== currentLast.content;
    }
    return incomingLast.content !== currentLast.content;
}

export function isEditHistoryNewer(incoming: LoggedMessage, current?: LoggedMessage) {
    return isHistoryNewer(incoming.editHistory, current?.editHistory);
}

function mergeMessageHistory(target: LoggedMessage, incoming: LoggedMessage) {
    if (isEditHistoryTempCleared(target.id) || !isEditHistoryNewer(incoming, target)) return false;
    target.editHistory = incoming.editHistory;
    invalidateLoggedCaches(target.id);
    return true;
}

/**
 * Cache history-loaded messages (channel fetch) so a later delete has a
 * source snapshot even when the message was never seen via MESSAGE_CREATE
 * this session (e.g. an older DM photo loaded by scrolling).
 */
export function rememberLiveMessages(messages: LoggedMessage[]) {
    for (const m of messages) {
        if (!m?.id) continue;
        try {
            // Already have a snapshot for delete resolution; re-cloning every
            // fetched message on every channel switch was pure waste.
            // remember() refreshes recency and enforces the caps as before.
            const known = recentMessages.get(m.id) ?? channelMessageCache.get(m.id);
            if (known) {
                mergeMessageHistory(known, m);
                const channelCopy = channelMessageCache.get(m.id);
                if (channelCopy && channelCopy !== known) mergeMessageHistory(channelCopy, m);
                remember(known);
                continue;
            }
            if (((m.flags ?? 0) & EPHEMERAL) === EPHEMERAL) continue;
            let snapshot: LoggedMessage;
            try {
                snapshot = snapshotMessage(m);
            } catch {
                snapshot = m;
            }
            remember(snapshot);
        } catch { }
    }
}

export function cacheChannelMessages(records: LogRecord[]) {
    for (const rec of records) {
        if (isTempHiddenMessage(rec.message?.id)) continue;
        const id = rec.message?.id;
        if (id) {
            channelMessageCache.delete(id);
            channelMessageCache.set(id, rec.message);
            const known = recentMessages.get(id);
            if (known) mergeMessageHistory(known, rec.message);
        }
    }
    const limit = getChannelCacheLimit();
    while (channelMessageCache.size > limit) {
        const first = channelMessageCache.keys().next().value;
        if (!first) break;
        channelMessageCache.delete(first);
    }
}

const MAX_CACHED_CHANNEL_MIRRORS = 24;
class BoundedChannelMirrorMap extends Map<string, LogRecord[]> {
    override set(key: string, value: LogRecord[]): this {
        if (this.has(key)) this.delete(key);
        super.set(key, value);
        while (this.size > MAX_CACHED_CHANNEL_MIRRORS) {
            const oldest = this.keys().next().value;
            if (oldest === undefined) break;
            this.delete(oldest);
        }
        return this;
    }
}

// Per-channel mirror of two DB queries: every logged row of the channel that is
// not an edit, and every row carrying an edit history. They exist so a channel
// switch does not have to re-read the channel's whole log, which is why they have
// to be dropped whenever something actually changes those rows - a clear, an
// edit, a delete. They live here rather than in index.tsx so the functions that
// mutate the DB can invalidate them too; a stale copy is not a stale cache, it
// re-injects rows that no longer exist.
export const channelAllDeleted: Map<string, LogRecord[]> = new BoundedChannelMirrorMap();
export const channelAllEdited: Map<string, LogRecord[]> = new BoundedChannelMirrorMap();

export function trimMessageLoggerMemory(activeChannelId?: string | null) {
    for (const chId of [...channelAllDeleted.keys()]) {
        if (chId !== activeChannelId) channelAllDeleted.delete(chId);
    }
    for (const chId of [...channelAllEdited.keys()]) {
        if (chId !== activeChannelId) channelAllEdited.delete(chId);
    }
    const idleLimit = Math.max(200, Math.min(500, Number(settings.store.memoryCacheLimit) || 500));
    while (channelMessageCache.size > idleLimit) {
        const oldest = channelMessageCache.keys().next().value;
        if (oldest === undefined) break;
        channelMessageCache.delete(oldest);
    }
}
export const channelSnapshotVersions = new Map<string, number>();
const mirrorIndexes = new WeakMap<LogRecord[], Map<string, number>>();

export function snapshotVersion(channelId: string) {
    return channelSnapshotVersions.get(channelId) ?? 0;
}

export function isCurrentSnapshot(channelId: string, version: number) {
    return snapshotVersion(channelId) === version;
}

/** Bump only. For events that cannot change any already-logged row. */
export function touchChannelSnapshot(channelId: string) {
    channelSnapshotVersions.set(channelId, snapshotVersion(channelId) + 1);
}

/** Bump and drop the mirrors, so the next read comes back from the DB. */
export function forgetChannelSnapshots(channelId: string) {
    touchChannelSnapshot(channelId);
    channelAllDeleted.delete(channelId);
    channelAllEdited.delete(channelId);
}

export function invalidateChannelCache(channelId: string) {
    for (const [id, message] of [...recentMessages.entries()]) {
        if (message.channel_id !== channelId) continue;
        recentMessages.delete(id);
        invalidateLoggedCaches(id);
    }
    for (const [id, message] of [...channelMessageCache.entries()]) {
        if (message.channel_id !== channelId) continue;
        channelMessageCache.delete(id);
        invalidateLoggedCaches(id);
    }
}

// ── Render caches shared with the MessageStore override in index.tsx ──

export const mergedMessageCache = new Map<string, LoggedMessage>();
export const mergedEditTimestamps = new Map<string, number>();
// Live message object each merge snapshot came from. MessageStore updates are
// immutable, so a reference change means reactions/poll/flags moved on and the
// cached merge must be rebuilt - editedTimestamp alone misses reaction-only
// updates like poll votes.
export const mergedLiveMessageRefs = new Map<string, unknown>();
const MAX_MERGED_MESSAGES = 1000;

export function cacheMergedMessage(id: string, merged: LoggedMessage, editTimestamp: number, liveMessage: unknown) {
    mergedMessageCache.delete(id);
    mergedEditTimestamps.delete(id);
    mergedLiveMessageRefs.delete(id);
    while (mergedMessageCache.size >= MAX_MERGED_MESSAGES) {
        const oldest = mergedMessageCache.keys().next().value;
        if (oldest === undefined) break;
        invalidateLoggedCaches(oldest);
    }
    mergedMessageCache.set(id, merged);
    mergedEditTimestamps.set(id, editTimestamp);
    mergedLiveMessageRefs.set(id, liveMessage);
}

export function invalidateLoggedCaches(id: string) {
    invalidateMessageClassCache(id);
    mergedMessageCache.delete(id);
    mergedEditTimestamps.delete(id);
    mergedLiveMessageRefs.delete(id);
}

const tempClearedEditIds = new Set<string>();
export function isEditHistoryTempCleared(id: string) { return tempClearedEditIds.size > 0 && tempClearedEditIds.has(id); }
export function clearTempClearedEdits() { tempClearedEditIds.clear(); }

// Session-only hides from Delete Message (Temporary). Unlike the DB `hidden`
// flag, these never persist: after a restart the message appears back.
const tempHiddenMessageIds = new Set<string>();
export function isTempHiddenMessage(id: string | undefined): boolean {
    return id != null && tempHiddenMessageIds.has(id);
}

export function clearEditHistoryCache(id: string) {
    // Keep the message in cache but with empty history so hide is per-session and survives
    // future auto-embed updates that would otherwise re-queue the DB history.
    const existing = recentMessages.get(id) ?? channelMessageCache.get(id);
    if (existing) {
        const cleared = deepClone(existing);
        cleared.editHistory = [];
        recentMessages.set(id, cleared);
        channelMessageCache.set(id, cleared);
        const pending = pendingWrites.get(id);
        if (pending?.message) pending.message.editHistory = [];
    }
    invalidateLoggedCaches(id);
    tempClearedEditIds.add(id);
    // Also clear any pending edit record so it doesn't get re-queued with old history
    const pending = pendingWrites.get(id);
    if (pending && pending.status === LogStatus.EDITED) {
        // Keep the pending record but with cleared history, or drop it if now empty
        if (!pending.message.editHistory?.length) pendingWrites.delete(id);
    }
}

// ── Anti-antilog: merged from AntiAntilog ──
const SUPPRESS_EMBEDS = 1 << 2;
const mediaPreservedMessages = new WeakSet<object>();
// MessageStore already holds the edited copy by the time the flux handler runs, so a
// message missing from the logger caches can only be read back in its new state. The
// store patch calls preserveRemovedMedia before that happens and parks the pre-edit
// copy here, which is what gives webhook and embed-only edits a real previous version.
const preEditMessages = new WeakMap<object, SnapshotMessage>();

function isLegitimateOptimisticConfirmation(payload: MessageCreatePayload): boolean {
    const action: any = payload as any;
    if (action.optimistic) return true;

    const message: any = action?.message;
    const nonce = message?.nonce;
    const channelId = action.channelId ?? message?.channel_id ?? payload.channelId;

    if (channelId && nonce) {
        const existing = MessageStore.getMessage(channelId, nonce) as any;
        if (existing && (existing.state === "SENDING" || existing.isPending?.() === true)) {
            return true;
        }
    }

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return true;

    if (message?.author?.id === currentUserId && !settings.store.includeOwnMessages) {
        return true;
    }

    return false;
}

export function maybeStripAntilogNonce(payload: MessageCreatePayload) {
    try {
        if (!settings.store.blockAntilogNonce) return;

        const raw: any = (payload as any).message;
        if (!raw || !raw.nonce) return;
        if (raw.id === raw.nonce) return;

        const channelId = (payload as any).channelId ?? raw.channel_id;
        if (!channelId) return;

        if (isLegitimateOptimisticConfirmation(payload)) return;

        const antilogNonce = raw.nonce;
        raw.nonce = null;
        delete raw.nonce;

        if (settings.store.logAntiAntilogActivity) {
            log.info(`Blocked antilog nonce dedupe for ${channelId} (incoming ${raw.id} → antilog nonce ${antilogNonce}).`);
        }
    } catch (error) {
        log.error("Failed to evaluate incoming MESSAGE_CREATE for antilog.", error);
    }
}

// kept for internal calls
function stripAntilogNonce(payload: MessageCreatePayload) {
    return maybeStripAntilogNonce(payload);
}

export function preserveRemovedMedia(payload: MessageUpdatePayload) {
    try {
        const newMsg: any = (payload as any).message;
        if (!newMsg?.id || !newMsg?.channel_id) return;

        // The store patch and the flux handler both invoke this for the same
        // update; without the marker the second run redid every embed
        // fingerprint for nothing. Only messages that reached the old-message
        // lookup are marked, so a first run that bailed early (no old copy
        // yet) is still re-evaluated if the update arrives again.
        if (mediaPreservedMessages.has(newMsg)) return;

        // Only act on real user edits (with edited_timestamp). Auto link previews / proxy
        // refreshes come without edited_timestamp and should not be treated as "removed".
        if (newMsg.edited_timestamp == null) return;

        const old: any = MessageStore.getMessage(newMsg.channel_id, newMsg.id);
        if (!old) return;
        preEditMessages.set(newMsg, old);
        mediaPreservedMessages.add(newMsg);

        let updated: any = null;
        const ensureClone = () => {
            if (!updated) updated = { ...newMsg };
            return updated;
        };

        let restoredAttachments: any[] = [];

        if (settings.store.preserveRemovedEmbeds) {
            const oldEmbeds = old.embeds ?? [];
            if (oldEmbeds.length > 0) {
                const incomingEmbeds = newMsg.embeds;
                const oldFlags = old.flags ?? 0;
                const incomingFlags = newMsg.flags ?? oldFlags;
                const wasSuppressed = (oldFlags & SUPPRESS_EMBEDS) === SUPPRESS_EMBEDS;
                const nowSuppressed = (incomingFlags & SUPPRESS_EMBEDS) === SUPPRESS_EMBEDS;

                let removed: any[] = [];
                let baseEmbeds: any[] = incomingEmbeds ?? oldEmbeds;

                if (!wasSuppressed && nowSuppressed) {
                    removed = oldEmbeds;
                    baseEmbeds = incomingEmbeds ?? [];
                } else if (incomingEmbeds !== undefined) {
                    // Merge middle content for same-URL website embeds: if incoming has same URL but truncated description/fields, restore from old
                    const incomingByUrl = new Map<string, any>();
                    for (const e of incomingEmbeds) if (e?.url) incomingByUrl.set(e.url, e);
                    let hasMergedMiddle = false;
                    for (const old of oldEmbeds) {
                        if (!old?.url) continue;
                        const match: any = incomingByUrl.get(old.url);
                        if (!match) continue;
                        // Only fill an embed that came back as a husk. A paginated or
                        // tabbed bot reuses one url for every page and sends a whole new
                        // embed on each click, so merging here restores the previous
                        // page's footer onto the new one and the page number stops
                        // matching the rows.
                        if (embedHasBody(match)) continue;
                        if (old.description && !match.description) { match.description = old.description; hasMergedMiddle = true; }
                        if (old.title && !match.title) { match.title = old.title; hasMergedMiddle = true; }
                        if (Array.isArray(old.fields) && old.fields.length && (!Array.isArray(match.fields) || !match.fields.length)) { match.fields = deepClone(old.fields); hasMergedMiddle = true; }
                        if (old.author && !match.author) { match.author = deepClone(old.author); hasMergedMiddle = true; }
                        if (old.footer?.text && !match.footer?.text) { match.footer = deepClone(old.footer); hasMergedMiddle = true; }
                        if (old.provider && !match.provider) { match.provider = deepClone(old.provider); hasMergedMiddle = true; }
                        if (old.image?.url && !match.image?.url) { match.image = deepClone(old.image); hasMergedMiddle = true; }
                        if (old.thumbnail?.url && !match.thumbnail?.url) { match.thumbnail = deepClone(old.thumbnail); hasMergedMiddle = true; }
                    }
                    const seen = new Set(incomingEmbeds.map(embedFingerprint));
                    // Pure removal (e.g. stripped preview) restores the missing embeds. A fresh
                    // embed set (e.g. a bot advancing to the next step) is a legitimate replacement:
                    // resurrecting the old ones here piles stale embeds onto every edit.
                    const oldSeen = new Set(oldEmbeds.map(embedFingerprint));
                    const hasNewEmbeds = incomingEmbeds.some((e: any) => !oldSeen.has(embedFingerprint(e)));
                    removed = hasNewEmbeds ? [] : oldEmbeds.filter((e: any) => !seen.has(embedFingerprint(e)));
                    baseEmbeds = incomingEmbeds;
                    if (hasMergedMiddle && removed.length === 0) {
                        const target = ensureClone();
                        target.embeds = [...baseEmbeds];
                        if (settings.store.logAntiAntilogActivity) {
                            log.info(`Restored middle content for ${newMsg.channel_id}/${newMsg.id} (same URL, description/fields).`);
                        }
                    }
                }

                if (removed.length > 0) {
                    const target = ensureClone();
                    // Save all of the original embed, including website title/description/fields/author/footer, not just image
                    target.embeds = withValidEmbedTimestamps([...baseEmbeds, ...removed]);
                    if (nowSuppressed) {
                        target.flags = incomingFlags & ~SUPPRESS_EMBEDS;
                    }
                    if (settings.store.logAntiAntilogActivity) {
                        log.info(`Restored ${removed.length} removed embed(s) for ${newMsg.channel_id}/${newMsg.id}.`);
                    }
                }
            }
        }

        if (settings.store.preserveRemovedAttachments) {
            const oldAttachments = old.attachments ?? [];
            const incomingAttachments = newMsg.attachments;

            if (incomingAttachments !== undefined && oldAttachments.length > incomingAttachments.length) {
                const oldIds = new Set(oldAttachments.map((a: any) => a?.id));
                const seenIds = new Set(incomingAttachments.map((a: any) => a?.id));
                // Same replacement rule as embeds: fresh attachments mean the old ones were
                // swapped out, not stripped — don't pile them back on.
                const isReplacement = incomingAttachments.some((a: any) => !oldIds.has(a?.id));
                const removed = isReplacement ? [] : oldAttachments.filter((a: any) => !seenIds.has(a?.id));

                if (removed.length > 0) {
                    const target = ensureClone();
                    target.attachments = [...incomingAttachments, ...removed];
                    restoredAttachments = removed;
                    if (settings.store.logAntiAntilogActivity) {
                        log.info(`Restored ${removed.length} removed attachment(s) for ${newMsg.channel_id}/${newMsg.id}.`);
                    }
                }
            }
        }

        if (updated) {
            // Mark the clone as well: the store patch replaces payload.message
            // with it, so the flux-side call sees this object, not newMsg.
            mediaPreservedMessages.add(updated);
            preEditMessages.set(updated, old);
            (payload as any).message = updated;
            // Ensure anti-antilogg'd attachments are saved to disk immediately so they survive CDN expiry
            if (restoredAttachments.length > 0 && settings.store.saveImages && !IS_WEB) {
                for (const att of restoredAttachments) {
                    try {
                        // Attach blobUrl/path handling is async; fire-and-forget and also update cached snapshot
                        void ensureAttachmentSaved(att as any).catch(() => { });
                        // Also ensure the cached loggedMessage's attachment gets path if already cached
                        const cached = recentMessages.get(newMsg.id) ?? channelMessageCache.get(newMsg.id);
                        if (cached) {
                            const existing = cached.attachments?.find((a: any) => a.id === att.id);
                            if (existing && att.path) existing.path = att.path;
                        }
                    } catch { }
                }
            }
        }
    } catch (error) {
        log.error("Failed to preserve removed media on MESSAGE_UPDATE.", error);
    }
}

function hasCurrentUserMention(message: LoggedMessage) {
    const currentUserId = UserStore.getCurrentUser().id;
    return message.mention_everyone || message.mentions.some(mention => mention.id === currentUserId);
}

function sameEmbeds(next: unknown, prev: unknown): boolean {
    if (next === prev) return true;
    if (!Array.isArray(next) || !Array.isArray(prev)) return false;
    if (next.length !== prev.length) return false;
    return next.every((embed, i) => embedFingerprint(embed) === embedFingerprint(prev[i]));
}

function jsonChanged(next: unknown, prev: unknown): boolean {
    // Reference- and length-first: most updates reuse the same array or only
    // change its length (unfurl added/removed), so the full stringify — up to
    // six of them per MESSAGE_UPDATE — is skipped in the common cases.
    if (next === prev) return false;
    if ((next as any)?.length !== (prev as any)?.length) return true;
    return JSON.stringify(next) !== JSON.stringify(prev);
}

function splitIds(raw: string): string[] {
    return (raw ?? "").split(",").map(s => s.trim()).filter(Boolean);
}

interface IgnoreLists {
    whitelist: string[];
    blacklist: string[];
}

let ignoreListsCacheKey = "";
let ignoreListsCache: IgnoreLists = { whitelist: [], blacklist: [] };

function getIgnoreLists(): IgnoreLists {
    // shouldIgnore runs on every message create/update/delete; re-splitting the
    // id strings and re-reading MessageLogger's settings each time dominated it.
    const ml = (globalThis as any).Vencord?.Settings?.plugins?.MessageLogger;
    const key = `${settings.store.whitelistedIds}\n${settings.store.blacklistedIds}\n${ml?.ignoreUsers ?? ""}\n${ml?.ignoreChannels ?? ""}\n${ml?.ignoreGuilds ?? ""}`;
    if (ignoreListsCacheKey !== key) {
        ignoreListsCacheKey = key;
        ignoreListsCache = {
            whitelist: splitIds(settings.store.whitelistedIds),
            blacklist: [
                ...splitIds(settings.store.blacklistedIds),
                ...splitIds(ml?.ignoreUsers ?? ""),
                ...splitIds(ml?.ignoreChannels ?? ""),
                ...splitIds(ml?.ignoreGuilds ?? "")
            ]
        };
    }
    return ignoreListsCache;
}

export function shouldIgnore({ channelId, authorId, guildId, flags, bot, ghostPinged, webhookId }: {
    channelId?: string;
    authorId?: string;
    guildId?: string;
    flags?: number;
    bot?: boolean;
    ghostPinged?: boolean;
    webhookId?: string | null;
}): boolean {
    if (((flags ?? 0) & EPHEMERAL) === EPHEMERAL) return true;

    const channel = channelId != null ? ChannelStore.getChannel(channelId) : undefined;
    if (channelId && guildId == null)
        guildId = channel?.guild_id;

    const { whitelist, blacklist } = getIgnoreLists();

    const isDm = Boolean(channel?.isDM?.() || channel?.isGroupDM?.());
    if (settings.store.alwaysLogDirectMessages && isDm && (!authorId || !blacklist.includes(authorId)) && (!channelId || !blacklist.includes(channelId))) return false;

    const ids = [authorId, channelId, guildId];
    const isAuthorWhitelisted = whitelist.includes(authorId!);

    if (isAuthorWhitelisted) return false;
    if ((settings.store.ignoreBots && bot || settings.store.ignoreWebhooks && webhookId != null
        || settings.store.ignoreSelf && authorId === UserStore.getCurrentUser()?.id) && !isAuthorWhitelisted) return true;
    if (ghostPinged) return false;
    if (blacklist.some(id => id != null && ids.includes(id))) return true;
    if (settings.store.alwaysLogCurrentChannel && SelectedChannelStore.getChannelId() === channelId) return false;
    if (!settings.store.cacheMessagesFromServers && guildId != null && !isDm
        && !whitelist.some(id => id != null && ids.includes(id))) return true;
    if (guildId != null && settings.store.ignoreMutedGuilds && UserGuildSettingsStore.isMuted(guildId)) return true;
    if (channelId != null && guildId != null && settings.store.ignoreMutedCategories && UserGuildSettingsStore.isCategoryMuted(guildId, channelId)) return true;
    if (channelId != null && guildId != null && settings.store.ignoreMutedChannels && UserGuildSettingsStore.isChannelMuted(guildId, channelId)) return true;

    return false;
}

function scheduleFlush() {
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(() => {
        flushTimer = undefined;
        void flushQueuedLogs();
    }, settings.store.batchDelayMs);
}

function upsertChannelMirror(map: Map<string, LogRecord[]>, record: LogRecord) {
    // Keep the session mirror in sync without dropping it: dropping forced the
    // next fetch to replay a full-channel DB cursor walk (the long-uptime lag).
    const rows = map.get(record.channel_id);
    if (!rows) return;
    let positions = mirrorIndexes.get(rows);
    if (!positions) {
        positions = indexRecords(rows);
        mirrorIndexes.set(rows, positions);
    }
    upsertInPlace(rows, positions, record);
}

function queueRecord(message: LoggedMessage, status: LogStatus) {
    const pending = pendingWrites.get(message.id);
    const finalStatus = pending && STATUS_PRIORITY[pending.status] > STATUS_PRIORITY[status]
        ? pending.status
        : status;
    const pendingHistory = pending?.message.editHistory ?? [];
    const messageHistory = message.editHistory ?? [];
    if (pendingHistory.length > messageHistory.length) message.editHistory = pendingHistory;

    pendingDeletes.delete(message.id);
    const record: LogRecord = {
        message_id: message.id,
        channel_id: message.channel_id,
        status: finalStatus,
        message,
        protected: pending?.protected,
        hidden: pending?.hidden
    };
    pendingWrites.set(message.id, record);
    if (record.channel_id) {
        upsertChannelMirror(finalStatus === LogStatus.EDITED ? channelAllEdited : channelAllDeleted, record);
    }
    invalidateLoggedCaches(message.id);
    scheduleFlush();
}

function queueDelete(id: string) {
    pendingWrites.delete(id);
    pendingDeletes.add(id);
    recentMessages.delete(id);
    channelMessageCache.delete(id);
    invalidateLoggedCaches(id);
    scheduleFlush();
}

export function flushQueuedLogs() {
    if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
    }

    const flush = flushChain.then(async () => {
        while (pendingWrites.size > 0 || pendingDeletes.size > 0) {
            const records = [...pendingWrites.values()];
            const deletedIds = [...pendingDeletes];
            pendingWrites.clear();
            pendingDeletes.clear();
            await applyBatch(records, deletedIds);
        }
    });
    flushChain = flush.catch(error => log.error("Failed to flush queued logs.", error));
    return flushChain;
}

async function performMaintenance() {
    if (maintenanceRunning) return;
    maintenanceRunning = true;
    try {
        await flushQueuedLogs();
        const preservedChannelId = settings.store.preserveCurrentChannel
            ? SelectedChannelStore.getChannelId()
            : undefined;
        await runMaintenance(settings.store.messageLimit, settings.store.retentionDays, preservedChannelId);
        await pruneSavedAttachments(preservedChannelId);
        lastMaintenance = Date.now();
    } finally {
        maintenanceRunning = false;
    }
}

function isCacheGated(payload: MessageCreatePayload) {
    if (settings.store.cacheMessagesFromServers) return false;

    // DMs and pending/application channels should still be cached even when server cache is disabled.
    const ch = payload.channelId != null ? ChannelStore.getChannel(payload.channelId) : null;
    if (settings.store.alwaysLogDirectMessages) {
        const isDm = ch?.isDM?.();
        if (isDm) return false;
        if (payload.guildId == null && ch == null) {
            // Unknown channel but likely DM; let shouldIgnore decide, don't gate it here.
            return false;
        }
    }
    if (ch) {
        const name = (ch as any).name?.toLowerCase?.() ?? "";
        if (name.includes("pending") || name.includes("application") || name.includes("apply")) return false;
    }

    const set = getIgnoreLists().whitelist;
    if (set.length === 0) return true;
    return !(set.includes(payload.channelId) || set.includes(payload.message.author?.id) || set.includes(payload.guildId!));
}

export function handleMessageCreate(payload: MessageCreatePayload) {
    if (!active) return;

    const message = payload.message as any;
    if (!message?.id || !message?.channel_id) return;
    maybeStripAntilogNonce(payload);
    if (isCacheGated(payload)) return;

    // Cheap pre-check on the raw payload: snapshotMessage's cloneDeep below is
    // the most expensive per-message cost, so skip it for traffic the full
    // check would drop anyway. Same function, same result — the snapshot only
    // fills in both snake_case/camelCase variants, which are all read here.
    // The full check after the snapshot stays authoritative for kept messages.
    if (shouldIgnore({
        channelId: message.channel_id ?? message.channelId,
        authorId: message.author?.id,
        guildId: payload.guildId ?? message.guild_id ?? message.guildId,
        flags: message.flags,
        bot: message.bot || message.author?.bot,
        webhookId: message.webhookId ?? message.webhook_id
    })) return;

    const snapshot = snapshotMessage(payload.message);
    snapshot.guildId = payload.guildId;
    snapshot.ourCache = true;

    remember(snapshot);
    invalidateLoggedCaches(snapshot.id);

    // Fast-delete race: MESSAGE_DELETE can arrive before MESSAGE_CREATE is processed
    // (gateway out-of-order or optimistic). If we buffered a delete for this id,
    // immediately log it as deleted so fast deletes don't disappear.
    const pendingDel = pendingUnknownDeletes.get(snapshot.id);
    if (pendingDel) {
        pendingUnknownDeletes.delete(snapshot.id);
        void saveDeletedMessage(pendingDel.payload).catch(e => log.error("Failed to save buffered fast delete", e));
    }
}

function toEditRecord(previous: LoggedMessage): EditRecord {
    const source = previous as unknown as {
        components?: unknown[];
        stickerItems?: unknown[];
        poll?: unknown;
        flags?: number;
        webhookId?: string | null;
        webhook_id?: string | null;
    };
    const record: EditRecord = {
        content: previous.content,
        timestamp: new Date().toISOString()
    };
    // Webhook and embed-only messages put everything but the text outside content, so a
    // revision that stored text alone read back as the same empty stub every time.
    if (previous.embeds?.length) record.embeds = deepClone(previous.embeds);
    if (previous.attachments?.length) record.attachments = deepClone(previous.attachments);
    if (source.components?.length) record.components = deepClone(source.components);
    if (source.stickerItems?.length) record.stickerItems = deepClone(source.stickerItems);
    if (source.poll) record.poll = deepClone(source.poll);
    if (source.flags != null) record.flags = source.flags;
    const webhookId = source.webhookId ?? source.webhook_id;
    if (webhookId != null) record.webhookId = webhookId;
    record.id = previous.id;
    if (previous.channel_id) record.channel_id = previous.channel_id;
    cleanEditRecords.add(record);
    return record;
}

export async function handleMessageUpdate(payload: MessageUpdatePayload) {
    if (!active) return;

    // Preserve removed media before any other handling so the logger cache doesn't lose images
    try {
        if (settings.store.preserveRemovedEmbeds || settings.store.preserveRemovedAttachments) {
            preserveRemovedMedia(payload);
        }
    } catch { }

    // Ensure anti-antilogg'd attachments are saved to disk even when edit logging is off or when AntiAntilog already restored them
    if (settings.store.saveImages && !IS_WEB) {
        const maybeAtts: any = (payload as any).message?.attachments;
        if (Array.isArray(maybeAtts) && maybeAtts.length) {
            for (const att of maybeAtts) {
                if (att && !att.path) void ensureAttachmentSaved(att as any).catch(() => { });
            }
        }
    }

    if (!settings.store.saveEdits) return;

    // Allow embed/attachment-only edits — content can be null for those
    const hasContent = payload.message.content != null;
    const hasEmbeds = (payload.message as any).embeds != null;
    const hasAttachments = (payload.message as any).attachments != null;
    const hasComponents = (payload.message as any).components != null;
    if (!hasContent && !hasEmbeds && !hasAttachments && !hasComponents) return;

    let previous: LoggedMessage | undefined = recentMessages.get(payload.message.id) ?? channelMessageCache.get(payload.message.id);
    if (!previous) {
        // A cache miss is the normal case for webhook and bot messages the logger never
        // saw created (after a restart, or outside the whitelisted ids). Reading
        // MessageStore here yields the copy the update already replaced, so the store
        // patch parked the pre-edit state for us instead.
        const preEdit = preEditMessages.get(payload.message as object);
        if (preEdit) {
            try {
                previous = snapshotMessage(preEdit);
            } catch { }
        }
    }
    if (!previous) {
        const storedMessage = MessageStore.getMessage(payload.message.channel_id, payload.message.id);
        if (storedMessage) {
            previous = snapshotMessage(storedMessage);
        } else {
            // DB fallback for edits to old messages not in memory (cache reduced to 500, or after restart, or bot/webhook history)
            try {
                const rec = await getLogById(payload.message.id);
                if (rec?.message) previous = rec.message as LoggedMessage;
                if (!previous) {
                    const pending = pendingWrites.get(payload.message.id);
                    if (pending?.message) previous = pending.message;
                }
            } catch { }
        }
    }
    if (!previous) return;

    const payloadAny = payload.message as any;
    // One shape for both the comparison and the stored copy, so jsonChanged is never
    // comparing a payload object against the snapshot it is stored as.
    const incomingEmbeds = hasEmbeds ? withValidEmbedTimestamps(toPlainMedia(payloadAny.embeds)) : undefined;
    const incomingAttachments = hasAttachments ? toPlainMedia(payloadAny.attachments) : undefined;
    const incomingComponents = hasComponents ? toPlainMedia(payloadAny.components) : undefined;

    // Fingerprints, not stringified payloads. An incoming embed and a stored snapshot of
    // the same embed are different shapes, so a byte comparison reported a change on
    // every update and logged the state that was already there as a fresh revision.
    const embedsChanged = hasEmbeds && !sameEmbeds(incomingEmbeds, (previous as any).embeds);
    const attachmentsChanged = hasAttachments && jsonChanged(incomingAttachments, (previous as any).attachments);
    const componentsChanged = hasComponents && jsonChanged(incomingComponents, (previous as any).components);
    const contentChanged = hasContent && previous.content !== payload.message.content;
    const hasEditedTimestamp = (payload.message as any).edited_timestamp != null;

    // Link previews auto-generate embeds without setting edited_timestamp and without changing content.
    // Treat only content changes (or embed/attachment changes that Discord marks as an edit) as real edits.
    const isRealEmbedEdit = hasEditedTimestamp && (embedsChanged || attachmentsChanged || componentsChanged);
    if (!contentChanged && !isRealEmbedEdit) {
        // Respect temporary per-session hide: don't resurrect hidden histories
        if (isEditHistoryTempCleared(payload.message.id)) return;
        // No real edit: either nothing changed, or just an auto embed (link unfurl) without edited_timestamp
        if (embedsChanged || attachmentsChanged || componentsChanged) {
            const { editHistory: previousHistory, ...previousBody } = previous;
            const updated = deepClone(previousBody) as LoggedMessage;
            updated.editHistory = previousHistory;
            if (incomingEmbeds) (updated as any).embeds = incomingEmbeds;
            if (incomingAttachments) (updated as any).attachments = incomingAttachments;
            if (incomingComponents) (updated as any).components = incomingComponents;
            // If this message's history was temp-hidden, drop the old history on the updated copy
            if (isEditHistoryTempCleared(updated.id)) updated.editHistory = [];
            remember(updated);
            invalidateLoggedCaches(updated.id);
        } else if (previous.editHistory?.length && !isEditHistoryTempCleared(previous.id) && !shouldIgnore({
            channelId: (previous as any).channel_id ?? (previous as any).channelId,
            authorId: previous.author?.id,
            guildId: payload.guildId ?? (previous as any).guildId ?? (previous as any).guild_id,
            flags: previous.flags,
            bot: (previous as any).bot || previous.author?.bot,
            webhookId: (previous as any).webhookId ?? (previous as any).webhook_id
        })) {
            remember(previous);
            queueRecord(previous, LogStatus.EDITED);
        }
        return;
    }

    // History revisions are immutable, so clone the current message body only and
    // carry the existing revisions by reference. Deep-cloning the whole message on
    // every edit made each update copy every prior revision again.
    const { editHistory: previousHistory = [], ...previousBody } = previous;
    const message = deepClone(previousBody) as LoggedMessage;
    // Assign payload fields but don't clobber content/embeds/attachments when payload didn't include them.
    // Every value is taken as a plain copy: Discord hangs helper functions off messages
    // and their media, structured clone rejects a single one of them, and one rejects the
    // whole transaction - so an edit record built from the raw payload never lands at
    // all, which is why embed edits went missing while ordinary ones did.
    for (const [k, v] of Object.entries(payloadAny)) {
        if (k === "content" && !hasContent) continue;
        if (k === "embeds" || k === "attachments" || k === "components") continue;
        if (v === undefined || typeof v === "function") continue;
        (message as any)[k] = typeof v === "object" ? toPlainMedia(v) : v;
    }
    if (hasEmbeds) (message as any).embeds = incomingEmbeds;
    if (hasAttachments) (message as any).attachments = incomingAttachments;
    if (hasComponents) (message as any).components = incomingComponents;
    if (hasContent) (message as any).content = payloadAny.content;
    else (message as any).content = previous.content;
    if (!hasEmbeds) (message as any).embeds = previous.embeds;
    if (!hasAttachments) (message as any).attachments = previous.attachments;
    if (!hasComponents) (message as any).components = (previous as any).components;
    message.guildId = payload.guildId ?? previous.guildId;
    message.editHistory = [
        ...previousHistory,
        toEditRecord(previous)
    ];
    if (settings.store.maxEditHistory > 0) {
        message.editHistory = message.editHistory.slice(-settings.store.maxEditHistory);
    }

    // If this message's history was temp-hidden, don't carry the old hidden history forward
    if (isEditHistoryTempCleared(message.id)) {
        message.editHistory = message.editHistory.slice(-1);
    }
    // Belt and braces for a revision cached before snapshots took plain copies:
    // deep-clone each unverified revision once, then reuse it on later edits.
    for (let i = 0; i < message.editHistory.length; i++) {
        const revision = message.editHistory[i];
        if (!revision || typeof revision !== "object" || cleanEditRecords.has(revision)) continue;
        const clean = deepClone(revision) as EditRecord;
        stripUncloneable(clean, new WeakSet());
        message.editHistory[i] = clean;
        cleanEditRecords.add(clean);
    }
    remember(message);
    invalidateLoggedCaches(message.id);
    // Ensure anti-antilogg'd and edited attachments are saved to disk before the record is flushed
    if (settings.store.saveImages && !IS_WEB) {
        try {
            await Promise.all(message.attachments.map(att => ensureAttachmentSaved(att as any)));
        } catch { }
    }
    if (!shouldIgnore({
        channelId: (message as any).channel_id ?? (message as any).channelId,
        authorId: message.author?.id,
        guildId: (message as any).guildId ?? (message as any).guild_id,
        flags: message.flags,
        bot: (message as any).bot || message.author?.bot,
        webhookId: (message as any).webhookId ?? (message as any).webhook_id
    })) queueRecord(message, LogStatus.EDITED);
}

async function saveDeletedMessage(payload: MessageDeletePayload) {
    const raw: any = payload as any;
    const channelId: string | undefined = raw.channelId ?? raw.channel_id;
    const guildId: string | undefined = raw.guildId ?? raw.guild_id;
    const messageId: string | undefined = raw.id ?? raw.messageId;
    if (!messageId) return;
    const cachedMessage = recentMessages.get(messageId);
    const storedMessage = channelId ? MessageStore.getMessage(channelId, messageId) : undefined;
    let dbFallback: LoggedMessage | undefined;
    if (!cachedMessage && !storedMessage) {
        const chanCached = channelMessageCache.get(messageId);
        if (chanCached) dbFallback = chanCached;
        if (!dbFallback) {
            try {
                const rec = await getLogById(messageId);
                if (rec?.message) dbFallback = rec.message as LoggedMessage;
                if (!dbFallback) {
                    const pending = pendingWrites.get(messageId);
                    if (pending?.message) dbFallback = pending.message;
                }
            } catch { }
        }
        if (!dbFallback) {
            // Fast delete: message not yet in any cache (create hasn't been processed or was gated).
            // Buffer the delete for a short window; if the create arrives soon we will log it then.
            if (messageId) {
                // Prune stale buffered deletes
                const now = Date.now();
                for (const [k, v] of [...pendingUnknownDeletes.entries()]) {
                    if (now - v.ts > PENDING_DELETE_TTL) pendingUnknownDeletes.delete(k);
                }
                pendingUnknownDeletes.set(messageId, { payload, ts: now });
                // Auto-expire
                setTimeout(() => pendingUnknownDeletes.delete(messageId), PENDING_DELETE_TTL);
            }
            return;
        }
    }

    const source = (cachedMessage ?? storedMessage ?? dbFallback!) as unknown as MessageJSON;
    const message = dbFallback && !cachedMessage && !storedMessage
        ? deepClone(dbFallback)
        : snapshotMessage(source);
    (message as any).guildId = guildId ?? (message as any).guildId;
    message.guildId = payload.guildId ?? message.guildId;
    message.deleted = true;
    message.deletedTimestamp = new Date().toISOString();
    message.attachments = message.attachments.map(attachment => ({ ...attachment, deleted: true }));
    if (settings.store.saveImages && !IS_WEB) {
        try {
            await Promise.all(message.attachments.map(att => ensureAttachmentSaved(att)));
        } catch { /* ignore individual failures */ }
    }
    const ghostPinged = hasCurrentUserMention(message);
    message.ghostPinged = ghostPinged;

    // Pending applications (e.g. appy bot in #pending) should always be kept, even if ignoreBots is on
    let forceKeep = false;
    try {
        const ch2: any = ChannelStore.getChannel(message.channel_id);
        const n = (ch2?.name?.toLowerCase?.() ?? "") as string;
        if (n.includes("pending") || n.includes("application") || n.includes("apply")) forceKeep = true;
        const uname = (message.author?.username ?? "").toLowerCase();
        const gname = ((message.author as any)?.globalName ?? (message.author as any)?.global_name ?? "").toLowerCase();
        if (uname.includes("appy") || gname.includes("appy")) forceKeep = true;
        // Also keep any bot embed with title containing application
        if ((message as any).embeds?.some?.((e: any) => (e.title ?? "").toLowerCase().includes("application") || (e.author?.name ?? "").toLowerCase().includes("appy"))) forceKeep = true;
    } catch {}

    // Ignored messages are dropped from the render cache entirely; logged ones stay
    // cached so they keep rendering inline and the context menu can act on them.
    if (!forceKeep && shouldIgnore({
        channelId: (message as any).channel_id ?? (message as any).channelId ?? channelId,
        authorId: message.author?.id,
        guildId: (message as any).guildId ?? (message as any).guild_id,
        flags: message.flags,
        bot: (message as any).bot || message.author?.bot,
        ghostPinged,
        webhookId: (message as any).webhookId ?? (message as any).webhook_id
    })) {
        if (messageId) recentMessages.delete(messageId);
        if (messageId) channelMessageCache.delete(messageId);
        return;
    }

    if (ghostPinged && settings.store.saveGhostPings) {
        remember(message);
        queueRecord(message, LogStatus.GHOST_PINGED);
        invalidateLoggedCaches(message.id);
        if (settings.store.notifyGhostPings) {
            const authorName = message.author.global_name ?? message.author.globalName ?? message.author.username;
            showNotification({
                title: "MessageLoggerTestcord",
                body: `Captured a ghost ping from ${authorName}.`
            });
        }
    }
    else if (settings.store.saveDeletes) {
        remember(message);
        queueRecord(message, LogStatus.DELETED);
        invalidateLoggedCaches(message.id);
    }
}

/**
 * Mark logged messages that are gone from a freshly fetched window as deleted.
 *
 * `MESSAGE_DELETE` is the only thing that ever marks a log record deleted, and Discord
 * only dispatches it for channels this client is subscribed to. A deletion in a channel the
 * user is not looking at - a different server, say - therefore never reaches the flux
 * handler, and the DB keeps the message as if it were still live, permanently. The log
 * viewer then loads it straight from the DB and shows it undeleted, which is exactly the
 * "it was loaded instantly so it had to be loaded" symptom.
 *
 * Opening the channel is the first moment we have an authoritative answer, so reconcile
 * then. Only records whose timestamp falls inside the fetched window are considered: a
 * message missing from one page of a paginated fetch is not evidence of anything.
 */
export async function reconcileDeletedInWindow(
    channelId: string,
    presentIds: ReadonlySet<string>,
    oldestMs: number,
    newestMs: number
): Promise<string[]> {
    if (!active || !settings.store.saveDeletes) return [];

    // A window we could not parse is worse than no reconciliation. Both comparisons below
    // are false against NaN, so the `continue` that is supposed to discard out-of-window
    // records would never fire and every logged record missing from the page would be
    // marked deleted. The call site null-checks the oldest timestamp but never checks that
    // it parses, so this is reachable.
    if (!Number.isFinite(oldestMs) || !Number.isFinite(newestMs)) return [];

    let records: LogRecord[];
    try {
        // Bounded to the fetched window, not the channel's entire logged history. The
        // records this function can act on are exactly the ones inside the window, so
        // reading past it was wasted IndexedDB work proportional to the channel's whole
        // log - paid on every single history fetch, and growing forever.
        records = await getChannelLogsAfter(channelId, oldestMs, newestMs);
    } catch {
        return [];
    }

    const marked: string[] = [];
    for (const record of records) {
        if (record.status === LogStatus.DELETED) continue;
        if (presentIds.has(record.message_id)) continue;
        if (isTempHiddenMessage(record.message_id)) continue;

        const message = record.message as LoggedMessage & { deleted?: boolean; deletedTimestamp?: string };
        if (!message || typeof message.id !== "string") continue;

        const ts = Date.parse(String(message.timestamp ?? ""));
        // Outside the fetched window, so absence proves nothing. Also skips unparseable
        // timestamps, which would otherwise be treated as epoch and marked deleted.
        if (!Number.isFinite(ts) || ts < oldestMs || ts > newestMs) continue;

        message.deleted = true;
        message.deletedTimestamp = new Date().toISOString();
        try { message.attachments = (message.attachments ?? []).map(a => ({ ...a, deleted: true })); } catch { }

        remember(message);
        queueRecord(message, LogStatus.DELETED);
        invalidateLoggedCaches(message.id);
        marked.push(record.message_id);
    }
    return marked;
}

export function handleMessageDelete(payload: MessageDeletePayload) {
    if (!active) return;
    // mlDeleted = a locally-initiated hide (our context menu). The record itself is
    // managed explicitly by Delete (Temporary)/(Forever), nothing to do here.
    if (payload.mlDeleted) return;
    void saveDeletedMessage(payload).catch(e => log.error("Failed to save deleted message", e));
}

export function handleMessageDeleteBulk(payload: MessageDeleteBulkPayload) {
    if (!active) return;

    for (const id of payload.ids) {
        if (!payload.mlDeleted) void saveDeletedMessage({ ...payload, id }).catch(e => log.error("Failed to save bulk deleted message", e));
    }
}

export async function deleteLog(id: string) {
    queueDelete(id);
    await flushQueuedLogs();
}

/**
 * Hide a logged message locally (dispatches an mlDeleted delete so chat drops it).
 * Temporary hides for this session only: the DB record is left untouched so the
 * message appears back after a restart, while the in-memory set below keeps it
 * out of chat until then (channel switches re-read the DB). Forever deletes
 * the record outright.
 */
export async function localRemoveLoggedMessage(id: string, permanent: boolean, fallbackChannelId?: string): Promise<string | null> {
    const cached = recentMessages.get(id) ?? channelMessageCache.get(id);
    const channelId = (cached as any)?.channel_id ?? fallbackChannelId ?? "";

    recentMessages.delete(id);
    channelMessageCache.delete(id);
    invalidateLoggedCaches(id);
    tempHiddenMessageIds.delete(id);

    if (permanent) {
        await deleteLog(id);
    } else {
        // A still-pending write flushes normally (unhidden) so the restart
        // resurrection works; a queued log-delete for this id is cancelled.
        pendingDeletes.delete(id);
        tempHiddenMessageIds.add(id);
    }

    if (channelId) {
        FluxDispatcher.dispatch({
            type: "MESSAGE_DELETE",
            channelId,
            id,
            mlDeleted: true
        });
    }
    return channelId || null;
}

export async function deleteManyLogs(ids: string[]) {
    ids.forEach(queueDelete);
    await flushQueuedLogs();
}

/**
 * Drop every logged row of a channel, mirroring the per-message context menu items.
 * Deleted messages leave chat through the same mlDeleted dispatch `localRemoveLoggedMessage`
 * uses; edit histories go through `clearEditHistoryCache` so the in-memory copy matches.
 * Temporary clears only touch session state, so the rows come back after a restart,
 * while permanent clears queue every id for a single batched delete.
 */
export async function removeChannelLogs(channelId: string, permanent: boolean) {
    const [deleted, history] = await Promise.all([
        getChannelLogsAfter(channelId, new Date(0).toISOString()),
        getAllHistoryForChannel(channelId)
    ]);

    // The rows are about to stop existing, so the channel's DB mirrors have to go
    // with them. Without this they survived the clear, and the next channel switch
    // injected every "deleted" message back out of the stale copy - so only the
    // rows the MESSAGE_DELETE dispatches below had actually been in chat ever
    // looked cleared, and everything else came straight back.
    forgetChannelSnapshots(channelId);

    const handled = new Set<string>();
    for (const record of deleted) {
        const id = record.message_id;
        handled.add(id);
        recentMessages.delete(id);
        channelMessageCache.delete(id);
        invalidateLoggedCaches(id);
        tempHiddenMessageIds.delete(id);
        if (permanent) {
            queueDelete(id);
        } else {
            // A still-pending write must flush unhidden, or the restart would lose the row.
            pendingDeletes.delete(id);
            tempHiddenMessageIds.add(id);
        }
        FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId, id, mlDeleted: true });
    }

    for (const record of history) {
        const id = record.message_id;
        // A row can be both deleted and edited; the delete above already removed it.
        if (handled.has(id)) continue;
        handled.add(id);
        clearEditHistoryCache(id);
        if (permanent) queueDelete(id);
        FluxDispatcher.dispatch({
            type: "MESSAGE_UPDATE",
            message: { id, channel_id: channelId, editHistory: [] }
        });
    }

    if (permanent) await flushQueuedLogs();
    return handled.size;
}

/**
 * Clear the logs of every channel in a server.
 *
 * Walks the by_guild index rather than each channel's own mirror: the per-channel
 * queries only know about channels that have been visited, so a server-wide clear built
 * on them would leave behind everything logged in channels the user has not opened.
 */
export async function removeGuildLogs(guildId: string, permanent: boolean) {
    const channelIds = new Set<string>();
    const { getChannels } = ChannelStore as { getChannels?: (guildId: string) => Channel[] };
    for (const channel of getChannels?.(guildId) ?? []) {
        if (channel?.id) channelIds.add(channel.id);
    }

    const records = await getGuildLogs(guildId);
    for (const record of records) {
        const channelId = record.channel_id ?? record.message?.channel_id;
        if (channelId) channelIds.add(channelId);
    }

    for (const channelId of channelIds) {
        removeChannelLogs(channelId, permanent);
        forgetChannelSnapshots(channelId);
        invalidateChannelCache(channelId);
    }

    if (permanent) await flushQueuedLogs();
    return records.length;
}

export async function clearAllLogs(includeProtected = false) {
    if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
    }
    pendingWrites.clear();
    pendingDeletes.clear();
    await flushChain;
    if (includeProtected) await clearLogs();
    else await clearUnprotectedLogs();
}

export async function runMaintenanceNow() {
    await performMaintenance();
}

/**
 * Load the most recent logged messages from the database into memory so deleted
 * and edited messages keep rendering inline after a restart, not only for
 * messages captured this session.
 */
async function primeLoggedCache() {
    try {
        // Per user request: don't bulk-load old logs at startup (prevents lag). Cache only live messages, lazy-load per-channel on demand.
        log.info("Skipped bulk prime (per-channel lazy loading).");
        const doPostPrime = async () => {
            try {
                const currentId = SelectedChannelStore.getChannelId();
                if (!currentId) return;
                const { getChannelLogsLimit } = await import("./db");
                const records = await getChannelLogsLimit(currentId, 30);
                if (records.length) {
                    cacheChannelMessages(records);
                }
            } catch { }
        };
        const scheduleIdle = (cb: () => void) => {
            const ric = (window as any).requestIdleCallback as any;
            if (ric) (ric as any)(cb, { timeout: 2000 });
            else setTimeout(cb, 500);
        };
        scheduleIdle(() => { void doPostPrime(); });
    } catch (error) {
        log.error("Failed to prime the logged message cache.", error);
    }
}

const EDITED_REPAIR_VERSION = 1;
const EDITED_REPAIR_VERSION_KEY = "MessageLoggerTestcord_editedRepairVersion";

async function repairEditedRecordsOnce(): Promise<number> {
    try {
        const doneVersion = await DataStore.get<number>(EDITED_REPAIR_VERSION_KEY);
        if (doneVersion === EDITED_REPAIR_VERSION) return 0;
    } catch {
        // Fall through and run repair if DataStore read fails
    }
    const repaired = await repairEditedRecords();
    try {
        await DataStore.set(EDITED_REPAIR_VERSION_KEY, EDITED_REPAIR_VERSION);
    } catch {
        // Non-fatal: repair is idempotent and will simply re-check next boot
    }
    return repaired;
}

let cancelStartEngine: (() => void) | undefined;

export function startEngine() {
    active = true;
    // Defer DB repair/maintenance/prime work until after Discord records
    // app_first_render_after_ready_payload so IndexedDB readwrite transactions
    // and follow-up channel fetches never contend with startup or starve TTI's
    // requestIdleCallback. Live logging still works immediately.
    const scheduleStart = () => {
        if (!active) return;
        void getDatabase()
            .then(repairEditedRecordsOnce)
            .then(repaired => {
                if (repaired) log.info(`Repaired ${repaired} edited record(s) with duplicate embed state.`);
            })
            .then(performMaintenance)
            .then(primeLoggedCache)
            .catch(error => log.error("Failed to initialize the log database.", error));
    };
    const runWhenIdle = () => {
        if (!active) return;
        const ric = (window as any).requestIdleCallback as any;
        if (ric) ric(scheduleStart, { timeout: 2000 });
        else setTimeout(scheduleStart, 400);
    };
    cancelStartEngine?.();
    cancelStartEngine = runAfterFirstRender(() => {
        cancelStartEngine = undefined;
        runWhenIdle();
    }, { delayMs: 500, fallbackMs: 12_000 });
    maintenanceInterval = setInterval(() => {
        if (Date.now() - lastMaintenance >= settings.store.maintenanceIntervalMinutes * 60_000) {
            void performMaintenance().catch(error => log.error("Failed to run log maintenance.", error));
        }
    }, 60_000);
}

export function stopEngine() {
    active = false;
    cancelStartEngine?.();
    cancelStartEngine = undefined;
    if (maintenanceInterval !== undefined) {
        clearInterval(maintenanceInterval);
        maintenanceInterval = undefined;
    }
    recentMessages.clear();
    channelMessageCache.clear();
    void flushQueuedLogs();
}

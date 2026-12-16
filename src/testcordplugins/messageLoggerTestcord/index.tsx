/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption } from "@api/Commands";
import { addChannelToolbarButton, ChannelToolbarButton, HeaderBarButton, removeChannelToolbarButton } from "@api/HeaderBar";
import { isPluginEnabled } from "@api/PluginManager";
import { Settings } from "@api/Settings";
import { LogsIcon, RestartIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { isStartupFirstRenderComplete, runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { findByProps } from "@webpack";
import { Alerts, MessageActions, MessageStore, SelectedChannelStore, showToast, Toasts, UserStore } from "@webpack/common";

import { removeLoggerContextMenus, setupLoggerContextMenus } from "./contextMenu";
import { getAllHistoryForChannel, getChannelLogsAfter, getDatabase } from "./db";
import {
    cacheChannelMessages,
    channelAllDeleted,
    channelAllEdited,
    channelSnapshotVersions,
    clearAllLogs,
    clearTempClearedEdits,
    flushQueuedLogs,
    forgetChannelSnapshots,
    getCachedLoggedMessage,
    handleMessageCreate,
    handleMessageDelete,
    handleMessageDeleteBulk,
    handleMessageUpdate,
    invalidateChannelCache,
    isCurrentSnapshot,
    isEditHistoryNewer,
    isEditHistoryTempCleared,
    isHistoryNewer,
    isTempHiddenMessage,
    maybeStripAntilogNonce,
    mergedEditTimestamps as mergedEditTimestampsRef,
    mergedLiveMessageRefs as mergedLiveMessageRefsRef,
    mergedMessageCache as mergedMessageCacheRef,
    preserveRemovedMedia,
    reconcileDeletedInWindow,
    rememberLiveMessages,
    runMaintenanceNow,
    shouldIgnore,
    snapshotVersion,
    startEngine,
    stopEngine,
    touchChannelSnapshot,
    trimMessageLoggerMemory
} from "./engine";
import { importMleLogs, importMleSettings } from "./io";
import { openLogs } from "./LogsModal";
import { osintScanLoggedMessages } from "./osintBridge";
import { clearBlobUrlCache, ensureDefaultDir, restoreAttachmentBlobs } from "./saveImage";
import { settings } from "./settings";
import type { EditRecord, FetchMessagesResponse, LoadMessagesPayload, LoggedMessage, LogRecord, MessageCreatePayload, MessageDeleteBulkPayload, MessageDeletePayload, MessageUpdatePayload } from "./types";
import { cl, embedFingerprint, embedHasBody, withValidEmbedTimestamps } from "./utils";

const log = new Logger("MessageLoggerTestcord");
const HEADER_SETTINGS = ["showLogsButton"] as const;

/**
 * Resolve the MessageStore internals, tolerating Discord reshuffling them.
 *
 * `findByProps` requires every listed prop to live on the *same* module. Discord has
 * moved these between builds: as of build 621499 `has` is no longer alongside `commit`,
 * so the old four-prop lookup still returned a lazy proxy, but one that throws on any
 * property access. Every injection path below swallows its errors, so the plugin silently
 * stopped re-adding deleted messages to chat - including after "Reload logs", which is
 * exactly why that button appeared to do nothing. A failed shape is detected by touching
 * the proxy, then we fall back to a narrower shape.
 */
const MESSAGE_STORE_INTERNAL_SHAPES: string[][] = [
    ["getOrCreate", "commit", "get"],
    ["getOrCreate", "commit"],
    ["getOrCreate"]
];

let messageStoreInternal: any;
let reportedMissingStoreInternals = false;

function getMessageStoreInternal() {
    if (messageStoreInternal !== undefined) return messageStoreInternal;

    for (const shape of MESSAGE_STORE_INTERNAL_SHAPES) {
        try {
            // The non-lazy finder on purpose. findByProps throws when nothing matches, and
            // that is the only real proof a shape exists. findByPropsLazy hands back a proxy
            // either way, and reading a property off a proxy never throws - it just yields
            // another proxy - so touching it to "prove" a match accepts a shape that does
            // not exist, the loop never advances, and the accepted proxy then throws on
            // every call.
            messageStoreInternal = findByProps(...shape);
            return messageStoreInternal;
        } catch { /* this shape is not present in the current build */ }
    }

    if (!reportedMissingStoreInternals) {
        reportedMissingStoreInternals = true;
        log.error("Could not resolve the MessageStore internals; deleted-message injection is disabled.");
    }
    // An empty object rather than undefined, and cached so the scan runs once instead of on
    // every delete. Every caller does `Internal.get?.(...)`, and optional call syntax guards
    // the property, not the object it is read from - so returning undefined would throw at
    // all of them. A stub drops each one onto its existing "no cache" path.
    messageStoreInternal = {};
    return messageStoreInternal;
}

// From render.ts
let renderApi: typeof import("./render");
const mergedMessageCache = mergedMessageCacheRef;
const mergedEditTimestamps = mergedEditTimestampsRef;
const mergedLiveMessageRefs = mergedLiveMessageRefsRef;
let oldGetMessage: typeof MessageStore.getMessage | null = null;

function OpenLogsButton() {
    const { showLogsButton } = settings.use(HEADER_SETTINGS);
    if (!showLogsButton) return null;

    return <HeaderBarButton tooltip="Open Logs" icon={LogsIcon} onClick={() => openLogs()} />;
}

function LoadMoreButton() {
    return <ChannelToolbarButton tooltip="Load all deleted logs" icon={LogsIcon} onClick={() => { void loadMoreDeletedLogs(); }} />;
}

function ReloadLogsButton() {
    return <ChannelToolbarButton tooltip="Reload logs for this channel" icon={RestartIcon} onClick={() => { void reloadCurrentChannelLogs(); }} />;
}

const pendingStartupFetchCancels = new Set<() => void>();

function scheduleStartupFetchTask(fn: () => void, delayMs: number) {
    let settled = false;
    let cancelFn: (() => void) | null = null;
    const cancel = runAfterFirstRender(() => {
        settled = true;
        if (cancelFn) pendingStartupFetchCancels.delete(cancelFn);
        fn();
    }, { delayMs, fallbackMs: 12_000 });
    if (!settled) {
        cancelFn = cancel;
        pendingStartupFetchCancels.add(cancel);
    }
}

async function processMessageFetch(response: FetchMessagesResponse) {
    if (!response.ok || !Array.isArray(response.body)) return;

    // Cache live history so later deletes resolve even for messages never
    // seen via MESSAGE_CREATE this session (e.g. older DM photos).
    try { rememberLiveMessages(response.body); } catch { }

    const isPreFirstRender = !isStartupFirstRenderComplete();

    try {
        if (response.body.length === 0) {
            const channelId = SelectedChannelStore.getChannelId();
            if (!channelId) return;
            if (isPreFirstRender && (!channelAllDeleted.has(channelId) || !channelAllEdited.has(channelId))) {
                // Don't block Discord's initial fetchMessages / First Render on cold
                // IndexedDB reads; hydrateChannel injects deleted logs and edit history
                // into MessageStore right after app_first_render_after_ready_payload.
                scheduleStartupFetchTask(() => {
                    void hydrateChannel(channelId).catch(() => { });
                }, 100);
                return;
            }
            const version = snapshotVersion(channelId);
            let records = channelAllDeleted.get(channelId);
            let history = channelAllEdited.get(channelId);
            if (!records || !history) {
                const [loadedRecords, loadedHistory] = await Promise.all([
                    getChannelLogsAfter(channelId, new Date(0).toISOString()),
                    getAllHistoryForChannel(channelId)
                ]);
                if (!isCurrentSnapshot(channelId, version)) return;
                records = loadedRecords;
                history = loadedHistory;
                channelAllDeleted.set(channelId, records);
                channelAllEdited.set(channelId, history);
            }
            const visible = visibleDeletedRecords(channelId);
            if (visible.length) {
                try { cacheChannelMessages(visible); } catch { }
                restoreLoggedAttachments(visible);
                // Skip rows whose stored message is not a usable object: those are
                // what used to reach Discord as a bare id and break the channel.
                response.body.extra = visible.map(record => record.message).filter(isValidMessage);
            }
            cacheHistoryRecords(channelId, history);
            return;
        }
        const oldestMessage = response.body[response.body.length - 1];
        if (!oldestMessage?.channel_id || oldestMessage?.timestamp == null) return;
        const channelId = oldestMessage.channel_id;
        const newestMessage = response.body[0];
        const newestTs = typeof newestMessage.timestamp === "string" ? newestMessage.timestamp : new Date(String(newestMessage.timestamp)).toISOString();

        if (isPreFirstRender && (!channelAllDeleted.has(channelId) || !channelAllEdited.has(channelId))) {
            // During initial boot, awaiting IndexedDB inside MessageActions.fetchMessages
            // delays LOAD_MESSAGES_SUCCESS, fetchMessages.recordEnd(), and First Render
            // by seconds while IDB is contended. Return immediately so Discord paints the
            // live channel right away, then hydrate deleted/edited logs after First Render.
            const presentIds = new Set<string>();
            for (const message of response.body) {
                if (message && typeof message.id === "string") presentIds.add(message.id);
            }
            const oldestMs = Date.parse(String(oldestMessage.timestamp));
            const newestMs = Date.parse(String(newestTs));
            scheduleStartupFetchTask(() => {
                void hydrateChannel(channelId).catch(() => { });
            }, 100);
            scheduleStartupFetchTask(() => {
                void reconcileDeletedInWindow(
                    channelId,
                    presentIds,
                    oldestMs,
                    newestMs
                ).then(marked => {
                    if (marked.length) log.info(`Reconciled ${marked.length} deleted message(s) missing from ${channelId}`);
                }).catch(error => log.error("Failed to reconcile deleted messages", error));
            }, 1500);
            return;
        }

        const version = snapshotVersion(channelId);
        // Load deleted logs and edit history in parallel on cold channel fetch
        // instead of awaiting three sequential IndexedDB transactions.
        let allDeleted = channelAllDeleted.get(channelId);
        let history = channelAllEdited.get(channelId);
        if (!allDeleted || !history) {
            const [loadedDeleted, loadedHistory] = await Promise.all([
                allDeleted ? Promise.resolve(allDeleted) : getChannelLogsAfter(channelId, new Date(0).toISOString()),
                history ? Promise.resolve(history) : getAllHistoryForChannel(channelId)
            ]);
            if (!isCurrentSnapshot(channelId, version)) return;
            allDeleted = loadedDeleted;
            history = loadedHistory;
            channelAllDeleted.set(channelId, allDeleted);
            channelAllEdited.set(channelId, history);
        }
        let normalizedNewestTs: string;
        try { normalizedNewestTs = new Date(String(newestTs)).toISOString(); } catch { normalizedNewestTs = String(newestTs); }
        // `allDeleted` already contains every non-EDITED record for this channel sorted
        // ascending by `message.timestamp`, so the window of up to FETCH_RANGE_WINDOW
        // records strictly older than `newestTs` can be sliced directly in memory.
        const rangeRecords: LogRecord[] = [];
        for (let i = allDeleted.length - 1; i >= 0 && rangeRecords.length < FETCH_RANGE_WINDOW; i--) {
            const rec = allDeleted[i];
            const ts = rec?.message?.timestamp;
            if (typeof ts === "string" && ts < normalizedNewestTs) {
                rangeRecords.push(rec);
            }
        }
        const seenExtra = new Set<string>();
        const combined: LogRecord[] = [];
        for (const rec of [...visibleDeletedRecords(channelId), ...rangeRecords]) {
            if (seenExtra.has(rec.message_id)) continue;
            if (isTempHiddenMessage(rec.message_id)) continue;
            seenExtra.add(rec.message_id);
            combined.push(rec);
        }
        if (combined.length) {
            try { cacheChannelMessages(combined); } catch { }
            restoreLoggedAttachments(combined);
            response.body.extra = combined.map(record => record.message).filter(isValidMessage);
        }
        cacheHistoryRecords(channelId, history);

        // A MESSAGE_DELETE only reaches us for channels this client is subscribed to, so a
        // deletion elsewhere (another server) is never recorded. Now that we hold an
        // authoritative window of this channel's history, use it to catch up.
        //
        // Not awaited: this patch runs inside the fetch the channel is waiting on, and
        // reconciliation is a catch-up pass over the DB. Blocking the paint on it is what
        // turned a busy channel switch into a stall.
        const presentIds = new Set<string>();
        for (const message of response.body) {
            if (message && typeof message.id === "string") presentIds.add(message.id);
        }
        void reconcileDeletedInWindow(
            channelId,
            presentIds,
            Date.parse(String(oldestMessage.timestamp)),
            Date.parse(newestTs)
        ).then(marked => {
            if (marked.length) log.info(`Reconciled ${marked.length} deleted message(s) missing from ${channelId}`);
        }).catch(error => log.error("Failed to reconcile deleted messages", error));
        const historyMap = new Map<string, LogRecord>();
        for (const record of history) {
            if (!isEditHistoryTempCleared(record.message_id)) historyMap.set(record.message_id, record);
        }
        for (const message of [...response.body, ...(response.body.extra ?? [])]) {
            if (isEditHistoryTempCleared(message.id)) continue;
            const record = historyMap.get(message.id);
            if (!record?.message?.editHistory?.length || !isEditHistoryNewer(record.message, message)) continue;
            message.editHistory = record.message.editHistory;
            try {
                renderApi?.invalidateMessageClassCache(message.id);
                mergedMessageCache.delete(message.id);
                mergedEditTimestamps.delete(message.id);
                mergedLiveMessageRefs.delete(message.id);
            } catch { }
        }
    } catch (error) {
        log.error("Failed to restore persistent logs into the channel.", error);
    }
}

// Discord's MessageStore runs `"flags" in message` over every entry of the
// LOAD_MESSAGES_SUCCESS payload. A non-object in that array (e.g. a bare
// message id) throws "Cannot use 'in' operator", which kills the whole channel
// load. MessageLoggerEnhanced guards this at its own merge boundary; mirror it
// here so a malformed log row can never reach Discord.
function isValidMessage(m: unknown): m is LoggedMessage {
    if (!m || typeof m !== "object") return false;
    const msg = m as LoggedMessage;
    if (typeof msg.id !== "string") return false;
    // Ignore already-broken records whose timestamp can't be parsed — rendering
    // them throws "Invalid time value" and kills the whole channel load.
    if (msg.timestamp != null && Number.isNaN(Date.parse(String(msg.timestamp)))) return false;
    return true;
}

function dropInvalidMessages(list: unknown[]) {
    for (let i = list.length - 1; i >= 0; i--) {
        if (isValidMessage(list[i])) continue;
        list.splice(i, 1);
    }
}

/**
 * Discord's LOAD_MESSAGES_SUCCESS handler flatMaps the payload and runs the same
 * `"flags" in message` check over the mentions it walks out, so a bare user id sitting
 * in `mentions` throws "Cannot use 'in' operator" and takes the whole channel load with
 * it. Bare ids do turn up: the ghost-ping check at the MESSAGE_CREATE handler has to
 * tolerate them with `m?.id ?? m`, which means they arrive from Discord and end up in
 * whatever we persisted.
 *
 * Applied only to the rows we re-inject, not to the fetched batch. Discord iterates its
 * own payload through the same check on every channel load and does not crash, so what
 * trips it is a row we put back. Splicing Discord's live messages instead would risk
 * stripping mention data the renderer still needs.
 */
function dropNonObjectMentions(list: unknown[]) {
    for (const entry of list) {
        const mentions = (entry as LoggedMessage | null)?.mentions;
        if (!Array.isArray(mentions)) continue;
        for (let i = mentions.length - 1; i >= 0; i--) {
            const mention = mentions[i];
            if (mention && typeof mention === "object") continue;
            mentions.splice(i, 1);
        }
    }
}

// The patch replaces `messages: x` with `get messages() { return
// $self.mergeLoadedMessages(x, this) }`, so Discord can read the property more
// than once per dispatch. The merge mutates the array in place, so remember
// which arrays were already processed and hand those back untouched.
const mergedPayloads = new WeakSet<object>();

function mergeLoadedMessages(messages: LoggedMessage[] & { extra?: LoggedMessage[]; }, payload: LoadMessagesPayload) {
    if (mergedPayloads.has(messages)) return messages;

    // Drop junk from the fetched batch itself before anything reads it.
    dropInvalidMessages(messages);

    if (!messages.extra?.length) {
        // Still cache live messages for delete resolution on plain fetches.
        try { rememberLiveMessages(messages); } catch { }
        mergedPayloads.add(messages);
        return messages;
    }

    // `extra` hangs off the same array object we are about to mutate. Leaving it
    // in place re-injects the logged rows on every later read of the getter.
    const extra = messages.extra.filter(isValidMessage);
    dropNonObjectMentions(extra);
    delete messages.extra;

    // The channel this load is for. processMessageFetch attaches the rows it picked
    // without re-checking the fetch's own channel: an empty fetch resolves with
    // nothing in the body to identify it, so it reads SelectedChannelStore instead,
    // which by then can name a different channel. Anything fetched at the same time
    // as a channel switch is enough to land another channel's logs in this one, so
    // the rows are dropped unless they belong to the channel being loaded.
    const targetChannelId = payload.channelId ?? messages[0]?.channel_id ?? SelectedChannelStore.getChannelId();
    const ownChannel = extra.filter(message => !message.channel_id || message.channel_id === targetChannelId);

    if (messages.length === 0) {
        // Empty channel (e.g. #pending after all accepted) — show all deleted logs for it
        const sorted = [...ownChannel].sort((a, b) => Date.parse(String(b.timestamp)) - Date.parse(String(a.timestamp)));
        messages.push(...sorted);
        mergedPayloads.add(messages);
        return messages;
    }

    const toMs = (t: string) => {
        const ms = Date.parse(String(t));
        return Number.isNaN(ms) ? 0 : ms;
    };
    const oldestMs = toMs(String(messages[messages.length - 1].timestamp));
    const newestMs = toMs(String(messages[0].timestamp));
    const includeNewer = !payload.hasMoreAfter && !payload.isBefore;
    const includeOlder = !payload.hasMoreBefore && !payload.isAfter;
    const knownIds = new Set(messages.map(message => message.id));
    const toMerge = ownChannel.filter(message => {
        if (knownIds.has(message.id)) return false;
        const tsMs = toMs(String(message.timestamp));
        if (!includeNewer && tsMs > newestMs) return false;
        if (!includeOlder && tsMs < oldestMs) return false;
        return true;
    });

    messages.push(...toMerge);
    // Parse each timestamp once: the old comparator re-parsed both sides on
    // every comparison (O(n log n) Date.parse calls per channel fetch).
    const stamped = messages.map(message => ({ message, ms: toMs(String(message.timestamp)) }));
    stamped.sort((left, right) => right.ms - left.ms);
    messages.length = 0;
    for (const { message } of stamped) messages.push(message);
    try { rememberLiveMessages(messages); } catch { }
    mergedPayloads.add(messages);
    return messages;
}

const channelFetchInFlight = new Map<string, Promise<unknown>>();
const channelReloadInFlight = new Map<string, Promise<void>>();
const channelCacheTimeout = new Map<string, ReturnType<typeof setTimeout>>();
const channelDeleteLimit = new Map<string, number>();
const channelWebhookLimit = new Map<string, number>();
const FETCH_RANGE_WINDOW = 200;
let lastSelectedChannelId: string | null = null;

function invalidateChannelSnapshots(channelId: string, resetLimits = false, cancelUnload = false, clearCaches = false) {
    forgetChannelSnapshots(channelId);
    if (resetLimits) {
        channelDeleteLimit.delete(channelId);
        channelWebhookLimit.delete(channelId);
    }
    if (cancelUnload) {
        const pendingTimeout = channelCacheTimeout.get(channelId);
        if (pendingTimeout) {
            clearTimeout(pendingTimeout);
            channelCacheTimeout.delete(channelId);
        }
    }
    if (clearCaches) {
        try { invalidateChannelCache(channelId); } catch { }
    }
}

function fetchChannel(channelId: string) {
    const existing = channelFetchInFlight.get(channelId);
    if (existing) return existing;

    const request = Promise.resolve(MessageActions.fetchMessages({ channelId, limit: 50 }));
    channelFetchInFlight.set(channelId, request);
    void request.then(
        () => { if (channelFetchInFlight.get(channelId) === request) channelFetchInFlight.delete(channelId); },
        () => { if (channelFetchInFlight.get(channelId) === request) channelFetchInFlight.delete(channelId); }
    );
    return request;
}

// Mapped edit histories by source array. getEdited runs inside the message
// render patch, and re-mapping plus re-sanitizing every embed on every render
// of an edited message was pure repeat work. Histories are always replaced,
// never mutated, so a stable array means stable output. WeakMap entries die
// with their arrays — no manual invalidation needed.
const mappedEditHistoryCache = new WeakMap<object, any[]>();

function mapEditHistoryCached(editHistory: any[]) {
    const hit = mappedEditHistoryCache.get(editHistory);
    if (hit) return hit;
    const mapped = editHistory.map(renderApi.mapTimestamp);
    mappedEditHistoryCache.set(editHistory, mapped);
    return mapped;
}

function isWebhookMessage(message: any) {
    return (message?.webhookId ?? message?.webhook_id) != null;
}

function visibleDeletedRecords(channelId: string): LogRecord[] {
    const all = channelAllDeleted.get(channelId) ?? [];
    const messageLimit = channelDeleteLimit.get(channelId) ?? settings.store.initialDeletedMessages;
    const webhookLimit = channelWebhookLimit.get(channelId) ?? settings.store.initialDeletedWebhooks;
    const visible: LogRecord[] = [];
    let messages = 0;
    let webhooks = 0;
    for (let i = all.length - 1; i >= 0; i--) {
        const record = all[i];
        // Session hides (Delete Message Temporary) stay out of chat until restart.
        if (isTempHiddenMessage(record.message_id)) continue;
        if (isWebhookMessage(record.message)) {
            if (webhooks >= webhookLimit) continue;
            webhooks++;
        } else {
            if (messages >= messageLimit) continue;
            messages++;
        }
        visible.push(record);
        if (messages >= messageLimit && webhooks >= webhookLimit) break;
    }
    return visible;
}

function injectDeletedRecords(channelId: string, records: LogRecord[]) {
    try {
        const Internal: any = getMessageStoreInternal();
        const cache = Internal.get?.(channelId) ?? Internal.getOrCreate?.(channelId);
        if (!cache) return;
        let newCache = cache;
        for (const rec of records) {
            if (newCache.has?.(rec.message_id)) continue;
            const msgClass = (renderApi as any)?.messageJsonToMessageClass?.({ message: rec.message });
            if (!msgClass) continue;
            if (typeof newCache.set === "function") newCache = newCache.set(rec.message_id, msgClass);
        }
        if (newCache !== cache) {
            try { Internal.commit?.(newCache); } catch { }
        }
    } catch { }
}

// Patch already-cached live messages with their logged edit history and commit
// so chat re-renders immediately instead of showing no history until the next
// fetch/scroll replaces the collection. Work is bounded by loaded store entries
// (tens/hundreds), not by every logged edit (potentially thousands).
function injectEditedHistories(channelId: string, records: LogRecord[]) {
    try {
        const Internal: any = getMessageStoreInternal();
        const cache = Internal.get?.(channelId);
        if (!cache || typeof cache.update !== "function") return;
        const histById = new Map<string, EditRecord[]>();
        for (const rec of records) {
            const hist = rec.message?.editHistory;
            if (!Array.isArray(hist) || hist.length === 0) continue;
            if (isEditHistoryTempCleared(rec.message_id)) continue;
            histById.set(rec.message_id, hist);
        }
        if (histById.size === 0) return;
        const needsPatch: { id: string; hist: EditRecord[]; }[] = [];
        const consider = (id: string, msg: unknown) => {
            try {
                const hist = histById.get(id);
                if (hist == null || typeof msg !== "object" || msg === null || !("editHistory" in msg)) return;
                const currentHistory = (msg as { editHistory?: EditRecord[]; }).editHistory;
                if (isHistoryNewer(hist, currentHistory)) needsPatch.push({ id, hist });
            } catch { }
        };
        try {
            if (typeof cache.forEach === "function") {
                cache.forEach((msg: any, id: unknown) => {
                    if (typeof id === "string") consider(id, msg);
                });
            } else {
                for (const [id, hist] of histById) {
                    let existing: any;
                    try { existing = cache.get?.(id); } catch { continue; }
                    if (existing) consider(id, existing);
                }
            }
        } catch { return; }
        if (needsPatch.length === 0) return;
        let newCache = cache;
        for (const { id, hist } of needsPatch) {
            try {
                newCache = newCache.update(id, (m: any) => {
                    try {
                        if (m && typeof m.set === "function") return m.set("editHistory", hist);
                        if (m) m.editHistory = hist;
                        return m;
                    } catch { return m; }
                });
            } catch { }
            try { renderApi?.invalidateMessageClassCache(id); mergedMessageCache.delete(id); mergedEditTimestamps.delete(id); mergedLiveMessageRefs.delete(id); } catch { }
        }
        if (newCache !== cache) {
            try { Internal.commit?.(newCache); } catch { }
        }
    } catch { }
}

function cacheHistoryRecords(channelId: string, records: LogRecord[]) {
    try { cacheChannelMessages(records); } catch { }
    const visibleHistory = records.filter(record => !isEditHistoryTempCleared(record.message_id));
    for (const record of visibleHistory) {
        try {
            renderApi?.invalidateMessageClassCache(record.message_id);
            mergedMessageCache.delete(record.message_id);
            mergedEditTimestamps.delete(record.message_id);
            mergedLiveMessageRefs.delete(record.message_id);
        } catch { }
    }
    try { injectEditedHistories(channelId, visibleHistory); } catch { }
}

async function hydrateChannel(channelId: string) {
    const version = snapshotVersion(channelId);
    const [deleted, history] = await Promise.all([
        getChannelLogsAfter(channelId, new Date(0).toISOString()),
        getAllHistoryForChannel(channelId)
    ]);
    if (!isCurrentSnapshot(channelId, version)) return;

    channelAllDeleted.set(channelId, deleted);
    channelAllEdited.set(channelId, history);
    const visible = visibleDeletedRecords(channelId);
    try { cacheChannelMessages(visible); } catch { }
    restoreLoggedAttachments(visible);
    injectDeletedRecords(channelId, visible);
    cacheHistoryRecords(channelId, history);
}

async function loadMoreDeletedLogs() {
    const channelId = SelectedChannelStore.getChannelId();
    if (!channelId) {
        showToast("Open a channel first.", Toasts.Type.FAILURE);
        return;
    }
    let all = channelAllDeleted.get(channelId);
    if (!all) {
        try {
            all = await getChannelLogsAfter(channelId, new Date(0).toISOString());
        } catch { all = []; }
        channelAllDeleted.set(channelId, all);
    }
    if (!all.length) {
        showToast("No deleted logs in this channel.", Toasts.Type.MESSAGE);
        return;
    }
    const loadedIds = new Set(visibleDeletedRecords(channelId).map(record => record.message_id));
    channelDeleteLimit.set(channelId, Number.MAX_SAFE_INTEGER);
    channelWebhookLimit.set(channelId, Number.MAX_SAFE_INTEGER);
    const fresh = visibleDeletedRecords(channelId).filter(record => !loadedIds.has(record.message_id));
    if (!fresh.length) {
        showToast("All deleted logs already loaded.", Toasts.Type.MESSAGE);
        return;
    }
    try { cacheChannelMessages(fresh); } catch { }
    restoreLoggedAttachments(fresh);
    injectDeletedRecords(channelId, fresh);
    showToast(`Loaded ${fresh.length} more deleted logs.`, Toasts.Type.SUCCESS);
}

async function reloadCurrentChannelLogs() {
    const channelId = SelectedChannelStore.getChannelId();
    if (!channelId) {
        showToast("Open a channel first.", Toasts.Type.FAILURE);
        return;
    }

    const existing = channelReloadInFlight.get(channelId);
    if (existing) {
        await existing.catch(() => undefined);
        return;
    }

    const reload = (async () => {
        await flushQueuedLogs();
        invalidateChannelSnapshots(channelId, true, true, true);
        await hydrateChannel(channelId);
        if (SelectedChannelStore.getChannelId() !== channelId) return;
        await fetchChannel(channelId);
    })();
    channelReloadInFlight.set(channelId, reload);
    try {
        await reload;
        showToast("Reloaded message logs for this channel.", Toasts.Type.SUCCESS);
    } catch (error) {
        log.error("Failed to reload message logs for this channel.", error);
        showToast("Failed to reload message logs for this channel.", Toasts.Type.FAILURE);
    } finally {
        if (channelReloadInFlight.get(channelId) === reload) channelReloadInFlight.delete(channelId);
    }
}

/**
 * Repoint logged attachments at their on-disk copies without holding up the fetch.
 *
 * This used to be a sequential `await` per record inside the patched fetch, so a
 * channel whose visible logs carried attachments spent the whole of Discord's
 * channel load waiting on one disk read at a time before any of it could paint.
 * The reads are independent and cached per attachment, so let the channel load
 * finish first and repaint the affected messages once they land.
 */
function restoreLoggedAttachments(records: LogRecord[]) {
    const withAttachments = records.filter(record => record.message?.attachments?.length);
    if (!withAttachments.length) return;

    void restoreAttachmentBlobs(withAttachments.flatMap(record => record.message.attachments))
        .then(() => {
            for (const record of withAttachments) {
                repointDeletedAttachments(record.channel_id, record.message_id, record.message.attachments);
            }
        })
        .catch(() => { });
}

function scheduleChannelUnload(channelId: string) {
    const existing = channelCacheTimeout.get(channelId);
    if (existing) clearTimeout(existing);
    const timeout = setTimeout(() => {
        // Unload if not currently viewing this channel
        if (SelectedChannelStore.getChannelId() !== channelId) {
            invalidateChannelSnapshots(channelId, true, false, true);
            channelCacheTimeout.delete(channelId);
            // Also remove from MessageStore cache to free memory
            try {
                const Internal: any = getMessageStoreInternal();
                const cache = Internal.get?.(channelId);
                if (cache) {
                    const all = channelAllDeleted.get(channelId) ?? [];
                    // Actually we already deleted, so nothing to do – just clear the cache entries for deleted messages
                    // For now, just clear the channel's MessageStore cache for deleted messages that are not live
                    // We keep live messages, but remove deleted that were injected
                    // Simplest: do nothing, let MessageStore keep them until next fetch overwrites
                }
            } catch { }
        }
    }, 60_000);
    channelCacheTimeout.set(channelId, timeout);
}

let pendingChannelSelectRaf = 0;
let pendingChannelSelectTimer: ReturnType<typeof setTimeout> | null = null;

function handleChannelSelect(payload: { channelId?: string; }) {
    const channelId = payload?.channelId;
    if (channelId == null) return;
    const prev = lastSelectedChannelId;
    if (prev && prev !== channelId) {
        // Schedule unload for previous channel after 1min if not revisited
        scheduleChannelUnload(prev);
    }
    lastSelectedChannelId = channelId;
    // Cancel unload for this channel if we came back quickly
    const existingTimeout = channelCacheTimeout.get(channelId);
    if (existingTimeout) {
        clearTimeout(existingTimeout);
        channelCacheTimeout.delete(channelId);
    }

    if (pendingChannelSelectRaf) {
        cancelAnimationFrame(pendingChannelSelectRaf);
        pendingChannelSelectRaf = 0;
    }
    if (pendingChannelSelectTimer !== null) {
        clearTimeout(pendingChannelSelectTimer);
        pendingChannelSelectTimer = null;
    }

    // The store injection and live-message snapshotting below can take several ms.
    // Defer past the first painted frame so channel switches stay responsive and
    // rapid switches cancel stale work before it executes.
    pendingChannelSelectRaf = requestAnimationFrame(() => {
        pendingChannelSelectRaf = 0;
        pendingChannelSelectTimer = setTimeout(() => {
            pendingChannelSelectTimer = null;
            if (lastSelectedChannelId === channelId) {
                runChannelSelectWork(channelId);
            }
        }, 16);
    });
}

function runChannelSelectWork(channelId: string) {
    if (!isStartupFirstRenderComplete()) {
        scheduleStartupFetchTask(() => {
            if (lastSelectedChannelId === channelId) runChannelSelectWork(channelId);
        }, 120);
        return;
    }

    if (!channelAllDeleted.has(channelId) || !channelAllEdited.has(channelId)) {
        void hydrateChannel(channelId).catch(() => { });
    } else {
        injectDeletedRecords(channelId, visibleDeletedRecords(channelId));
        const history = channelAllEdited.get(channelId) ?? [];
        cacheHistoryRecords(channelId, history);
    }

    // Snapshot whatever is already rendered so deletes resolve even before
    // the next fetch populates the cache (e.g. just-opened DM history).
    try {
        const liveCollection = (MessageStore as any).getMessages?.(channelId) as any;
        if (Array.isArray(liveCollection)) {
            if (liveCollection.length) rememberLiveMessages(liveCollection as any);
        } else if (typeof liveCollection?.toArray === "function") {
            const arr = liveCollection.toArray();
            if (arr?.length) rememberLiveMessages(arr as any);
        } else if (typeof liveCollection?.forEach === "function") {
            const arr: LoggedMessage[] = [];
            liveCollection.forEach((m: any) => { if (m) arr.push(m); });
            if (arr.length) rememberLiveMessages(arr);
        }
    } catch { }
}

/**
 * A deleted attachment's CDN url is dead, so Discord's own image component paints a broken
 * thumbnail. The bytes are on disk, and getAttachmentBlobUrl repoints url/proxy_url at the
 * local copy in place - but these handlers have to write the store synchronously to suppress
 * Discord's removal, so the record is already painted by the time that read lands. Mutating
 * the attachment object is therefore not enough on its own: write the record a second time
 * once it resolves, which re-renders it against the local url.
 *
 * Purely additive - if the read fails, or the attachment was never saved, nothing is written
 * and the message stays exactly as it was. Cached per attachment, so a repeat delete is free.
 */
function repointDeletedAttachments(channelId: string, messageId: string, atts: LoggedMessage["attachments"]) {
    if (!Array.isArray(atts) || atts.length === 0) return;
    const before = atts.map(a => a?.url);
    void restoreAttachmentBlobs(atts)
        .then(() => {
            if (atts.every((a, i) => a?.url === before[i])) return;
            try {
                const Internal: any = getMessageStoreInternal();
                const cache = Internal.get?.(channelId);
                if (!cache?.has?.(messageId)) return;
                // Same attachment objects, new array: new record identity so React repaints.
                const next = cache.update(messageId, (m: any) => m.set?.("attachments", [...m.attachments]));
                if (next && next !== cache) Internal.commit?.(next);
            } catch { }
        })
        .catch(() => { });
}

/**
 * Fallback live-keep: if the MessageStore patch missed a delete (stale match,
 * cache lookup failure), put the marked-deleted copy back instantly so the
 * message stays visible instead of only reappearing after a restart.
 */
function reInjectDeletedLive(channelId: string, snapshot: LoggedMessage) {
    try {
        const Internal: any = getMessageStoreInternal();
        const cache = Internal.get?.(channelId);
        if (!cache || cache.has?.(snapshot.id)) return;
        const marked: LoggedMessage = {
            ...snapshot,
            deleted: true,
            deletedTimestamp: (snapshot as any).deletedTimestamp ?? new Date().toISOString(),
            attachments: snapshot.attachments?.map(a => ({ ...a, deleted: true })) ?? []
        };
        repointDeletedAttachments(channelId, snapshot.id, marked.attachments);
        try { renderApi?.invalidateMessageClassCache(snapshot.id); } catch { }
        try { mergedMessageCache.delete(snapshot.id); mergedEditTimestamps.delete(snapshot.id); mergedLiveMessageRefs.delete(snapshot.id); } catch { }
        const msgClass = (renderApi as any)?.messageJsonToMessageClass?.({ message: marked });
        if (!msgClass || typeof cache.set !== "function") return;
        const newCache = cache.set(snapshot.id, msgClass);
        if (newCache !== cache) {
            try { Internal.commit?.(newCache); } catch { }
        }
    } catch { }
}

function snapshotForDelete(channelId: string | undefined, messageId: string | undefined): LoggedMessage | undefined {
    if (!messageId) return undefined;
    try {
        let snap = getCachedLoggedMessage(messageId);
        if (!snap && channelId) {
            const live: any = MessageStore.getMessage(channelId, messageId);
            if (live) {
                try { rememberLiveMessages([live]); } catch { }
                snap = getCachedLoggedMessage(messageId) ?? live;
            }
        }
        return snap;
    } catch {
        return undefined;
    }
}

function onFluxMessageCreate(payload: MessageCreatePayload) {
    const channelId = payload.message?.channel_id ?? payload.channelId;
    // A create adds a row only on the fast-delete race, and never edits or removes
    // an existing one, so the DB mirrors stay valid. Dropping them here instead was
    // what made an active channel re-read its entire logged history on every single
    // fetch: processMessageFetch runs per fetch, found the mirrors gone, paid a
    // full-channel cursor walk, and then usually threw the result away anyway
    // because the create had bumped the version out from under it.
    if (channelId) touchChannelSnapshot(channelId);
    handleMessageCreate(payload);
}

function syncEditedMessageLive(channelId: string, messageId: string) {
    if (!settings.store.showEditHistory || isEditHistoryTempCleared(messageId)) return;
    const logged = getCachedLoggedMessage(messageId);
    if (!logged) return;
    const hist = logged.editHistory;
    if (!Array.isArray(hist) || hist.length === 0) return;

    try {
        const Internal = getMessageStoreInternal();
        const cache = Internal.get?.(channelId);
        if (!cache) return;
        const existing = cache.get?.(messageId);
        if (!existing || !isHistoryNewer(hist, existing.editHistory)) return;

        const mappedHist = renderApi ? mapEditHistoryCached(hist) : hist;
        try { renderApi?.invalidateMessageClassCache(messageId); } catch { }
        try { mergedMessageCache.delete(messageId); mergedEditTimestamps.delete(messageId); mergedLiveMessageRefs.delete(messageId); } catch { }

        let newCache = cache;
        if (typeof cache.update === "function") {
            newCache = cache.update(messageId, (m: { set?: (key: string, value: unknown) => unknown; } | null | undefined) => {
                if (!m) return m;
                try {
                    if (typeof m.set === "function") return m.set("editHistory", mappedHist);
                    return { ...m, editHistory: mappedHist };
                } catch {
                    return m;
                }
            });
        }
        if (newCache === cache && typeof cache.set === "function") {
            const msgClass = renderApi?.messageJsonToMessageClass?.({ message: logged });
            if (msgClass) newCache = cache.set(messageId, msgClass);
        }
        if (newCache && newCache !== cache) {
            try { Internal.commit?.(newCache); } catch { }
        }
    } catch { }
}

async function onFluxMessageUpdate(payload: MessageUpdatePayload) {
    const channelId = payload.message?.channel_id;
    const messageId = payload.message?.id;
    // An update never removes logged rows, so keep the DB mirrors and just bump
    // the version — mirror-based reads stay free and the queueRecord upsert below
    // keeps them current. Dropping them here (like MESSAGE_DELETE) made every
    // fetch in an active channel repay a full-channel DB cursor walk.
    if (channelId) touchChannelSnapshot(channelId);
    await handleMessageUpdate(payload);
    if (channelId && messageId) syncEditedMessageLive(channelId, messageId);
}

function onFluxMessageDelete(payload: MessageDeletePayload) {
    const { channelId, id: messageId } = payload;
    if (payload.mlDeleted) {
        if (channelId) invalidateChannelSnapshots(channelId);
        handleMessageDelete(payload);
        return;
    }
    const snap = snapshotForDelete(channelId, messageId);
    if (channelId) invalidateChannelSnapshots(channelId);
    handleMessageDelete(payload);
    if (snap && channelId && messageId) {
        // Microtask runs before paint: no visible flicker when the patch missed.
        queueMicrotask(() => {
            try {
                const Internal: any = getMessageStoreInternal();
                if (Internal.get?.(channelId)?.has?.(messageId)) return;
                reInjectDeletedLive(channelId, snap);
            } catch { }
        });
    }
}

function onFluxMessageDeleteBulk(payload: MessageDeleteBulkPayload) {
    const { channelId, ids } = payload;
    if (payload.mlDeleted) {
        if (channelId) invalidateChannelSnapshots(channelId);
        handleMessageDeleteBulk(payload);
        return;
    }
    const snaps = new Map<string, LoggedMessage>();
    for (const id of ids) {
        const snap = snapshotForDelete(channelId, id);
        if (snap) snaps.set(id, snap);
    }
    if (channelId) invalidateChannelSnapshots(channelId);
    handleMessageDeleteBulk(payload);
    if (snaps.size && channelId) {
        queueMicrotask(() => {
            try {
                const Internal: any = getMessageStoreInternal();
                const cache = Internal.get?.(channelId);
                for (const [id, snap] of snaps) {
                    try {
                        if (cache?.has?.(id)) continue;
                        reInjectDeletedLive(channelId, snap);
                    } catch { }
                }
            } catch { }
        });
    }
}

export default definePlugin({
    id: "MessageLoggerTestcord",
    name: "MessageLoggerTestcord",
    description: "The best of all loggers in one plugin. Logs deleted/edited messages with inline chat display, ghost ping detection, disk-saved attachments, silent delete, anti-antilog protection, search, protected logs and automatic maintenance.",
    authors: [TestcordDevs.x2b],
    tags: ["Chat", "Utility"],
    dependencies: ["MessageLogger", "HeaderBarAPI", "ContextMenuAPI"],
    settings,
    settingsAboutComponent: () => (
        <div>
            <p>MessageLogger is required by MessageLoggerTestcord to function. MessageLoggerEnhanced must remain disabled while MessageLoggerTestcord is enabled. The Silent Delete options defer to AntilogPremium when that plugin is enabled. AntiAntilog is now merged into this plugin (nonce blocking and media preservation). Saved attachments from preserved messages are downloaded to disk and restored after restart, so you can disable the standalone AntiAntilog plugin.</p>
            <div className={cl("actions")} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="vc-testcord-ml-btn" onClick={() => openLogs()}>Open logs</button>
                <button
                    className="vc-testcord-ml-btn"
                    onClick={() => void runMaintenanceNow()
                        .then(() => showToast("Message log maintenance completed.", Toasts.Type.SUCCESS))
                        .catch(() => showToast("Message log maintenance failed.", Toasts.Type.FAILURE))}
                >
                    Run maintenance
                </button>
                <button
                    className="vc-testcord-ml-btn"
                    onClick={async () => {
                        try {
                            const count = await importMleSettings();
                            showToast(`Imported ${count} settings from MessageLoggerEnhanced.`, Toasts.Type.SUCCESS);
                        } catch (e) {
                            showToast(e instanceof Error ? e.message : "Failed to import settings.", Toasts.Type.FAILURE);
                        }
                    }}
                >
                    Import MLE settings
                </button>
                <button
                    className="vc-testcord-ml-btn"
                    onClick={async () => {
                        try {
                            await getDatabase();
                            const count = await importMleLogs();
                            showToast(`Imported ${count} logged messages from MessageLoggerEnhanced.`, Toasts.Type.SUCCESS);
                        } catch (e) {
                            showToast(e instanceof Error ? e.message : "Failed to import MLE logs.", Toasts.Type.FAILURE);
                        }
                    }}
                >
                    Import MLE logs
                </button>
                <button
                    className="vc-testcord-ml-btn"
                    style={{ color: "var(--status-danger)" }}
                    onClick={() => Alerts.show({
                        title: "Clear every message log",
                        body: "This also removes protected logs and cannot be undone.",
                        confirmText: "Clear everything",
                        cancelText: "Cancel",
                        onConfirm: async () => {
                            await clearAllLogs(true);
                            showToast("Cleared every message log.", Toasts.Type.SUCCESS);
                        }
                    })}
                >
                    Clear everything
                </button>
            </div>
        </div>
    ),

    commands: [
        {
            name: "testcordlogs",
            description: "Open the persistent message log.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [{
                name: "query",
                description: "Optional advanced search query.",
                type: ApplicationCommandOptionType.STRING
            }],
            execute(args) {
                openLogs(findOption(args, "query", ""));
            }
        },
        {
            name: "osintlogs",
            description: "Run the OSINT analyzer over a user's logged deleted and edited messages.",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "user",
                    description: "The user whose logged messages to analyze.",
                    type: ApplicationCommandOptionType.USER,
                    required: true
                },
                {
                    name: "include_edits_only",
                    description: "Only analyze edited messages (deleted are always included).",
                    type: ApplicationCommandOptionType.BOOLEAN
                }
            ],
            execute(args) {
                const userId = findOption(args, "user", "") as string;
                if (!userId) {
                    showToast("Pick a user to analyze.", Toasts.Type.FAILURE);
                    return;
                }
                void osintScanLoggedMessages(userId);
            }
        }
    ],

    headerBarButton: {
        icon: LogsIcon,
        render: OpenLogsButton
    },

    patches: [
        // Keep deleted messages in the MessageStore cache so they stay visible live instead of disappearing after the dispatch
        {
            find: '"MessageStore"',
            replacement: [
                {
                    match: /MESSAGE_DELETE:function\((\i)\)\{/,
                    replace: "MESSAGE_DELETE:function($1){if($self.handleStoreDelete2($1))return;"
                },
                {
                    match: /MESSAGE_DELETE_BULK:function\((\i)\)\{/,
                    replace: "MESSAGE_DELETE_BULK:function($1){if($self.handleStoreDelete2($1,true))return;"
                }
            ]
        },
        // Anti-antilog: block nonce dedupe and preserve removed embeds/attachments (merged from AntiAntilog)
        {
            find: '"MessageStore"',
            replacement: [
                {
                    match: /(?<=MESSAGE_CREATE:function\((\i)\)\{)/,
                    replace: "$self.maybeStripAntilogNonce($1);"
                },
                {
                    match: /(?<=MESSAGE_UPDATE:function\((\i)\)\{)/,
                    replace: "$self.preserveRemovedMedia($1);"
                }
            ]
        },
        // Fix pagination for channels with many deleted logs (e.g. #pending with 165) — don't drop newer messages when fetching older batches
        {
            find: '"MessageStore"',
            replacement: {
                match: /if\((\i)\.hasMoreAfter\)return (\i);/,
                replace: "if(false&&$1.hasMoreAfter)return $2;"
            }
        },
        // Restore logged deleted/edited messages when a channel history is fetched
        {
            find: "_tryFetchMessagesCached",
            predicate: () => !isPluginEnabled("MessageLoggerEnhanced"),
            replacement: [
                {
                    match: /(?<=\.get\(\{url.{0,250}?\.then\()(\i)=>\(/,
                    replace: "async $1=>(await $self.processMessageFetch($1),"
                },
                {
                    match: /(?<=type:"LOAD_MESSAGES_SUCCESS",.{1,100})messages:(\i)/,
                    replace: "get messages(){return $self.mergeLoadedMessages($1,this)}"
                }
            ]
        },
        // Render deleted/edit state inline in normal chat rendering
        {
            find: ".PREMIUM_REFERRAL&&(",
            replacement: {
                match: /content:\i,referralTrialOfferId:\i,premiumGroupInviteId:\i,/,
                replace: "$&deleted:$self.getDeleted(...arguments),editHistory:$self.getEdited(...arguments),"
            }
        },
        // dont fetch messages for deleted logged messages when jumping
        {
            find: "Using PollReferenceMessageContext without",
            replacement: {
                match: /(?:\i\.)?\i\.(?:default\.)?focusMessage\(/,
                replace: "!(arguments[0]?.message?.deleted || arguments[0]?.message?.editHistory?.length > 0) && $&"
            }
        },
        // fix saved videos failing to play back from blob: urls (readyState stuck LOADING)
        {
            find: ".handleImageLoad)",
            predicate: () => !isPluginEnabled("MessageLogger"),
            replacement: {
                match: /(componentDidMount\(\)\{)(let\{readyState:\i\}=this\.state;if\(\i===)([\w.$]+)\.LOADING/,
                replace: "$1if(this.props?.src?.startsWith('blob:') && this.props?.item?.type === 'VIDEO')return this.setState({readyState: $3.READY});$2$3.LOADING"
            }
        },
        // only check for expired attachments if the message is not deleted
        {
            find: "refreshed_urls",
            replacement: {
                match: /\i\.attachments\.some\(\i\)\|\|\i\.embeds\.some/,
                replace: "!arguments[0].deleted && $&"
            }
        }
    ],

    get toolboxActions(): Record<string, () => void> {
        if (settings.store.hideFromToolbox) return {};
        return { "Message Logger Testcord": () => openLogs() };
    },

    processMessageFetch,
    mergeLoadedMessages,
    maybeStripAntilogNonce,
    preserveRemovedMedia,

    flux: {
        MESSAGE_CREATE: onFluxMessageCreate as (payload: MessageCreatePayload) => void,
        MESSAGE_UPDATE: onFluxMessageUpdate as (payload: MessageUpdatePayload) => void,
        MESSAGE_DELETE: onFluxMessageDelete as (payload: MessageDeletePayload) => void,
        MESSAGE_DELETE_BULK: onFluxMessageDeleteBulk as (payload: MessageDeleteBulkPayload) => void,
        CHANNEL_SELECT: handleChannelSelect as (payload: { channelId?: string; }) => void,
    },

    getDeleted(m1: any, m2: any) {
        const deleted = m2?.deleted ?? m1?.deleted;
        return settings.store.showDeletedMessages ? deleted : deleted != null ? false : deleted;
    },

    getEdited(m1: any, m2: any) {
        const clearedId = (m2 as any)?.id ?? (m1 as any)?.id;
        if (typeof clearedId === "string" && isEditHistoryTempCleared(clearedId)) return [];
        if (!settings.store.showEditHistory) return m2?.editHistory;
        const editHistory = m2?.editHistory ?? (m1?.editHistory?.length ? mapEditHistoryCached(m1.editHistory) : undefined);
        // On a fresh channel switch the store objects render before the async
        // edited-log load finishes, so fall back to the logger cache to avoid
        // a transient blank history.
        try {
            const id = (m2 as any)?.id ?? (m1 as any)?.id;
            if (typeof id === "string") {
                const cachedHist = getCachedLoggedMessage(id)?.editHistory;
                if (Array.isArray(cachedHist) && cachedHist.length > 0 && isHistoryNewer(cachedHist, editHistory)) {
                    return cachedHist;
                }
            }
        } catch { }
        return editHistory;
    },

    handleStoreDelete(cache: any, data: { channelId: string; id: string; ids?: string[]; mlDeleted?: boolean; }, isBulk: boolean) {
        try {
            if (cache == null || (!isBulk && !cache.has(data.id))) return cache;
            const EPHEMERAL = 64;
            const mutate = (id: string) => {
                const msg = cache.get(id);
                if (!msg) return;
                if (data.mlDeleted || (msg.flags & EPHEMERAL) === EPHEMERAL) {
                    cache = cache.remove(id);
                    return;
                }
                // Determine if this bot/ webhook message should be kept: reuse the same ignore logic as the logger.
                // hasCurrentUserMention check for ghost pings — keep them even if otherwise ignored
                let ghostPinged = false;
                try {
                    const currentUserId = UserStore.getCurrentUser()?.id;
                    if (currentUserId) {
                        ghostPinged = !!msg.mention_everyone || (Array.isArray(msg.mentions) && msg.mentions.some((m: any) => (m?.id ?? m) === currentUserId));
                    }
                } catch { }
                const ignored = shouldIgnore({
                    channelId: msg.channel_id ?? data.channelId,
                    authorId: msg.author?.id,
                    guildId: (msg as any).guild_id ?? (msg as any).guildId,
                    flags: msg.flags,
                    bot: msg.bot || msg.author?.bot,
                    ghostPinged,
                    webhookId: (msg as any).webhookId
                });
                if (ignored) {
                    cache = cache.remove(id);
                } else {
                    // Keep the message but mark its attachments/embeds as deleted so the UI tints it correctly.
                    cache = cache.update(id, (m: any) => {
                        let next = m.set("deleted", true);
                        try {
                            const atts = m.attachments;
                            if (Array.isArray(atts) || atts?.map) {
                                next = next.set("attachments", atts.map((a: any) => ((a.deleted = true), a)));
                                repointDeletedAttachments(data.channelId, id, next.attachments);
                            }
                        } catch { }
                        return next;
                    });
                }
            };
            if (isBulk) {
                for (const id of (data.ids ?? [])) mutate(id);
            } else {
                mutate(data.id);
            }
        } catch (e) {
            log.error("Error during handleStoreDelete", e);
        }
        return cache;
    },

    handleStoreDelete2(data: any, isBulk?: boolean) {
        try {
            const Internal: any = getMessageStoreInternal();
            const channelId = data.channelId ?? data.channel_id;
            const cache = Internal?.get?.(channelId) ?? Internal?.getOrCreate?.(channelId);
            if (!cache) return false;
            const singleId = data.id ?? data.messageId;
            const ids: string[] = isBulk ? (data.ids ?? []) : [singleId];
            if (!isBulk) {
                const present = typeof cache.has === "function" ? cache.has(singleId) : !!cache.get?.(singleId);
                if (!present) return false;
            }

            const EPHEMERAL = 64;
            // Keep all non-ephemeral, non-mlDeleted messages live (red) regardless of ignore settings.
            // This ensures pending applications (e.g. appy bot) stay visible when deleted on acceptance,
            // even if the user has ignoreBots/ignoreWebhooks enabled. Persistence to DB is still gated by shouldIgnore in the flux handler.
            let shouldKeepAny = false;
            for (const id of ids) {
                const msg = cache.get?.(id);
                if (!msg) continue;
                if (data.mlDeleted || (msg.flags & EPHEMERAL) === EPHEMERAL) continue;
                shouldKeepAny = true;
                break;
            }
            if (!shouldKeepAny) return false;

            let newCache: any = cache;
            for (const id of ids) {
                const msg = newCache.get?.(id);
                if (!msg) continue;
                if (data.mlDeleted || (msg.flags & EPHEMERAL) === EPHEMERAL) continue;
                try {
                    newCache = newCache.update(id, (m: any) => {
                        let next = m.set("deleted", true);
                        try {
                            const atts = m.attachments;
                            if (atts && typeof atts.map === "function") {
                                next = next.set("attachments", atts.map((a: any) => ((a.deleted = true), a)));
                                repointDeletedAttachments(channelId, id, next.attachments);
                            }
                        } catch { }
                        return next;
                    });
                } catch { }
            }
            if (newCache !== cache) {
                try { Internal.commit?.(newCache); } catch { try { (Internal as any).commit?.(newCache); } catch { } }
                return true;
            }
        } catch (e) {
            log.error("Error during handleStoreDelete2", e);
        }
        return false;
    },

    async start() {
        renderApi = await import("./render");

        if (isPluginEnabled("MessageLoggerEnhanced")) {
            Settings.plugins.MessageLoggerEnhanced = Settings.plugins.MessageLoggerEnhanced ?? {} as any;
            Settings.plugins.MessageLoggerEnhanced.enabled = false;
            showToast("MessageLoggerEnhanced was disabled. Restart to activate MessageLoggerTestcord safely.", Toasts.Type.FAILURE);
            return;
        }

        if (!isPluginEnabled("MessageLogger")) {
            Settings.plugins.MessageLogger = Settings.plugins.MessageLogger ?? {} as any;
            Settings.plugins.MessageLogger.enabled = true;
            showToast("MessageLogger is required by MessageLoggerTestcord. Restart to activate safely.", Toasts.Type.FAILURE);
            return;
        }

        if (settings.store.clearLogsOnRestart) {
            try {
                await clearAllLogs(true);
            } catch (e) {
                log.error("Failed to clear logs on restart", e);
            }
        }

        // Ensure a default attachment dir is cached for after-restart blob restores
        if (settings.store.saveImages) {
            void ensureDefaultDir().catch(() => { });
        }

        setupLoggerContextMenus();
        addChannelToolbarButton("testcord-ml-load-more", () => <LoadMoreButton />, 6);
        addChannelToolbarButton("testcord-ml-reload", () => <ReloadLogsButton />, 5);

        oldGetMessage = MessageStore.getMessage;
        MessageStore.getMessage = (channelId: string, messageId: string) => {
            // Respect temporary per-session hide of edit history (context menu → Delete History Temporary)
            // Must be checked before the cache lookup, because clearEditHistoryCache now keeps a
            // copy with empty history – we still want to hide the DB history.
            if (isEditHistoryTempCleared(messageId)) {
                const loggedMessageTmp = getCachedLoggedMessage(messageId);
                if (loggedMessageTmp?.deleted) {
                    // Deleted messages use hidden flag, not tempCleared – fall through to normal handling
                } else {
                    const latest = oldGetMessage!.call(MessageStore, channelId, messageId) as any;
                    // Discord's cached copy may still carry editHistory injected by
                    // processMessageFetch before the temp clear – strip it so the
                    // message renders without history.
                    if (latest?.editHistory?.length) {
                        try {
                            if (typeof latest.set === "function") return latest.set("editHistory", []);
                            return { ...latest, editHistory: [] };
                        } catch { }
                    }
                    return latest;
                }
            }

            const loggedMessage = getCachedLoggedMessage(messageId);

            if (!loggedMessage) {
                return oldGetMessage!.call(MessageStore, channelId, messageId);
            }

            if (loggedMessage.deleted && settings.store.showDeletedMessages) {
                void restoreAttachmentBlobs(loggedMessage.attachments).catch(() => { });
                return renderApi.messageJsonToMessageClass({ message: loggedMessage });
            }

            const latestMessage = oldGetMessage!.call(MessageStore, channelId, messageId) as any;

            // Fast path: untouched live message cached only as a future delete snapshot
            // has no logger overrides to merge, so return Discord's live Message instance directly.
            if (
                latestMessage
                && !(loggedMessage as any).deleted
                && !(loggedMessage as any).ghostPinged
                && !(loggedMessage as any).deletedTimestamp
                && (!Array.isArray((loggedMessage as any).editHistory) || (loggedMessage as any).editHistory.length === 0)
                && !latestMessage.editedTimestamp
            ) {
                const loggedAtts = loggedMessage.attachments as any[] | undefined;
                const latestAtts = latestMessage.attachments as any[] | undefined;
                const needsAttachmentMerge = Boolean(
                    settings.plain.preserveRemovedAttachments
                    && Array.isArray(loggedAtts)
                    && loggedAtts.length > 0
                    && (!Array.isArray(latestAtts) || latestAtts.length < loggedAtts.length)
                );
                if (!needsAttachmentMerge) {
                    if (Array.isArray(latestAtts) && latestAtts.length > 0) {
                        for (let i = 0; i < latestAtts.length; i++) {
                            const att = latestAtts[i];
                            if (att?.path && !att.blobUrl) {
                                void restoreAttachmentBlobs(latestAtts as any).catch(() => { });
                                break;
                            }
                        }
                    }
                    return latestMessage;
                }
            }

            // Reuse the cached merged object while the message hasn't been edited again
            // and the live store object (reactions, poll state, flags) hasn't been replaced
            const cachedMerge = mergedMessageCache.get(messageId);
            const latestEditTS = latestMessage?.editedTimestamp?.valueOf?.() ?? 0;
            if (cachedMerge && mergedEditTimestamps.get(messageId) === latestEditTS
                && mergedLiveMessageRefs.get(messageId) === latestMessage
                && !isHistoryNewer(loggedMessage.editHistory, cachedMerge.editHistory)
                && (!loggedMessage.deleted || cachedMerge.deleted)) {
                return renderApi.messageJsonToMessageClass({ message: cachedMerge });
            }

            const merged: any = { ...loggedMessage, ...(latestMessage ?? {}) } as unknown as LoggedMessage;
            // Preserve logger's edit history when Discord's fresh message has none (prevents flash-then-vanish on channel switch)
            if (Array.isArray((loggedMessage as any).editHistory) && (loggedMessage as any).editHistory.length) {
                const latestEH: any = (latestMessage as any)?.editHistory;
                if (!Array.isArray(latestEH) || latestEH.length === 0 || latestEH.length < (loggedMessage as any).editHistory.length) {
                    merged.editHistory = (loggedMessage as any).editHistory;
                }
            }
            if ((loggedMessage as any).deleted && !merged.deleted) merged.deleted = true;
            if ((loggedMessage as any).ghostPinged && !merged.ghostPinged) merged.ghostPinged = true;
            if ((loggedMessage as any).deletedTimestamp && !merged.deletedTimestamp) merged.deletedTimestamp = (loggedMessage as any).deletedTimestamp;

            // Anti-antilog: restore stripped media even after restart / stale MessageStore cache
            try {
                if (latestMessage) {
                    if (settings.store.preserveRemovedAttachments && Array.isArray(loggedMessage.attachments) && loggedMessage.attachments.length) {
                        const latestAtts: any[] = latestMessage.attachments ?? [];
                        if (!latestMessage.attachments || latestAtts.length < loggedMessage.attachments.length) {
                            const seen = new Set(latestAtts.map((a: any) => a?.id));
                            const loggedIds = new Set((loggedMessage.attachments as any[]).map((a: any) => a?.id));
                            // Replacement, not removal: a fresh attachment set means the old ones were
                            // swapped out — don't pile them back on.
                            const missing = latestAtts.some((a: any) => !loggedIds.has(a?.id))
                                ? []
                                : (loggedMessage.attachments as any[]).filter((a: any) => !seen.has(a?.id));
                            if (missing.length) {
                                void restoreAttachmentBlobs(missing as any).catch(() => { });
                                merged.attachments = latestAtts.length ? [...latestAtts, ...missing] : [...(loggedMessage.attachments as any[])];
                            } else if (!latestMessage.attachments) {
                                void restoreAttachmentBlobs(loggedMessage.attachments as any).catch(() => { });
                                merged.attachments = loggedMessage.attachments;
                            }
                        } else if ((merged.attachments as any[])?.some((a: any) => a?.path && !a?.blobUrl)) {
                            void restoreAttachmentBlobs(merged.attachments as any).catch(() => { });
                        }
                    }
                    // Only resurrect embeds if the message was actually edited/deleted (not for every
                    // auto-preview refresh). This prevents phantom embeds on non-edited messages.
                    const isEditedForEmbeds = !!(latestMessage?.editedTimestamp ?? (loggedMessage as any).editHistory?.length ?? (loggedMessage as any).deleted);
                    if (settings.store.preserveRemovedEmbeds && isEditedForEmbeds && Array.isArray(loggedMessage.embeds) && (loggedMessage.embeds as any[]).length) {
                        const latestEmbeds: any[] = latestMessage.embeds ?? [];
                        const oldEmbeds: any[] = loggedMessage.embeds as any[];
                        {
                            // If same URL but middle content (description/fields) stripped, restore it into latest embed instead of duplicating
                            const latestByUrl = new Map<string, any>();
                            for (const e of latestEmbeds) if (e?.url) latestByUrl.set(e.url, e);
                            let hasMergedMiddle = false;
                            for (const old of oldEmbeds) {
                                if (!old?.url) continue;
                                const match: any = latestByUrl.get(old.url);
                                if (!match) continue;
                                // Same rule as the live path: a bot that paginates or switches
                                // tabs sends a whole new embed under a reused url, and filling
                                // it from the previous page pins the old footer over the new one.
                                // Same rule as the live path: a bot that paginates or switches
                        // tabs sends a whole new embed under a reused url, and filling
                        // it from the previous page pins the old footer over the new one.
                        if (embedHasBody(match)) continue;
                                if (old.description && !match.description) { match.description = old.description; hasMergedMiddle = true; }
                                if (old.title && !match.title) { match.title = old.title; hasMergedMiddle = true; }
                                if (Array.isArray(old.fields) && old.fields.length && (!Array.isArray(match.fields) || !match.fields.length)) { match.fields = old.fields; hasMergedMiddle = true; }
                                if (old.author && !match.author) { match.author = old.author; hasMergedMiddle = true; }
                                if (old.footer?.text && !match.footer?.text) { match.footer = old.footer; hasMergedMiddle = true; }
                                if (old.provider && !match.provider) { match.provider = old.provider; hasMergedMiddle = true; }
                            }
                            const seen = new Set(latestEmbeds.map(embedFingerprint));
                            // Same rule as the live path: resurrect only on pure removal. A fresh
                            // embed set is a legitimate replacement, not a strip.
                            const loggedSeen = new Set(oldEmbeds.map(embedFingerprint));
                            const hasNewEmbeds = latestEmbeds.some((e: any) => !loggedSeen.has(embedFingerprint(e)));
                            const missing = hasNewEmbeds ? [] : oldEmbeds.filter((e: any) => !seen.has(embedFingerprint(e)));
                            // A resurrected embed can carry a timestamp that came back
                            // invalid from the database. Discord formats it with Intl,
                            // which throws "RangeError: Invalid time value" and takes the
                            // whole channel render down, so it is validated here rather
                            // than trusted.
                            if (missing.length) merged.embeds = withValidEmbedTimestamps(latestEmbeds.length ? [...latestEmbeds, ...missing] : [...oldEmbeds]);
                            else if (!latestMessage.embeds) merged.embeds = withValidEmbedTimestamps([...oldEmbeds]);
                            else if (hasMergedMiddle) merged.embeds = withValidEmbedTimestamps([...latestEmbeds]);
                        }
                        const SUPPRESS = 1 << 2;
                        const oldFlags = (loggedMessage as any).flags ?? 0;
                        const newFlags = latestMessage.flags ?? oldFlags;
                        if ((oldFlags & SUPPRESS) === 0 && (newFlags & SUPPRESS) !== 0) {
                            merged.flags = newFlags & ~SUPPRESS;
                            if (!merged.embeds || merged.embeds.length === 0) merged.embeds = oldEmbeds;
                        }
                    }
                    if (Array.isArray(merged.attachments) && merged.attachments.length) {
                        const needsBlob = (merged.attachments as any[]).some((a: any) => a?.path && !a?.blobUrl);
                        if (needsBlob) void restoreAttachmentBlobs(merged.attachments as any).catch(() => { });
                    }
                } else if (Array.isArray(merged.attachments) && merged.attachments.some((a: any) => a?.path)) {
                    void restoreAttachmentBlobs(merged.attachments as any).catch(() => { });
                }
            } catch { }

            mergedMessageCache.set(messageId, merged);
            mergedEditTimestamps.set(messageId, latestEditTS);
            mergedLiveMessageRefs.set(messageId, latestMessage);
            renderApi.invalidateMessageClassCache(messageId);
            return renderApi.messageJsonToMessageClass({ message: merged as LoggedMessage });
        };

        startEngine();
        const onMemoryHygiene = (e: Event) => {
            const activeId = (e as CustomEvent<{ activeChannelId?: string | null; }>).detail?.activeChannelId;
            trimMessageLoggerMemory(activeId);
        };
        (this as any)._memoryHygieneHandler = onMemoryHygiene;
        window.addEventListener("vc-memory-hygiene", onMemoryHygiene);
    },

    stop() {
        const onMemoryHygiene = (this as any)._memoryHygieneHandler as ((e: Event) => void) | undefined;
        if (onMemoryHygiene) {
            window.removeEventListener("vc-memory-hygiene", onMemoryHygiene);
            (this as any)._memoryHygieneHandler = undefined;
        }
        removeLoggerContextMenus();
        removeChannelToolbarButton("testcord-ml-load-more");
        removeChannelToolbarButton("testcord-ml-reload");
        stopEngine();
        if (pendingChannelSelectRaf) {
            cancelAnimationFrame(pendingChannelSelectRaf);
            pendingChannelSelectRaf = 0;
        }
        if (pendingChannelSelectTimer !== null) {
            clearTimeout(pendingChannelSelectTimer);
            pendingChannelSelectTimer = null;
        }
        for (const cancel of pendingStartupFetchCancels) cancel();
        pendingStartupFetchCancels.clear();
        if (oldGetMessage) {
            MessageStore.getMessage = oldGetMessage;
            oldGetMessage = null;
        }
        mergedMessageCache.clear();
        mergedEditTimestamps.clear();
        mergedLiveMessageRefs.clear();
        channelAllDeleted.clear();
        channelAllEdited.clear();
        channelSnapshotVersions.clear();
        channelFetchInFlight.clear();
        channelReloadInFlight.clear();
        channelDeleteLimit.clear();
        channelWebhookLimit.clear();
        for (const t of channelCacheTimeout.values()) clearTimeout(t);
        channelCacheTimeout.clear();
        clearBlobUrlCache();
        try { clearTempClearedEdits(); } catch { }
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { ChannelStore, Constants, PermissionsBits, PermissionStore, RestAPI, UserStore } from "@webpack/common";

interface TrackedMessage {
    channelId: string;
    messageId: string;
    authorId: string;
}

export interface StickyEntry {
    id: string;
    channelId: string;
    message: string;
    delaySeconds: number;
    paused: boolean;
    messageId?: string;
    authorId?: string;
    pendingNonce?: string;
    previousMessages?: TrackedMessage[];
    lastError?: string;
}

export interface StickyDraft {
    id?: string;
    channelId: string;
    message: string;
    delaySeconds: number;
}

interface Runtime {
    timer?: ReturnType<typeof setTimeout>;
    nextAt?: number;
    inFlight?: Promise<void>;
    nonce?: string;
    confirmedId?: string;
}

const KEY = "StickyMessages_entries";
const RETRY_DELAY_MS = 30_000;
const SNOWFLAKE = /^[1-9]\d{16,19}$/;
const listeners = new Set<() => void>();
const runtime = new Map<string, Runtime>();
const suspended = new Set<string>();
const sendingChannels = new Map<string, Promise<void>>();
const errors = new Map<string, string>();
const cooldowns = new Map<string, number>();
const deleteStrikes = new Map<string, { count: number; since: number; }>();
let entries: StickyEntry[] = [];
let ready = false;
let running = false;
let session = 0;
let loadError: string | undefined;
let loading: Promise<void> | undefined;
let mutations: Promise<unknown> = Promise.resolve();

function notify() { for (const listener of listeners) listener(); }
function find(id: string) { return entries.find(entry => entry.id === id); }
function userId() { return UserStore.getCurrentUser()?.id; }
interface ErrorBody { code?: number; message?: string; retry_after?: number; }
function errorBody(error: unknown): ErrorBody | undefined {
    const value = error as { body?: ErrorBody; response?: { body?: ErrorBody; }; } | undefined;
    return value?.body ?? value?.response?.body;
}
function errorText(error: unknown) {
    const value = error as { message?: string; } | undefined;
    return errorBody(error)?.message ?? value?.message ?? "Discord did not accept the request.";
}
function errorStatus(error: unknown) {
    const value = error as { status?: number; httpStatus?: number; response?: { status?: number; }; } | undefined;
    return value?.status ?? value?.httpStatus ?? value?.response?.status;
}
function slowmodeWaitSeconds(channelId: string, body: ErrorBody | undefined, text: string): number | undefined {
    if (body?.code !== 20016 && !/slowmode/i.test(body?.message ?? text)) return undefined;
    const channel = ChannelStore.getChannel(channelId);
    const parent = channel?.isThread?.() ? ChannelStore.getChannel(channel.parent_id ?? "") : undefined;
    const slowWindow = Math.max(channel?.rateLimitPerUser ?? 0, parent?.rateLimitPerUser ?? 0);
    let wait = typeof body?.retry_after === "number" && Number.isFinite(body.retry_after) && body.retry_after > 0 ? body.retry_after : undefined;
    // Discord has returned slowmode retry_after in milliseconds; the channel window bounds the real wait.
    if (wait !== undefined && slowWindow > 0 && wait > slowWindow) wait = wait / 1000 <= slowWindow ? wait / 1000 : slowWindow;
    return Math.max(1, Math.min(wait ?? (slowWindow > 0 ? slowWindow : RETRY_DELAY_MS / 1000), 21_600));
}
function stateFor(id: string): Runtime {
    let state = runtime.get(id);
    if (!state) { state = {}; runtime.set(id, state); }
    return state;
}
function cancel(id: string) {
    const state = runtime.get(id);
    if (state?.timer !== undefined) clearTimeout(state.timer);
    if (state) { state.timer = undefined; state.nextAt = undefined; }
}
function owns(entry: StickyEntry) { return !!userId() && entry.authorId === userId(); }
function assertOwner(entry: StickyEntry) {
    if (!owns(entry)) throw new Error("This sticky message belongs to another account.");
}
function change<T>(update: (current: StickyEntry[]) => { next: StickyEntry[]; result: T; }): Promise<T> {
    const run = mutations.then(async () => {
        const { next, result } = update(entries);
        await DataStore.set(KEY, next);
        entries = next;
        notify();
        return result;
    });
    mutations = run.catch(() => undefined);
    return run;
}
function patchEntry(id: string, patch: Partial<StickyEntry>) {
    return change(current => ({ next: current.map(entry => entry.id === id ? { ...entry, ...patch } : entry), result: undefined }));
}

export async function loadEntries(): Promise<void> {
    if (ready) return;
    if (loading) return loading;
    loading = (async () => {
        try {
            const stored = await DataStore.get<unknown>(KEY);
            if (stored !== undefined && !Array.isArray(stored)) throw new Error("Saved sticky messages could not be read. Nothing was overwritten.");
            const channels = new Set<string>();
            const normalized: StickyEntry[] = [];
            for (const raw of stored ?? []) {
                if (!raw || typeof raw !== "object") continue;
                const row = raw as Partial<StickyEntry>;
                const channelId = typeof row.channelId === "string" ? row.channelId.trim() : "";
                if (!SNOWFLAKE.test(channelId) || typeof row.message !== "string" || !row.message.trim() || channels.has(channelId)) continue;
                channels.add(channelId);
                normalized.push({
                    ...row,
                    id: typeof row.id === "string" && row.id ? row.id : crypto.randomUUID(),
                    channelId,
                    message: row.message,
                    delaySeconds: typeof row.delaySeconds === "number" && Number.isFinite(row.delaySeconds) && row.delaySeconds >= 0 ? row.delaySeconds : 3,
                    paused: row.paused === true,
                    messageId: typeof row.messageId === "string" && SNOWFLAKE.test(row.messageId) ? row.messageId : undefined,
                    authorId: typeof row.authorId === "string" && SNOWFLAKE.test(row.authorId) ? row.authorId : userId(),
                    pendingNonce: typeof row.pendingNonce === "string" ? row.pendingNonce : undefined,
                    previousMessages: Array.isArray(row.previousMessages) ? row.previousMessages.filter(message => message && SNOWFLAKE.test(message.channelId) && SNOWFLAKE.test(message.messageId) && SNOWFLAKE.test(message.authorId)) : undefined,
                    lastError: typeof row.lastError === "string" ? row.lastError : undefined
                });
            }
            if (Array.isArray(stored) && JSON.stringify(stored) !== JSON.stringify(normalized)) {
                if (await DataStore.get(`${KEY}_legacyBackup`) === undefined) await DataStore.set(`${KEY}_legacyBackup`, stored);
                await DataStore.set(KEY, normalized);
            }
            entries = normalized;
            ready = true;
            loadError = undefined;
        } catch (error) {
            loadError = errorText(error);
        } finally { loading = undefined; notify(); }
    })();
    return loading;
}

async function removeMessage(message: TrackedMessage) {
    if (message.authorId !== userId()) throw new Error("Sign into the account that posted this message before removing it.");
    try {
        const response = await RestAPI.del({ url: Constants.Endpoints.MESSAGE(message.channelId, message.messageId), retries: 0 });
        if (response?.ok === false) throw response;
    } catch (error) { if (errorStatus(error) !== 404) throw error; }
}
async function cleanup(id: string) {
    for (const message of find(id)?.previousMessages ?? []) {
        await removeMessage(message);
        await change(current => ({
            next: current.map(entry => entry.id === id ? { ...entry, previousMessages: entry.previousMessages?.filter(item => item.messageId !== message.messageId) } : entry),
            result: undefined
        }));
    }
}
function validate(draft: StickyDraft) {
    if (!SNOWFLAKE.test(draft.channelId)) throw new Error("Enter a valid channel ID.");
    if (typeof draft.message !== "string" || !draft.message.trim()) throw new Error("Write a message first.");
    if (!Number.isFinite(draft.delaySeconds) || draft.delaySeconds < 0 || !Number.isSafeInteger(Math.ceil(draft.delaySeconds * 1000))) throw new Error("Enter a valid delay in seconds.");
    const limit = UserStore.getCurrentUser()?.premiumType === 2 ? 4000 : 2000;
    if (draft.message.length > limit) throw new Error(`This account can send at most ${limit} characters.`);
    const channel = ChannelStore.getChannel(draft.channelId);
    if (!channel) throw new Error("That channel is not available to this account.");
    if (channel.isCategory() || channel.isDirectory() || channel.isForumLikeChannel()) throw new Error("Choose a chat channel or a thread, not a category or forum.");
    if (!channel.isPrivate() && (!PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel) || !PermissionStore.can(channel.isThread() ? PermissionsBits.SEND_MESSAGES_IN_THREADS : PermissionsBits.SEND_MESSAGES, channel))) throw new Error("You cannot send messages in that channel.");
}

async function sendEntry(id: string, manual: boolean, epoch: number) {
    const entry = find(id);
    if (!entry || !running || session !== epoch || suspended.has(id) || entry.paused && !manual) return;
    assertOwner(entry);
    validate(entry);
    await cleanup(id);
    if (!running || session !== epoch || suspended.has(id)) return;
    const current = find(id);
    if (!current || current.paused && !manual) return;
    const state = stateFor(id);
    const nonce = current.pendingNonce ?? String((BigInt(Date.now()) << 22n) + BigInt(Math.floor(Math.random() * 4_194_304)));
    state.nonce = nonce;
    state.confirmedId = undefined;
    await patchEntry(id, { pendingNonce: nonce });
    if (!running || session !== epoch || suspended.has(id) || !owns(current)) return;
    let messageId: string | undefined;
    try {
        const response = await RestAPI.post({ url: Constants.Endpoints.MESSAGES(current.channelId), retries: 0, body: { content: current.message, nonce, enforce_nonce: true } });
        if (response?.ok === false) throw response;
        messageId = response?.body?.id ?? response?.id ?? state.confirmedId;
    } catch (error) {
        if (!state.confirmedId) throw error;
        messageId = state.confirmedId;
    }
    if (!messageId || !SNOWFLAKE.test(messageId)) throw new Error("Discord did not confirm the send. Check the channel before trying again.");
    const posted: TrackedMessage = { channelId: current.channelId, messageId, authorId: current.authorId ?? "" };
    await change(rows => ({
        next: rows.map(row => {
            if (row.id !== id) return row;
            const previous = row.messageId && row.messageId !== messageId ? { channelId: row.channelId, messageId: row.messageId, authorId: row.authorId ?? "" } : undefined;
            return { ...row, messageId, pendingNonce: undefined, lastError: undefined, previousMessages: [...row.previousMessages ?? [], ...previous ? [previous] : []] };
        }),
        result: undefined
    })).catch(async error => {
        errors.set(id, "Message sent, but its ID could not be saved. Check the channel before trying again.");
        if (userId() === posted.authorId) await removeMessage(posted).catch(() => undefined);
        throw error;
    });
    errors.delete(id);
    const channel = ChannelStore.getChannel(current.channelId);
    if (channel && !channel.isPrivate() && !PermissionStore.can(PermissionsBits.BYPASS_SLOWMODE, channel)) cooldowns.set(current.channelId, Date.now() + (channel.rateLimitPerUser ?? 0) * 1000);
    if (running && session === epoch && owns(current)) await cleanup(id);
}

async function post(id: string, manual = false): Promise<void> {
    const entry = find(id);
    if (!entry) throw new Error("Sticky message not found.");
    const state = stateFor(id);
    if (state.inFlight) return state.inFlight;
    cancel(id);
    const epoch = session;
    const previous = sendingChannels.get(entry.channelId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(() => sendEntry(id, manual, epoch)).catch(async error => {
        const message = errorText(error);
        errors.set(id, message);
        const body = errorBody(error);
        const status = errorStatus(error);
        const slowWait = slowmodeWaitSeconds(entry.channelId, body, message);
        if (slowWait !== undefined) {
            // Channel slowmode: wait out the window and resend. Transient notice only — never persisted as lastError, so it cannot latch.
            const notice = `Slowmode is active. Retrying in ${Math.ceil(slowWait)} seconds.`;
            const until = Date.now() + slowWait * 1000;
            cooldowns.set(entry.channelId, until);
            state.nextAt = until;
            errors.set(id, notice);
            notify();
            throw new Error(notice);
        }
        if (status === 429 && typeof body?.retry_after === "number" && Number.isFinite(body.retry_after) && body.retry_after > 0) {
            const until = Date.now() + body.retry_after * 1000;
            cooldowns.set(entry.channelId, until);
            state.nextAt = until;
        } else if (status === undefined || status === 429 || status >= 500) {
            // Network drop or server error: look at the clock again and retry; the persisted nonce keeps the send idempotent.
            state.nextAt = Date.now() + RETRY_DELAY_MS;
        }
        if (find(id)) await patchEntry(id, { lastError: message }).catch(() => undefined);
        notify();
        throw new Error(message);
    });
    state.inFlight = run;
    sendingChannels.set(entry.channelId, run);
    notify();
    try { await run; } finally {
        state.inFlight = undefined;
        if (sendingChannels.get(entry.channelId) === run) sendingChannels.delete(entry.channelId);
        if (state.nextAt !== undefined && running && session === epoch) arm(id);
        notify();
    }
}
function arm(id: string) {
    const state = stateFor(id);
    if (state.timer !== undefined) clearTimeout(state.timer);
    const entry = find(id);
    if (!entry || entry.paused || !running || suspended.has(id) || state.nextAt === undefined) return;
    const due = Math.max(state.nextAt, cooldowns.get(entry.channelId) ?? 0);
    state.timer = setTimeout(() => {
        state.timer = undefined;
        if (Date.now() < due) return arm(id);
        if (state.inFlight) return;
        state.nextAt = undefined;
        void post(id).catch(() => undefined);
    }, Math.min(2_147_483_647, Math.max(0, due - Date.now())));
}
function schedule(id: string, delay: number) {
    const state = stateFor(id);
    state.nextAt = Date.now() + delay;
    arm(id);
}

export function getEntries(): StickyEntry[] { return [...entries]; }
export function subscribeEntries(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function isReady() { return ready; }
export function getLoadError() { return loadError; }
export function getEntryError(id: string) { return errors.get(id) ?? find(id)?.lastError; }
export function isPosting(id: string) { return !!runtime.get(id)?.inFlight; }
export function isRunning() { return running; }

async function syncActiveEntries(epoch: number) {
    await loadEntries();
    if (!ready || !running || epoch !== session || !userId()) return;
    if (entries.some(entry => !entry.authorId)) await change(current => ({ next: current.map(entry => entry.authorId ? entry : { ...entry, authorId: userId() }), result: undefined }));
    if (!running || epoch !== session) return;
    for (const entry of entries) {
        const state = runtime.get(entry.id);
        if (!owns(entry) || entry.paused || state?.inFlight || state?.timer !== undefined) continue;
        // Reconnect: re-check the clock for pending retries instead of leaving them latched.
        if (state?.nextAt !== undefined) { arm(entry.id); continue; }
        if (!entry.messageId && !entry.pendingNonce && !getEntryError(entry.id)) schedule(entry.id, 0);
    }
}

export async function start(): Promise<void> {
    stop();
    running = true;
    await syncActiveEntries(session);
}
export async function onConnectionOpen(): Promise<void> {
    if (!running) return;
    await syncActiveEntries(session);
}
export function stop() {
    running = false;
    session++;
    deleteStrikes.clear();
    for (const id of runtime.keys()) cancel(id);
}

export async function saveEntry(draft: StickyDraft): Promise<StickyEntry> {
    await loadEntries();
    if (!ready) throw new Error(loadError ?? "Sticky messages are still loading.");
    const owner = userId();
    if (!owner) throw new Error("Sign in before saving a sticky message.");
    const normalized = { ...draft, channelId: draft.channelId.trim() };
    validate(normalized);
    if (draft.id && isPosting(draft.id)) throw new Error("This sticky is being posted. Try saving again when it finishes.");
    if (draft.id) { suspended.add(draft.id); cancel(draft.id); }
    let saved: StickyEntry;
    try {
        saved = await change(current => {
            const existing = draft.id ? current.find(entry => entry.id === draft.id) : undefined;
            if (draft.id && !existing) throw new Error("That sticky message was removed. Copy your draft before closing the editor.");
            if (existing) assertOwner(existing);
            if (current.some(entry => entry.channelId === normalized.channelId && entry.id !== draft.id)) throw new Error("That channel already has a sticky message. Edit it instead.");
            const moved = existing?.messageId && existing.channelId !== normalized.channelId ? { channelId: existing.channelId, messageId: existing.messageId, authorId: owner } : undefined;
            const entry: StickyEntry = { ...existing, ...normalized, id: existing?.id ?? crypto.randomUUID(), paused: existing?.paused ?? false, authorId: owner, messageId: moved ? undefined : existing?.messageId, pendingNonce: undefined, lastError: undefined, previousMessages: [...existing?.previousMessages ?? [], ...moved ? [moved] : []] };
            return { next: existing ? current.map(row => row.id === entry.id ? entry : row) : [...current, entry], result: entry };
        });
    } finally { if (draft.id) suspended.delete(draft.id); }
    errors.delete(saved.id);
    deleteStrikes.delete(saved.id);
    if (!saved.paused && running) schedule(saved.id, 0);
    return saved;
}
export async function setPaused(id: string, paused: boolean): Promise<void> {
    suspended.add(id);
    cancel(id);
    try {
        await change(current => {
            const entry = current.find(row => row.id === id);
            if (!entry) throw new Error("Sticky message not found.");
            assertOwner(entry);
            return { next: current.map(row => row.id === id ? { ...row, paused, lastError: undefined } : row), result: undefined };
        });
    } finally { suspended.delete(id); }
    errors.delete(id);
    deleteStrikes.delete(id);
    if (!paused && running) schedule(id, 0);
}
export async function removeEntry(id: string): Promise<void> {
    const entry = find(id);
    if (!entry) return;
    assertOwner(entry);
    suspended.add(id);
    cancel(id);
    try {
        await runtime.get(id)?.inFlight?.catch(() => undefined);
        const current = find(id);
        if (!current) return;
        for (const message of current.previousMessages ?? []) {
            await removeMessage(message);
            await change(rows => ({
                next: rows.map(row => row.id === id ? { ...row, previousMessages: row.previousMessages?.filter(item => item.messageId !== message.messageId) } : row),
                result: undefined
            }));
        }
        if (current.messageId) {
            await removeMessage({ channelId: current.channelId, messageId: current.messageId, authorId: current.authorId ?? "" });
        }
        await change(rows => ({ next: rows.filter(row => row.id !== id), result: undefined }));
        errors.delete(id);
        deleteStrikes.delete(id);
    } catch (error) { throw new Error(`Could not completely remove the sticky message. ${errorText(error)}`); }
    finally { suspended.delete(id); }
}
export async function postNow(id: string): Promise<void> {
    const entry = find(id);
    if (!entry) throw new Error("Sticky message not found.");
    assertOwner(entry);
    if (!running) throw new Error("Enable StickyMessages before posting.");
    const until = cooldowns.get(entry.channelId) ?? 0;
    if (until > Date.now()) throw new Error(`Discord requires waiting ${Math.ceil((until - Date.now()) / 1000)} seconds before posting again.`);
    deleteStrikes.delete(id);
    await post(id, true);
}
export function onMessageCreate(message: { id: string; channel_id: string; content?: string; author?: { id: string; }; nonce?: string | number; }, optimistic = false) {
    if (optimistic || !running || !message) return;
    const entry = entries.find(row => row.channelId === message.channel_id);
    if (!entry || !owns(entry)) return;
    const state = stateFor(entry.id);
    if (message.author?.id === entry.authorId && (String(message.nonce) === state.nonce || String(message.nonce) === entry.pendingNonce)) {
        state.confirmedId = message.id;
        return;
    }
    if (message.id === entry.messageId || entry.previousMessages?.some(previous => previous.messageId === message.id)) return;
    deleteStrikes.delete(entry.id);
    if (entry.paused || suspended.has(entry.id)) return;
    // A pending retry (nextAt set) must not latch: new traffic resets the delay. Permanent errors still wait for user action.
    if (getEntryError(entry.id) && state.nextAt === undefined) return;
    schedule(entry.id, entry.delaySeconds * 1000);
}
export function onMessageDelete(channelId: string, id: string) {
    const entry = entries.find(row => row.channelId === channelId && row.messageId === id);
    if (!entry || !running || !owns(entry)) return;
    const now = Date.now();
    const prior = deleteStrikes.get(entry.id);
    const strikes = prior && now - prior.since < 15_000 ? { count: prior.count + 1, since: prior.since } : { count: 1, since: now };
    deleteStrikes.set(entry.id, strikes);
    const loopError = strikes.count >= 3 ? "Sticky message was deleted repeatedly without channel activity. Resume or edit to post again." : undefined;
    void change(current => ({ next: current.map(row => row.id === entry.id && row.messageId === id ? { ...row, messageId: undefined, ...(loopError ? { lastError: loopError } : {}) } : row), result: undefined })).then(() => {
        if (loopError) {
            errors.set(entry.id, loopError);
            notify();
            return;
        }
        const latest = find(entry.id);
        if (latest && !latest.paused && !getEntryError(entry.id) && running) schedule(latest.id, latest.delaySeconds * 1000);
    }).catch(error => { errors.set(entry.id, errorText(error)); notify(); });
}
export function onMessageDeleteBulk(channelId: string, ids: string[]) { for (const id of ids) onMessageDelete(channelId, id); }

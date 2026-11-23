/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { ChannelStore, CloudUploader, Constants, FluxDispatcher, GuildStore, IconUtils, MessageStore, PermissionsBits, PermissionStore, RestAPI, showToast, SnowflakeUtils, UserStore } from "@webpack/common";

import { settings } from "./settings";
import { nextRepeatTime, parseDuration, remainingSendsAfterSuccess } from "./time";
import type { PhantomMessageData, ScheduledAttachment, ScheduledMessage, ScheduledReaction } from "./types";

export { parseDuration } from "./time";
export const MAX_ATTACHMENT_BYTES = 24 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

const logger = new Logger("MessageScheduler");
const STORAGE_KEY = "MessageScheduler_queue_v2";
const LEGACY_KEY = "ScheduledMessages_queue";
const RETRY_DELAY_MS = 30_000;
let entries: ScheduledMessage[] = [];
let loaded: Promise<void> | undefined;
let mutation: Promise<unknown> = Promise.resolve();
let running = false;
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
const inFlight = new Set<string>();
const sendingChannels = new Set<string>();
const channelCooldowns = new Map<string, number>();
const listeners = new Set<() => void>();
const previewIds = new Map<string, string>();
const previewTimers = new Map<string, ReturnType<typeof setTimeout>>();
const uploads = new Set<InstanceType<typeof CloudUploader>>();
export const phantomMessageMap = new Map<string, PhantomMessageData>();

function emit(): void {
    for (const listener of listeners) {
        try { listener(); } catch (error) { logger.error("Could not refresh schedules", error); }
    }
}

export function subscribeEntries(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function attachmentsError(attachments: unknown): string | undefined {
    if (attachments == null) return;
    if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) return "Choose up to 10 attachments.";
    let bytes = 0;
    for (const attachment of attachments) {
        if (!attachment || typeof attachment.filename !== "string" || !attachment.filename || typeof attachment.type !== "string"
            || typeof attachment.data !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(attachment.data)) return "An attachment is invalid.";
        bytes += attachment.data.length / 4 * 3 - (attachment.data.endsWith("==") ? 2 : attachment.data.endsWith("=") ? 1 : 0);
    }
    if (bytes > MAX_ATTACHMENT_BYTES) return "Combined attachments must be under 24 MB.";
}

function validEntry(value: unknown): value is ScheduledMessage {
    if (!value || typeof value !== "object") return false;
    const entry = value as ScheduledMessage;
    return typeof entry.id === "string" && !!entry.id && typeof entry.channelId === "string" && !!entry.channelId
        && typeof entry.content === "string" && entry.content.length <= 4000
        && Number.isSafeInteger(entry.scheduledTime) && entry.scheduledTime > 0 && Number.isFinite(entry.createdAt)
        && (entry.userId == null || typeof entry.userId === "string")
        && (entry.repeatInterval == null || Number.isSafeInteger(entry.repeatInterval) && entry.repeatInterval > 0)
        && (entry.repeatRemaining == null || Number.isSafeInteger(entry.repeatRemaining) && entry.repeatRemaining > 0)
        && !attachmentsError(entry.attachments)
        && (entry.reactions == null || Array.isArray(entry.reactions) && entry.reactions.length <= 20 && entry.reactions.every(reaction =>
            reaction && reaction.emoji && typeof reaction.emoji.name === "string"
            && (reaction.emoji.id === null || typeof reaction.emoji.id === "string") && Number.isSafeInteger(reaction.count) && reaction.count > 0))
        && (entry.nextAttemptAt == null || Number.isFinite(entry.nextAttemptAt))
        && (entry.nonce == null || typeof entry.nonce === "string")
        && (entry.deliveryPending == null || typeof entry.deliveryPending === "boolean");
}

export function loadEntries(): Promise<void> {
    return loaded ??= (async () => {
        const [current, legacy, recovery] = await Promise.all([
            DataStore.get<unknown>(STORAGE_KEY), DataStore.get<unknown>(LEGACY_KEY), DataStore.get<unknown[]>(`${STORAGE_KEY}_recovery`)
        ]);
        const queue = new Map<string, ScheduledMessage>();
        const broken: unknown[] = [];
        for (const source of [current, legacy]) {
            if (source !== undefined && !Array.isArray(source)) broken.push(source);
            for (const entry of Array.isArray(source) ? source : []) {
                if (!validEntry(entry)) { broken.push(entry); continue; }
                if (!queue.has(entry.id)) queue.set(entry.id, {
                    ...entry,
                    sending: false,
                    ...entry.deliveryPending ? { paused: true, deliveryPending: undefined, lastError: "A send was interrupted by a restart. Check the channel before resuming." } : {}
                });
            }
        }
        const next = [...queue.values()].sort((a, b) => a.scheduledTime - b.scheduledTime);
        const writes: [string, unknown][] = [[STORAGE_KEY, next], [LEGACY_KEY, []]];
        if (broken.length) writes.push([`${STORAGE_KEY}_recovery`, [...(Array.isArray(recovery) ? recovery : []), ...broken]]);
        await DataStore.setMany(writes);
        entries = next;
        emit();
    })().catch(error => { loaded = undefined; throw error; });
}

// Serialize queue writes; a failed write never overwrites a newer in-memory edit.
function changeQueue<T>(change: (current: ScheduledMessage[]) => { entries: ScheduledMessage[]; result: T; }): Promise<T> {
    const operation = mutation.then(async () => {
        await loadEntries();
        const next = change(entries);
        const sorted = next.entries.slice().sort((a, b) => a.scheduledTime - b.scheduledTime);
        await DataStore.set(STORAGE_KEY, sorted.map(entry => ({ ...entry, sending: false })));
        entries = sorted;
        emit();
        armTimer();
        return next.result;
    });
    mutation = operation.catch(() => undefined);
    return operation;
}

export function getEntries(): ScheduledMessage[] {
    return entries.map(entry => ({ ...entry, sending: inFlight.has(entry.id) }));
}

export function getEntriesForChannel(channelId: string): ScheduledMessage[] {
    return getEntries().filter(entry => entry.channelId === channelId);
}

export function getChannelDisplayInfo(channelId: string): { name: string; avatar: string; } {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return { name: `Unavailable channel (${channelId})`, avatar: "" };
    if (channel.isDM()) {
        const user = channel.recipients?.[0] ? UserStore.getUser(channel.recipients[0]) : undefined;
        return user ? { name: user.globalName ?? user.username, avatar: IconUtils.getUserAvatarURL(user, true, 64) } : { name: "Direct Message", avatar: "" };
    }
    if (channel.isGroupDM()) return { name: channel.name || "Group DM", avatar: IconUtils.getChannelIconURL(channel) ?? "" };
    const guild = GuildStore.getGuild(channel.guild_id);
    return { name: channel.name || "Channel", avatar: guild ? IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 64 }) ?? "" : "" };
}

export function getGuildDisplayInfo(channelId: string): { name: string; avatar: string; } {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return { name: "Unavailable server", avatar: "" };
    if (channel.isPrivate()) return { name: "Direct Messages", avatar: "" };
    const guild = GuildStore.getGuild(channel.guild_id);
    return { name: guild?.name ?? "Unavailable server", avatar: guild ? IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 64 }) ?? "" : "" };
}

export function isKnownChannel(channelId: string): boolean { return !!ChannelStore.getChannel(channelId); }
export function formatTarget(channelId: string): string { return getChannelDisplayInfo(channelId).name; }
export function formatDateTime(timestamp: number): string { return new Date(timestamp).toLocaleString(); }
export function formatDuration(ms: number): string {
    if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
    let seconds = Math.max(0, Math.round(ms / 1000));
    const parts: string[] = [];
    for (const [unit, size] of [["d", 86400], ["h", 3600], ["m", 60], ["s", 1]] as const) {
        const value = Math.floor(seconds / size);
        if (value) parts.push(`${value}${unit}`);
        seconds %= size;
    }
    return parts.slice(0, 2).join(" ") || "0s";
}
export function formatCountdown(target: number): string { return target <= Date.now() ? "due now" : `in ${formatDuration(target - Date.now())}`; }

export function parseClockTime(input: string): number | null {
    const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(input.trim());
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2] ?? 0);
    if (minute > 59 || (match[3] ? hour < 1 || hour > 12 : hour > 23)) return null;
    if (match[3]) hour = hour % 12 + (match[3].toLowerCase() === "pm" ? 12 : 0);
    const date = new Date();
    date.setHours(hour, minute, 0, 0);
    if (date.getTime() <= Date.now()) date.setDate(date.getDate() + 1);
    return date.getTime();
}
export function parseWhen(input: string): number | null {
    const delay = parseDuration(input);
    return delay === null ? parseClockTime(input) : Date.now() + delay;
}

export async function readAttachments(files: { file: File; filename: string; }[]): Promise<ScheduledAttachment[]> {
    if (files.length > MAX_ATTACHMENTS || files.reduce((sum, item) => sum + item.file.size, 0) > MAX_ATTACHMENT_BYTES) throw new Error("Choose up to 10 files, under 24 MB combined.");
    return Promise.all(files.map(({ file, filename }) => new Promise<ScheduledAttachment>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string"
            ? resolve({ filename, type: file.type || "application/octet-stream", data: reader.result.slice(reader.result.indexOf(",") + 1) })
            : reject(new Error("Could not read an attachment."));
        reader.onerror = () => reject(new Error("Could not read an attachment."));
        reader.readAsDataURL(file);
    })));
}

export interface EntryInput {
    channelId: string;
    content: string;
    scheduledTime: number;
    attachments?: ScheduledAttachment[];
    repeatInterval?: number;
    repeatRemaining?: number;
    paused?: boolean;
}
function validate(input: EntryInput): string | undefined {
    if (typeof input.channelId !== "string" || typeof input.content !== "string") return "Choose a channel and write a message.";
    const channel = ChannelStore.getChannel(input.channelId);
    if (!channel) return "Choose an available channel.";
    if (!channel.isPrivate() && !PermissionStore.can(channel.isThread() ? PermissionsBits.SEND_MESSAGES_IN_THREADS : PermissionsBits.SEND_MESSAGES, channel)) return "You cannot send messages in that channel.";
    if (!Number.isSafeInteger(input.scheduledTime) || input.scheduledTime <= Date.now()) return "Pick a time in the future.";
    const limit = UserStore.getCurrentUser()?.premiumType === 2 ? 4000 : 2000;
    if (input.content.length > limit) return `This account can send at most ${limit} characters.`;
    if (!input.content.trim() && !input.attachments?.length) return "Write a message or attach a file.";
    const error = attachmentsError(input.attachments);
    if (error) return error;
    if (!channel.isPrivate() && input.attachments?.length && !PermissionStore.can(PermissionsBits.ATTACH_FILES, channel)) return "You cannot attach files in that channel.";
    if (input.repeatInterval != null && (!Number.isSafeInteger(input.repeatInterval) || input.repeatInterval < 1)) return "Choose a positive repeat delay.";
    if (input.repeatRemaining != null && (!Number.isSafeInteger(input.repeatRemaining) || input.repeatRemaining < 1)) return "Send count must be a positive whole number.";
}

export async function addEntry(input: EntryInput): Promise<{ ok: boolean; error?: string; entry?: ScheduledMessage; }> {
    try {
        await loadEntries();
        const error = validate(input);
        if (error) return { ok: false, error };
        const userId = UserStore.getCurrentUser()?.id;
        if (!userId) return { ok: false, error: "Log in before scheduling a message." };
        const entry: ScheduledMessage = { ...input, id: `${Date.now().toString(36)}-${(++sequence).toString(36)}-${Math.random().toString(36).slice(2, 8)}`, createdAt: Date.now(), userId };
        await changeQueue(current => ({ entries: [...current, entry], result: undefined }));
        void createPhantomMessage(entry);
        return { ok: true, entry };
    } catch (error) { logger.error("Could not save schedule", error); return { ok: false, error: "Could not save the schedule. Your draft is unchanged." }; }
}

export async function updateEntry(id: string, patch: Partial<EntryInput>): Promise<{ ok: boolean; error?: string; }> {
    try {
        await loadEntries();
        const entry = entries.find(item => item.id === id);
        if (!entry) return { ok: false, error: "Schedule no longer exists." };
        if (inFlight.has(id)) return { ok: false, error: "This message is being sent. Wait before editing it." };
        const next = { ...entry, ...patch, nonce: undefined, deliveryPending: undefined, nextAttemptAt: undefined, lastError: undefined };
        const error = validate(next);
        if (error) return { ok: false, error };
        await changeQueue(current => ({ entries: current.map(item => item.id === id ? next : item), result: undefined }));
        deletePhantomMessage(id);
        void createPhantomMessage(next);
        return { ok: true };
    } catch (error) { logger.error("Could not update schedule", error); return { ok: false, error: "Could not save changes." }; }
}
export async function removeEntry(id: string): Promise<boolean> {
    try {
        await changeQueue(current => ({ entries: current.filter(entry => entry.id !== id), result: undefined }));
        deletePhantomMessage(id);
        return true;
    } catch (error) { logger.error("Could not remove schedule", error); return false; }
}
export async function clearEntries(): Promise<boolean> {
    try {
        await changeQueue(() => ({ entries: [], result: undefined }));
        cleanupPhantoms();
        return true;
    } catch (error) { logger.error("Could not clear schedules", error); return false; }
}
export async function setPaused(id: string, paused: boolean): Promise<boolean> {
    try {
        await changeQueue(current => ({ entries: current.map(entry => entry.id === id ? { ...entry, paused, scheduledTime: paused ? entry.scheduledTime : Math.max(entry.scheduledTime, Date.now() + 1000) } : entry), result: undefined }));
        const entry = entries.find(item => item.id === id);
        deletePhantomMessage(id);
        if (entry) void createPhantomMessage(entry);
        return !!entry;
    } catch (error) { logger.error("Could not pause schedule", error); return false; }
}

function snowflake(): string { return String(BigInt(SnowflakeUtils.fromTimestamp(Date.now())) + BigInt(++sequence % 4194304)); }
function previewId(entry: ScheduledMessage): string {
    let id = previewIds.get(entry.id);
    if (!id) { id = snowflake(); previewIds.set(entry.id, id); }
    return id;
}
export function isPhantomMessage(messageId: string): boolean { return phantomMessageMap.has(messageId); }

function videoPreview(dataUrl: string): Promise<{ width: number; height: number; previewUrl: string; } | null> {
    return new Promise(resolve => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.muted = true;
        video.playsInline = true;
        const timeout = setTimeout(() => { video.src = ""; resolve(null); }, 5000);
        video.onerror = () => { clearTimeout(timeout); resolve(null); };
        video.onseeked = () => {
            clearTimeout(timeout);
            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const context = canvas.getContext("2d");
            if (!context) { video.src = ""; resolve(null); return; }
            context.drawImage(video, 0, 0);
            const size = Math.min(canvas.width, canvas.height) * 0.2;
            context.fillStyle = "rgba(0, 0, 0, 0.6)";
            context.beginPath();
            context.arc(canvas.width / 2, canvas.height / 2, size, 0, Math.PI * 2);
            context.fill();
            context.fillStyle = "white";
            context.beginPath();
            context.moveTo(canvas.width / 2 - size * 0.3, canvas.height / 2 - size * 0.4);
            context.lineTo(canvas.width / 2 - size * 0.3, canvas.height / 2 + size * 0.4);
            context.lineTo(canvas.width / 2 + size * 0.5, canvas.height / 2);
            context.closePath();
            context.fill();
            resolve({ width: video.videoWidth, height: video.videoHeight, previewUrl: canvas.toDataURL("image/png") });
            video.src = "";
        };
        video.onloadeddata = () => { video.currentTime = 0; };
        video.src = dataUrl;
    });
}

async function phantomAttachments(attachments: ScheduledAttachment[]) {
    return Promise.all(attachments.map(async (attachment, index) => {
        const url = `data:${attachment.type};base64,${attachment.data}`;
        const result = { id: String(index), filename: attachment.filename, size: Math.ceil(attachment.data.length * 0.75), content_type: attachment.type, url, proxy_url: url, width: undefined as number | undefined, height: undefined as number | undefined };
        if (attachment.type.startsWith("image/")) {
            const size = await new Promise<{ width: number; height: number; }>(resolve => {
                const image = new Image();
                const timeout = setTimeout(() => resolve({ width: 400, height: 300 }), 5000);
                image.onload = () => { clearTimeout(timeout); resolve({ width: image.naturalWidth, height: image.naturalHeight }); };
                image.onerror = () => { clearTimeout(timeout); resolve({ width: 400, height: 300 }); };
                image.src = url;
            });
            Object.assign(result, size);
        } else if (attachment.type.startsWith("video/")) {
            const preview = await videoPreview(url);
            if (preview) Object.assign(result, { content_type: "image/png", url: preview.previewUrl, proxy_url: preview.previewUrl, width: preview.width, height: preview.height, filename: attachment.filename.replace(/\.[^.]+$/, "_preview.png") });
        }
        return result;
    }));
}
export async function createPhantomMessage(entry: ScheduledMessage): Promise<void> {
    if (!settings.store.showPhantomMessages || !MessageStore.hasPresent(entry.channelId)) return;
    const user = UserStore.getCurrentUser();
    if (!user || entry.userId && entry.userId !== user.id) return;
    const myGeneration = generation;
    const messageId = previewId(entry);
    const data = { scheduledTime: entry.scheduledTime, messageId: entry.id, channelId: entry.channelId };
    phantomMessageMap.set(messageId, data);
    try {
        const attachments = await phantomAttachments(entry.attachments ?? []);
        if (generation !== myGeneration || phantomMessageMap.get(messageId) !== data || !entries.some(item => item.id === entry.id)) return;
        FluxDispatcher.dispatch({
            type: "MESSAGE_CREATE", channelId: entry.channelId,
            message: {
                id: messageId, channel_id: entry.channelId,
                author: { id: user.id, username: user.username, discriminator: user.discriminator ?? "0", avatar: user.avatar, global_name: user.globalName ?? null, bot: false },
                content: entry.content, timestamp: new Date().toISOString(), edited_timestamp: null, tts: false,
                mention_everyone: false, mentions: [], mention_roles: [], attachments, embeds: [], pinned: false, type: 0, flags: 0, components: [],
                reactions: (entry.reactions ?? []).map(reaction => ({ emoji: reaction.emoji, count: reaction.count, count_details: { burst: 0, normal: reaction.count }, me: true, me_burst: false, burst_count: 0, burst_colors: [] })),
                scheduledMessageData: data
            }, optimistic: true, isPushNotification: false, sendMessageOptions: {}
        });
    } catch (error) { logger.warn("Could not create scheduled preview", error); }
}
function deletePhantomMessage(entryId: string): void {
    const messageId = previewIds.get(entryId);
    if (!messageId) return;
    const preview = phantomMessageMap.get(messageId);
    phantomMessageMap.delete(messageId);
    previewIds.delete(entryId);
    const timeout = previewTimers.get(messageId);
    if (timeout) clearTimeout(timeout);
    previewTimers.delete(messageId);
    if (preview) FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId: preview.channelId, id: messageId, mlDeleted: true });
}
export function recreatePhantoms(channelId?: string): void {
    for (const entry of entries) if (!channelId || entry.channelId === channelId) void createPhantomMessage(entry);
}
export function cleanupPhantoms(): void {
    for (const entryId of [...previewIds.keys()]) deletePhantomMessage(entryId);
    for (const timeout of previewTimers.values()) clearTimeout(timeout);
    previewTimers.clear();
}

export function resyncPhantomReactions(messageId: string, channelId: string): void {
    const data = phantomMessageMap.get(messageId);
    if (!data || data.channelId !== channelId) return;
    const previous = previewTimers.get(messageId);
    if (previous) clearTimeout(previous);
    previewTimers.set(messageId, setTimeout(() => {
        previewTimers.delete(messageId);
        const entry = entries.find(item => item.id === data.messageId);
        if (entry && phantomMessageMap.has(messageId)) { deletePhantomMessage(entry.id); void createPhantomMessage(entry); }
    }, 300));
}
function modifyReaction(messageId: string, channelId: string, emoji: ScheduledReaction["emoji"], add: boolean): void {
    const data = phantomMessageMap.get(messageId);
    if (!data || data.channelId !== channelId || !emoji.name) return;
    void changeQueue(current => ({ entries: current.map(entry => {
        if (entry.id !== data.messageId) return entry;
        const reactions = (entry.reactions ?? []).filter(reaction => reaction.emoji.id !== emoji.id || reaction.emoji.name !== emoji.name);
        if (add && reactions.length < 20) reactions.push({ emoji: { ...emoji }, count: 1 });
        return { ...entry, reactions };
    }), result: undefined })).then(() => resyncPhantomReactions(messageId, channelId)).catch(error => logger.error("Could not save scheduled reaction", error));
}
export function handleReactionAdd(messageId: string, channelId: string, emoji: ScheduledReaction["emoji"]): void { modifyReaction(messageId, channelId, emoji, true); }
export function handleReactionRemove(messageId: string, channelId: string, emoji: ScheduledReaction["emoji"]): void { modifyReaction(messageId, channelId, emoji, false); }

let originalPut: typeof RestAPI.put | undefined;
let originalDel: typeof RestAPI.del | undefined;
let wrappedPut: typeof RestAPI.put | undefined;
let wrappedDel: typeof RestAPI.del | undefined;
let intercepting = false;
export function startReactionInterception(): void {
    if (intercepting) return;
    intercepting = true;
    const local = (request: Parameters<typeof RestAPI.put>[0]) => {
        const url = typeof request === "string" ? request : request.url;
        const match = /\/channels\/\d+\/messages\/(\d+)\/reactions\//.exec(url);
        return intercepting && !!match && isPhantomMessage(match[1]);
    };
    originalPut = RestAPI.put;
    originalDel = RestAPI.del;
    const put = originalPut;
    const del = originalDel;
    const localResponse = { ok: true, status: 204, body: null, headers: {}, text: "" };
    wrappedPut = request => local(request) ? Promise.resolve(localResponse) : put.call(RestAPI, request);
    wrappedDel = request => local(request) ? Promise.resolve(localResponse) : del.call(RestAPI, request);
    RestAPI.put = wrappedPut;
    RestAPI.del = wrappedDel;
}
export function stopReactionInterception(): void {
    intercepting = false;
    if (RestAPI.put === wrappedPut && originalPut) RestAPI.put = originalPut;
    if (RestAPI.del === wrappedDel && originalDel) RestAPI.del = originalDel;
}

async function applyReactions(channelId: string, messageId: string, reactions: ScheduledReaction[]): Promise<void> {
    for (const reaction of reactions) {
        const emoji = reaction.emoji.id ? `${reaction.emoji.name}:${reaction.emoji.id}` : encodeURIComponent(reaction.emoji.name);
        // ponytail: short bounded retry; a reaction is cosmetic and must never delay the next scheduled send.
        for (let attempt = 0; attempt < 4; attempt++) {
            try {
                await RestAPI.put({ url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji}/@me` });
                break;
            } catch (error) {
                const { status, retryAfter } = errorInfo(error);
                if (status === 429 || status === 404 || status === undefined) {
                    if (attempt === 3) { logger.warn("Could not apply scheduled reaction", error); break; }
                    await new Promise(resolve => setTimeout(resolve, (retryAfter ? retryAfter * 1000 : 1000 * (attempt + 1)) + (status === 404 ? 1000 : 250)));
                    continue;
                }
                logger.warn("Could not apply scheduled reaction", error);
                break;
            }
        }
    }
}

function uploadAttachment(channelId: string, attachment: ScheduledAttachment): Promise<{ id: string; filename: string; uploaded_filename: string; }> {
    return new Promise((resolve, reject) => {
        const bytes = Uint8Array.from(atob(attachment.data), char => char.charCodeAt(0));
        const upload = new CloudUploader({ file: new File([bytes], attachment.filename, { type: attachment.type }), platform: CloudUploadPlatform.WEB }, channelId);
        uploads.add(upload);
        const timeout = setTimeout(() => { upload.cancel(); finish(new Error("Attachment upload timed out.")); }, 60_000);
        let settled = false;
        function finish(error?: Error) {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            uploads.delete(upload);
            if (error) reject(error);
            else resolve({ id: "0", filename: upload.filename, uploaded_filename: upload.uploadedFilename });
        }
        upload.on("complete", () => finish());
        upload.on("error", () => finish(new Error("Could not upload an attachment.")));
        upload.on("cancelled", () => finish(new Error("Attachment upload was cancelled.")));
        void upload.upload().catch(() => finish(new Error("Could not upload an attachment.")));
    });
}
function errorInfo(error: unknown): { status?: number; retryAfter?: number; message: string; } {
    const value = error as { status?: number; body?: { retry_after?: number; message?: string; }; response?: { status?: number; body?: { retry_after?: number; message?: string; }; }; message?: string; } | undefined;
    const body = value?.body ?? value?.response?.body;
    return { status: value?.status ?? value?.response?.status, retryAfter: body?.retry_after, message: body?.message ?? value?.message ?? "Could not send. Will retry." };
}
function sendAfter(entry: ScheduledMessage): number {
    return Math.max(entry.scheduledTime, entry.nextAttemptAt ?? 0, channelCooldowns.get(entry.channelId) ?? 0);
}
export function noteSentMessage(channelId: string): void {
    const channel = ChannelStore.getChannel(channelId);
    if (channel && !channel.isPrivate() && !PermissionStore.can(PermissionsBits.BYPASS_SLOWMODE, channel)) channelCooldowns.set(channelId, Date.now() + (channel.rateLimitPerUser ?? 0) * 1000);
}

export async function sendNow(id: string): Promise<boolean> { return runEntry(id, true); }
async function runEntry(id: string, manual: boolean): Promise<boolean> {
    await loadEntries();
    let entry = entries.find(item => item.id === id);
    const userId = UserStore.getCurrentUser()?.id;
    if (!entry || !userId || entry.deliveryPending || inFlight.has(id) || sendingChannels.has(entry.channelId) || entry.userId && entry.userId !== userId) return false;
    if (!manual && entry.paused || (entry.nextAttemptAt ?? 0) > Date.now() || (channelCooldowns.get(entry.channelId) ?? 0) > Date.now()) return false;
    inFlight.add(id);
    sendingChannels.add(entry.channelId);
    emit();
    const myGeneration = generation;
    try {
        if (!entry.userId) {
            await changeQueue(current => ({ entries: current.map(item => item.id === id ? { ...item, userId } : item), result: undefined }));
            const bound = entries.find(item => item.id === id);
            if (!bound || bound.userId !== UserStore.getCurrentUser()?.id || generation !== myGeneration) return false;
            entry = bound;
        }
        const channel = ChannelStore.getChannel(entry.channelId);
        if (!channel || !channel.isPrivate() && !PermissionStore.can(channel.isThread() ? PermissionsBits.SEND_MESSAGES_IN_THREADS : PermissionsBits.SEND_MESSAGES, channel)) throw { status: 403, message: "Channel unavailable or missing send permission." };
        const { channelId } = entry;
        const attachments = await Promise.all((entry.attachments ?? []).map((attachment, index) => uploadAttachment(channelId, attachment).then(result => ({ ...result, id: String(index) }))));
        const live = entries.find(item => item.id === id);
        if (generation !== myGeneration || !live || !manual && live.paused || live.userId !== UserStore.getCurrentUser()?.id) return false;
        const nonce = live.nonce ?? snowflake();
        await changeQueue(current => ({ entries: current.map(item => item.id === id ? { ...item, nonce, deliveryPending: true } : item), result: undefined }));
        if (generation !== myGeneration || !entries.some(item => item.id === id)) return false;
        deletePhantomMessage(id);
        const response = await RestAPI.post({ url: Constants.Endpoints.MESSAGES(entry.channelId), retries: 0, body: { content: entry.content, nonce, enforce_nonce: true, ...(attachments.length ? { attachments } : {}) } });
        if (response?.ok === false) throw response;
        const messageId: string | undefined = response?.body?.id ?? response?.id;
        if (!messageId) throw { status: 400, message: "Discord did not confirm the send. Check the channel before retrying." };
        noteSentMessage(entry.channelId);
        const slowmode = channel.isPrivate() || PermissionStore.can(PermissionsBits.BYPASS_SLOWMODE, channel) ? 0 : channel.rateLimitPerUser ?? 0;
        try {
            await changeQueue(current => ({ entries: current.flatMap(item => {
                if (item.id !== id) return [item];
                const remaining = remainingSendsAfterSuccess(item.repeatRemaining);
                if (!item.repeatInterval || remaining === 0) return [];
                return [{ ...item, deliveryPending: undefined, repeatRemaining: remaining, sentCount: (item.sentCount ?? 0) + 1, lastSentAt: Date.now(), nonce: undefined, nextAttemptAt: undefined, lastError: undefined, scheduledTime: nextRepeatTime(item.scheduledTime, Date.now(), item.repeatInterval, Date.now(), slowmode) }];
            }), result: undefined }));
        } catch (error) {
            // ponytail: pause on a post-send disk failure; never auto-replay an uncertain delivery.
            entries = entries.map(item => item.id === id ? { ...item, paused: true, deliveryPending: undefined, lastError: "Message sent, but queue could not be saved. Check the channel before resuming." } : item);
            emit();
            logger.error("Could not persist confirmed send", error);
        }
        const next = entries.find(item => item.id === id);
        if (next && myGeneration === generation) void createPhantomMessage(next);
        // Reaction errors are separate from delivery; they cannot replay confirmed content.
        if (myGeneration === generation && entry.userId === UserStore.getCurrentUser()?.id) await applyReactions(entry.channelId, messageId, entry.reactions ?? []);
        if (settings.store.showNotifications) showToast({ text: `Sent scheduled message to ${formatTarget(entry.channelId)}`, variant: "success" });
        return true;
    } catch (error) {
        const info = errorInfo(error);
        const retry = Date.now() + (Number.isFinite(info.retryAfter) && (info.retryAfter ?? 0) > 0 ? (info.retryAfter ?? 0) * 1000 + 250 : RETRY_DELAY_MS);
        if (info.status === 429) channelCooldowns.set(entry.channelId, retry);
        try {
            // Uncertain delivery (network drop / 5xx after the POST started) is retried, not paused:
            // the persisted nonce + enforce_nonce makes Discord dedupe, so a lost response cannot double-send.
            const permanent = [400, 401, 403, 404].includes(info.status ?? 0);
            await changeQueue(current => ({ entries: current.map(item => item.id === id ? { ...item, deliveryPending: undefined, lastError: info.message, nextAttemptAt: retry, paused: item.paused || permanent } : item), result: undefined }));
        } catch (saveError) {
            entries = entries.map(item => item.id === id ? { ...item, deliveryPending: undefined, lastError: info.message, nextAttemptAt: Math.max(item.nextAttemptAt ?? 0, retry), paused: item.paused || [400, 401, 403, 404].includes(info.status ?? 0) } : item);
            emit();
            logger.error("Could not save delivery failure", saveError);
        }
        if (settings.store.showNotifications) showToast({ text: `Scheduled message not sent: ${info.message}`, variant: "critical" });
        return false;
    } finally {
        inFlight.delete(id);
        sendingChannels.delete(entry.channelId);
        emit();
        armTimer();
    }
}

function armTimer(): void {
    if (!running) return;
    if (timer !== undefined) clearTimeout(timer);
    const userId = UserStore.getCurrentUser()?.id;
    const next = entries.filter(entry => !entry.paused && !entry.deliveryPending && !inFlight.has(entry.id) && !sendingChannels.has(entry.channelId) && userId && (!entry.userId || entry.userId === userId)).map(sendAfter);
    const cap = Math.max(100, settings.store.checkIntervalSeconds * 1000);
    const delay = next.length ? Math.max(100, Math.min(cap, Math.min(...next) - Date.now())) : cap;
    const myGeneration = generation;
    timer = setTimeout(() => {
        timer = undefined;
        if (myGeneration !== generation || !running) return;
        const liveUserId = UserStore.getCurrentUser()?.id;
        const due = entries.filter(entry => !entry.paused && !entry.deliveryPending && !sendingChannels.has(entry.channelId) && liveUserId && (!entry.userId || entry.userId === liveUserId) && sendAfter(entry) <= Date.now()).map(entry => entry.id);
        void (async () => {
            for (const id of due) {
                if (myGeneration !== generation || !running) break;
                const entry = entries.find(item => item.id === id);
                if (entry && sendAfter(entry) <= Date.now()) await runEntry(id, false);
            }
        })().catch(error => logger.error("Could not process scheduled messages", error)).finally(() => { if (myGeneration === generation) armTimer(); });
    }, delay);
}
export function startScheduler(): void {
    if (running) return;
    running = true;
    generation++;
    startReactionInterception();
    armTimer();
}
/** Reconnect: look at the clock again — due entries waiting on retry backoff resume immediately. */
export function onConnectionOpen(): void {
    if (!running) return;
    const now = Date.now();
    entries = entries.map(entry => !entry.paused && !entry.deliveryPending && entry.scheduledTime <= now && (entry.nextAttemptAt ?? 0) > now ? { ...entry, nextAttemptAt: undefined } : entry);
    armTimer();
}
export function stopScheduler(): void {
    running = false;
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    try {
        stopReactionInterception();
        try { cleanupPhantoms(); } catch (error) { logger.warn("Could not clean up scheduled previews", error); }
    } finally {
        for (const upload of uploads) {
            try { upload.cancel(); } catch (error) { logger.warn("Could not cancel an attachment upload", error); }
        }
        uploads.clear();
        channelCooldowns.clear();
        emit();
    }
}

/** Drops channel-scoped state and previews when the signed-in account changes. */
export function onAccountChange(): void {
    generation++;
    cleanupPhantoms();
    channelCooldowns.clear();
    for (const upload of uploads) {
        try { upload.cancel(); } catch (error) { logger.warn("Could not cancel an attachment upload after account change", error); }
    }
    uploads.clear();
    recreatePhantoms();
    armTimer();
}

/** A preview deleted by Discord itself must stop suppressing reactions for that id. */
export function forgetPhantom(messageId: string): void {
    const data = phantomMessageMap.get(messageId);
    if (!data) return;
    phantomMessageMap.delete(messageId);
    previewIds.delete(data.messageId);
    const timeout = previewTimers.get(messageId);
    if (timeout) clearTimeout(timeout);
    previewTimers.delete(messageId);
}

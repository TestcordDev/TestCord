/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Logger } from "@utils/Logger";

import type { IdentityHistoryEntry, SurveillanceEvent } from "./types";

export type ProfileSnapshot = Record<string, string | number | boolean | null>;
export const eventCategories = ["messages", "edits", "deletes", "typing", "reactions", "status", "activities", "profile", "voice", "members", "server"] as const;
export type EventCategory = typeof eventCategories[number];
export function eventCategory(type: SurveillanceEvent["type"]): EventCategory {
    if (type === "message") return "messages";
    if (type === "message_edit") return "edits";
    if (type === "message_delete") return "deletes";
    if (type === "typing" || type === "status") return type;
    if (type.startsWith("reaction_")) return "reactions";
    if (type.startsWith("activity_")) return "activities";
    if (type === "profile_update") return "profile";
    if (type.startsWith("voice_")) return "voice";
    if (type.startsWith("guild_member_")) return "members";
    return "server";
}
export interface UserPolicy {
    log?: boolean;
    notify?: boolean;
    categories?: Partial<Record<EventCategory, boolean>>;
    notifyCategories?: Partial<Record<EventCategory, boolean>>;
    maxEvents?: number;
    cleanupOnRemove?: boolean;
    pinned?: boolean;
    quiet?: { start: number; end: number; };
}
export interface UserHistory {
    profiles: Record<string, ProfileSnapshot>;
    identity: IdentityHistoryEntry[];
    durations: Record<string, number>;
}
interface AccountData {
    events: SurveillanceEvent[];
    targets: string[];
    serverTargets: string[];
    policies: Record<string, UserPolicy>;
    history: Record<string, UserHistory>;
}

const logger = new Logger("Surveillance");
const listeners = new Set<() => void>();
const freshData = (): AccountData => ({ events: [], targets: [], serverTargets: [], policies: {}, history: {} });
const presenceSessions = new Map<string, { status: string; startedAt: number; onlineSince?: number; keep: boolean; }>();
let data = freshData();
let accountId: string | undefined;
let generation = 0;
let loaded = false;
let loading: Promise<SurveillanceEvent[]> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let writes: Promise<void> = Promise.resolve();
let eventLimit = 1000;

const notify = () => listeners.forEach(listener => listener());
const limitValue = (limit: number) => Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1000;
export const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
export const getAccountId = () => accountId;
export const isReady = () => loaded && accountId != null;
export const getEvents = () => data.events;
export const getWatchTargets = () => data.targets;
export const getWatchServers = () => data.serverTargets;
export const getUserPolicy = (userId: string): UserPolicy => data.policies[userId] ?? {};
export const getUserHistory = (userId: string): UserHistory | undefined => data.history[userId];
const historyFor = (userId: string) => data.history[userId] ??= { profiles: {}, identity: [], durations: {} };

function persist() {
    if (!isReady()) return writes;
    const key = `Surveillance_account:${accountId}`;
    const snapshot = structuredClone(data);
    const write = writes.then(() => DataStore.set(key, snapshot));
    writes = write.catch(error => logger.error("Failed to save surveillance data:", error));
    return write;
}
function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = undefined;
        void persist().catch(() => undefined);
    }, 750);
}
export function flushEvents() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    return persist();
}

export async function bindAccount(nextAccount?: string, limit = 1000) {
    finishPresence();
    const previousWrite = flushEvents();
    const token = ++generation;
    accountId = nextAccount && /^\d+$/.test(nextAccount) ? nextAccount : undefined;
    data = freshData();
    loaded = false;
    loading = undefined;
    eventLimit = limitValue(limit);
    notify();
    await previousWrite.catch(() => undefined);
    if (token !== generation || !accountId) return [];
    return loadEvents(limit);
}

export async function loadEvents(limit = eventLimit): Promise<SurveillanceEvent[]> {
    eventLimit = limitValue(limit);
    if (!accountId) return [];
    if (loaded) return data.events;
    if (loading) return loading;
    const token = generation;
    const key = `Surveillance_account:${accountId}`;
    loading = writes.then(() => token === generation ? DataStore.get<AccountData>(key) : undefined).then(saved => {
        if (token !== generation) return [];
        if (saved && (!Array.isArray(saved.events) || !Array.isArray(saved.targets) || !Array.isArray(saved.serverTargets)
            || !saved.policies || !saved.history)) throw new Error("Invalid surveillance data. Stored data has not been overwritten.");
        data = saved ?? freshData();
        data.events = data.events.filter(event => Number.isFinite(event.timestamp) && typeof event.userId === "string").slice(0, eventLimit);
        trimToLimits();
        loaded = true;
        notify();
        return data.events;
    }).catch(error => {
        if (token === generation) loading = undefined;
        logger.error("Failed to load surveillance data:", error);
        throw error;
    });
    return loading;
}

export function saveWatchTargets(targets: string[], servers = data.serverTargets) {
    if (!isReady()) return;
    data.targets = [...new Set(targets.filter(id => /^\d+$/.test(id)))];
    data.serverTargets = [...new Set(servers.filter(id => /^\d+$/.test(id)))];
    scheduleSave();
    notify();
}
export function loggingEnabled(userId: string, type: SurveillanceEvent["type"], fallback = true) {
    const policy = getUserPolicy(userId);
    return policy.log !== false && (policy.categories?.[eventCategory(type)] ?? fallback);
}
export function inQuietHours(quiet: UserPolicy["quiet"], now = new Date()) {
    if (!quiet) return false;
    const minute = now.getHours() * 60 + now.getMinutes();
    return quiet.start > quiet.end ? minute >= quiet.start || minute < quiet.end : minute >= quiet.start && minute < quiet.end;
}
export function notificationEnabled(userId: string, type: SurveillanceEvent["type"], fallback: boolean, quiet?: UserPolicy["quiet"], now = new Date()) {
    const policy = getUserPolicy(userId);
    return (policy.notifyCategories?.[eventCategory(type)] ?? policy.notify ?? fallback) && !inQuietHours(policy.quiet ?? quiet, now);
}
export function parseQuietTime(value: string) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return undefined;
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
}
function trimToLimits() {
    const counts = new Map<string, number>();
    data.events = data.events.filter(event => {
        const count = (counts.get(event.userId) ?? 0) + 1;
        counts.set(event.userId, count);
        return count <= (getUserPolicy(event.userId).maxEvents ?? eventLimit);
    }).slice(0, eventLimit);
}

export async function setUserPolicy(userId: string, policy: UserPolicy) {
    if (!isReady() || !/^\d+$/.test(userId)) throw new Error("No active account.");
    for (const flag of [policy.log, policy.notify, policy.pinned, policy.cleanupOnRemove]) {
        if (flag !== undefined && typeof flag !== "boolean") throw new Error("Invalid policy flag.");
    }
    if (policy.maxEvents !== undefined && (!Number.isInteger(policy.maxEvents) || policy.maxEvents < 1 || policy.maxEvents > 50_000)) throw new Error("Choose a log cap from 1 to 50000.");
    if (policy.quiet && [policy.quiet.start, policy.quiet.end].some(value => !Number.isInteger(value) || value < 0 || value > 1439)) throw new Error("Choose valid quiet hours.");
    for (const overrides of [policy.categories, policy.notifyCategories]) {
        if (overrides && Object.entries(overrides).some(([category, value]) => !eventCategories.includes(category as EventCategory) || value !== undefined && typeof value !== "boolean")) throw new Error("Invalid category override.");
    }
    const previous = data.policies[userId];
    data.policies[userId] = policy;
    const session = presenceSessions.get(userId);
    if (session && (previous?.log !== policy.log || previous?.categories?.status !== policy.categories?.status)) {
        session.startedAt = Date.now();
        session.onlineSince = session.status === "offline" ? undefined : Date.now();
        session.keep = loggingEnabled(userId, "status");
    }
    trimToLimits();
    notify();
    await flushEvents();
}
export function getProfileBaseline(userId: string, kind: string) {
    return data.history[userId]?.profiles[kind];
}
export function saveProfileBaseline(userId: string, kind: string, snapshot: ProfileSnapshot, updates: IdentityHistoryEntry[]) {
    if (!isReady()) return;
    const history = historyFor(userId);
    history.profiles[kind] = snapshot;
    history.identity = [...history.identity, ...updates].slice(-24);
    scheduleSave();
}

export function observePresence(userId: string, status: string, now = Date.now(), keep = true) {
    const previous = presenceSessions.get(userId);
    const durationMs = previous ? Math.max(0, now - previous.startedAt) : undefined;
    if (previous && previous.status === status && previous.keep === keep) return {};
    if (keep && previous?.keep && isReady()) {
        const totals = historyFor(userId).durations;
        totals[previous.status] = (totals[previous.status] ?? 0) + (durationMs ?? 0);
        scheduleSave();
    }
    const onlineSince = status === "offline" ? undefined : previous?.status !== "offline" ? previous?.onlineSince ?? now : now;
    presenceSessions.set(userId, { status, startedAt: now, onlineSince, keep });
    return {
        durationMs,
        offlineDurationMs: previous?.status === "offline" ? durationMs : undefined,
        onlineDurationMs: status === "offline" && previous?.onlineSince != null ? Math.max(0, now - previous.onlineSince) : undefined
    };
}
export function finishPresence(now = Date.now()) {
    if (isReady()) {
        for (const [userId, session] of presenceSessions) {
            if (!session.keep || !loggingEnabled(userId, "status")) continue;
            const totals = historyFor(userId).durations;
            totals[session.status] = (totals[session.status] ?? 0) + Math.max(0, now - session.startedAt);
        }
    }
    presenceSessions.clear();
}
export function addVoiceDuration(userId: string, durationMs: number) {
    if (!isReady()) return;
    const totals = historyFor(userId).durations;
    totals.voice = (totals.voice ?? 0) + Math.max(0, durationMs);
    scheduleSave();
}
export function getObservedDurations(userId: string, now = Date.now()) {
    const totals = { ...data.history[userId]?.durations };
    const session = presenceSessions.get(userId);
    if (session?.keep && loggingEnabled(userId, "status")) totals[session.status] = (totals[session.status] ?? 0) + Math.max(0, now - session.startedAt);
    return totals;
}

export async function recordEvent(event: SurveillanceEvent, limit: number) {
    const token = generation;
    if (!loaded) await loadEvents(limit);
    else eventLimit = limitValue(limit);
    if (token !== generation || !isReady()) return;
    data.events.unshift(event);
    trimToLimits();
    notify();
    scheduleSave();
}
export function dropTargetSession(userId: string) {
    const session = presenceSessions.get(userId);
    if (session?.keep && isReady()) {
        const totals = historyFor(userId).durations;
        totals[session.status] = (totals[session.status] ?? 0) + Math.max(0, Date.now() - session.startedAt);
        scheduleSave();
    }
    presenceSessions.delete(userId);
}
export async function removeWatchTarget(userId: string) {
    dropTargetSession(userId);
    if (getUserPolicy(userId).cleanupOnRemove) {
        const token = generation;
        await clearEvents(userId);
        if (token !== generation) return;
        delete data.policies[userId];
        await flushEvents();
    }
    notify();
}

export async function clearEvents(userId?: string) {
    if (!isReady()) return;
    data.events = userId ? data.events.filter(event => event.userId !== userId) : [];
    if (userId) {
        delete data.history[userId];
        presenceSessions.delete(userId);
    } else {
        data.history = {};
        presenceSessions.clear();
    }
    await flushEvents();
    notify();
}
export async function importLegacyEvents() {
    const token = generation;
    if (!isReady()) throw new Error("No active account.");
    const saved = await DataStore.get<SurveillanceEvent[]>("Surveillance_events");
    if (token !== generation) return;
    if (!Array.isArray(saved)) return;
    const ids = new Set(data.events.map(event => event.id));
    data.events = [...data.events, ...saved.filter(event => !ids.has(event.id) && Number.isFinite(event.timestamp))]
        .sort((a, b) => b.timestamp - a.timestamp).slice(0, eventLimit);
    trimToLimits();
    await flushEvents();
    notify();
}

export async function trimEvents(limit: number) {
    const token = generation;
    await loadEvents(limit);
    if (token !== generation || !isReady()) return;
    trimToLimits();
    await flushEvents();
    notify();
}

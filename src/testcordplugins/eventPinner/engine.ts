/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { RestAPI, Toasts } from "@webpack/common";

import { getShiftMinutes, settings } from "./settings";
import { addLog, addPin, findPin, findPinByEventId, getState, removePin, updatePin } from "./store";
import { EntityType, EventSnapshot, EventStatus, PinnedEvent } from "./types";

const logger = new Logger("EventPinner");

const HOUR = 3_600_000;
/** Discord requires the start time to be in the future, so keep a buffer */
const MIN_LEAD_MS = 45_000;
/** Loop protection: at most LOOP_LIMIT automatic recreations per LOOP_WINDOW_MS */
const LOOP_WINDOW_MS = 60_000;
const LOOP_LIMIT = 4;

/** Edit protection: debounce to coalesce rapid edits into a single revert */
const REVERT_DEBOUNCE_MS = 600;
/** At most REVERT_LOOP_LIMIT reverts per LOOP_WINDOW_MS before protection turns off */
const REVERT_LOOP_LIMIT = 5;

const inflight = new Set<string>();
const recent = new Map<string, number[]>();

const latestEvent = new Map<string, any>();
const revertTimers = new Map<string, ReturnType<typeof setTimeout>>();
const reverting = new Set<string>();
const revertHits = new Map<string, number[]>();
const coverControllers = new Set<AbortController>();
let engineRunning = true;
let engineEpoch = 0;

async function readCappedBlob(res: Response, maxBytes: number, signal: AbortSignal): Promise<Blob | null> {
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            if (signal.aborted) return null;
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) return null;
            chunks.push(value);
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
        return new Blob([out], { type: res.headers.get("content-type") || "image/png" });
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

/* ───────────────────────── utilities ───────────────────────── */

const pick = (o: any, snake: string, camel: string) => o?.[snake] ?? o?.[camel];

export function toMs(v: unknown): number | null {
    if (v == null) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (v instanceof Date) return v.getTime();
    const t = Date.parse(String(v));
    return Number.isNaN(t) ? null : t;
}

const short = (s: string, n = 40) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const makeUid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const snowflakeTime = (id: string) => {
    try { return Number((BigInt(id) >> 22n) + 1420070400000n); } catch { return 0; }
};

type ToastKind = "success" | "failure" | "message";
function notify(message: string, kind: ToastKind = "message") {
    if (!settings.store.showToasts) return;
    Toasts.show({
        message,
        id: Toasts.genId(),
        type: kind === "success" ? Toasts.Type.SUCCESS : kind === "failure" ? Toasts.Type.FAILURE : Toasts.Type.MESSAGE,
        options: { position: Toasts.Position.BOTTOM },
    });
}

export function describeError(e: any): string {
    const status = e?.status;
    const code = e?.body?.code;
    if (status === 403 || code === 50013) return "Missing Manage Events permission";
    if (status === 429) return "Discord rate limit (429)";
    const msg = e?.body?.message ?? e?.message;
    let details = "";
    try { if (e?.body?.errors) details = JSON.stringify(e.body.errors).slice(0, 160); } catch { /* ignore */ }
    return [status ? `HTTP ${status}` : "", msg ?? "", details].filter(Boolean).join(" · ") || "Unknown error";
}

/* ───────────────────────── snapshots ───────────────────────── */

export function eventFromAction(action: any): any | null {
    return action?.guildScheduledEvent ?? action?.guild_scheduled_event ?? action?.event ?? null;
}

export function snapshotFromEvent(ev: any, prev: EventSnapshot | null = null): EventSnapshot {
    const image: string | null = ev?.image ?? null;
    const meta = pick(ev, "entity_metadata", "entityMetadata");
    return {
        name: String(ev?.name ?? prev?.name ?? "Untitled"),
        description: ev?.description ? String(ev.description) : null,
        start: toMs(pick(ev, "scheduled_start_time", "scheduledStartTime")),
        end: toMs(pick(ev, "scheduled_end_time", "scheduledEndTime")),
        privacyLevel: Number(pick(ev, "privacy_level", "privacyLevel") ?? 2),
        entityType: Number(pick(ev, "entity_type", "entityType") ?? prev?.entityType ?? EntityType.EXTERNAL),
        channelId: pick(ev, "channel_id", "channelId") ?? null,
        location: meta?.location ?? null,
        image,
        imageData: prev && prev.image === image ? prev.imageData : null,
        recurrenceRule: pick(ev, "recurrence_rule", "recurrenceRule") ?? null,
    };
}

function sameSnapshot(a: EventSnapshot, b: EventSnapshot) {
    const { imageData: _a, ...x } = a;
    const { imageData: _b, ...y } = b;
    return JSON.stringify(x) === JSON.stringify(y);
}

async function fetchCoverDataUri(eventId: string, hash: string): Promise<string | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    coverControllers.add(ctrl);
    try {
        const res = await fetch(`https://cdn.discordapp.com/guild-events/${eventId}/${hash}.png?size=1024`, { signal: ctrl.signal });
        if (!res.ok) return null;
        const blob = await readCappedBlob(res, 8 * 1024 * 1024, ctrl.signal);
        if (!blob || ctrl.signal.aborted) return null;
        return await new Promise<string | null>(resolve => {
            const r = new FileReader();
            r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
            r.onerror = () => resolve(null);
            r.readAsDataURL(blob);
        });
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
        coverControllers.delete(ctrl);
    }
}

async function refreshCover(uid: string, eventId: string, hash: string) {
    const epoch = engineEpoch;
    const data = await fetchCoverDataUri(eventId, hash);
    if (!data || !engineRunning || epoch !== engineEpoch) return;
    updatePin(uid, p => ({ snapshot: { ...p.snapshot, image: hash, imageData: data } }));
}

/* ───────────────────────── REST ───────────────────────── */

export async function fetchGuildEvents(guildId: string): Promise<any[]> {
    const res = await RestAPI.get({
        url: `/guilds/${guildId}/scheduled-events`,
        query: { with_user_count: true },
    });
    return Array.isArray(res.body) ? res.body : [];
}

type CheckResult = { state: "exists"; event: any } | { state: "gone" } | { state: "unknown" };

/** Exact check: 404 means the event is genuinely gone; anything else is unknown. */
async function fetchEvent(guildId: string, eventId: string): Promise<CheckResult> {
    try {
        const res = await RestAPI.get({ url: `/guilds/${guildId}/scheduled-events/${eventId}` });
        return { state: "exists", event: res.body };
    } catch (e: any) {
        if (e?.status === 404 || e?.body?.code === 10070) return { state: "gone" };
        logger.warn("Failed to check event", eventId, e);
        return { state: "unknown" };
    }
}

/* ───────────────────────── schedule and payload ───────────────────────── */

interface Schedule { start: number; end: number | null; shifted: boolean; }

export function computeSchedule(snap: EventSnapshot, now = Date.now()): Schedule {
    const shiftMs = getShiftMinutes() * 60_000;
    const duration = snap.start != null && snap.end != null && snap.end > snap.start ? snap.end - snap.start : null;

    let { start } = snap;
    let shifted = false;
    if (start == null || start < now + MIN_LEAD_MS) {
        start = now + Math.max(shiftMs, MIN_LEAD_MS);
        shifted = true;
    }

    let { end } = snap;
    if (shifted && snap.end != null) end = start + (duration ?? HOUR);
    if (end != null && end <= start) end = start + (duration ?? HOUR);
    // External events require an end time
    if (end == null && snap.entityType === EntityType.EXTERNAL) end = start + HOUR;

    return { start, end, shifted };
}

function buildBody(snap: EventSnapshot, sched: Schedule, full: boolean) {
    const body: Record<string, any> = {
        name: snap.name.slice(0, 100),
        privacy_level: snap.privacyLevel || 2,
        entity_type: snap.entityType,
        scheduled_start_time: new Date(sched.start).toISOString(),
    };
    if (snap.description) body.description = snap.description.slice(0, 1000);
    if (sched.end != null) body.scheduled_end_time = new Date(sched.end).toISOString();

    if (snap.entityType === EntityType.EXTERNAL) {
        body.channel_id = null;
        body.entity_metadata = { location: (snap.location || "TBA").slice(0, 100) };
    } else {
        body.channel_id = snap.channelId;
    }

    if (full) {
        if (snap.imageData) body.image = snap.imageData;
        if (snap.recurrenceRule) {
            body.recurrence_rule = { ...snap.recurrenceRule, start: new Date(sched.start).toISOString() };
        }
    }
    return body;
}

/** Try creating with all optional fields (cover, recurrence) first; on 400, retry without them. */
async function createEvent(guildId: string, snap: EventSnapshot, sched: Schedule) {
    const url = `/guilds/${guildId}/scheduled-events`;
    try {
        const res = await RestAPI.post({ url, body: buildBody(snap, sched, true) });
        return { event: res.body, dropped: [] as string[] };
    } catch (e: any) {
        if (e?.status !== 400 || !(snap.imageData || snap.recurrenceRule)) throw e;
        logger.warn("Creating event with cover or recurrence failed, retrying without optional fields", e);
        const res = await RestAPI.post({ url, body: buildBody(snap, sched, false) });
        const dropped = [snap.imageData ? "cover image" : "", snap.recurrenceRule ? "recurrence" : ""].filter(Boolean);
        return { event: res.body, dropped };
    }
}

/** Adopt a matching event if another client running the plugin already recreated it. */
async function findAdoptable(pin: PinnedEvent): Promise<any | null> {
    try {
        const list = await fetchGuildEvents(pin.guildId);
        const taken = new Set(getState().pins.map(p => p.eventId));
        const now = Date.now();
        return list.find(ev =>
            !taken.has(ev.id)
            && ev.name === pin.snapshot.name
            && Number(pick(ev, "entity_type", "entityType")) === pin.snapshot.entityType
            && now - snowflakeTime(ev.id) < 60_000
        ) ?? null;
    } catch {
        return null;
    }
}

/* ───────────────────────── recreation ───────────────────────── */

function recordFailure(pin: PinnedEvent, note: string, shifted = false, newStart: number | null = null) {
    updatePin(pin.uid, p => ({ failures: p.failures + 1 }));
    addLog({
        ts: Date.now(), guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
        oldId: pin.eventId, newId: null, ok: false, shifted, newStart, note,
    });
    notify(`Failed to recreate "${short(pin.snapshot.name)}": ${note}`, "failure");
}

/**
 * @returns true if the event was recreated (or an existing replacement was adopted).
 * manual = "Create now" was clicked, ignoring enabled state, pause, and ended status.
 */
export async function recreatePin(uid: string, opts: { manual?: boolean; } = {}): Promise<boolean> {
    if (!engineRunning) return false;
    const epoch = engineEpoch;
    const manual = !!opts.manual;
    const canContinue = () => {
        if (!engineRunning || epoch !== engineEpoch) return false;
        const cur = findPin(uid);
        if (!cur) return false;
        return manual || (!!settings.store.enabled && !cur.paused && !cur.ended);
    };
    const first = findPin(uid);
    if (!first || !canContinue()) return false;
    if (inflight.has(uid)) return false;
    inflight.add(uid);

    try {
        // Small jitter so multiple clients running the plugin do not fire at the exact same moment
        await sleep(120 + Math.random() * 600);
        const pin = findPin(uid);
        if (!pin || !canContinue()) return false;

        // 1. Verify the event was actually deleted rather than evicted from cache due to permissions or visibility
        const check = await fetchEvent(pin.guildId, pin.eventId);
        if (!canContinue()) return false;
        if (check.state === "exists") {
            const st = Number(check.event?.status);
            if (st === EventStatus.COMPLETED || st === EventStatus.CANCELED) updatePin(uid, { ended: true });
            if (manual) notify(`"${short(pin.snapshot.name)}" already exists, nothing to recreate.`);
            return false;
        }
        if (check.state === "unknown" && !manual) {
            recordFailure(pin, "Could not verify event deletion (missing access or network error)");
            return false;
        }

        // 2. Loop protection in case someone or a bot deletes the event immediately after creation
        if (!manual) {
            const now = Date.now();
            const hits = (recent.get(uid) ?? []).filter(t => now - t < LOOP_WINDOW_MS);
            if (hits.length >= LOOP_LIMIT) {
                updatePin(uid, { paused: true });
                addLog({
                    ts: now, guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
                    oldId: pin.eventId, newId: null, ok: false, shifted: false, newStart: null,
                    note: "Paused automatically: event is being deleted too frequently",
                });
                notify(`"${short(pin.snapshot.name)}" paused because it is being deleted too frequently.`, "failure");
                return false;
            }
            hits.push(now);
            recent.set(uid, hits);
        } else {
            recent.delete(uid);
            updatePin(uid, { paused: false, ended: false });
        }

        // 3. Create the event (or adopt one already created)
        let created: any = await findAdoptable(pin);
        if (!canContinue()) return false;
        const adopted = !!created;
        let sched: Schedule;
        let dropped: string[] = [];

        if (created) {
            sched = {
                start: toMs(pick(created, "scheduled_start_time", "scheduledStartTime")) ?? Date.now(),
                end: toMs(pick(created, "scheduled_end_time", "scheduledEndTime")),
                shifted: false,
            };
        } else {
            if (!canContinue()) return false;
            sched = computeSchedule(pin.snapshot, Date.now());
            try {
                const res = await createEvent(pin.guildId, pin.snapshot, sched);
                if (!engineRunning || epoch !== engineEpoch) return false;
                created = res.event;
                dropped = res.dropped;
            } catch (e) {
                if (!engineRunning || epoch !== engineEpoch) return false;
                logger.error("Failed to create event", e);
                recordFailure(pin, describeError(e), sched.shifted, sched.start);
                return false;
            }
        }

        if (!created?.id) {
            recordFailure(pin, "Discord returned an empty response", sched.shifted, sched.start);
            return false;
        }

        // 4. Record the result
        const now = Date.now();
        const newId = String(created.id);
        let count = 0;
        updatePin(uid, p => {
            count = p.recreations + 1;
            return {
                eventId: newId,
                recreations: count,
                lastRecreatedAt: now,
                paused: false,
                ended: false,
                snapshot: { ...p.snapshot, start: sched.start, end: sched.end, image: created.image ?? p.snapshot.image },
            };
        });

        const notes: string[] = [];
        if (adopted) notes.push("Adopted an already recreated event");
        if (sched.shifted) notes.push(`Start time passed, shifted forward (+${getShiftMinutes()} min)`);
        if (dropped.length) notes.push(`Created without ${dropped.join(" and ")}`);

        addLog({
            ts: now, guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
            oldId: pin.eventId, newId, ok: true, shifted: sched.shifted, newStart: sched.start,
            note: notes.length ? notes.join("; ") : null,
        });
        notify(`Event recreated: ${short(pin.snapshot.name)} (×${count})`, "success");
        return true;
    } finally {
        inflight.delete(uid);
    }
}

/* ───────────────────────── pinning ───────────────────────── */

export function pinEvent(ev: any) {
    const eventId = String(ev?.id ?? "");
    const guildId = String(pick(ev, "guild_id", "guildId") ?? "");
    if (!eventId || !guildId || findPinByEventId(eventId)) return;

    const status = Number(ev?.status);
    const snapshot = snapshotFromEvent(ev, null);
    const pin: PinnedEvent = {
        uid: makeUid(),
        eventId,
        guildId,
        snapshot,
        pinnedAt: Date.now(),
        recreations: 0,
        failures: 0,
        lastRecreatedAt: null,
        paused: false,
        ended: status === EventStatus.COMPLETED || status === EventStatus.CANCELED,
        protect: !!settings.store.protectByDefault,
        reverts: 0,
    };
    addPin(pin);
    if (snapshot.image) void refreshCover(pin.uid, eventId, snapshot.image);
}

export function unpinEvent(uid: string) {
    recent.delete(uid);
    cancelRevert(uid);
    revertHits.delete(uid);
    removePin(uid);
}

export function unpinGuild(guildId: string) {
    for (const pin of getState().pins.filter(p => p.guildId === guildId)) unpinEvent(pin.uid);
}

export function resumePin(uid: string) {
    recent.delete(uid);
    updatePin(uid, { paused: false });
}

/* ───────────────────────── edit protection ───────────────────────── */

const timeDiffers = (a: number | null, b: number | null) =>
    a == null || b == null ? a !== b : Math.abs(a - b) >= 1000; // Discord may round timestamps to whole seconds
const norm = (s: string | null | undefined) => (s ?? "").replace(/\r\n/g, "\n").trim();

interface RevertPlan { patch: Record<string, any>; fields: string[]; }

/** Compute fields needed to restore the event to its saved snapshot, or null if everything matches. */
function planRevert(ev: any, snap: EventSnapshot, now: number): RevertPlan | null {
    const cur = snapshotFromEvent(ev, snap);
    const scheduled = Number(ev?.status) === EventStatus.SCHEDULED;
    const patch: Record<string, any> = {};
    const fields: string[] = [];

    if (cur.name !== snap.name) {
        patch.name = snap.name.slice(0, 100);
        fields.push("name");
    }
    if (norm(cur.description) !== norm(snap.description)) {
        patch.description = snap.description;
        fields.push("description");
    }
    if (cur.image !== snap.image) {
        // If we could not cache the cover image data, we have nothing to restore, so leave it alone
        if (snap.imageData) { patch.image = snap.imageData; fields.push("cover"); }
        else if (snap.image == null) { patch.image = null; fields.push("cover"); }
    }

    // Discord only allows changing time and location for events that have not started yet
    if (scheduled) {
        const external = snap.entityType === EntityType.EXTERNAL;
        const startFuture = snap.start != null && snap.start >= now + MIN_LEAD_MS;
        const placeDiff = cur.entityType !== snap.entityType
            || (external ? norm(cur.location) !== norm(snap.location) : cur.channelId !== snap.channelId);
        const timeDiff = startFuture && (timeDiffers(cur.start, snap.start) || timeDiffers(cur.end, snap.end));
        const canRevertPlace = placeDiff && (!external || startFuture);

        if (canRevertPlace) {
            patch.entity_type = snap.entityType;
            patch.channel_id = external ? null : snap.channelId;
            patch.entity_metadata = external ? { location: (snap.location || "TBA").slice(0, 100) } : null;
            fields.push(cur.entityType !== snap.entityType ? "type" : external ? "location" : "channel");
        }
        if (timeDiff || (canRevertPlace && external)) {
            patch.scheduled_start_time = new Date(snap.start!).toISOString();
            patch.scheduled_end_time = snap.end != null ? new Date(snap.end).toISOString() : null;
            if (timeDiff) fields.push("time");
        }
    }

    return fields.length ? { patch, fields } : null;
}

function cancelRevert(uid: string) {
    const t = revertTimers.get(uid);
    if (t) clearTimeout(t);
    revertTimers.delete(uid);
    latestEvent.delete(uid);
}

function scheduleRevert(uid: string, ev: any, delay = REVERT_DEBOUNCE_MS + Math.random() * 400) {
    latestEvent.set(uid, ev);
    const t = revertTimers.get(uid);
    if (t) clearTimeout(t);
    revertTimers.set(uid, setTimeout(() => {
        revertTimers.delete(uid);
        void runRevert(uid).catch(e => logger.error("runRevert failed", e));
    }, delay));
}

async function runRevert(uid: string) {
    if (!engineRunning) return;
    const epoch = engineEpoch;
    const ev = latestEvent.get(uid);
    latestEvent.delete(uid);
    const pin = findPin(uid);
    if (!ev || !pin || !pin.protect || pin.ended || !settings.store.enabled) return;
    if (String(ev.id) !== pin.eventId) return; // Event was already recreated

    // Previous revert is still in flight; wait and recheck against fresh data
    if (reverting.has(uid)) {
        scheduleRevert(uid, ev, 800);
        return;
    }

    const plan = planRevert(ev, pin.snapshot, Date.now());
    if (!plan) return;

    // Edit war protection in case someone or a bot keeps reapplying changes
    const now = Date.now();
    const hits = (revertHits.get(uid) ?? []).filter(t => now - t < LOOP_WINDOW_MS);
    if (hits.length >= REVERT_LOOP_LIMIT) {
        updatePin(uid, { protect: false });
        addLog({
            ts: now, guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
            oldId: pin.eventId, newId: null, ok: false, shifted: false, newStart: null,
            note: "Protection disabled: edits are being reverted too frequently", kind: "revert",
        });
        notify(`Protection disabled for "${short(pin.snapshot.name)}" because edits are being reverted too frequently.`, "failure");
        return;
    }
    hits.push(now);
    revertHits.set(uid, hits);

    if (!engineRunning || epoch !== engineEpoch || !settings.store.enabled) return;
    reverting.add(uid);
    try {
        const res = await RestAPI.patch({
            url: `/guilds/${pin.guildId}/scheduled-events/${pin.eventId}`,
            body: plan.patch,
        });
        if (!engineRunning || epoch !== engineEpoch) return;
        const body = res?.body;
        updatePin(uid, p => ({
            reverts: (p.reverts ?? 0) + 1,
            // Re-uploading a cover produces a new hash; store it so we do not treat it as an external edit
            snapshot: { ...p.snapshot, image: body && "image" in body ? body.image : p.snapshot.image },
        }));
        addLog({
            ts: Date.now(), guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
            oldId: pin.eventId, newId: pin.eventId, ok: true, shifted: false, newStart: null,
            note: `Reverted: ${plan.fields.join(", ")}`, kind: "revert",
        });
        notify(`Reverted edit on "${short(pin.snapshot.name)}" (${plan.fields.join(", ")})`, "success");
    } catch (e) {
        logger.error("Failed to revert edit", e);
        updatePin(uid, p => ({ failures: p.failures + 1 }));
        addLog({
            ts: Date.now(), guildId: pin.guildId, pinUid: pin.uid, name: pin.snapshot.name,
            oldId: pin.eventId, newId: null, ok: false, shifted: false, newStart: null,
            note: `Failed to revert (${plan.fields.join(", ")}): ${describeError(e)}`, kind: "revert",
        });
        notify(`Failed to revert edit on "${short(pin.snapshot.name)}": ${describeError(e)}`, "failure");
    } finally {
        reverting.delete(uid);
    }
}

export function setProtect(uid: string, value: boolean) {
    revertHits.delete(uid);
    if (!value) cancelRevert(uid);
    updatePin(uid, { protect: value });
}

export function bootEngine() {
    engineRunning = true;
    engineEpoch++;
}

/** Called on plugin stop to clear pending reverts and abort in-flight operations. */
export function shutdownEngine() {
    engineRunning = false;
    engineEpoch++;
    for (const t of revertTimers.values()) clearTimeout(t);
    revertTimers.clear();
    latestEvent.clear();
    for (const ctrl of coverControllers) ctrl.abort();
    coverControllers.clear();
}

/* ───────────────────────── flux ───────────────────────── */

export function onEventDeleted(action: any) {
    const ev = eventFromAction(action);
    const id = ev?.id ?? action?.id ?? action?.eventId;
    if (!id) return;

    const pin = findPinByEventId(String(id));
    if (!pin) return;

    // Normal completion or cancellation is not a deletion
    const status = Number(ev?.status);
    if (status === EventStatus.COMPLETED || status === EventStatus.CANCELED) {
        if (!pin.ended) updatePin(pin.uid, { ended: true });
        return;
    }

    void recreatePin(pin.uid).catch(e => logger.error("recreatePin failed", e));
}

export function onEventUpdated(action: any) {
    const ev = eventFromAction(action);
    if (!ev?.id) return;

    const pin = findPinByEventId(String(ev.id));
    if (!pin) return;

    const status = Number(ev.status);
    if (status === EventStatus.COMPLETED || status === EventStatus.CANCELED) {
        if (!pin.ended) updatePin(pin.uid, { ended: true });
        return;
    }
    if (pin.ended) updatePin(pin.uid, { ended: false });

    // Protection is enabled, so keep the snapshot intact and revert discrepancies
    if (pin.protect) {
        if (settings.store.enabled) scheduleRevert(pin.uid, ev);
        return;
    }

    if (!settings.store.trackEdits) return;

    const next = snapshotFromEvent(ev, pin.snapshot);
    if (sameSnapshot(next, pin.snapshot)) return;

    updatePin(pin.uid, { snapshot: next });
    if (next.image && next.image !== pin.snapshot.image) void refreshCover(pin.uid, String(ev.id), next.image);
}

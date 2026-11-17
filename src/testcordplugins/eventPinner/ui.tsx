/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { HeaderBarButton } from "@api/HeaderBar";
import { closeModal, ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { ChannelStore, FluxDispatcher, GuildStore, React, SelectedGuildStore, Toasts } from "@webpack/common";

import {
    describeError, eventFromAction, fetchGuildEvents, pinEvent, recreatePin, resumePin, setProtect, snapshotFromEvent,
    unpinEvent, unpinGuild
} from "./engine";
import { getMaxLogEntries, settings } from "./settings";
import { clearLog, isReady, useEventPinnerState } from "./store";
import { EntityType, EventSnapshot, EventStatus, LogEntry, PinnedEvent } from "./types";

/* ───────────────────────── helpers ───────────────────────── */

const cl = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(" ");

const dtf = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtDate = (ms: number | null | undefined) => ms ? dtf.format(new Date(ms)) : "-";

function timeAgo(ms: number) {
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
}

function inDuration(ms: number) {
    const m = Math.round(ms / 60_000);
    if (m < 1) return "in less than a minute";
    if (m < 60) return `in ${m}m`;
    const h = Math.floor(m / 60);
    if (h < 48) return m % 60 ? `in ${h}h ${m % 60}m` : `in ${h}h`;
    return `in ${Math.floor(h / 24)}d`;
}

function startLabel(snap: EventSnapshot, status?: number) {
    if (status === EventStatus.ACTIVE) return "happening now";
    if (!snap.start) return null;
    const d = snap.start - Date.now();
    return d > 0 ? `starts ${inDuration(d)}` : `started ${timeAgo(snap.start)}`;
}

const ENTITY_ICON: Record<number, string> = {
    [EntityType.STAGE_INSTANCE]: "🎙",
    [EntityType.VOICE]: "🔊",
    [EntityType.EXTERNAL]: "📍",
};

const ENTITY_LABEL: Record<number, string> = {
    [EntityType.STAGE_INSTANCE]: "Stage",
    [EntityType.VOICE]: "Voice Channel",
    [EntityType.EXTERNAL]: "External",
};

function privacyLabel(level: number) {
    return level === 2 ? "server members only" : `privacy level ${level}`;
}

function whereLabel(snap: EventSnapshot) {
    if (snap.entityType === EntityType.EXTERNAL) return `📍 ${snap.location || "no location set"}`;
    const name = snap.channelId ? ChannelStore.getChannel(snap.channelId)?.name : null;
    const icon = snap.entityType === EntityType.STAGE_INSTANCE ? "🎙" : "🔊";
    return `${icon} ${name ?? "channel unavailable"}`;
}

/* ───────────────────────── icon and header button ───────────────────────── */

export function EventPinIcon({ width = 24, height = 24, color = "currentColor", className }: {
    width?: number; height?: number; color?: string; className?: string; size?: string;
}) {
    return (
        <svg className={className} width={width} height={height} viewBox="0 0 24 24" fill={color} aria-hidden="true">
            <path d="M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z" />
        </svg>
    );
}

export function EventPinnerHeaderButton() {
    const { pins } = useEventPinnerState();
    const alert = pins.some(p => p.paused);

    return (
        <HeaderBarButton
            icon={EventPinIcon}
            tooltip={alert ? "Pinned Events (paused!)" : "Pinned Events"}
            className={cl("vc-ep-hbtn", alert && "vc-ep-alert")}
            onClick={() => openEventPinner()}
        />
    );
}

/* ───────────────────────── modal opener ───────────────────────── */

let openKey: string | null = null;
let openToken = 0;

export function openEventPinner(guildId?: string) {
    const gid = guildId ?? SelectedGuildStore.getGuildId();
    if (!gid) {
        Toasts.show({
            message: "Open a server to manage its events.",
            id: Toasts.genId(),
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM },
        });
        return;
    }

    if (openKey) {
        try { closeModal(openKey); } catch { /* already closed */ }
        openKey = null;
    }

    const token = ++openToken;
    openKey = openModal(
        props => <EventPinnerModal modalProps={props} guildId={gid} />,
        { onCloseCallback: () => { if (token === openToken) openKey = null; } }
    );
}

/* ───────────────────────── event row ───────────────────────── */

function Thumb({ snap, ev }: { snap: EventSnapshot; ev?: any; }) {
    const [failed, setFailed] = React.useState(false);
    const src: string | null = snap.imageData
        ?? (ev?.image ? `https://cdn.discordapp.com/guild-events/${ev.id}/${ev.image}.png?size=256` : null);
    React.useEffect(() => setFailed(false), [src]);

    return (
        <div className="vc-ep-thumb">
            {src && !failed
                ? <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
                : <span>{ENTITY_ICON[snap.entityType] ?? "📅"}</span>}
        </div>
    );
}

interface RowModel {
    key: string;
    snap: EventSnapshot;
    pin?: PinnedEvent;
    raw?: any;
    missing: boolean;
    userCount?: number;
    status?: number;
}

type Filter = "all" | "pinned" | "attention";

const needsAttention = (r: RowModel) => !!r.pin && (r.missing || r.pin.paused || r.pin.ended);

function EventRow({ row, busy, onRecreate }: { row: RowModel; busy: boolean; onRecreate: (uid: string) => void; }) {
    const { snap, pin, missing } = row;
    const when = snap.start ? (snap.end ? `${fmtDate(snap.start)} to ${fmtDate(snap.end)}` : fmtDate(snap.start)) : "time not set";
    const active = row.status === EventStatus.ACTIVE;
    const countdown = missing ? null : startLabel(snap, row.status);
    const reverts = pin?.reverts ?? 0;

    return (
        <div className={cl("vc-ep-row", pin && "vc-ep-row--pinned", missing && "vc-ep-row--missing")}>
            <Thumb snap={snap} ev={row.raw} />

            <div className="vc-ep-main">
                <div className="vc-ep-badges">
                    {pin && <span className="vc-ep-badge vc-ep-badge--pin">📌 pinned</span>}
                    {pin?.protect && <span className="vc-ep-badge vc-ep-badge--good">🛡 edit protection</span>}
                    {active && <span className="vc-ep-badge vc-ep-badge--good">● live now</span>}
                    {pin?.paused && <span className="vc-ep-badge vc-ep-badge--bad">⏸ paused</span>}
                    {pin?.ended && <span className="vc-ep-badge vc-ep-badge--warn">ended</span>}
                    {missing && !pin?.ended && <span className="vc-ep-badge vc-ep-badge--warn">⚠ missing from server</span>}
                </div>

                <div className="vc-ep-name">{snap.name}</div>
                <div className="vc-ep-meta">
                    {ENTITY_LABEL[snap.entityType] ?? "Event"} · {when}
                    {countdown && !active && <span className="vc-ep-when"> · {countdown}</span>}
                </div>
                <div className="vc-ep-meta">
                    {whereLabel(snap)} · privacy: {privacyLabel(snap.privacyLevel)}
                    {row.userCount != null && ` · interested: ${row.userCount}`}
                </div>
                {snap.description && <div className="vc-ep-desc">{snap.description}</div>}

                {pin && (
                    <div className="vc-ep-chips">
                        <span className="vc-ep-chip">🔁 Recreated: <b>{pin.recreations}</b></span>
                        <span className="vc-ep-chip">
                            🕒 Last recreated: {pin.lastRecreatedAt ? `${fmtDate(pin.lastRecreatedAt)} (${timeAgo(pin.lastRecreatedAt)})` : "never"}
                        </span>
                        {(pin.protect || reverts > 0) && <span className="vc-ep-chip">↩ Reverts: <b>{reverts}</b></span>}
                        {pin.failures > 0 && <span className="vc-ep-chip vc-ep-chip--bad">⚠ Errors: {pin.failures}</span>}
                    </div>
                )}
            </div>

            <div className="vc-ep-actions">
                {!pin && row.raw && (
                    <button className="vc-ep-btn" onClick={() => pinEvent(row.raw)}>📌 Pin</button>
                )}
                {pin && (
                    <button className="vc-ep-btn vc-ep-btn--ghost" onClick={() => unpinEvent(pin.uid)}>Unpin</button>
                )}
                {pin && (
                    <button
                        className={cl("vc-ep-btn vc-ep-btn--sm", pin.protect ? "vc-ep-btn--good" : "vc-ep-btn--ghost")}
                        title="When someone edits this event, restore the saved version (name, description, cover, and time and location if not yet started)"
                        onClick={() => setProtect(pin.uid, !pin.protect)}
                    >
                        🛡 Protection: {pin.protect ? "on" : "off"}
                    </button>
                )}
                {pin?.paused && (
                    <button className="vc-ep-btn vc-ep-btn--good" onClick={() => resumePin(pin.uid)}>▶ Resume</button>
                )}
                {pin && (missing || pin.ended) && (
                    <button className="vc-ep-btn vc-ep-btn--good" disabled={busy} onClick={() => onRecreate(pin.uid)}>
                        {busy ? "Creating…" : "Create now"}
                    </button>
                )}
            </div>
        </div>
    );
}

/* ───────────────────────── log row ───────────────────────── */

function LogRow({ entry, showGuild }: { entry: LogEntry; showGuild: boolean; }) {
    const revert = entry.kind === "revert";
    const guildName = showGuild ? (GuildStore.getGuild(entry.guildId)?.name ?? entry.guildId) : null;
    return (
        <div className={cl("vc-ep-log", entry.ok ? "vc-ep-log--ok" : "vc-ep-log--fail")}>
            <div className="vc-ep-log-time">{fmtDate(entry.ts)}</div>
            <div className="vc-ep-log-main">
                <div>
                    <b>{entry.ok ? "✓" : "✕"} {entry.name}</b>
                    <span className="vc-ep-badge vc-ep-log-kind">{revert ? "↩ edit revert" : "🔁 recreation"}</span>
                    {guildName && <span className="vc-ep-meta"> · {guildName}</span>}
                </div>
                {entry.ok && !revert && <div className="vc-ep-meta">New start: {fmtDate(entry.newStart)}</div>}
                {entry.note && <div className={entry.ok ? "vc-ep-meta" : "vc-ep-bad"}>{entry.note}</div>}
            </div>
        </div>
    );
}

/* ───────────────────────── modal ───────────────────────── */

function EventPinnerModal({ modalProps, guildId }: { modalProps: any; guildId: string; }) {
    const { pins, log } = useEventPinnerState();
    const { enabled } = settings.use(["enabled"]);

    const [events, setEvents] = React.useState([] as any[]);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState(null as string | null);
    const [tab, setTab] = React.useState("events" as "events" | "log");
    const [filter, setFilter] = React.useState("all" as Filter);
    const [query, setQuery] = React.useState("");
    const [allGuilds, setAllGuilds] = React.useState(false);
    const [busy, setBusy] = React.useState({} as Record<string, boolean>);
    const [confirmAll, setConfirmAll] = React.useState(false);
    const [, setTick] = React.useState(0);

    const alive = React.useRef(true);

    const load = React.useCallback(async () => {
        try {
            const list = await fetchGuildEvents(guildId);
            if (!alive.current) return;
            setEvents(list);
            setError(null);
        } catch (e) {
            if (alive.current) setError(describeError(e));
        } finally {
            if (alive.current) setLoading(false);
        }
    }, [guildId]);

    React.useEffect(() => {
        alive.current = true;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const refresh = (action: any) => {
            const g = eventFromAction(action)?.guild_id ?? eventFromAction(action)?.guildId;
            if (g && g !== guildId) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => void load(), 600);
        };

        const names = ["GUILD_SCHEDULED_EVENT_CREATE", "GUILD_SCHEDULED_EVENT_UPDATE", "GUILD_SCHEDULED_EVENT_DELETE"] as const;
        for (const n of names) FluxDispatcher.subscribe(n, refresh);
        void load();

        return () => {
            alive.current = false;
            if (timer) clearTimeout(timer);
            for (const n of names) FluxDispatcher.unsubscribe(n, refresh);
        };
    }, [guildId]);

    // Refresh relative timestamps ("in 5m", "3m ago") without reloading
    React.useEffect(() => {
        const id = setInterval(() => setTick((t: number) => t + 1), 30_000);
        return () => clearInterval(id);
    }, []);

    // Automatically reset the "Unpin all" confirmation
    React.useEffect(() => {
        if (!confirmAll) return;
        const t = setTimeout(() => setConfirmAll(false), 3500);
        return () => clearTimeout(t);
    }, [confirmAll]);

    const guild = GuildStore.getGuild(guildId);
    const guildPins = pins.filter(p => p.guildId === guildId);

    const allRows = React.useMemo(() => {
        const byEvent: RowModel[] = [...events]
            .sort((a, b) => (Date.parse(a.scheduled_start_time) || 0) - (Date.parse(b.scheduled_start_time) || 0))
            .map(ev => ({
                key: ev.id,
                snap: snapshotFromEvent(ev),
                pin: guildPins.find(p => p.eventId === ev.id),
                raw: ev,
                missing: false,
                userCount: ev.user_count,
                status: Number(ev.status),
            }));

        // Pins missing from the current event list (deleted without recreation or already ended)
        const known = new Set(events.map(e => e.id));
        const missing: RowModel[] = loading || error ? [] : guildPins
            .filter(p => !known.has(p.eventId))
            .map(p => ({ key: p.uid, snap: p.snapshot, pin: p, missing: true }));

        return [...missing, ...byEvent];
    }, [events, pins, loading, error, guildId]);

    const q = query.trim().toLowerCase();
    const searched = allRows.filter(r => !q || r.snap.name.toLowerCase().includes(q));
    const counts = {
        all: searched.length,
        pinned: searched.filter(r => r.pin).length,
        attention: searched.filter(needsAttention).length,
    };
    const rows = searched.filter(r => filter === "all" || (filter === "pinned" ? !!r.pin : needsAttention(r)));

    const unpinnedEvents = events.filter(ev => !guildPins.some(p => p.eventId === ev.id));

    const stats = React.useMemo(() => {
        const total = guildPins.reduce((s, p) => s + p.recreations, 0);
        const fails = guildPins.reduce((s, p) => s + p.failures, 0);
        const reverts = guildPins.reduce((s, p) => s + (p.reverts ?? 0), 0);
        const last = guildPins.reduce((m, p) => Math.max(m, p.lastRecreatedAt ?? 0), 0);
        const top = [...guildPins].sort((a, b) => b.recreations - a.recreations)[0];
        return { total, fails, reverts, last, top: top && top.recreations > 0 ? top : null };
    }, [pins, guildId]);

    const guildCount = new Set(pins.map(p => p.guildId)).size;
    const allTotal = pins.reduce((s, p) => s + p.recreations, 0);

    const logPool = allGuilds ? log : log.filter(e => e.guildId === guildId);
    const shownLog = logPool.slice(0, getMaxLogEntries());

    const onRecreate = async (uid: string) => {
        setBusy(b => ({ ...b, [uid]: true }));
        try {
            await recreatePin(uid, { manual: true });
        } finally {
            setBusy(b => ({ ...b, [uid]: false }));
            void load();
        }
    };

    const chip = (id: Filter, label: string, n: number) => (
        <button className={cl("vc-ep-fchip", filter === id && "vc-ep-fchip--active")} onClick={() => setFilter(id)}>
            {label} <b>{n}</b>
        </button>
    );

    return (
        <ModalRoot {...modalProps} size={ModalSize.LARGE}>
            <ModalHeader>
                <div className="vc-ep-head">
                    <div className="vc-ep-title">📌 Pinned Events</div>
                    <div className="vc-ep-sub">{guild?.name ?? guildId}</div>
                </div>
                <button
                    className={cl("vc-ep-btn vc-ep-btn--sm vc-ep-auto", !enabled && "vc-ep-btn--ghost")}
                    title="Automation: recreate deleted events and revert unauthorized edits (same as the plugin setting)"
                    onClick={() => { settings.store.enabled = !enabled; }}
                >
                    Automation: {enabled ? "on" : "off"}
                </button>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>

            <ModalContent className="vc-ep-content">
                <div className="vc-ep-stats">
                    <div className="vc-ep-stat"><b>{guildPins.length}</b><span>pinned</span></div>
                    <div className="vc-ep-stat"><b>{stats.total}</b><span>recreations</span></div>
                    <div className="vc-ep-stat">
                        <b>{stats.last ? timeAgo(stats.last) : "-"}</b>
                        <span>last recreated</span>
                    </div>
                    <div className="vc-ep-stat"><b>{stats.reverts}</b><span>reverts</span></div>
                    <div className="vc-ep-stat">
                        <b className={stats.fails ? "vc-ep-bad" : undefined}>{stats.fails}</b>
                        <span>errors</span>
                    </div>
                </div>
                {stats.top && (
                    <div className="vc-ep-top">
                        Most recreated: "{stats.top.snapshot.name}" (×{stats.top.recreations})
                    </div>
                )}

                <div className="vc-ep-tabs">
                    <button className={cl("vc-ep-tab", tab === "events" && "vc-ep-tab--active")} onClick={() => setTab("events")}>
                        Events
                    </button>
                    <button className={cl("vc-ep-tab", tab === "log" && "vc-ep-tab--active")} onClick={() => setTab("log")}>
                        Log <span className="vc-ep-tabcount">{Math.min(logPool.length, getMaxLogEntries())}</span>
                    </button>
                </div>

                {!isReady() && <div className="vc-ep-empty">Loading saved data…</div>}

                {tab === "events" && (
                    <>
                        <div className="vc-ep-toolbar">
                            <div className="vc-ep-grow">
                                <input
                                    className="vc-ep-input"
                                    placeholder="Search by name…"
                                    value={query}
                                    onChange={e => setQuery(e.currentTarget.value)}
                                />
                            </div>
                            <button className="vc-ep-btn vc-ep-btn--ghost" onClick={() => { setLoading(true); void load(); }}>
                                Refresh
                            </button>
                        </div>

                        <div className="vc-ep-toolbar vc-ep-toolbar--wrap">
                            <div className="vc-ep-fchips">
                                {chip("all", "All", counts.all)}
                                {chip("pinned", "Pinned", counts.pinned)}
                                {chip("attention", "Needs attention", counts.attention)}
                            </div>
                            <div className="vc-ep-grow" />
                            {unpinnedEvents.length > 0 && (
                                <button
                                    className="vc-ep-btn vc-ep-btn--sm"
                                    onClick={() => unpinnedEvents.forEach(ev => pinEvent(ev))}
                                >
                                    📌 Pin all ({unpinnedEvents.length})
                                </button>
                            )}
                            {guildPins.length > 0 && (
                                <button
                                    className={cl("vc-ep-btn vc-ep-btn--sm", confirmAll ? "vc-ep-btn--danger" : "vc-ep-btn--ghost")}
                                    onClick={() => {
                                        if (confirmAll) {
                                            unpinGuild(guildId);
                                            setConfirmAll(false);
                                        } else {
                                            setConfirmAll(true);
                                        }
                                    }}
                                >
                                    {confirmAll ? "Unpin all for sure?" : "Unpin all"}
                                </button>
                            )}
                        </div>

                        {loading && <div className="vc-ep-empty">Loading server events…</div>}
                        {error && (
                            <div className="vc-ep-empty">
                                <div className="vc-ep-bad">Failed to load events: {error}</div>
                            </div>
                        )}
                        {!loading && !error && rows.length === 0 && (
                            <div className="vc-ep-empty">
                                <div className="vc-ep-empty-icon">{filter === "attention" ? "✅" : "📅"}</div>
                                {query
                                    ? "No matching events found"
                                    : filter === "attention"
                                        ? "All good, nothing needs attention"
                                        : filter === "pinned"
                                            ? "Nothing pinned yet"
                                            : "No scheduled events in this server"}
                            </div>
                        )}

                        <div className="vc-ep-list">
                            {rows.map(row => (
                                <EventRow
                                    key={row.key}
                                    row={row}
                                    busy={!!(row.pin && busy[row.pin.uid])}
                                    onRecreate={onRecreate}
                                />
                            ))}
                        </div>
                    </>
                )}

                {tab === "log" && (
                    <>
                        <div className="vc-ep-toolbar">
                            <label className="vc-ep-check vc-ep-grow">
                                <input type="checkbox" checked={allGuilds} onChange={e => setAllGuilds(e.currentTarget.checked)} />
                                Show all servers
                            </label>
                            <button
                                className="vc-ep-btn vc-ep-btn--ghost"
                                disabled={shownLog.length === 0}
                                onClick={() => clearLog(allGuilds ? undefined : guildId)}
                            >
                                Clear log
                            </button>
                        </div>

                        {shownLog.length === 0 && (
                            <div className="vc-ep-empty">
                                <div className="vc-ep-empty-icon">🗒</div>
                                Recreations and edit reverts will appear here
                            </div>
                        )}
                        <div className="vc-ep-list">
                            {shownLog.map((e, i) => <LogRow key={`${e.ts}-${e.pinUid}-${i}`} entry={e} showGuild={allGuilds} />)}
                        </div>
                    </>
                )}

                <div className="vc-ep-foot">
                    Total pinned: {pins.length} across {guildCount} {guildCount === 1 ? "server" : "servers"} · recreations: {allTotal}
                </div>
            </ModalContent>
        </ModalRoot>
    );
}

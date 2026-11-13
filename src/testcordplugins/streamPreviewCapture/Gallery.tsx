/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { saveFile } from "@utils/web";
import { Alerts, showToast, Toasts, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { useCaptureSelector } from "./capture";
import { Icon } from "./Icons";
import type { SessionMeta } from "./native";
import { Avatar, Chip, Empty, LiveBadge, Note, Segmented } from "./ui";
import {
    copyImageToClipboard,
    dataUrlToBlob,
    formatBytes,
    formatClock,
    formatDateTime,
    formatDay,
    formatDuration,
    formatHourRange,
    formatTime,
    FrameInfo,
    getNative,
    hourFolderName,
    logger,
    openSaveFolder,
    parseSessionLabel,
    sanitizeName,
    SessionInfo,
    TreeData
} from "./utils";

const PAGE = 60;

// ───────────── byte-capped image cache and concurrent read limiter ─────────────

const imgCache = new Map<string, string>();
let cacheBytes = 0;
const CACHE_MAX_BYTES = 48 * 1024 * 1024;

function cacheSet(k: string, v: string) {
    const old = imgCache.get(k);
    if (old !== undefined) {
        cacheBytes -= old.length;
        imgCache.delete(k);
    }
    imgCache.set(k, v);
    cacheBytes += v.length;
    while (cacheBytes > CACHE_MAX_BYTES && imgCache.size > 1) {
        const first = imgCache.keys().next().value;
        if (first === undefined) break;
        cacheBytes -= imgCache.get(first)?.length ?? 0;
        imgCache.delete(first);
    }
}

/** Approximate size of the in-memory thumbnail cache (data URL strings). */
export const getImageCacheBytes = () => cacheBytes;

export function clearImageCache() {
    imgCache.clear();
    cacheBytes = 0;
}

let active = 0;
const queue: Array<() => void> = [];

function limited<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const run = () => {
            active++;
            fn().then(resolve, reject).finally(() => {
                active--;
                queue.shift()?.();
            });
        };
        if (active < 4) run(); else queue.push(run);
    });
}

async function loadImage(baseDir: string, parts: string[]): Promise<string | null> {
    const key = parts.join("/");
    const hit = imgCache.get(key);
    if (hit) return hit;
    const n = getNative();
    if (!n) return null;
    try {
        const r = await limited(() => n.readFrame(baseDir, parts));
        if (r?.ok && r.dataUrl) {
            cacheSet(key, r.dataUrl);
            return r.dataUrl;
        }
    } catch (e) {
        logger.warn("readFrame failed", e);
    }
    return null;
}

// ───────────── helpers ─────────────

const SOURCE_LABEL: Record<string, string> = {
    guild: "server",
    channel: "channel",
    group: "group",
    user: "user"
};

const fmtDelta = (ms?: number | null) => ms == null ? "N/A" : ms < 60_000 ? `+${Math.round(ms / 1000)}s` : `+${formatDuration(ms)}`;
const fmtRes = (f: { width?: number; height?: number; }) => f.width && f.height ? `${f.width}×${f.height}` : null;
const frameTime = (f: FrameInfo) => f.capturedAt ?? f.mtimeMs;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function frameTitle(f: FrameInfo): string {
    return [
        `#${String(f.index).padStart(4, "0")} (${formatDateTime(frameTime(f))})`,
        fmtRes(f),
        formatBytes(f.size),
        f.deltaMs != null ? `${fmtDelta(f.deltaMs)} since previous` : null,
        f.activity ? `Game/App: ${f.activity}` : null
    ].filter(Boolean).join("\n");
}

/**
 * Session display slot. Hourly sessions (e.g. 14-00-00) show a range like "14:00-15:00",
 * while older sessions recorded before hourly grouping show their start time.
 */
function slotStartMs(s: SessionInfo): number {
    const p = parseSessionLabel(s.sessionLabel);
    return p?.hourly ? p.start : s.meta?.startedAt ?? p?.start ?? s.firstMtimeMs;
}

function slotOf(s: SessionInfo): { hourly: boolean; main: string; day: string; } {
    const p = parseSessionLabel(s.sessionLabel);
    const start = slotStartMs(s);
    return p?.hourly
        ? { hourly: true, main: formatHourRange(p.start), day: formatDay(p.start) }
        : { hourly: false, main: formatClock(start), day: formatDay(start) };
}

const stop = (e: any) => { e.preventDefault(); e.stopPropagation(); };

/** Frame item in the viewer alongside its session path so multiple sessions can be scrubbed in sequence. */
interface ViewerItem {
    f: FrameInfo;
    parts: string[];
    meta: SessionMeta | null;
}

interface ViewerState {
    items: ViewerItem[];
    start: number;
}

// ───────────── thumbnail ─────────────

function Thumb({ baseDir, parts, frame, onClick }: { baseDir: string; parts: string[]; frame: FrameInfo; onClick: () => void; }) {
    const key = [...parts, frame.name].join("/");
    const ref = useRef<HTMLDivElement>(null);
    const [src, setSrc] = useState<string | null>(() => imgCache.get(key) ?? null);

    useEffect(() => {
        if (src) return;
        const el = ref.current;
        if (!el) return;
        let dead = false;
        const io = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting)) {
                io.disconnect();
                loadImage(baseDir, [...parts, frame.name]).then(u => { if (!dead && u) setSrc(u); });
            }
        }, { rootMargin: "200px" });
        io.observe(el);
        return () => { dead = true; io.disconnect(); };
    }, [key]);

    return (
        <div
            ref={ref}
            className={`vc-spc-thumb${src ? " ready" : ""}`}
            role="button"
            tabIndex={0}
            onClick={onClick}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
            title={frameTitle(frame)}
        >
            {src && <img src={src} alt={`Frame ${frame.index}`} draggable={false} />}
            {fmtRes(frame) && <span className="vc-spc-res">{frame.height}p</span>}
            <div className="vc-spc-cap">
                <span>{formatTime(frameTime(frame))}</span>
                <span>#{String(frame.index).padStart(4, "0")}</span>
            </div>
        </div>
    );
}

// ───────────── session (one hour of recording) ─────────────

/** Live recording badge for the current hour's session. Subscribes independently to avoid re-rendering the entire gallery. */
function LiveMark({ s }: { s: SessionInfo; }) {
    const key = `${s.channelId}:${s.userId}`;
    const folder = s.parts[3];
    const live = useCaptureSelector(st => st.sessions.some(x => x.key === key && hourFolderName(x.hourStart) === folder));
    return live ? <LiveBadge label="recording" title="Frames for this hour are currently being recorded" /> : null;
}

function SessionBlock({ s, baseDir, showDay, onView, onDelete }: {
    s: SessionInfo;
    baseDir: string;
    /** Under a day group header, repeating the date on each session is redundant, so only show it when ungrouped. */
    showDay: boolean;
    onView: (v: ViewerState) => void;
    onDelete: (s: SessionInfo) => void;
}) {
    const [open, setOpen] = useState(false);
    const [data, setData] = useState<{ frames: FrameInfo[]; meta: SessionMeta | null; } | null>(null);
    const [shown, setShown] = useState(PAGE);

    useEffect(() => {
        if (!open) return;
        const n = getNative();
        if (!n) return;
        let dead = false;
        n.listFrames(baseDir, s.parts)
            .then(r => { if (!dead) setData(r); })
            .catch(e => logger.warn("listFrames failed", e));
        return () => { dead = true; };
    }, [open, s.frameCount, baseDir]);

    const summary = useMemo(() => {
        if (!data) return null;
        const res = new Set<string>(), acts = new Set<string>();
        const deltas: number[] = [];
        for (const f of data.frames) {
            const r = fmtRes(f);
            if (r) res.add(r);
            if (f.activity) acts.add(f.activity);
            if (f.deltaMs) deltas.push(f.deltaMs);
        }
        deltas.sort((a, b) => a - b);
        return { res: [...res], acts: [...acts], medianDelta: deltas.length ? deltas[Math.floor(deltas.length / 2)] : null };
    }, [data]);

    const meta = data?.meta ?? s.meta;
    const slot = slotOf(s);

    return (
        <details className="vc-spc-det vc-spc-ses" onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
            <summary>
                <Icon name="chevron" className="vc-spc-chev" />
                <span
                    className="vc-spc-slot"
                    title={slot.hourly ? "One session equals one hour of a streamer's broadcast" : "Session recorded before hourly session grouping"}
                >
                    <b>{slot.main}</b>
                    {showDay && <span>{slot.day}</span>}
                </span>
                <span className="grow" style={{ flexWrap: "wrap" }}>
                    <span className="vc-spc-meta">
                        <span><Icon name="image" size={14} />{plural(s.frameCount, "frame")}</span>
                        <span><Icon name="disk" size={14} />{formatBytes(s.bytes)}</span>
                        <span title="Time between first and last frame"><Icon name="clock" size={14} />{formatDuration(s.lastMtimeMs - s.firstMtimeMs)}</span>
                    </span>
                    <LiveMark s={s} />
                </span>
                <button className="vc-spc-btn sec sm icon" title="Open session folder" aria-label="Open session folder" onClick={e => { stop(e); openSaveFolder(s.parts); }}>
                    <Icon name="folder" size={14} />
                </button>
                <button className="vc-spc-btn danger sm icon" title="Delete session" aria-label="Delete session" onClick={e => { stop(e); onDelete(s); }}>
                    <Icon name="trash" size={14} />
                </button>
            </summary>

            {open && (
                <div className="vc-spc-ses-body">
                    <div className="vc-spc-chips">
                        {meta?.sources?.map(src => <Chip key={src} accent>source: {SOURCE_LABEL[src] ?? src}</Chip>)}
                        {summary?.res.map(r => <Chip key={r} icon="image">{r}</Chip>)}
                        {summary?.acts.map(a => <Chip key={a} icon="gamepad">{a}</Chip>)}
                        {summary?.medianDelta ? <Chip icon="clock" title="Typical interval between frames">interval ~{formatDuration(summary.medianDelta)}</Chip> : null}
                        {meta && <Chip icon="user" title={`Streamer ID: ${meta.userId}\nChannel ID: ${meta.channelId}`}>{meta.userName}</Chip>}
                    </div>

                    {!data && <div className="vc-spc-muted" style={{ padding: 8 }}>Loading...</div>}
                    {data && (
                        <>
                            <div className="vc-spc-grid">
                                {data.frames.slice(0, shown).map((f, i) => (
                                    <Thumb
                                        key={f.name}
                                        baseDir={baseDir}
                                        parts={s.parts}
                                        frame={f}
                                        onClick={() => onView({ items: data.frames.map(f => ({ f, parts: s.parts, meta })), start: i })}
                                    />
                                ))}
                            </div>
                            {data.frames.length > shown && (
                                <button className="vc-spc-btn sec sm" onClick={() => setShown(x => x + PAGE)}>
                                    Show more ({data.frames.length - shown})
                                </button>
                            )}
                        </>
                    )}
                </div>
            )}
        </details>
    );
}

// ───────────── viewer + timelapse ─────────────

const SPEEDS = [
    { label: "2", ms: 500 },
    { label: "4", ms: 250 },
    { label: "8", ms: 125 },
    { label: "15", ms: 66 }
];

function Viewer({ baseDir, v, onClose }: { baseDir: string; v: ViewerState; onClose: () => void; }) {
    const { items } = v;
    const last = items.length - 1;
    const [i, setI] = useState(Math.min(Math.max(0, v.start), last));
    const [playing, setPlaying] = useState(false);
    const [speed, setSpeed] = useState(1);
    const it = items[i];
    const { f } = it;
    const key = [...it.parts, f.name].join("/");
    const [src, setSrc] = useState<string | null>(imgCache.get(key) ?? null);
    const sessionCount = useMemo(() => new Set(items.map(x => x.parts.join("/"))).size, [items]);

    useEffect(() => {
        let dead = false;
        setSrc(imgCache.get(key) ?? null);
        loadImage(baseDir, [...it.parts, f.name]).then(u => { if (!dead && u) setSrc(u); });
        // preload the next frame so timelapse playback does not flicker
        const next = items[i + 1];
        if (next) loadImage(baseDir, [...next.parts, next.f.name]);
        return () => { dead = true; };
    }, [key]);

    useEffect(() => {
        if (!playing) return;
        const t = setInterval(() => {
            setI(x => {
                if (x >= last) { setPlaying(false); return x; }
                return x + 1;
            });
        }, SPEEDS[speed].ms);
        return () => clearInterval(t);
    }, [playing, speed, last]);

    const go = (d: number) => setI(x => Math.min(last, Math.max(0, x + d)));

    useEffect(() => {
        const h = (e: KeyboardEvent) => {
            const step = e.shiftKey ? 10 : 1;
            if (e.key === "ArrowLeft") { e.preventDefault(); setPlaying(false); go(-step); }
            else if (e.key === "ArrowRight") { e.preventDefault(); setPlaying(false); go(step); }
            else if (e.key === "Home") { e.preventDefault(); setPlaying(false); setI(0); }
            else if (e.key === "End") { e.preventDefault(); setPlaying(false); setI(last); }
            else if (e.key === " ") { e.preventDefault(); setPlaying(p => !p); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
        };
        window.addEventListener("keydown", h, true);
        return () => window.removeEventListener("keydown", h, true);
    }, [last]);

    const togglePlay = () => {
        if (!playing && i >= last) setI(0);
        setPlaying(p => !p);
    };

    const copyFrame = async () => {
        const data = src ?? await loadImage(baseDir, [...it.parts, f.name]);
        if (!data) return;
        try {
            await copyImageToClipboard(data);
            showToast("Frame copied to clipboard.", Toasts.Type.SUCCESS);
        } catch (e: any) {
            logger.warn("copy frame failed", e);
            showToast(`Failed to copy frame: ${e?.message ?? e}`, Toasts.Type.FAILURE);
        }
    };

    const saveFrame = () => {
        const blob = src ? dataUrlToBlob(src) : null;
        if (!blob) {
            showToast("Frame is still loading, try again in a moment.", Toasts.Type.MESSAGE);
            return;
        }
        const who = sanitizeName(it.meta?.userName ?? it.parts[2], 24);
        saveFile(new File([blob], `${who}_${it.parts[3]}_${f.name}`, { type: blob.type }));
    };

    const p = parseSessionLabel(it.parts[3]);
    const when = p?.hourly ? `${formatDay(p.start)}, ${formatHourRange(p.start)}` : p ? formatDateTime(p.start) : it.parts[3];

    return (
        <div className="vc-spc-view">
            <div className="vc-spc-view-bar">
                <button className="vc-spc-btn sec sm" onClick={onClose}>
                    <Icon name="arrowLeft" size={14} />Back to list
                </button>
                <div className="vc-spc-view-title vc-spc-ell">
                    <b>{it.meta ? it.meta.userName : it.parts[2]}</b>{" "}
                    <span className="vc-spc-muted">{it.meta ? it.meta.channelName : ""}</span>
                </div>
                {sessionCount > 1 && <Chip icon="film" title="Frames from multiple sessions in sequence">{sessionCount} sessions in a row</Chip>}
                <Chip icon="clock" title="Session of current frame">{when}</Chip>
                <Chip accent>frame {i + 1} of {items.length}</Chip>
            </div>

            <div className="vc-spc-stage">
                {src ? <img src={src} alt={f.name} /> : <div className="vc-spc-muted" style={{ padding: 40 }}>Loading...</div>}
            </div>

            <input
                className="vc-spc-range"
                type="range"
                min={0}
                max={last}
                value={i}
                aria-label="Frame index"
                onChange={e => { setPlaying(false); setI(Number(e.currentTarget.value)); }}
            />

            <div className="vc-spc-transport">
                <button className="vc-spc-btn sec icon" disabled={i === 0} title="Previous frame" aria-label="Previous frame" onClick={() => { setPlaying(false); go(-1); }}>
                    <Icon name="arrowLeft" />
                </button>
                <button className="vc-spc-btn play" onClick={togglePlay}>
                    <Icon name={playing ? "pause" : "play"} size={15} />
                    {playing ? "Pause" : "Timelapse"}
                </button>
                <button className="vc-spc-btn sec icon" disabled={i >= last} title="Next frame" aria-label="Next frame" onClick={() => { setPlaying(false); go(1); }}>
                    <Icon name="arrowRight" />
                </button>
                <span className="vc-spc-muted">speed, fps</span>
                <Segmented
                    label="Timelapse speed"
                    value={speed}
                    onChange={setSpeed}
                    options={SPEEDS.map((s, idx) => ({ value: idx, label: s.label }))}
                />
            </div>

            <div className="vc-spc-transport">
                <div className="vc-spc-viewer-actions">
                    <button className="vc-spc-btn sec sm" onClick={copyFrame} title="Copy this frame to the clipboard">
                        <Icon name="copy" size={14} />Copy frame
                    </button>
                    <button className="vc-spc-btn sec sm" onClick={saveFrame} title="Save this frame as a file">
                        <Icon name="save" size={14} />Save as...
                    </button>
                    <button className="vc-spc-btn sec sm" onClick={() => openSaveFolder(it.parts)} title="Open this frame's session folder">
                        <Icon name="folder" size={14} />Folder
                    </button>
                </div>
            </div>

            <div className="vc-spc-keys">
                <span><kbd>←</kbd><kbd>→</kbd>frame</span>
                <span><kbd>Shift</kbd>+arrows ±10</span>
                <span><kbd>Home</kbd><kbd>End</kbd>start and end</span>
                <span><kbd>Space</kbd>timelapse</span>
                <span><kbd>Esc</kbd>back to list</span>
            </div>

            <div className="vc-spc-box" style={{ marginBottom: 0 }}>
                <dl className="vc-spc-kv">
                    <dt>Frame</dt><dd>#{String(f.index).padStart(4, "0")}, {f.name}</dd>
                    <dt>Time</dt><dd>{formatDateTime(frameTime(f))}</dd>
                    <dt>Resolution</dt><dd>{fmtRes(f) ?? "N/A"}</dd>
                    <dt>File size</dt><dd>{formatBytes(f.size)}</dd>
                    <dt>Since previous</dt><dd>{fmtDelta(f.deltaMs)}</dd>
                    {f.activity && <><dt>Game / App</dt><dd>{f.activity}</dd></>}
                    {f.viewers != null && <><dt>Viewers</dt><dd>{f.viewers}</dd></>}
                    {f.hash && <><dt>Hash (SHA-256)</dt><dd>{f.hash}...</dd></>}
                    {f.host && <><dt>Host</dt><dd>{f.host}{f.fetchMs != null ? `, fetched in ${f.fetchMs} ms` : ""}</dd></>}
                    {it.meta && <><dt>Streamer</dt><dd>{it.meta.userName} ({it.meta.userId})</dd></>}
                    {it.meta && <><dt>Location</dt><dd>{it.meta.guildName ? `${it.meta.guildName} / ` : ""}{it.meta.channelName}</dd></>}
                </dl>
            </div>
        </div>
    );
}

// ───────────── Gallery tab ─────────────

interface UserNode { key: string; label: string; sessions: SessionInfo[]; }
interface ChanNode { key: string; label: string; users: Map<string, UserNode>; }
interface GuildNode { key: string; label: string; channels: Map<string, ChanNode>; }

type SortMode = "new" | "big" | "many";
type RangeMode = "all" | "day" | "week";

/** Sort and time-range preferences persist across closing and reopening the plugin modal. */
const prefs: { sort: SortMode; range: RangeMode; } = { sort: "new", range: "all" };

function buildTree(sessions: SessionInfo[], sort: SortMode): Map<string, GuildNode> {
    const tree = new Map<string, GuildNode>();
    for (const s of sessions) {
        const [g, c, u] = s.parts;
        let gn = tree.get(g);
        if (!gn) tree.set(g, gn = { key: g, label: s.guildLabel, channels: new Map() });
        let cn = gn.channels.get(c);
        if (!cn) gn.channels.set(c, cn = { key: c, label: s.channelLabel, users: new Map() });
        let un = cn.users.get(u);
        if (!un) cn.users.set(u, un = { key: u, label: s.userLabel, sessions: [] });
        un.sessions.push(s);
    }
    const cmp: Record<SortMode, (a: SessionInfo, b: SessionInfo) => number> = {
        new: (a, b) => b.parts[3].localeCompare(a.parts[3]),
        big: (a, b) => b.bytes - a.bytes,
        many: (a, b) => b.frameCount - a.frameCount
    };
    for (const gn of tree.values())
        for (const cn of gn.channels.values())
            for (const un of cn.users.values())
                un.sessions.sort(cmp[sort]);
    return tree;
}

const byLabel = <T extends { label: string; }>(a: T, b: T) => a.label.localeCompare(b.label);

const sessionsInChannel = (c: ChanNode) => [...c.users.values()].reduce((n, u) => n + u.sessions.length, 0);
const sessionsInGuild = (g: GuildNode) => [...g.channels.values()].reduce((n, c) => n + sessionsInChannel(c), 0);

interface DayGroup { key: string; label: string | null; sessions: SessionInfo[]; }

/** Groups sessions by calendar day (used only in "Newest" sort where order is chronological). */
function dayGroups(list: SessionInfo[], byDay: boolean): DayGroup[] {
    if (!byDay) return [{ key: "all", label: null, sessions: list }];
    const out: DayGroup[] = [];
    for (const s of list) {
        const start = slotStartMs(s);
        const key = new Date(start).toDateString();
        const lastGroup = out[out.length - 1];
        if (lastGroup && lastGroup.key === key) lastGroup.sessions.push(s);
        else out.push({ key, label: formatDay(start), sessions: [s] });
    }
    return out;
}

function matches(s: SessionInfo, q: string): boolean {
    if (!q) return true;
    const hay = [s.guildLabel, s.channelLabel, s.userLabel, s.meta?.userName, s.meta?.channelName, s.meta?.guildName, s.sessionLabel]
        .filter(Boolean).join(" ").toLowerCase();
    return hay.includes(q);
}

export function GalleryView({ data, baseDir, error, onReload, onOpenTracking }: {
    data: TreeData | null;
    baseDir: string | null;
    error: string | null;
    onReload: () => void;
    onOpenTracking?: () => void;
}) {
    const [viewer, setViewer] = useState<ViewerState | null>(null);
    const [q, setQ] = useState("");
    const [sort, setSort] = useState<SortMode>(prefs.sort);
    const [range, setRange] = useState<RangeMode>(prefs.range);
    const [busy, setBusy] = useState<string | null>(null);

    const changeSort = (m: SortMode) => { prefs.sort = m; setSort(m); };
    const changeRange = (m: RangeMode) => { prefs.range = m; setRange(m); };

    const filtered = useMemo(() => {
        const cutoff = range === "day" ? Date.now() - 86_400_000 : range === "week" ? Date.now() - 7 * 86_400_000 : 0;
        const needle = q.trim().toLowerCase();
        return (data?.sessions ?? []).filter(s => s.lastMtimeMs >= cutoff && matches(s, needle));
    }, [data, q, range]);
    const tree = useMemo(() => buildTree(filtered, sort), [filtered, sort]);
    const guilds = [...tree.values()].sort(byLabel);
    const filtering = !!q.trim() || range !== "all";

    const totals = useMemo(() => {
        let frames = 0, bytes = 0;
        for (const s of data?.sessions ?? []) { frames += s.frameCount; bytes += s.bytes; }
        return { frames, bytes };
    }, [data]);

    /** Collects frames across multiple sessions in chronological order and opens them as a single timelapse. */
    const playSessions = async (list: SessionInfo[]) => {
        const n = getNative();
        if (!n || !baseDir || busy) return;
        const ordered = [...list].sort((a, b) => a.parts[3].localeCompare(b.parts[3]));
        const items: ViewerItem[] = [];
        try {
            for (let k = 0; k < ordered.length; k++) {
                setBusy(`Loading frames: session ${k + 1} of ${ordered.length}...`);
                const r = await n.listFrames(baseDir, ordered[k].parts);
                const meta = r.meta ?? ordered[k].meta;
                for (const f of r.frames) items.push({ f, parts: ordered[k].parts, meta });
            }
        } catch (e: any) {
            logger.warn("playSessions failed", e);
            showToast(`Failed to load frames: ${e?.message ?? e}`, Toasts.Type.FAILURE);
        } finally {
            setBusy(null);
        }
        if (!items.length) {
            showToast("No frames found in selected sessions.", Toasts.Type.MESSAGE);
            return;
        }
        setViewer({ items, start: 0 });
    };

    const askDelete = (s: SessionInfo) => {
        Alerts.show({
            title: "Delete session?",
            body: `${s.guildLabel} / ${s.channelLabel} / ${s.userLabel} / ${s.sessionLabel} (${plural(s.frameCount, "frame")}) will be permanently deleted from disk.`,
            confirmText: "Delete",
            cancelText: "Cancel",
            onConfirm: async () => {
                const n = getNative();
                if (!n || !baseDir) return;
                const r = await n.deleteSession(baseDir, s.parts);
                if (!r.ok) showToast(`Failed to delete session: ${r.error}`, Toasts.Type.FAILURE);
                onReload();
            }
        });
    };

    if (error) return <Note kind="err">{error}</Note>;
    if (!data) return <div className="vc-spc-muted">Loading...</div>;

    if (baseDir && viewer) return <Viewer baseDir={baseDir} v={viewer} onClose={() => setViewer(null)} />;

    return (
        <div>
            <div className="vc-spc-toolbar">
                <label className="vc-spc-search">
                    <Icon name="search" />
                    <input
                        className="vc-spc-input"
                        placeholder="Search server, channel, streamer, date..."
                        aria-label="Search gallery"
                        value={q}
                        onChange={e => setQ(e.currentTarget.value)}
                    />
                </label>
                <Segmented
                    label="Time range"
                    value={range}
                    onChange={changeRange}
                    options={[
                        { value: "all", label: "All" },
                        { value: "day", label: "24h" },
                        { value: "week", label: "7d" }
                    ]}
                />
                <Segmented
                    label="Sort order"
                    value={sort}
                    onChange={changeSort}
                    options={[
                        { value: "new", label: "Newest" },
                        { value: "big", label: "Largest" },
                        { value: "many", label: "Most frames" }
                    ]}
                />
                <button className="vc-spc-btn sec icon" onClick={onReload} title="Refresh list" aria-label="Refresh list">
                    <Icon name="refresh" size={15} />
                </button>
            </div>

            {busy && <Note kind="info">{busy}</Note>}

            {!!data.sessions.length && (
                <div className="vc-spc-sum">
                    {plural(data.sessions.length, "session")}, {plural(totals.frames, "frame")}, {formatBytes(totals.bytes)}.
                    {" "}One session equals one hour of a streamer's broadcast.
                    {filtering && <> Showing: {filtered.length}.</>}
                </div>
            )}

            {!data.sessions.length && (
                <div className="vc-spc-box">
                    <Empty
                        icon="image"
                        title="Gallery is empty"
                        text='Select a server, voice channel, group, or user in the "Tracking" tab or via right-click. Previews will be saved once they start streaming.'
                        action={onOpenTracking && (
                            <button className="vc-spc-btn" onClick={onOpenTracking}>
                                <Icon name="target" size={15} />Configure tracking
                            </button>
                        )}
                    />
                </div>
            )}
            {!!data.sessions.length && !filtered.length && (
                <Empty small icon="search" title="Nothing found" text="Try changing your search query or time range." />
            )}

            {baseDir && guilds.map(g => (
                <details key={g.key} className="vc-spc-det" data-lv="guild" open={guilds.length === 1 || filtering}>
                    <summary>
                        <Icon name="chevron" className="vc-spc-chev" />
                        <span className="grow"><Icon name="server" />{g.label}</span>
                        <span className="vc-spc-count">{sessionsInGuild(g)}</span>
                    </summary>
                    <div className="vc-spc-ind">
                        {[...g.channels.values()].sort(byLabel).map(c => (
                            <details key={c.key} className="vc-spc-det" open={g.channels.size === 1 || filtering}>
                                <summary>
                                    <Icon name="chevron" className="vc-spc-chev" />
                                    <span className="grow"><Icon name="voice" />{c.label}</span>
                                    <span className="vc-spc-count">{sessionsInChannel(c)}</span>
                                </summary>
                                <div className="vc-spc-ind">
                                    {[...c.users.values()].sort(byLabel).map(u => (
                                        <details key={u.key} className="vc-spc-det" open={c.users.size === 1 || filtering}>
                                            <summary>
                                                <Icon name="chevron" className="vc-spc-chev" />
                                                <span className="grow">
                                                    <Avatar name={u.label} id={u.sessions[0]?.userId ?? u.key} size="sm" />
                                                    {u.label}
                                                </span>
                                                {u.sessions.length > 1 && (
                                                    <button
                                                        className="vc-spc-btn sec sm"
                                                        disabled={!!busy}
                                                        title="Play all sessions for this streamer in chronological order"
                                                        onClick={e => { stop(e); playSessions(u.sessions); }}
                                                    >
                                                        <Icon name="play" size={12} />Play all
                                                    </button>
                                                )}
                                                <span className="vc-spc-count" title="Sessions for this streamer in this channel">{u.sessions.length}</span>
                                            </summary>
                                            <div className="vc-spc-ind">
                                                {dayGroups(u.sessions, sort === "new").map(grp => (
                                                    <div key={grp.key}>
                                                        {grp.label && (
                                                            <div className="vc-spc-day">
                                                                <span className="d">{grp.label}</span>
                                                                <span className="m">
                                                                    {plural(grp.sessions.length, "session")}, {plural(grp.sessions.reduce((n, x) => n + x.frameCount, 0), "frame")}
                                                                </span>
                                                                {grp.sessions.length > 1 && (
                                                                    <button
                                                                        className="vc-spc-btn sec sm"
                                                                        disabled={!!busy}
                                                                        title="Play all sessions from this day as one timelapse"
                                                                        onClick={() => playSessions(grp.sessions)}
                                                                    >
                                                                        <Icon name="play" size={12} />Play day
                                                                    </button>
                                                                )}
                                                            </div>
                                                        )}
                                                        {grp.sessions.map(s => (
                                                            <SessionBlock
                                                                key={s.parts.join("/")}
                                                                s={s}
                                                                baseDir={baseDir}
                                                                showDay={sort !== "new"}
                                                                onView={setViewer}
                                                                onDelete={askDelete}
                                                            />
                                                        ))}
                                                    </div>
                                                ))}
                                            </div>
                                        </details>
                                    ))}
                                </div>
                            </details>
                        ))}
                    </div>
                </details>
            ))}
        </div>
    );
}

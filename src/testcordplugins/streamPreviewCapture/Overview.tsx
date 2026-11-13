/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Alerts, showToast, Toasts, useEffect, useMemo, useState } from "@webpack/common";

import {
    captureNow,
    getIntervalSec,
    getMaxTotalBytes,
    setPaused,
    statusLabel,
    trackedCount,
    useCaptureStatus
} from "./capture";
import { clearImageCache, getImageCacheBytes } from "./Gallery";
import { Icon } from "./Icons";
import { settings } from "./settings";
import { Avatar, Chip, Empty, Note, SectionHead, Segmented, Stat } from "./ui";
import {
    DiskInfo,
    formatBytes,
    formatDuration,
    formatHourRange,
    formatTime,
    getBaseDir,
    getNative,
    openSaveFolder,
    TreeData
} from "./utils";

const SOURCE_LABEL: Record<string, string> = { guild: "server", channel: "channel", group: "group", user: "user" };

type TopItem = { key: string; label: string; bytes: number; frames: number; };

function TopList({ title, icon, items, total }: { title: string; icon: "server" | "user"; items: TopItem[]; total: number; }) {
    const max = Math.max(1, ...items.map(i => i.bytes));
    return (
        <div className="vc-spc-box">
            <SectionHead icon={icon} tone="plain" title={title} />
            {!items.length && <div className="vc-spc-muted">No data yet</div>}
            {items.map(i => (
                <div key={i.key} className="vc-spc-top-row">
                    <Avatar name={i.label} id={i.key} />
                    <div className="m">
                        <div className="h">
                            <span title={i.label}>{i.label}</span>
                            <span className="vc-spc-muted">{formatBytes(i.bytes)} · {total ? Math.round(i.bytes / total * 100) : 0}%</span>
                        </div>
                        <div className="vc-spc-bar thin"><i style={{ width: `${Math.max(2, Math.round(i.bytes / max * 100))}%` }} /></div>
                        <div className="vc-spc-muted" style={{ fontSize: 12 }}>{i.frames} {i.frames === 1 ? "frame" : "frames"}</div>
                    </div>
                </div>
            ))}
        </div>
    );
}

export function Overview({ data, disk, error, onTab, onReload }: {
    data: TreeData | null;
    disk: DiskInfo | null;
    error: string | null;
    onTab: (t: "overview" | "tracking" | "gallery") => void;
    onReload: () => void;
}) {
    // Subscribed here rather than on the outer modal so only this tab re-renders on poll ticks
    const status = useCaptureStatus();
    const [cleanDays, setCleanDays] = useState(7);
    // Refresh memory stats every 5s while this tab is open
    const [, bump] = useState(0);
    useEffect(() => {
        const t = setInterval(() => bump(x => x + 1), 5000);
        return () => clearInterval(t);
    }, []);

    const used = data?.totalBytes ?? 0;
    const limit = getMaxTotalBytes();
    const pct = Math.min(100, Math.round(used / limit * 100));
    const barCls = pct >= 90 ? "crit" : pct >= 70 ? "warn" : "";

    const agg = useMemo(() => {
        const sessions = data?.sessions ?? [];
        const servers = new Map<string, TopItem>();
        const users = new Map<string, TopItem>();
        let frames = 0;
        for (const s of sessions) {
            frames += s.frameCount;
            const sv = servers.get(s.parts[0]) ?? { key: s.parts[0], label: s.guildLabel, bytes: 0, frames: 0 };
            sv.bytes += s.bytes; sv.frames += s.frameCount;
            servers.set(s.parts[0], sv);

            const uk = s.userId || s.parts[2];
            const us = users.get(uk) ?? { key: uk, label: s.meta?.userName ?? s.userLabel, bytes: 0, frames: 0 };
            us.bytes += s.bytes; us.frames += s.frameCount;
            users.set(uk, us);
        }
        const top = (m: Map<string, TopItem>) => [...m.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 6);
        return { frames, sessions: sessions.length, servers: top(servers), users: top(users) };
    }, [data]);

    const hourly = data?.hourly ?? new Array(24).fill(0);
    const hMax = Math.max(1, ...hourly);
    const hTotal = hourly.reduce((a, b) => a + b, 0);

    // Storage forecast: frames captured in the last 24h multiplied by average frame size
    const perDay = agg.frames ? hTotal * (used / agg.frames) : 0;
    const daysLeft = perDay > 0 ? Math.max(0, (limit - used) / perDay) : null;
    const forecast = perDay <= 0 ? null
        : `Captured ~${formatBytes(perDay)} over the last 24 hours. ${daysLeft! < 1
            ? "At this rate, the storage limit will be reached in less than a day."
            : daysLeft! > 365
                ? "At this rate, storage will last over a year."
                : `At this rate, the storage limit will be reached in about ${Math.round(daysLeft!)} days.`}`;

    // Sessions older than the selected threshold that can be deleted to free up space
    const stale = useMemo(() => {
        const cutoff = Date.now() - cleanDays * 86_400_000;
        const list = (data?.sessions ?? []).filter(x => x.lastMtimeMs < cutoff);
        return { list, bytes: list.reduce((a, x) => a + x.bytes, 0) };
    }, [data, cleanDays]);

    const askClean = () => {
        if (!stale.list.length) return;
        Alerts.show({
            title: "Delete old sessions?",
            body: `${stale.list.length} ${stale.list.length === 1 ? "session" : "sessions"} older than ${cleanDays} days (${formatBytes(stale.bytes)}) will be permanently deleted from disk.`,
            confirmText: "Delete",
            cancelText: "Cancel",
            onConfirm: async () => {
                const native = getNative();
                if (!native) return;
                let ok = 0, freed = 0;
                try {
                    const base = await getBaseDir();
                    for (const x of stale.list) {
                        const r = await native.deleteSession(base, x.parts);
                        if (r.ok) { ok++; freed += x.bytes; }
                    }
                    showToast(`Deleted ${ok} ${ok === 1 ? "session" : "sessions"}, freed ${formatBytes(freed)}.`, Toasts.Type.SUCCESS);
                } catch (e: any) {
                    showToast(`Failed to delete sessions: ${e?.message ?? e}`, Toasts.Type.FAILURE);
                }
                onReload();
            }
        });
    };
    const hourLabel = (i: number) => `${String(new Date(Date.now() - (23 - i) * 3600_000).getHours()).padStart(2, "0")}:00`;

    const c = status.counters;
    const heap: number | undefined = (performance as any)?.memory?.usedJSHeapSize;
    const efficiency = c.requests ? Math.round(c.saved / c.requests * 100) : 0;
    const pillCls = status.paused || status.pausedReason ? "pause" : status.sessions.length ? "rec" : "";

    return (
        <div>
            {/* ── status and quick actions ── */}
            <div className={`vc-spc-box vc-spc-hero ${pillCls}`}>
                <div className="vc-spc-hero-info">
                    <div className="vc-spc-hero-title"><i className="vc-spc-dot" />{statusLabel(status)}</div>
                    <div className="vc-spc-facts">
                        <div className="vc-spc-fact"><span>Polling</span><b>every {getIntervalSec()}s</b></div>
                        <div className="vc-spc-fact"><span>Mode</span><b>{settings.store.adaptivePolling ? "adaptive" : "constant"}</b></div>
                        <div className="vc-spc-fact"><span>Uptime</span><b>{formatDuration(Date.now() - c.startedAt)}</b></div>
                    </div>
                </div>
                <div className="vc-spc-hero-actions">
                    <button className={`vc-spc-btn${status.paused ? "" : " sec"}`} onClick={() => setPaused(!status.paused)}>
                        <Icon name={status.paused ? "play" : "pause"} size={14} />
                        {status.paused ? "Resume" : "Pause"}
                    </button>
                    <button
                        className="vc-spc-btn sec"
                        disabled={status.paused}
                        onClick={() => { captureNow(); showToast("Requesting frames from active streams...", Toasts.Type.MESSAGE); }}
                        title="Capture frames right now without waiting for the next poll"
                    >
                        <Icon name="camera" size={15} />Capture now
                    </button>
                    <button className="vc-spc-btn sec" onClick={() => openSaveFolder()}>
                        <Icon name="folder" size={15} />Folder
                    </button>
                    <button className="vc-spc-btn sec icon" onClick={onReload} title="Refresh data" aria-label="Refresh data">
                        <Icon name="refresh" size={15} />
                    </button>
                </div>
            </div>

            {error && <Note kind="err">{error}</Note>}
            {status.lastError && <Note kind="err">Last error: {status.lastError}</Note>}

            {/* ── empty state ── */}
            {data && !data.sessions.length && (
                <div className="vc-spc-box">
                    <Empty
                        icon="film"
                        title="Nothing recorded yet"
                        text={trackedCount() > 0
                            ? "Tracking is configured. Previews will appear as soon as someone starts streaming."
                            : "Select a server, voice channel, group chat, or user, and previews will be saved whenever they stream."}
                        action={
                            <button className="vc-spc-btn" onClick={() => onTab("tracking")}>
                                <Icon name="target" size={15} />Configure tracking
                            </button>
                        }
                    />
                </div>
            )}

            {/* ── active recordings ── */}
            {status.sessions.length > 0 && (
                <div className="vc-spc-box">
                    <SectionHead
                        icon="film"
                        tone="rec"
                        title="Currently Recording"
                        hint="Frames from the current hour are grouped into a single session"
                        count={status.sessions.length}
                    />
                    {status.sessions.map(s => {
                        const stateText = s.state === "no-preview" ? "no preview yet" : s.state === "error" ? "error" : s.state === "capped" ? "frame limit reached" : null;
                        return (
                            <div key={s.key} className="vc-spc-live-row">
                                <Avatar name={s.userName} id={s.userId} live />
                                <div className="vc-spc-live-main">
                                    <div className="vc-spc-live-name">
                                        <b>{s.userName}</b>
                                        {s.activity && <Chip icon="gamepad">{s.activity}</Chip>}
                                    </div>
                                    <div className="vc-spc-muted vc-spc-ell">{s.guildName} / {s.channelName}</div>
                                </div>
                                <div className="vc-spc-live-side">
                                    <div className="vc-spc-chips">
                                        {s.sources.map(src => <Chip key={src} accent>{SOURCE_LABEL[src] ?? src}</Chip>)}
                                        <Chip icon="clock" title="Hourly session: all frames from this hour are saved to one folder">{formatHourRange(s.hourStart)}</Chip>
                                    </div>
                                    <span><b>{s.frames}</b> {s.frames === 1 ? "frame" : "frames"}{s.lastFrameAt ? `, last at ${formatTime(s.lastFrameAt)}` : ""}</span>
                                    {stateText && <span className={`vc-spc-st ${s.state === "error" ? "err" : s.state === "capped" ? "warn" : ""}`}>{stateText}</span>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* ── storage ── */}
            <div className="vc-spc-box">
                <SectionHead icon="disk" tone={pct >= 90 ? "rec" : pct >= 70 ? "warn" : undefined} title="Storage" hint="Disk space used by saved frames">
                    <span className="vc-spc-count">{pct}%</span>
                </SectionHead>
                <div className={`vc-spc-bar ${barCls}`}><i style={{ width: `${pct}%` }} /></div>
                <div className="vc-spc-disk">
                    <div>
                        <span className="big">{formatBytes(used)}</span>{" "}
                        <span className="of">of {formatBytes(limit)} limit</span>
                    </div>
                    {disk?.freeBytes != null && (
                        <div className="r of">
                            free on disk: <b>{formatBytes(disk.freeBytes)}</b>{disk.totalBytes ? ` of ${formatBytes(disk.totalBytes)}` : ""}
                        </div>
                    )}
                </div>
                {forecast && <div className="vc-spc-forecast">{forecast}</div>}
                {!!data?.sessions.length && (
                    <div className="vc-spc-clean">
                        <span className="grow">Free up space: delete sessions older than</span>
                        <Segmented
                            label="Age of sessions to delete"
                            value={cleanDays}
                            onChange={setCleanDays}
                            options={[{ value: 3, label: "3d" }, { value: 7, label: "7d" }, { value: 30, label: "30d" }]}
                        />
                        <button className="vc-spc-btn danger sm" disabled={!stale.list.length} onClick={askClean}>
                            <Icon name="trash" size={14} />
                            {stale.list.length ? `Delete ${stale.list.length} (${formatBytes(stale.bytes)})` : "Nothing to delete"}
                        </button>
                    </div>
                )}
            </div>

            {/* ── key metrics ── */}
            <div className="vc-spc-box flush">
                <div className="vc-spc-stats">
                    <Stat icon="film" value={agg.sessions} label="sessions on disk" hint="One session equals one hour of a streamer's broadcast" />
                    <Stat icon="image" value={agg.frames} label="frames on disk" />
                    <Stat icon="layers" value={agg.frames ? formatBytes(used / agg.frames) : "N/A"} label="average frame size" />
                    <Stat icon="check" value={c.saved} label="saved this run" hint={`${formatBytes(c.savedBytes)} written`} />
                    <Stat icon="copy" value={c.duplicates + c.skippedSameUrl} label="duplicates skipped" hint={`identical frames: ${c.duplicates}; unchanged URL: ${c.skippedSameUrl}`} />
                    <Stat icon="download" value={formatBytes(c.downloadedBytes)} label="downloaded traffic" hint={`${c.downloads} downloads`} />
                </div>
            </div>

            {/* ── 24-hour activity ── */}
            <div className="vc-spc-box">
                <SectionHead icon="chart" title="Frames in the Last 24 Hours" hint="Each bar represents one hour">
                    <span className="vc-spc-count">{hTotal}</span>
                </SectionHead>
                <div className="vc-spc-chart">
                    {hourly.map((n: number, i: number) => (
                        <div
                            key={i}
                            className={`${n ? "" : "zero"}${i === hourly.length - 1 ? " now" : ""}`.trim()}
                            title={`${hourLabel(i)}: ${n} ${n === 1 ? "frame" : "frames"}`}
                            style={{ height: `${Math.max(3, Math.round(n / hMax * 100))}%` }}
                        />
                    ))}
                </div>
                <div className="vc-spc-axis">
                    <span>{hourLabel(0)}</span><span>{hourLabel(6)}</span><span>{hourLabel(12)}</span><span>{hourLabel(18)}</span><span>now</span>
                </div>
            </div>

            {/* ── top lists ── */}
            <div className="vc-spc-two">
                <TopList title="Top Servers by Storage" icon="server" items={agg.servers} total={used} />
                <TopList title="Top Streamers by Storage" icon="user" items={agg.users} total={used} />
            </div>

            {/* ── memory and diagnostics (collapsed by default) ── */}
            <details className="vc-spc-box vc-spc-tech">
                <summary>
                    <span className="vc-spc-tile plain"><Icon name="cpu" /></span>
                    <span className="vc-spc-ell" style={{ flex: 1 }}>
                        <span className="vc-spc-ttl">Memory & Diagnostics</span>{" "}
                        <span className="vc-spc-muted">{c.requests} requests, {c.errors} errors</span>
                    </span>
                    <Icon name="chevron" className="vc-spc-chev" />
                </summary>
                <div className="vc-spc-tech-body">
                    <dl className="vc-spc-kv">
                        <dt>On disk</dt><dd>{formatBytes(used)} (all plugin frames and metadata)</dd>
                        <dt>RAM: gallery cache</dt>
                        <dd>
                            ~{formatBytes(getImageCacheBytes())}, freed when the menu closes{" "}
                            <button className="vc-spc-btn sec sm" onClick={() => { clearImageCache(); bump(x => x + 1); }}>Clear</button>
                        </dd>
                        <dt>RAM: client JS heap</dt>
                        <dd>{typeof heap === "number" ? formatBytes(heap) : "N/A"} <span className="vc-spc-muted">(entire Discord client, not just this plugin)</span></dd>
                        <dt>Preview requests</dt><dd>{c.requests}; no preview: {c.noPreview}; 429 rate limits: {c.rateLimited}; errors: {c.errors}</dd>
                        <dt>Hit rate</dt><dd>{efficiency}% yielded a new frame</dd>
                        {c.pruned > 0 && <><dt>Auto-cleanup</dt><dd>deleted {c.pruned} {c.pruned === 1 ? "session" : "sessions"} ({formatBytes(c.prunedBytes)})</dd></>}
                    </dl>
                </div>
            </details>
        </div>
    );
}

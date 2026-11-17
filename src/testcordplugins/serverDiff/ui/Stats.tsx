/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GuildStore, Toasts, useEffect, useMemo, useState } from "@webpack/common";

import { clearLog, clearSnaps, exportAll, getLog, getMembers, getSnaps, importLog, storageEstimate, useEngine } from "../engine";
import { Batch, KIND_LABEL, KINDS } from "../types";
import { download, fmtDate, pickFile } from "../util";
import { Btn, cl, Select } from "./common";

function Bars({ data, labels, height = 70 }: { data: number[]; labels?: string[]; height?: number; }) {
    const max = Math.max(1, ...data);
    return (
        <div className={cl("bars")} style={{ height }}>
            {data.map((v, i) => (
                <div key={i} className={cl("bar-col")} title={`${labels?.[i] ?? i}: ${v}`}>
                    <div className={cl("bar")} style={{ height: `${(v / max) * 100}%`, opacity: v ? 1 : 0.15 }} />
                </div>
            ))}
        </div>
    );
}

function HBars({ rows }: { rows: [string, number][]; }) {
    const max = Math.max(1, ...rows.map(r => r[1]));
    return (
        <div className={cl("hbars")}>
            {rows.map(([n, v]) => (
                <div key={n} className={cl("hbar")}>
                    <span className={cl("hbar-name")} title={n}>{n}</span>
                    <div className={cl("hbar-track")}><div style={{ width: `${(v / max) * 100}%` }} /></div>
                    <span className={cl("hbar-val")}>{v}</span>
                </div>
            ))}
            {!rows.length && <span className={cl("muted")}>no data</span>}
        </div>
    );
}

export function Stats() {
    useEngine();
    const log = getLog();
    const [guild, setGuild] = useState("all");
    const [members, setMembers] = useState<[number, number][]>([]);

    useEffect(() => {
        if (guild === "all") { setMembers([]); return; }
        void getMembers(guild).then(m => setMembers([...m]));
    }, [guild]);

    const data = useMemo(() => {
        const bs = log.filter(b => guild === "all" || b.guildId === guild);
        const changes = bs.flatMap(b => b.changes.map(c => ({ c, b })));
        const byKind = KINDS.map(k => [KIND_LABEL[k], changes.filter(x => x.c.kind === k).length] as [string, number]);
        const hours = Array(24).fill(0);
        for (const { b } of changes) hours[new Date(b.ts).getHours()]++;
        const days = Array(14).fill(0);
        const dayLabels: string[] = [];
        const startOfToday = new Date().setHours(0, 0, 0, 0);
        for (let i = 13; i >= 0; i--) dayLabels.push(new Date(startOfToday - i * 864e5).toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" }));
        for (const { b } of changes) {
            const d = Math.floor((startOfToday + 864e5 - b.ts) / 864e5);
            if (d >= 0 && d < 14) days[13 - d]++;
        }
        const actors = new Map<string, number>();
        for (const { c } of changes) if (c.actor) actors.set(c.actor.name, (actors.get(c.actor.name) ?? 0) + 1);
        const servers = new Map<string, number>();
        for (const { b } of changes) servers.set(GuildStore.getGuild(b.guildId)?.name ?? b.guildName, (servers.get(GuildStore.getGuild(b.guildId)?.name ?? b.guildName) ?? 0) + 1);
        const danger = changes.filter(x => x.c.severity === "danger").length;
        return {
            total: changes.length, batches: bs.length, danger, byKind, hours, days, dayLabels,
            actors: [...actors].sort((a, b) => b[1] - a[1]).slice(0, 8),
            servers: [...servers].sort((a, b) => b[1] - a[1]).slice(0, 8)
        };
    }, [log, guild]);

    const guildsInLog = [...new Map(log.map(b => [b.guildId, b.guildName]))];

    return (
        <div className={cl("pane")}>
            <div className={cl("filters")}>
                <Select value={guild} onChange={setGuild}>
                    <option value="all">All servers</option>
                    {guildsInLog.map(([id, n]) => <option key={id} value={id}>{GuildStore.getGuild(id)?.name ?? n}</option>)}
                </Select>
            </div>

            <div className={cl("kpis")}>
                <div className={cl("kpi")}><b>{data.total}</b><span>changes</span></div>
                <div className={cl("kpi")}><b>{data.batches}</b><span>batches</span></div>
                <div className={cl("kpi", "kpi-danger")}><b>{data.danger}</b><span>critical</span></div>
            </div>

            <div className={cl("grid2")}>
                <div className={cl("panel")}>
                    <div className={cl("panel-title")}>Activity (last 14 days)</div>
                    <Bars data={data.days} labels={data.dayLabels} />
                </div>
                <div className={cl("panel")}>
                    <div className={cl("panel-title")}>Changes by hour of day</div>
                    <Bars data={data.hours} labels={data.hours.map((_, i) => `${i}:00`)} />
                </div>
                <div className={cl("panel")}>
                    <div className={cl("panel-title")}>By category</div>
                    <HBars rows={data.byKind} />
                </div>
                <div className={cl("panel")}>
                    <div className={cl("panel-title")}>{guild === "all" ? "Most active servers" : "Top actors"}</div>
                    <HBars rows={guild === "all" ? data.servers : data.actors} />
                </div>
                {guild === "all" && (
                    <div className={cl("panel")}>
                        <div className={cl("panel-title")}>Top actors (from audit log)</div>
                        <HBars rows={data.actors} />
                    </div>
                )}
                {guild !== "all" && (
                    <div className={cl("panel")}>
                        <div className={cl("panel-title")}>Member count</div>
                        <MembersChart points={members} />
                    </div>
                )}
            </div>
        </div>
    );
}

function MembersChart({ points }: { points: [number, number][]; }) {
    if (points.length < 2) return <span className={cl("muted")}>Not enough data yet: points are recorded roughly every 30 minutes.</span>;
    const w = 320, h = 80;
    const t0 = points[0][0], t1 = points[points.length - 1][0];
    const vs = points.map(p => p[1]);
    const lo = Math.min(...vs), hi = Math.max(...vs, lo + 1);
    const path = points.map(([t, v], i) => `${i ? "L" : "M"}${(((t - t0) / Math.max(1, t1 - t0)) * w).toFixed(1)},${(h - ((v - lo) / (hi - lo)) * (h - 6) - 3).toFixed(1)}`).join(" ");
    return (
        <div>
            <svg viewBox={`0 0 ${w} ${h}`} className={cl("spark")}><path d={path} fill="none" stroke="var(--brand-500, #5865f2)" strokeWidth="2" /></svg>
            <div className={cl("muted")}>{lo} → {vs[vs.length - 1]} · since {fmtDate(t0)}</div>
        </div>
    );
}

/* ====================================================================== */
export function DataTab() {
    useEngine();
    const [bytes, setBytes] = useState<number | null>(null);
    const [guild, setGuild] = useState("");
    const log = getLog();

    useEffect(() => { void storageEstimate().then(setBytes); }, [log.length]);
    const toast = (message: string, type: string = Toasts.Type.SUCCESS) => Toasts.show({ id: Toasts.genId(), message, type });

    const markdown = () => {
        const lines: string[] = [`# ServerDiff Report (${new Date().toLocaleString(undefined)})`, ""];
        const byGuild = new Map<string, Batch[]>();
        for (const b of log) (byGuild.get(b.guildName) ?? byGuild.set(b.guildName, []).get(b.guildName)!).push(b);
        for (const [name, bs] of byGuild) {
            lines.push(`## ${name}`, "");
            for (const b of bs) {
                lines.push(`### ${fmtDate(b.ts)}`);
                for (const c of b.changes) {
                    lines.push(`- **[${c.severity}]** ${c.summary}${c.actor ? ` - _${c.actor.name}_` : ""}`);
                    for (const f of c.fields) lines.push(`  - ${f.label}: ${f.from ?? ""}${f.from !== undefined && f.to !== undefined ? " → " : ""}${f.to ?? ""}`);
                }
                lines.push("");
            }
        }
        return lines.join("\n");
    };

    const guildsInLog = [...new Map(log.map(b => [b.guildId, b.guildName]))];

    return (
        <div className={cl("pane")}>
            <div className={cl("panel")}>
                <div className={cl("panel-title")}>Export</div>
                <div className={cl("btnrow")}>
                    <Btn onClick={() => { download(`serverdiff-${Date.now()}.json`, JSON.stringify(exportAll(), null, 1)); toast("JSON export downloaded"); }}>Feed + settings (JSON)</Btn>
                    <Btn onClick={() => { download(`serverdiff-report-${Date.now()}.md`, markdown(), "text/markdown"); toast("Report saved"); }}>Readable report (Markdown)</Btn>
                    <Btn onClick={() => { void navigator.clipboard.writeText(markdown()); toast("Report copied"); }}>Copy report</Btn>
                </div>
                <div className={cl("btnrow")}>
                    <Select value={guild} onChange={setGuild}>
                        <option value="">Server snapshots…</option>
                        {GuildStore.getGuildIds().map(id => <option key={id} value={id}>{GuildStore.getGuild(id)?.name}</option>)}
                    </Select>
                    <Btn disabled={!guild} onClick={async () => { download(`serverdiff-snapshots-${guild}.json`, JSON.stringify(await getSnaps(guild))); toast("Snapshots saved"); }}>Export snapshots</Btn>
                </div>
            </div>

            <div className={cl("panel")}>
                <div className={cl("panel-title")}>Import</div>
                <div className={cl("btnrow")}>
                    <Btn onClick={async () => {
                        const txt = await pickFile();
                        if (!txt) return;
                        try {
                            const j = JSON.parse(txt);
                            const n = importLog(Array.isArray(j) ? j : j.log ?? []);
                            toast(`Imported entries: ${n}`);
                        } catch { toast("Failed to read file", Toasts.Type.FAILURE); }
                    }}>Import feed (JSON)</Btn>
                </div>
                <div className={cl("muted")}>Duplicate IDs are skipped; your existing feed is preserved.</div>
            </div>

            <div className={cl("panel")}>
                <div className={cl("panel-title")}>Storage</div>
                <div className={cl("muted")}>Estimated usage: {bytes == null ? "…" : (bytes / 1024 / 1024).toFixed(2) + " MB"} · feed entries: {log.length} · servers in feed: {guildsInLog.length}</div>
                <div className={cl("btnrow")}>
                    <Btn kind="danger" onClick={() => clearLog()}>Clear feed</Btn>
                    <Btn kind="danger" onClick={() => void clearSnaps()}>Reset all snapshots</Btn>
                </div>
                <div className={cl("muted")}>After resetting snapshots, the next scan will create a fresh baseline without logging changes.</div>
            </div>
        </div>
    );
}

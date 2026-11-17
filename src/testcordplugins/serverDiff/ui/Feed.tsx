/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GuildStore, useMemo, useState } from "@webpack/common";

import { sevRank } from "../diff";
import { deleteBatch, getLog, markRead, useEngine } from "../engine";
import { Batch, Change, Kind, KIND_LABEL, KINDS, SOURCE_LABEL } from "../types";
import { fmtDate, fmtRel } from "../util";
import { Btn, ChangeList, Chip, cl, confirmRevert, Empty, GuildIcon, Select } from "./common";

const RANGE: Record<string, number> = { all: Infinity, "1h": 36e5, "24h": 864e5, "7d": 6048e5 };

export function Feed({ initialGuild, onCompare }: {
    initialGuild?: string;
    onCompare(gid: string, a: number, b: number): void;
}) {
    useEngine();
    const log = getLog();
    const [guild, setGuild] = useState(initialGuild ?? "all");
    const [kinds, setKinds] = useState<Set<Kind>>(new Set());
    const [sev, setSev] = useState("all");
    const [range, setRange] = useState("all");
    const [q, setQ] = useState("");
    const [onlyUnread, setOnlyUnread] = useState(false);
    const [limit, setLimit] = useState(30);

    const guildsInLog = useMemo(() => {
        const m = new Map<string, string>();
        for (const b of log) m.set(b.guildId, b.guildName);
        return [...m];
    }, [log]);

    const rows = useMemo(() => {
        const now = Date.now();
        const needle = q.trim().toLowerCase();
        const pass = (c: Change) => {
            if (kinds.size && !kinds.has(c.kind)) return false;
            if (sev === "warn" && sevRank(c.severity) < 1) return false;
            if (sev === "danger" && sevRank(c.severity) < 2) return false;
            if (!needle) return true;
            return [c.summary, c.targetName, c.subjectName, c.actor?.name, ...c.fields.map(f => `${f.label} ${f.from ?? ""} ${f.to ?? ""}`)]
                .some(s => s && s.toLowerCase().includes(needle));
        };
        return log
            .filter(b => (guild === "all" || b.guildId === guild) && now - b.ts <= RANGE[range] && (!onlyUnread || !b.read))
            .map(b => ({ b, changes: b.changes.filter(pass) }))
            .filter(x => x.changes.length);
    }, [log, guild, kinds, sev, range, q, onlyUnread]);

    const unread = log.filter(b => !b.read).length;
    const toggleKind = (k: Kind) => setKinds(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

    return (
        <div className={cl("pane")}>
            <div className={cl("filters")}>
                <input className={cl("input")} placeholder="Search channel, role, author, permission…" value={q} onChange={e => setQ(e.currentTarget.value)} />
                <Select value={guild} onChange={setGuild} title="Server">
                    <option value="all">All servers</option>
                    {guildsInLog.map(([id, n]) => <option key={id} value={id}>{GuildStore.getGuild(id)?.name ?? n}</option>)}
                </Select>
                <Select value={range} onChange={setRange} title="Time range">
                    <option value="all">All time</option>
                    <option value="1h">Past hour</option>
                    <option value="24h">Past 24 hours</option>
                    <option value="7d">Past 7 days</option>
                </Select>
                <Select value={sev} onChange={setSev} title="Severity">
                    <option value="all">All severities</option>
                    <option value="warn">Important &amp; critical</option>
                    <option value="danger">Critical only</option>
                </Select>
            </div>
            <div className={cl("chips")}>
                {KINDS.map(k => <Chip key={k} active={kinds.has(k)} onClick={() => toggleKind(k)}>{KIND_LABEL[k]}</Chip>)}
                <span className={cl("spacer")} />
                <Chip active={onlyUnread} onClick={() => setOnlyUnread(v => !v)}>Unread ({unread})</Chip>
                <Btn kind="ghost" disabled={!unread} onClick={() => markRead("all")}>Mark all read</Btn>
            </div>

            {rows.length === 0 ? (
                <Empty icon="🕰" title={log.length ? "Nothing found" : "All quiet so far"}
                    text={log.length ? "Try adjusting your filters." : "Once changes happen on your monitored servers, they will show up here."} />
            ) : (
                <div className={cl("list")}>
                    {rows.slice(0, limit).map(({ b, changes }) => (
                        <BatchCard key={b.id} b={b} changes={changes} onCompare={onCompare} />
                    ))}
                    {rows.length > limit && <div className={cl("more")}><Btn onClick={() => setLimit(l => l + 30)}>Show more ({rows.length - limit})</Btn></div>}
                </div>
            )}
        </div>
    );
}

function BatchCard({ b, changes, onCompare }: { b: Batch; changes: Change[]; onCompare(gid: string, a: number, b: number): void; }) {
    const [open, setOpen] = useState(!b.read);
    const ops = b.changes.flatMap(c => c.revert ?? []);
    const top = b.changes.some(c => c.severity === "danger") ? "danger" : b.changes.some(c => c.severity === "warn") ? "warn" : "info";

    return (
        <div className={cl("card", `card-${top}`, !b.read && "card-unread")}>
            <div className={cl("card-head")} onClick={() => { setOpen(o => !o); if (!b.read) markRead([b.id]); }}>
                <GuildIcon guildId={b.guildId} />
                <div className={cl("card-title")}>
                    <div className={cl("card-name")}>
                        {!b.read && <span className={cl("dot")} />}
                        {GuildStore.getGuild(b.guildId)?.name ?? b.guildName}
                        <span className={cl("count")}>{changes.length === b.changes.length ? b.changes.length : `${changes.length} of ${b.changes.length}`}</span>
                    </div>
                    <div className={cl("card-sub")} title={fmtDate(b.ts)}>
                        {fmtRel(b.ts)} · {SOURCE_LABEL[b.source]}{b.note && b.source !== "revert" ? ` · ${b.note}` : ""}
                    </div>
                </div>
                <span className={cl("chev", open && "chev-open")}>›</span>
            </div>

            {!open && (
                <div className={cl("card-preview")}>
                    {changes.slice(0, 2).map(c => <div key={c.id}>{c.summary}</div>)}
                    {changes.length > 2 && <div className={cl("muted")}>…and {changes.length - 2} more</div>}
                </div>
            )}

            {open && (
                <>
                    <ChangeList changes={changes} guildId={b.guildId} />
                    <div className={cl("card-foot")}>
                        <Btn kind="ghost" onClick={() => onCompare(b.guildId, b.prevTs, b.ts)}>Compare snapshots</Btn>
                        {ops.length > 1 && <Btn kind="ghost" onClick={() => void confirmRevert(b.guildId, ops, `All changes in batch (${b.changes.length})`)}>Revert all</Btn>}
                        {!b.read && <Btn kind="ghost" onClick={() => markRead([b.id])}>Mark read</Btn>}
                        <span className={cl("spacer")} />
                        <Btn kind="ghost" onClick={() => deleteBatch(b.id)}>Delete entry</Btn>
                    </div>
                </>
            )}
        </div>
    );
}

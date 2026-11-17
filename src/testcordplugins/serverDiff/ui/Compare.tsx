/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GuildStore, useEffect, useMemo, useState } from "@webpack/common";

import { chTitle, diffSnapshots } from "../diff";
import { getSnaps, useEngine } from "../engine";
import { takeSnapshot } from "../snapshot";
import { Change, ChannelSnap, Snapshot } from "../types";
import { fmtDate } from "../util";
import { Btn, ChangeList, Chip, cl, Empty, Select } from "./common";

const NOW = "now";

export function Compare({ initial }: { initial?: { guildId: string; a: number; b: number; }; }) {
    useEngine();
    const guilds = GuildStore.getGuildIds().map(id => ({ id, name: GuildStore.getGuild(id)?.name ?? id }))
        .sort((x, y) => x.name.localeCompare(y.name));
    const [gid, setGid] = useState(initial?.guildId ?? guilds[0]?.id ?? "");
    const [snaps, setSnaps] = useState<Snapshot[]>([]);
    const [selA, setSelA] = useState<string>(initial ? String(initial.a) : "");
    const [selB, setSelB] = useState<string>(initial ? String(initial.b) : NOW);
    const [view, setView] = useState<"changes" | "tree">("changes");
    const [tick, setTick] = useState(0);

    useEffect(() => {
        let alive = true;
        if (!gid) return;
        getSnaps(gid).then(list => {
            if (!alive) return;
            setSnaps([...list]);
            if (!initial || initial.guildId !== gid) {
                setSelA(list.length ? String(list[Math.max(0, list.length - 2)].ts) : "");
                setSelB(NOW);
            }
        });
        return () => { alive = false; };
    }, [gid, tick]);

    const pick = (v: string): Snapshot | null => (v === NOW ? takeSnapshot(gid) : snaps.find(s => String(s.ts) === v) ?? null);
    const A = useMemo(() => (selA ? pick(selA) : null), [selA, snaps, gid]);
    const B = useMemo(() => pick(selB), [selB, snaps, gid, tick]);
    const changes = useMemo(() => (A && B ? diffSnapshots(A, B) : []), [A, B]);

    return (
        <div className={cl("pane")}>
            <div className={cl("filters")}>
                <Select value={gid} onChange={v => { setGid(v); }} title="Server">
                    {guilds.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                </Select>
                <Select value={selA} onChange={setSelA} title="Before">
                    <option value="">Select "Before" snapshot</option>
                    {snaps.map(s => <option key={s.ts} value={String(s.ts)}>Before: {fmtDate(s.ts)}</option>)}
                </Select>
                <Select value={selB} onChange={setSelB} title="After">
                    <option value={NOW}>After: Now</option>
                    {snaps.map(s => <option key={s.ts} value={String(s.ts)}>After: {fmtDate(s.ts)}</option>)}
                </Select>
                <Btn onClick={() => setTick(t => t + 1)}>Refresh</Btn>
            </div>
            <div className={cl("chips")}>
                <Chip active={view === "changes"} onClick={() => setView("changes")}>Change list ({changes.length})</Chip>
                <Chip active={view === "tree"} onClick={() => setView("tree")}>Before / After tree</Chip>
                <span className={cl("spacer")} />
                <span className={cl("muted")}>Saved snapshots: {snaps.length}</span>
            </div>

            {!A || !B ? (
                <Empty icon="🧭" title="Select two snapshots"
                    text={snaps.length < 2 ? "Snapshots are saved whenever a server changes. Wait for changes or click \"Snapshot now\" in the Servers tab." : "Choose both a \"Before\" and an \"After\" state."} />
            ) : view === "changes" ? (
                changes.length ? <ChangeList changes={changes} guildId={gid} /> : <Empty icon="✓" title="No differences" text="These two snapshots are identical." />
            ) : (
                <Tree a={A} b={B} changes={changes} />
            )}
        </div>
    );
}

type St = "same" | "added" | "removed" | "changed";

function Tree({ a, b, changes }: { a: Snapshot; b: Snapshot; changes: Change[]; }) {
    const { cats, orphans, roles } = useMemo(() => {
        const added = new Set<string>(), removed = new Set<string>(), changed = new Set<string>();
        for (const c of changes) {
            if (c.kind === "channel" && c.channelId) (c.action === "create" ? added : c.action === "delete" ? removed : changed).add(c.channelId);
            if (c.kind === "permission" && c.channelId) changed.add(c.channelId);
        }
        const all = new Map<string, { c: ChannelSnap; st: St; }>();
        for (const c of Object.values(b.channels)) all.set(c.id, { c, st: added.has(c.id) ? "added" : changed.has(c.id) ? "changed" : "same" });
        for (const c of Object.values(a.channels)) if (!b.channels[c.id]) all.set(c.id, { c, st: "removed" });

        const items = [...all.values()].sort((x, y) => x.c.position - y.c.position || (x.c.id < y.c.id ? -1 : 1));
        const catList = items.filter(i => i.c.type === 4);
        const byParent = (pid: string | null) => items.filter(i => i.c.type !== 4 && (i.c.parentId ?? null) === pid);
        const roleRows = [...new Set([...Object.keys(a.roles), ...Object.keys(b.roles)])].map(id => {
            const r = b.roles[id] ?? a.roles[id];
            const st: St = !a.roles[id] ? "added" : !b.roles[id] ? "removed"
                : changes.some(c => c.kind === "role" && c.targetId === id) ? "changed" : "same";
            return { r, st };
        }).sort((x, y) => y.r.position - x.r.position);
        return {
            cats: catList.map(c => ({ ...c, kids: byParent(c.c.id) })),
            orphans: byParent(null),
            roles: roleRows
        };
    }, [a, b, changes]);

    const row = (c: ChannelSnap, st: St, indent = false) => (
        <div key={c.id} className={cl("tree-row", `st-${st}`, indent && "tree-indent")}>
            <span>{chTitle(c)}</span>
            {c.hidden && <span className={cl("tag")}>hidden</span>}
            {st !== "same" && <span className={cl("tag", `tag-${st}`)}>{st === "added" ? "new" : st === "removed" ? "deleted" : "updated"}</span>}
        </div>
    );

    return (
        <div className={cl("tree")}>
            <div className={cl("tree-col")}>
                <div className={cl("tree-title")}>Channels</div>
                {orphans.map(o => row(o.c, o.st))}
                {cats.map(cat => (
                    <div key={cat.c.id}>
                        {row(cat.c, cat.st)}
                        {cat.kids.map(k => row(k.c, k.st, true))}
                    </div>
                ))}
            </div>
            <div className={cl("tree-col")}>
                <div className={cl("tree-title")}>Roles</div>
                {roles.map(({ r, st }) => (
                    <div key={r.id} className={cl("tree-row", `st-${st}`)}>
                        <span className={cl("swatch")} style={{ background: r.color ? "#" + r.color.toString(16).padStart(6, "0") : "var(--text-muted)" }} />
                        <span>{r.name}</span>
                        {st !== "same" && <span className={cl("tag", `tag-${st}`)}>{st === "added" ? "new" : st === "removed" ? "deleted" : "updated"}</span>}
                    </div>
                ))}
            </div>
        </div>
    );
}

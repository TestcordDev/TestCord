/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelStore, GuildStore, useMemo, useState } from "@webpack/common";

import {
    addFocus, bulkEnable, clearLog, clearSnaps, getCfg, getGuildCfg, getLog, getSnaps, isMonitored, removeFocus,
    scan, setGuildCfg, setKind, useEngine
} from "../engine";
import { KIND_LABEL, KINDS } from "../types";
import { fmtRel } from "../util";
import { Btn, Chip, cl, GuildIcon, Select, Toggle } from "./common";

export function Servers() {
    const ver = useEngine();
    const [q, setQ] = useState("");
    const [openId, setOpenId] = useState<string | null>(null);
    const [counts, setCounts] = useState<Record<string, number>>({});

    const guilds = useMemo(() => GuildStore.getGuildIds()
        .map(id => ({ id, name: GuildStore.getGuild(id)?.name ?? id }))
        .sort((a, b) => a.name.localeCompare(b.name)), [ver]);
    const shown = guilds.filter(g => g.name.toLowerCase().includes(q.trim().toLowerCase()));
    const log = getLog();
    void getCfg();

    const loadCount = async (id: string) => {
        const n = (await getSnaps(id)).length;
        setCounts(c => ({ ...c, [id]: n }));
    };

    return (
        <div className={cl("pane")}>
            <div className={cl("filters")}>
                <input className={cl("input")} placeholder="Find a server…" value={q} onChange={e => setQ(e.currentTarget.value)} />
                <Btn onClick={() => void bulkEnable(true)}>Monitor all</Btn>
                <Btn onClick={() => void bulkEnable(false)}>Disable all</Btn>
            </div>

            <div className={cl("list")}>
                {shown.map(g => {
                    const cfg = getGuildCfg(g.id);
                    const mon = isMonitored(g.id);
                    const last = log.find(b => b.guildId === g.id);
                    const open = openId === g.id;
                    return (
                        <div key={g.id} className={cl("srv", !mon && "srv-off")}>
                            <div className={cl("srv-head")}>
                                <GuildIcon guildId={g.id} size={32} />
                                <div className={cl("srv-name")}>
                                    <div>{g.name}</div>
                                    <div className={cl("muted")}>{last ? `last change ${fmtRel(last.ts)}` : "no changes recorded"}</div>
                                </div>
                                <Toggle value={mon} onChange={v => void setGuildCfg(g.id, { enabled: v })} title="Monitor server" />
                                <Btn kind="ghost" onClick={() => { setOpenId(open ? null : g.id); void loadCount(g.id); }}>{open ? "Collapse" : "Configure"}</Btn>
                            </div>

                            {open && (
                                <div className={cl("srv-body")}>
                                    <div className={cl("srv-line")}>
                                        <span>Track:</span>
                                        <div className={cl("chips")}>
                                            {KINDS.map(k => (
                                                <Chip key={k} active={cfg.kinds?.[k] !== false} onClick={() => void setKind(g.id, k, cfg.kinds?.[k] === false)}>{KIND_LABEL[k]}</Chip>
                                            ))}
                                        </div>
                                    </div>
                                    <div className={cl("srv-line")}>
                                        <span>Silent mode (record to feed without sound or banners)</span>
                                        <Toggle value={!!cfg.mute} onChange={v => void setGuildCfg(g.id, { mute: v })} />
                                    </div>
                                    <FocusEditor gid={g.id} />
                                    <div className={cl("srv-line")}>
                                        <span className={cl("muted")}>Saved snapshots: {counts[g.id] ?? "…"}</span>
                                        <span className={cl("spacer")} />
                                        <Btn onClick={async () => { await scan("manual", [g.id]); void loadCount(g.id); }}>Snapshot now</Btn>
                                        <Btn kind="danger" onClick={async () => { await clearSnaps(g.id); void loadCount(g.id); }}>Reset snapshots</Btn>
                                        <Btn kind="danger" onClick={() => clearLog(g.id)}>Clear server feed</Btn>
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function FocusEditor({ gid }: { gid: string; }) {
    const cfg = getGuildCfg(gid);
    const [type, setType] = useState<"role" | "channel">("role");
    const [pick, setPick] = useState("");

    const options = useMemo(() => {
        if (type === "role") {
            const roles: any = (GuildStore as any).getRoles?.(gid) ?? {};
            return Object.values(roles).filter((r: any) => r.id !== gid).sort((a: any, b: any) => b.position - a.position)
                .map((r: any) => ({ id: r.id, name: `@${r.name}` }));
        }
        const chs: any = (ChannelStore as any).getMutableGuildChannelsForGuild?.(gid) ?? {};
        return Object.values(chs).filter((c: any) => c.type !== 11 && c.type !== 12 && c.type !== 10)
            .sort((a: any, b: any) => a.position - b.position).map((c: any) => ({ id: c.id, name: `${c.type === 4 ? "📁" : c.type === 2 ? "🔊" : "#"} ${c.name}` }));
    }, [type, gid]);

    return (
        <div className={cl("srv-line", "srv-focus")}>
            <span title="Any change to watched items triggers a critical alert, even if the server is muted">★ Watchlist</span>
            <div className={cl("chips")}>
                {(cfg.focus ?? []).map(f => (
                    <Chip key={f.id} active onClick={() => void removeFocus(gid, f.id)} title="Click to remove">{f.name} ✕</Chip>
                ))}
                {!cfg.focus?.length && <span className={cl("muted")}>none selected</span>}
            </div>
            <div className={cl("focus-add")}>
                <Select value={type} onChange={v => { setType(v as any); setPick(""); }}>
                    <option value="role">Role</option>
                    <option value="channel">Channel</option>
                </Select>
                <Select value={pick} onChange={setPick}>
                    <option value="">Select item...</option>
                    {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                </Select>
                <Btn disabled={!pick} onClick={() => {
                    const o = options.find(x => x.id === pick);
                    if (o) void addFocus(gid, { type, id: o.id, name: o.name });
                    setPick("");
                }}>Add</Btn>
            </div>
        </div>
    );
}

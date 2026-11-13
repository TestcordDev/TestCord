/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@api/Styles";
import { Alerts, ChannelStore, GuildStore, NavigationRouter, Toasts, useMemo, useState } from "@webpack/common";

import { markSelfAction, scan } from "../engine";
import { runReverts } from "../revert";
import { Change, KIND_ICON, RevertOp } from "../types";

export const cl = classNameFactory("vc-sd-");

/* ---------- small building blocks ---------- */
export function GuildIcon({ guildId, size = 28 }: { guildId: string; size?: number; }) {
    const g: any = GuildStore.getGuild(guildId);
    const style = { width: size, height: size, fontSize: Math.round(size * 0.4) };
    if (g?.icon) {
        return <img className={cl("gicon")} style={style} src={`https://cdn.discordapp.com/icons/${guildId}/${g.icon}.png?size=${size > 40 ? 128 : 64}`} alt="" />;
    }
    const letters = String(g?.name ?? "?").split(/\s+/).map(w => w[0]).join("").slice(0, 3);
    return <div className={cl("gicon", "gicon-fallback")} style={style}>{letters}</div>;
}

export function Toggle({ value, onChange, title }: { value: boolean; onChange(v: boolean): void; title?: string; }) {
    return (
        <button type="button" role="switch" aria-checked={value} title={title}
            className={cl("toggle", value && "toggle-on")} onClick={() => onChange(!value)}>
            <span />
        </button>
    );
}

export function Btn({ children, onClick, kind, disabled, title }: {
    children: any; onClick?(): void; kind?: "primary" | "danger" | "ghost"; disabled?: boolean; title?: string;
}) {
    return (
        <button type="button" className={cl("btn", kind && `btn-${kind}`)} disabled={disabled} title={title} onClick={onClick}>
            {children}
        </button>
    );
}

export function Chip({ active, onClick, children, title }: { active?: boolean; onClick?(): void; children: any; title?: string; }) {
    return <button type="button" title={title} className={cl("chip", active && "chip-on")} onClick={onClick}>{children}</button>;
}

export function Empty({ icon, title, text }: { icon: string; title: string; text?: string; }) {
    return (
        <div className={cl("empty")}>
            <div className={cl("empty-icon")}>{icon}</div>
            <div className={cl("empty-title")}>{title}</div>
            {text && <div className={cl("empty-text")}>{text}</div>}
        </div>
    );
}

export function Select({ value, onChange, children, title }: { value: string; onChange(v: string): void; children: any; title?: string; }) {
    return <select className={cl("select")} value={value} title={title} onChange={e => onChange(e.currentTarget.value)}>{children}</select>;
}

export function Actor({ a }: { a?: Change["actor"]; }) {
    if (!a) return null;
    return (
        <span className={cl("actor")} title={`Changed by (from audit log) · ${a.id}`}>
            {a.avatar && <img src={a.avatar} alt="" />}
            {a.name}
        </span>
    );
}

/* ---------- revert flow ---------- */
export function confirmRevert(guildId: string, ops: RevertOp[], label: string) {
    return new Promise<void>(resolve => {
        Alerts.show({
            title: "Revert changes?",
            body: (
                <div>
                    <div>{label}</div>
                    <div style={{ marginTop: 8, opacity: 0.75 }}>
                        ServerDiff will send {ops.length} request{ops.length === 1 ? "" : "s"} to the Discord API on your behalf.
                        You need the appropriate server permissions, and recreated channels or roles will receive new IDs.
                    </div>
                </div>
            ),
            confirmText: "Revert",
            cancelText: "Cancel",
            onConfirm: async () => {
                markSelfAction(guildId, 45000);
                const toast = (m: string, type: string = Toasts.Type.MESSAGE) => Toasts.show({ id: Toasts.genId(), message: m, type });
                toast(`ServerDiff: reverting (${ops.length})…`);
                const r = await runReverts(guildId, ops);
                toast(
                    r.failed ? `ServerDiff: ${r.ok} succeeded, ${r.failed} failed: ${r.errors[0]}` : `ServerDiff: reverted (${r.ok})`,
                    r.failed ? Toasts.Type.FAILURE : Toasts.Type.SUCCESS
                );
                setTimeout(() => void scan("revert", [guildId]), 2500);
                resolve();
            },
            onCancel: () => resolve()
        });
    });
}

/* ---------- change rows ---------- */
const ACTION: Record<Change["action"], string> = { create: "created", delete: "deleted", update: "updated" };

export function ChangeRow({ c, guildId }: { c: Change; guildId: string; }) {
    const [open, setOpen] = useState(false);
    const channelAlive = c.channelId && ChannelStore.getChannel(c.channelId);
    const rows = c.fields.length;

    return (
        <div className={cl("row", `sev-${c.severity}`, c.focus && "row-focus")}>
            <div className={cl("row-main")} onClick={() => rows && setOpen(o => !o)} style={{ cursor: rows ? "pointer" : "default" }}>
                <span className={cl("kind")}>{KIND_ICON[c.kind]}</span>
                <span className={cl("action", `action-${c.action}`)}>{ACTION[c.action]}</span>
                <span className={cl("summary")}>{c.summary}</span>
                {c.focus && <span className={cl("tag", "tag-focus")} title="Watched item">★ watched</span>}
                {c.hidden && <span className={cl("tag")} title="This channel is hidden from you">hidden</span>}
                <Actor a={c.actor} />
                {rows > 0 && <span className={cl("chev", open && "chev-open")}>›</span>}
            </div>
            {open && (
                <div className={cl("fields")}>
                    {c.fields.map((f, i) => (
                        <div key={i} className={cl("field")}>
                            <span className={cl("field-label")}>{f.label}</span>
                            {f.from !== undefined && <span className={cl("from")}>{f.from}</span>}
                            {f.from !== undefined && f.to !== undefined && <span className={cl("arrow")}>→</span>}
                            {f.to !== undefined && <span className={cl("to")}>{f.to}</span>}
                        </div>
                    ))}
                </div>
            )}
            <div className={cl("row-actions")}>
                {channelAlive && (
                    <Btn kind="ghost" title="Go to channel" onClick={() => NavigationRouter.transitionTo(`/channels/${guildId}/${c.channelId}`)}>Jump</Btn>
                )}
                {c.revert && <Btn kind="ghost" title="Restore previous state" onClick={() => void confirmRevert(guildId, c.revert!, c.summary)}>Revert</Btn>}
                <Btn kind="ghost" title="Copy description" onClick={() => {
                    const text = [c.summary, ...c.fields.map(f => `  ${f.label}: ${f.from ?? ""}${f.from !== undefined && f.to !== undefined ? " → " : ""}${f.to ?? ""}`)].join("\n");
                    void navigator.clipboard.writeText(text);
                    Toasts.show({ id: Toasts.genId(), message: "Copied", type: Toasts.Type.SUCCESS });
                }}>Copy</Btn>
            </div>
        </div>
    );
}

/* ---------- grouping: many overwrite changes of one subject collapse into a single row ---------- */
type Group = { key: string; items: Change[]; };

export function groupChanges(changes: Change[]): Group[] {
    const groups: Group[] = [];
    const idx = new Map<string, Group>();
    for (const c of changes) {
        if (c.kind !== "permission" || !c.subjectId) { groups.push({ key: c.id, items: [c] }); continue; }
        const key = `perm:${c.subjectId}:${c.action}`;
        let g = idx.get(key);
        if (!g) { g = { key, items: [] }; idx.set(key, g); groups.push(g); }
        g.items.push(c);
    }
    return groups;
}

export function ChangeList({ changes, guildId }: { changes: Change[]; guildId: string; }) {
    const groups = useMemo(() => groupChanges(changes), [changes]);
    return (
        <div className={cl("changes")}>
            {groups.map(g => g.items.length === 1
                ? <ChangeRow key={g.key} c={g.items[0]} guildId={guildId} />
                : <GroupRow key={g.key} items={g.items} guildId={guildId} />)}
        </div>
    );
}

function GroupRow({ items, guildId }: { items: Change[]; guildId: string; }) {
    const [open, setOpen] = useState(false);
    const first = items[0];
    const sev = items.some(i => i.severity === "danger") ? "danger" : "warn";
    const ops = items.flatMap(i => i.revert ?? []);
    return (
        <div className={cl("group", `sev-${sev}`)}>
            <div className={cl("row-main")} onClick={() => setOpen(o => !o)} style={{ cursor: "pointer" }}>
                <span className={cl("kind")}>{KIND_ICON.permission}</span>
                <span className={cl("action", `action-${first.action}`)}>{ACTION[first.action]}</span>
                <span className={cl("summary")}><b>{first.subjectName}</b>: permissions updated in {items.length} channels</span>
                <Actor a={first.actor} />
                <span className={cl("chev", open && "chev-open")}>›</span>
            </div>
            {ops.length > 0 && (
                <div className={cl("row-actions")}>
                    <Btn kind="ghost" onClick={() => void confirmRevert(guildId, ops, `Permissions for ${first.subjectName} in ${items.length} channels`)}>Revert all ({items.length})</Btn>
                </div>
            )}
            {open && <div className={cl("group-body")}>{items.map(c => <ChangeRow key={c.id} c={c} guildId={guildId} />)}</div>}
        </div>
    );
}

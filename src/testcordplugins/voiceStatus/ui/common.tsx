/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@api/Styles";
import { useState } from "@webpack/common";

import { guildIds, guildName, guildVoiceChannels, rawChannel } from "../stores";

export const cl = classNameFactory("vc-vs-");

export function Toggle({ value, onChange, title }: { value: boolean; onChange(v: boolean): void; title?: string; }) {
    return (
        <button type="button" role="switch" aria-checked={value} title={title}
            className={cl("toggle", value && "toggle-on")} onClick={() => onChange(!value)}>
            <span />
        </button>
    );
}

export function Btn({ children, onClick, kind, disabled, title }: {
    children: React.ReactNode; onClick?(): void; kind?: "primary" | "danger" | "ghost" | "soft"; disabled?: boolean; title?: string;
}) {
    return (
        <button type="button" className={cl("btn", kind && `btn-${kind}`)} disabled={disabled} title={title} onClick={onClick}>
            {children}
        </button>
    );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange(v: T): void; options: [T, string][]; }) {
    return (
        <div className={cl("seg")}>
            {options.map(([v, label]) => (
                <button key={v} type="button" className={cl("seg-btn", value === v && "seg-on")} onClick={() => onChange(v)}>{label}</button>
            ))}
        </div>
    );
}

export function Select({ value, onChange, children }: { value: string; onChange(v: string): void; children: React.ReactNode; }) {
    return <select className={cl("select")} value={value} onChange={e => onChange(e.currentTarget.value)}>{children}</select>;
}

export function ChannelPicker({ value, onChange }: { value: string | null; onChange(id: string | null): void; }) {
    const [gid, setGid] = useState(rawChannel(value)?.guild_id ?? "");
    const guilds = guildIds().map(id => ({ id, name: guildName(id) })).sort((a, b) => a.name.localeCompare(b.name));
    const chans = gid ? guildVoiceChannels(gid) : [];
    return (
        <div className={cl("picker")}>
            <Select value={gid} onChange={v => { setGid(v); onChange(null); }}>
                <option value="">Server…</option>
                {guilds.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
            <Select value={value ?? ""} onChange={v => onChange(v || null)}>
                <option value="">{gid ? "Voice channel…" : "Select a server first"}</option>
                {chans.map(c => <option key={c.id} value={c.id}>🔊 {c.name}</option>)}
            </Select>
        </div>
    );
}

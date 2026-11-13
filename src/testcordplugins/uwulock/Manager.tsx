/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { React, SelectedGuildStore, UserStore } from "@webpack/common";

import { resolveOpts } from "./core";
import { STYLE_IDS, STYLES } from "./dataStyles";
import { dictSize, uwuify } from "./engine";
import { addLock, clearLocks,LockEntry, removeLock, settings, updateLock } from "./settings";
import { logEntries, setArmed, state, subscribe } from "./state";

function useRerender() {
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    React.useEffect(() => subscribe(force), []);
}

function avatarOf(id: string) {
    const u: any = UserStore.getUser(id);
    try { return u?.getAvatarURL?.(undefined, 40, false) ?? ""; } catch { return ""; }
}
function nameOf(id: string) {
    const u: any = UserStore.getUser(id);
    return u ? (u.globalName || u.username) : id;
}

function Sel<T extends string | number>({ value, onChange, options }: {
    value: T; onChange(v: string): void; options: { value: T; label: string }[];
}) {
    return (
        <select className="uwl-select" value={value as any} onChange={e => onChange(e.target.value)}>
            {options.map(o => <option key={String(o.value)} value={o.value as any}>{o.label}</option>)}
        </select>
    );
}

const styleOpts = [
    { value: "default", label: "Style: Default" },
    ...STYLE_IDS.map(id => ({ value: id, label: STYLES[id].label })),
    { value: "mix", label: "Mix" }
];
const intOpts = [
    { value: "0", label: "Intensity: Default" }, { value: "1", label: "1 - Gentle" },
    { value: "2", label: "2 - Standard" }, { value: "3", label: "3 - Maximum" }
];
const langOpts = [
    { value: "default", label: "Language: Default" }, { value: "auto", label: "Auto" },
    { value: "en", label: "English" }, { value: "ru", label: "Russian" }
];

function Row({ id, entry }: { id: string; entry: LockEntry }) {
    const guildId = SelectedGuildStore.getGuildId();
    const scoped = entry.guildIds.length > 0;
    return (
        <div className="uwl-row">
            <img className="uwl-ava" src={avatarOf(id)} alt="" />
            <div className="uwl-who">
                <div className="uwl-name">{nameOf(id)}</div>
                <div className="uwl-sub">{id} · {scoped ? `servers only: ${entry.guildIds.length}` : "everywhere"}</div>
            </div>
            <div className="uwl-controls">
                <Sel value={entry.style} options={styleOpts} onChange={v => updateLock(id, { style: v as any })} />
                <Sel value={String(entry.intensity)} options={intOpts} onChange={v => updateLock(id, { intensity: Number(v) as any })} />
                <Sel value={entry.lang} options={langOpts} onChange={v => updateLock(id, { lang: v as any })} />
                {scoped
                    ? <button className="uwl-btn" onClick={() => updateLock(id, { guildIds: [] })}>Everywhere</button>
                    : guildId && <button className="uwl-btn" onClick={() => updateLock(id, { guildIds: [guildId] })}>This server only</button>}
                <button className="uwl-btn uwl-danger" onClick={() => removeLock(id)}>Remove</button>
            </div>
        </div>
    );
}

function Preview() {
    const s = settings.use(["defaultStyle", "defaultIntensity", "defaultLang"]);
    const [text, setText] = React.useState("Hello guys, I really love playing this game with my friends! Please wait for me!");
    const [style, setStyle] = React.useState("default");
    const [lvl, setLvl] = React.useState("0");
    const [lang, setLang] = React.useState("default");
    const [seed, setSeed] = React.useState(0);

    const out = React.useMemo(() => {
        const base: LockEntry = { style: style as any, intensity: Number(lvl) as any, lang: lang as any, guildIds: [], addedAt: 0 };
        return uwuify(text, resolveOpts(base));
    }, [text, style, lvl, lang, seed, s.defaultStyle, s.defaultIntensity, s.defaultLang]);

    return (
        <div className="uwl-card">
            <div className="uwl-h">Preview <span className="uwl-sub">· {dictSize()} dictionary words &amp; phrases + fallback rules</span></div>
            <textarea className="uwl-input" rows={2} value={text} onChange={e => setText(e.target.value)} />
            <div className="uwl-controls">
                <Sel value={style} options={styleOpts} onChange={setStyle} />
                <Sel value={lvl} options={intOpts} onChange={setLvl} />
                <Sel value={lang} options={langOpts} onChange={setLang} />
                <button className="uwl-btn" onClick={() => setSeed(x => x + 1)}>Reroll</button>
            </div>
            <div className="uwl-out">{out}</div>
        </div>
    );
}

export function Manager() {
    const s = settings.use(["enabled", "locked"]);
    useRerender();
    const [newId, setNewId] = React.useState("");
    const entries = Object.entries(s.locked);

    const add = () => {
        const id = newId.trim().replace(/[<@!>]/g, "");
        if (!/^\d{15,22}$/.test(id)) return;
        addLock(id);
        setNewId("");
    };

    return (
        <div className="uwl-root">
            <div className="uwl-card">
                <div className="uwl-top">
                    <label className="uwl-check">
                        <input type="checkbox" checked={s.enabled} onChange={e => { settings.store.enabled = e.target.checked; if (e.target.checked) setArmed(true); }} />
                        uwulock enabled
                    </label>
                    <span className="uwl-sub">{state.armed ? "active in this client" : "waiting for startup confirmation"}</span>
                    {!state.armed && <button className="uwl-btn" onClick={() => setArmed(true)}>Activate here</button>}
                </div>
                <div className="uwl-add">
                    <input className="uwl-input" placeholder="User ID (or right-click a user -> uwulock)" value={newId}
                        onChange={e => setNewId(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} />
                    <button className="uwl-btn uwl-primary" onClick={add}>Add</button>
                    {entries.length > 0 && <button className="uwl-btn uwl-danger" onClick={clearLocks}>Unlock all</button>}
                </div>
            </div>

            <div className="uwl-card">
                <div className="uwl-h">Locked users ({entries.length})</div>
                {entries.length === 0 && <div className="uwl-sub">Nobody locked yet. Right-click a user -&gt; uwulock, or use /uwulock.</div>}
                {entries.map(([id, e]) => <Row key={id} id={id} entry={e} />)}
            </div>

            <Preview />

            <div className="uwl-card">
                <div className="uwl-h">Activity log</div>
                {logEntries.length === 0 && <div className="uwl-sub">Empty</div>}
                {logEntries.map((l, i) => (
                    <div key={i} className={"uwl-log " + (l.ok ? "" : "uwl-bad")}>
                        <span>{new Date(l.t).toLocaleTimeString()}</span> <b>{l.user}</b> {l.channel}: {l.msg}
                    </div>
                ))}
            </div>
        </div>
    );
}

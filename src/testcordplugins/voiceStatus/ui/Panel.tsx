/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";

import { canSetStatus, getStatus } from "../api";
import {
    cleanHere, findPin, getMyChannel, getQueueState, pinHere, resolvePin, startQueue, stopQueue, unpin, unpinById, useEngine
} from "../engine";
import {
    addQueueItem, getData, moveQueueItem, patchQueue, removeQueueItem, updateQueueItem
} from "../store";
import { guildName, isGuildVoice, rawChannel } from "../stores";
import { Pin, PinScope, QueueItem } from "../types";
import { clamp, fmtLeft } from "../util";
import { Btn, ChannelPicker, cl, Segmented, Toggle } from "./common";

const SCOPES: [PinScope, string][] = [["channel", "This channel"], ["global", "All my voice channels"]];

/* ============================== card shell ============================== */
function Card({ tone, icon, title, sub, children }: { tone: "pin" | "clean" | "queue"; icon: string; title: string; sub: string; children: React.ReactNode; }) {
    return (
        <section className={cl("card", `card-${tone}`)}>
            <div className={cl("card-head")}>
                <div className={cl("card-icon")}>{icon}</div>
                <div>
                    <h3 className={cl("card-title")}>{title}</h3>
                    <div className={cl("card-sub")}>{sub}</div>
                </div>
            </div>
            <div className={cl("card-body")}>{children}</div>
        </section>
    );
}

function PinList({ pins }: { pins: Pin[]; }) {
    if (!pins.length) return null;
    return (
        <div className={cl("pinlist")}>
            {pins.map(p => (
                <div key={p.id} className={cl("pinrow")}>
                    <div className={cl("pinrow-main")}>
                        <div className={cl("pinrow-target")}>{p.scope === "global" ? "🌐 " : "🔊 "}{p.targetName}</div>
                        <div className={cl("pinrow-text")}>{p.text ?? "always kept empty"}</div>
                    </div>
                    {p.hits > 0 && <span className={cl("badge")} title="Times protection triggered">×{p.hits}</span>}
                    <button type="button" className={cl("x")} title="Remove" onClick={() => unpinById(p.id)}>✕</button>
                </div>
            ))}
        </div>
    );
}

/* ============================== current channel ============================== */
function Hero({ channelId, picked, setPicked }: { channelId: string | null; picked: string | null; setPicked(id: string | null): void; }) {
    const [changing, setChanging] = useState(false);
    const d = getData();
    const ch = rawChannel(channelId);
    const cur = channelId ? getStatus(channelId) : null;
    const guard = resolvePin(channelId);
    const can = channelId ? canSetStatus(channelId) : true;

    return (
        <section className={cl("hero")}>
            {ch ? (
                <>
                    <div className={cl("hero-top")}>
                        <div className={cl("hero-chan")}>🔊 {ch.name}<span>{guildName(ch.guild_id)}</span></div>
                        <div className={cl("hero-badges")}>
                            {guard && <span className={cl("pill", guard.text === null ? "pill-clean" : "pill-pin")}>{guard.text === null ? "🧹 kept empty" : "📌 pinned"}</span>}
                            {!guard && d.queue.active && <span className={cl("pill", "pill-queue")}>🔁 queue running</span>}
                        </div>
                    </div>
                    <div className={cl("bubble", !cur && "bubble-empty")}>{cur ?? "no status set"}</div>
                    {!can && <div className={cl("warn")}>Missing "Set Voice Channel Status" permission in this channel.</div>}
                </>
            ) : (
                <div className={cl("hero-none")}>
                    <div className={cl("hero-none-icon")}>🎙</div>
                    <div>
                        <div className={cl("hero-none-title")}>You are not in a server voice channel</div>
                        <div className={cl("muted")}>Join a voice channel so protection and the queue start automatically, or pick a channel manually.</div>
                    </div>
                </div>
            )}
            <div className={cl("hero-foot")}>
                <button type="button" className={cl("link")} onClick={() => setChanging(v => !v)}>{changing ? "Hide channel picker" : picked ? "Viewing another channel · change" : "Pick another channel"}</button>
                {picked && <button type="button" className={cl("link")} onClick={() => setPicked(null)}>Back to current channel</button>}
            </div>
            {changing && <ChannelPicker value={picked} onChange={setPicked} />}
        </section>
    );
}

/* ============================== 📌 pin status ============================== */
function PinCard({ channelId }: { channelId: string | null; }) {
    const [scope, setScope] = useState<PinScope>("channel");
    const [text, setText] = useState("");
    const existing = findPin(scope, channelId);
    const pinned = !!existing && existing.text !== null;
    const typed = text.trim().length > 0;

    return (
        <Card tone="pin" icon="📌" title="Pin Status" sub="Keeps the status fixed permanently. If anyone changes it, the plugin restores it right away.">
            <Segmented<PinScope> value={scope} onChange={v => setScope(v)} options={SCOPES} />
            {pinned ? (
                <div className={cl("state")}>
                    <div className={cl("state-text")}><span className={cl("muted")}>Pinned:</span> {existing.text}</div>
                    <Btn kind="danger" onClick={() => unpin(scope, channelId)}>Unpin</Btn>
                </div>
            ) : (
                <>
                    <input className={cl("input")} value={text} maxLength={500} placeholder="Custom text (or leave blank to pin the current status)"
                        onChange={e => setText(e.currentTarget.value)} />
                    <Btn kind="primary" disabled={!channelId} onClick={() => { if (channelId && pinHere(scope, channelId, typed ? text : undefined)) setText(""); }}>
                        📌 {typed ? "Pin This Text" : "Pin Current Status"}
                    </Btn>
                    {existing && existing.text === null && <div className={cl("note")}>Keep Empty is currently enabled here and will be replaced by pinning.</div>}
                </>
            )}
            <PinList pins={getData().pins.filter(p => p.text !== null)} />
        </Card>
    );
}

/* ============================== 🧹 keep empty ============================== */
function CleanCard({ channelId }: { channelId: string | null; }) {
    const [scope, setScope] = useState<PinScope>("channel");
    const existing = findPin(scope, channelId);
    const on = !!existing && existing.text === null;

    return (
        <Card tone="clean" icon="🧹" title="Keep Status Empty" sub="Clears any status immediately so nobody can set one.">
            <Segmented<PinScope> value={scope} onChange={v => setScope(v)} options={SCOPES} />
            <div className={cl("state")}>
                <div className={cl("state-text")}>{on ? "🧹 Keep Empty is active" : "Keep Empty is off"}</div>
                {on
                    ? <Btn kind="danger" onClick={() => unpin(scope, channelId)}>Disable</Btn>
                    : <Btn kind="primary" disabled={!channelId} onClick={() => channelId && cleanHere(scope, channelId)}>🧹 Enable</Btn>}
            </div>
            {existing && existing.text !== null && !on && <div className={cl("note")}>A status is currently pinned here and will be replaced by Keep Empty.</div>}
            <PinList pins={getData().pins.filter(p => p.text === null)} />
        </Card>
    );
}

/* ============================== 🔁 status queue ============================== */
function SecondsInput({ value, onChange }: { value: number; onChange(v: number): void; }) {
    const [t, setT] = useState(String(value));
    const bad = !(Number(t) >= 10);
    return (
        <label className={cl("secs", bad && "secs-bad")} title="How many seconds this status stays up (minimum 10)">
            <span>⏱</span>
            <input inputMode="numeric" value={t} onChange={e => { setT(e.currentTarget.value); const n = Number(e.currentTarget.value); if (n >= 10) onChange(Math.min(86400, Math.floor(n))); }} />
            <span>s</span>
        </label>
    );
}

function QueueRow({ it, i, last, current }: { it: QueueItem; i: number; last: boolean; current: boolean; }) {
    return (
        <div className={cl("qrow", current && "qrow-now")}>
            <div className={cl("qnum")}>{i + 1}</div>
            <input className={cl("input")} value={it.text} maxLength={500} placeholder="Status text"
                onChange={e => updateQueueItem(it.id, { text: e.currentTarget.value })} />
            <SecondsInput value={it.seconds} onChange={v => updateQueueItem(it.id, { seconds: v })} />
            <button type="button" className={cl("x")} disabled={i === 0} title="Move up" onClick={() => moveQueueItem(it.id, -1)}>↑</button>
            <button type="button" className={cl("x")} disabled={last} title="Move down" onClick={() => moveQueueItem(it.id, 1)}>↓</button>
            <button type="button" className={cl("x")} title="Remove" onClick={() => removeQueueItem(it.id)}>✕</button>
        </div>
    );
}

function QueueCard() {
    const q = getData().queue;
    const [, tick] = useState(0);
    const [secs, setSecs] = useState(String(q.defaultSeconds));

    useEffect(() => {
        if (!q.active) return;
        const t = setInterval(() => tick(n => n + 1), 400);
        return () => clearInterval(t);
    }, [q.active]);

    const valid = q.items.filter(i => i.text.trim());
    const st = getQueueState();
    const curItem = valid.length ? valid[st.index % valid.length] : null;
    const total = st.nextAt - st.startedAt;
    const pct = q.active && total > 0 ? clamp(((Date.now() - st.startedAt) / total) * 100, 0, 100) : 0;
    const left = Math.max(0, Math.ceil((st.nextAt - Date.now()) / 1000));

    return (
        <Card tone="queue" icon="🔁" title="Status Queue" sub="Rotates through your configured statuses in order, each with its own duration, in whichever voice channel you are in.">
            <div className={cl("qlist")}>
                {q.items.map((it, i) => (
                    <QueueRow key={it.id} it={it} i={i} last={i === q.items.length - 1} current={q.active && !!curItem && curItem.id === it.id} />
                ))}
                {!q.items.length && <div className={cl("qempty")}>Queue is empty. Add your first status, for example "🎮 gaming" for 60 seconds.</div>}
            </div>

            <div className={cl("btnrow")}>
                <Btn kind="soft" onClick={() => addQueueItem()}>+ Add Status</Btn>
                <label className={cl("secs")} title="Default duration for newly added statuses">
                    <span>default</span>
                    <input inputMode="numeric" value={secs} onChange={e => { setSecs(e.currentTarget.value); const n = Number(e.currentTarget.value); if (n >= 10) patchQueue({ defaultSeconds: Math.min(86400, Math.floor(n)) }); }} />
                    <span>s</span>
                </label>
                <span className={cl("spacer")} />
                <span className={cl("muted")}>Loop queue</span>
                <Toggle value={q.loop} onChange={v => patchQueue({ loop: v })} />
            </div>

            {q.active && curItem && (
                <div className={cl("progress")}>
                    <div className={cl("progress-top")}>
                        <span>Current: <b>{curItem.text}</b></span>
                        <span className={cl("muted")}>next change in {fmtLeft(left)}</span>
                    </div>
                    <div className={cl("bar")}><div style={{ width: `${pct}%` }} /></div>
                </div>
            )}

            <Btn kind={q.active ? "danger" : "primary"} disabled={!q.active && !valid.length} onClick={() => (q.active ? stopQueue() : startQueue())}>
                {q.active ? "⏹ Stop Queue" : "▶ Start Queue"}
            </Btn>
            <div className={cl("muted")}>Minimum 10 seconds per status. Rate limits are retried silently. The queue skips channels with an active pin or Keep Empty rule.</div>
        </Card>
    );
}

/* ============================== panel ============================== */
export function Panel() {
    useEngine();
    const my = getMyChannel();
    const [picked, setPicked] = useState<string | null>(null);
    const channelId = picked ?? (isGuildVoice(rawChannel(my)) ? my : null);

    return (
        <div className={cl("pane")}>
            <Hero channelId={channelId} picked={picked} setPicked={setPicked} />
            <PinCard channelId={channelId} />
            <CleanCard channelId={channelId} />
            <QueueCard />
        </div>
    );
}

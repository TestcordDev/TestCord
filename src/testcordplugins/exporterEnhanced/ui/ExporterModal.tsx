/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, useEffect, useMemo, useState } from "@webpack/common";

import { currentContext, getChannelNodes, getGuildRoles, listSources, loadMembers, type MemberEntry } from "../discord";
import { planSave } from "../engine";
import { compileFilter } from "../filters";
import { cancelJob, getJob, hasPayload, resetJob, saveCopy, startJob, stopJob, subscribeJob } from "../job";
import { canChooseFolder, chooseFolder, getSavedFolder, prepareTarget, reveal, saveMode } from "../save";
import { getDefaultTab, getInitialOptions, settings } from "../settings";
import { type ChannelNode, DEFAULT_OPTIONS, type ExportFormat, type ExportOptions, type ExportTab, type JobItem } from "../types";
import { formatDuration, formatSize, toDayString } from "../utils";
import {
    Check, Field, IconHash, IconLock, IconSpeaker, IconThread, NativeSelect, SearchBox, Section, Segmented, TextBox, Toggle, useDebounced, VirtualList
} from "./parts";

export interface OpenOptions {
    tab?: ExportTab;
    guildId?: string | null;
    channelIds?: string[];
}

const MSG_FORMATS: Array<{ value: ExportFormat; label: string; title: string; }> = [
    { value: "html", label: "HTML", title: "Discord-style page with search, replies, embeds" },
    { value: "json", label: "JSON", title: "Structured data (DiscordChatExporter-compatible)" },
    { value: "txt", label: "TXT", title: "Plain text" },
    { value: "csv", label: "CSV", title: "Spreadsheet" },
    { value: "md", label: "MD", title: "Markdown" },
    { value: "jsonl", label: "JSONL", title: "One JSON object per line" },
    { value: "xml", label: "XML", title: "XML tree" },
    { value: "yaml", label: "YAML", title: "YAML" },
    { value: "bbcode", label: "BBCode", title: "Forum markup" },
    { value: "whatsapp", label: "WhatsApp", title: "WhatsApp chat export (.txt)" },
];

const MEMBER_FORMATS = MSG_FORMATS.filter(f => f.value !== "whatsapp");

const DAY_MS = 86_400_000;

/* ───────────── pickers ───────────── */

function nodeIcon(n: ChannelNode) {
    if (n.iconUrl) return <img className="edx-avatar" src={n.iconUrl} alt="" loading="lazy" />;
    if (n.isThread) return <IconThread />;
    if (n.type === 2 || n.type === 13) return <IconSpeaker />;
    return <IconHash />;
}

function ChannelPicker({ nodes, selected, setSelected, query }: {
    nodes: ChannelNode[]; selected: Set<string>; setSelected(s: Set<string>): void; query: string;
}) {
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return q ? nodes.filter(n => n.name.toLowerCase().includes(q) || n.categoryName.toLowerCase().includes(q)) : nodes;
    }, [nodes, query]);

    const groups = useMemo(() => {
        const map = new Map<string, ChannelNode[]>();
        for (const n of visible) {
            const key = n.categoryName || "";
            const list = map.get(key);
            if (list) list.push(n); else map.set(key, [n]);
        }
        return [...map.entries()];
    }, [visible]);

    const pickable = (n: ChannelNode) => n.selectable && n.canRead;

    const toggle = (id: string, on: boolean) => {
        const next = new Set(selected);
        if (on) next.add(id); else next.delete(id);
        setSelected(next);
    };

    const toggleGroup = (list: ChannelNode[], on: boolean) => {
        const next = new Set(selected);
        for (const n of list) if (pickable(n)) { if (on) next.add(n.id); else next.delete(n.id); }
        setSelected(next);
    };

    if (!nodes.length) return <div className="edx-empty">No channels found in this source.</div>;
    if (!visible.length) return <div className="edx-empty">Nothing matches “{query}”.</div>;

    return (
        <div className="edx-scroll edx-list">
            {groups.map(([cat, list]) => {
                const pick = list.filter(pickable);
                const count = pick.filter(n => selected.has(n.id)).length;
                const isCollapsed = collapsed.has(cat) && !query.trim();
                return (
                    <div key={cat || "__none"} className="edx-group">
                        <div className="edx-group-head">
                            <button
                                type="button"
                                className="edx-group-toggle"
                                onClick={() => setCollapsed(s => { const n = new Set(s); if (n.has(cat)) n.delete(cat); else n.add(cat); return n; })}
                            >
                                <span className={`edx-chev${isCollapsed ? "" : " is-open"}`}>▸</span>
                                {cat || "No category"}
                            </button>
                            <span className="edx-count">{count}/{pick.length}</span>
                            <Check
                                label={`Select all in ${cat || "no category"}`}
                                checked={pick.length > 0 && count === pick.length}
                                mixed={count > 0 && count < pick.length}
                                disabled={!pick.length}
                                onChange={v => toggleGroup(list, v)}
                            />
                        </div>
                        {!isCollapsed && list.map(n => {
                            const ok = pickable(n);
                            return (
                                <div
                                    key={n.id}
                                    className={`edx-row${selected.has(n.id) ? " is-selected" : ""}${ok ? "" : " is-disabled"}${n.isThread ? " is-thread" : ""}`}
                                    onClick={() => ok && toggle(n.id, !selected.has(n.id))}
                                    title={!n.canRead ? "You cannot read this channel" : !n.selectable ? "Forum: pick one of its posts instead" : n.topic ?? undefined}
                                >
                                    <span className="edx-row-icon">{nodeIcon(n)}</span>
                                    <span className="edx-row-main">
                                        <span className="edx-row-name">{n.name}</span>
                                        {n.parentName && <span className="edx-row-sub">in #{n.parentName}</span>}
                                    </span>
                                    {!n.canRead && <span className="edx-lock"><IconLock /></span>}
                                    {ok && <Check label={n.name} checked={selected.has(n.id)} onChange={v => toggle(n.id, v)} />}
                                </div>
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
}

function MemberPicker({ list, selected, setSelected }: { list: MemberEntry[]; selected: Set<string>; setSelected(s: Set<string>): void; }) {
    if (!list.length) return <div className="edx-empty">No members to show. Discord only keeps the members it has loaded; open the member list and scroll to load more.</div>;
    return (
        <VirtualList
            items={list}
            rowHeight={46}
            keyOf={e => e.user.id}
            render={e => {
                const on = selected.has(e.user.id);
                const toggle = (v: boolean) => { const n = new Set(selected); if (v) n.add(e.user.id); else n.delete(e.user.id); setSelected(n); };
                const avatar = (e.user as any).getAvatarURL?.(undefined, 32, false) as string | undefined;
                return (
                    <div className={`edx-row${on ? " is-selected" : ""}`} onClick={() => toggle(!on)}>
                        <span className="edx-row-icon">
                            {avatar ? <img className="edx-avatar" src={avatar} alt="" loading="lazy" /> : <span className="edx-avatar edx-avatar--ph">{e.name[0]?.toUpperCase()}</span>}
                            <span className={`edx-dot edx-dot--${e.status}`} />
                        </span>
                        <span className="edx-row-main">
                            <span className="edx-row-name">{e.name}{e.user.bot && <span className="edx-tag">BOT</span>}</span>
                            <span className="edx-row-sub">@{e.user.username}</span>
                        </span>
                        <Check label={e.name} checked={on} onChange={toggle} />
                    </div>
                );
            }}
        />
    );
}

/* ───────────── small helpers ───────────── */

const QUICK: Array<{ label: string; hint: string; patch: Partial<ExportOptions>; }> = [
    {
        label: "Offline archive", hint: "HTML with images, avatars and emoji saved inside (ZIP)",
        patch: { chatFormat: "html", downloadMedia: true, mediaAttachments: true, mediaAvatars: true, mediaEmojis: true, includeAvatars: true },
    },
    {
        label: "Quick text", hint: "Plain text, no media, fastest",
        patch: { chatFormat: "txt", downloadMedia: false, includeAttachments: false, includeEmbeds: false, includeReactions: false, includeStickers: false, includeAvatars: false },
    },
    { label: "Data (JSON)", hint: "Structured JSON, DiscordChatExporter-compatible", patch: { chatFormat: "json", downloadMedia: false } },
];

function whereText(plan: ReturnType<typeof planSave> | null, destination: "ask" | "folder", folderName: string | null): string {
    const what = !plan ? "the export"
        : plan.shape === "single" ? `“${plan.suggestedName}”`
            : plan.shape === "zip" ? `a ZIP (“${plan.suggestedName}”)` : "an unpacked folder of files";
    const mode = saveMode();

    if (destination === "folder") {
        if (!canChooseFolder()) return "This client cannot write to a chosen folder, so exports go to your browser's download folder.";
        if (!folderName) return "Choose a folder above. Exports will be written there without asking.";
        return `${what[0].toUpperCase()}${what.slice(1)} will be written straight into ${folderName}.`;
    }
    if (plan?.shape === "tree") {
        return canChooseFolder() ? "When you press Export you will pick a folder; a new sub-folder is created inside it." : "This client cannot pick a folder; a ZIP goes to your browser's download folder instead.";
    }
    if (mode === "native" || mode === "fs") return `When you press Export a “Save as” window opens for ${what}.`;
    if (mode === "dialog") return `When the export finishes, Discord's save dialog opens for ${what}.`;
    return `This client cannot ask for a location: ${what} goes to your browser's download folder.`;
}

function exportLabel(plan: ReturnType<typeof planSave> | null): string {
    if (!plan) return "Export";
    return plan.shape === "single" ? "Export file…" : plan.shape === "zip" ? "Export ZIP…" : "Export to folder…";
}

function summaryText(tab: ExportTab, channels: number, members: number, source: string): string {
    const parts: string[] = [];
    if (tab !== "members") parts.push(`${channels} channel${channels === 1 ? "" : "s"}`);
    if (tab !== "messages") parts.push(`${members} member${members === 1 ? "" : "s"}`);
    return `${parts.join(" + ")} from ${source}`;
}

/* ───────────── run view ───────────── */

const STATE_LABEL: Record<JobItem["state"], string> = {
    queued: "Waiting", fetching: "Fetching messages", downloading: "Downloading media", building: "Building file",
    done: "Done", error: "Failed", skipped: "Skipped",
};

function RunView({ onClose }: { onClose(): void; }) {
    const job = getJob();
    const [saveError, setSaveError] = useState<string | null>(null);
    const [, tick] = useState(0);
    useEffect(() => {
        if (job.status !== "running") return;
        const id = setInterval(() => tick(n => n + 1), 500);
        return () => clearInterval(id);
    }, [job.status]);

    const total = job.items.length || 1;
    const overall = job.items.reduce((s, i) => s + (i.state === "done" || i.state === "skipped" || i.state === "error" ? 100 : (i.pct ?? 0)), 0) / total;
    const running = job.status === "running";
    const msgs = job.items.reduce((s, i) => s + i.count, 0);
    const elapsed = formatDuration(Date.now() - job.startedAt);

    return (
        <div className="edx-run">
            <div className="edx-run-head">
                <div className="edx-run-title">
                    {running ? (job.stopping ? "Finishing with what was fetched…" : "Exporting…")
                        : job.status === "done" ? "Export complete"
                            : job.status === "cancelled" ? "Export cancelled" : "Export failed"}
                </div>
                <div className="edx-hint">{msgs.toLocaleString()} messages · {elapsed}</div>
            </div>

            <div className="edx-bar" role="progressbar" aria-valuenow={Math.round(overall)} aria-valuemin={0} aria-valuemax={100}>
                <div className={`edx-bar-fill${job.status === "error" ? " is-error" : job.status === "done" ? " is-done" : ""}`} style={{ width: `${job.status === "done" ? 100 : overall}%` }} />
            </div>

            <div className="edx-scroll edx-jobs">
                {job.items.map(i => (
                    <div key={i.id} className={`edx-job is-${i.state}`}>
                        <div className="edx-job-top">
                            <span className="edx-job-name">{i.label}</span>
                            <span className="edx-job-state">{STATE_LABEL[i.state]}</span>
                        </div>
                        <div className="edx-bar edx-bar--thin"><div className="edx-bar-fill" style={{ width: `${i.state === "done" ? 100 : i.pct ?? 0}%` }} /></div>
                        <div className="edx-hint">
                            {i.count ? `${i.count.toLocaleString()} messages` : ""}
                            {i.state === "fetching" && i.rate > 0 ? ` · ${Math.round(i.rate)}/s` : ""}
                            {i.note ? `${i.count ? " · " : ""}${i.note}` : ""}
                        </div>
                    </div>
                ))}
            </div>

            {job.error && <div className="edx-banner is-error">{job.error}</div>}
            {job.result && (
                <div className="edx-banner is-ok">
                    <div className="edx-saved-title">Saved to {job.result.savedTo}</div>
                    <div className="edx-hint">
                        {job.result.messages > 0 && `${job.result.messages.toLocaleString()} messages · `}
                        {job.result.members > 0 && `${job.result.members.toLocaleString()} members · `}
                        {formatSize(job.result.bytes)}
                        {job.result.mediaFiles > 0 && ` · ${job.result.mediaFiles} media files`}
                        {job.result.mediaFailed > 0 && ` (${job.result.mediaFailed} could not be downloaded and keep their links)`}
                        {job.result.partial && " · stopped early, so the history is incomplete"}
                    </div>
                    {job.result.note && <div className="edx-hint">{job.result.note}</div>}
                    {job.result.method === "download" && !job.result.note && (
                        <div className="edx-hint">Your client could not show a save dialog, so the browser put the file in its download folder.</div>
                    )}
                    {job.result.savedPath && (
                        <button type="button" className="edx-btn edx-reveal" onClick={() => reveal(job.result!.savedPath!)}>Show in folder</button>
                    )}
                    {job.result.errors.length > 0 && (
                        <ul className="edx-errors">{job.result.errors.slice(0, 6).map((e, k) => <li key={k}>{e}</li>)}</ul>
                    )}
                </div>
            )}
            {saveError && <div className="edx-banner is-error">{saveError}</div>}

            <div className="edx-footer">
                <span className="edx-hint">{running ? "You can close this window; the export keeps running." : ""}</span>
                <div className="edx-actions">
                    {running ? (
                        <>
                            <button type="button" className="edx-btn" onClick={cancelJob}>Cancel</button>
                            <button type="button" className="edx-btn edx-btn--primary" disabled={job.stopping} onClick={stopJob}>Stop and save what I have</button>
                        </>
                    ) : (
                        <>
                            <button type="button" className="edx-btn" onClick={onClose}>Close</button>
                            {hasPayload() && (
                                <button type="button" className="edx-btn" onClick={async () => setSaveError(await saveCopy())}>
                                    {job.status === "error" ? "Try saving again…" : "Save a copy elsewhere…"}
                                </button>
                            )}
                            <button type="button" className="edx-btn edx-btn--primary" onClick={resetJob}>New export</button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

/* ───────────── main modal ───────────── */

function persistable(o: ExportOptions): Partial<ExportOptions> {
    const { after: _a, before: _b, ...rest } = o; // dates are per-export, not a preference
    return rest;
}

function ExporterBody({ modalProps, init }: { modalProps: RenderModalProps; init?: OpenOptions; }) {
    const ctx = currentContext();
    const sources = useMemo(listSources, []);

    const [tab, setTab] = useState<ExportTab>(init?.tab ?? getDefaultTab());
    const [pane, setPane] = useState<"channels" | "members">("channels");
    const [sourceId, setSourceId] = useState<string>(init?.guildId ?? ctx.guildId ?? "@me");
    const [selChannels, setSelChannels] = useState<Set<string>>(new Set(init?.channelIds ?? []));
    const [selMembers, setSelMembers] = useState<Set<string>>(new Set());
    const [opts, setOpts] = useState<ExportOptions>(() => getInitialOptions(DEFAULT_OPTIONS));
    const [query, setQuery] = useState("");
    const [role, setRole] = useState("all");
    const [presets, setPresets] = useState<Record<string, Partial<ExportOptions>>>(() => ({ ...(settings.store.presets ?? {}) }));
    const [presetName, setPresetName] = useState("");
    const [folderName, setFolderName] = useState<string | null>(null);
    const [starting, setStarting] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);
    const [, force] = useState(0);

    useEffect(() => { getSavedFolder().then(h => setFolderName(h?.label ?? null)); }, []);

    const q = useDebounced(query);
    const set = (p: Partial<ExportOptions>) => setOpts(o => ({ ...o, ...p }));

    useEffect(() => subscribeJob(() => force(n => n + 1)), []);

    const nodes = useMemo(() => getChannelNodes(sourceId), [sourceId]);
    const members = useMemo(() => (sourceId === "@me" ? [] : loadMembers(sourceId)), [sourceId]);
    const roles = useMemo(() => (sourceId === "@me" ? [] : getGuildRoles(sourceId)), [sourceId]);

    // (re)select sensible defaults whenever the source changes
    useEffect(() => {
        setQuery("");
        setRole("all");
        const wanted = init?.channelIds?.length && sourceId === (init.guildId ?? ctx.guildId ?? "@me") ? init.channelIds : [];
        const initial = new Set<string>(wanted.filter(id => nodes.some(n => n.id === id)));
        if (!initial.size && ctx.channelId && nodes.some(n => n.id === ctx.channelId && n.selectable && n.canRead)) initial.add(ctx.channelId);
        setSelChannels(initial);
        setSelMembers(new Set(members.map(m => m.user.id)));
    }, [sourceId]);

    const filteredMembers = useMemo(() => {
        const text = q.trim().toLowerCase();
        return members.filter(m => {
            if (!opts.memberIncludeBots && m.user.bot) return false;
            if (opts.memberStatus === "online" && m.status === "offline") return false;
            if (opts.memberStatus === "offline" && m.status !== "offline") return false;
            if (role !== "all" && !(m.member as any).roles?.includes(role)) return false;
            return !text || m.search.includes(text);
        });
    }, [members, q, role, opts.memberIncludeBots, opts.memberStatus]);

    const job = getJob();
    const filter = useMemo(() => compileFilter(opts), [opts.contains, opts.useRegex, opts.caseSensitive]);

    const needsMessages = tab !== "members";
    const needsMembers = tab !== "messages";
    const channelCount = nodes.filter(n => selChannels.has(n.id) && n.selectable && n.canRead).length;
    const memberCount = filteredMembers.filter(m => selMembers.has(m.user.id)).length;

    let blocker = "";
    if (filter.error) blocker = filter.error;
    else if (needsMessages && !channelCount) blocker = "Select at least one channel.";
    else if (needsMembers && sourceId === "@me") blocker = "Members need a server; pick one in the source list.";
    else if (needsMembers && !memberCount) blocker = "Select at least one member.";
    else if (opts.after && opts.before && opts.after > opts.before) blocker = "“From” date is after “To” date.";

    const selectedNodes = nodes.filter(n => selChannels.has(n.id) && n.selectable && n.canRead);
    const guildLabel = sources.find(s => s.id === sourceId)?.name ?? "Direct Messages";
    const plan = blocker ? null : planSave({ tab, guildId: sourceId === "@me" ? null : sourceId, guildName: guildLabel, channels: selectedNodes, opts });

    const doExport = async () => {
        if (blocker || job.status === "running" || starting) return;
        setStarting(true);
        setStartError(null);
        try {
            const guild = sources.find(s => s.id === sourceId);
            const req = {
                tab,
                guildId: sourceId === "@me" ? null : sourceId,
                guildName: guild?.name ?? "Direct Messages",
                channels: selectedNodes,
                members: filteredMembers.filter(m => selMembers.has(m.user.id)),
                opts,
            };

            // The location is asked for *now*, while the click still counts as a user gesture.
            // (File/folder pickers refuse to open minutes later, after the download.)
            const plan = planSave(req);
            const prepared = await prepareTarget(plan);
            if ("cancelled" in prepared) return;
            if ("error" in prepared) { setStartError(prepared.error); return; }

            if (settings.store.rememberLastOptions) settings.store.lastOptions = persistable(opts);
            startJob({ ...req, plan, target: prepared.target });
        } catch (e: any) {
            setStartError(e?.message ?? String(e));
        } finally {
            setStarting(false);
        }
    };

    const pickFolder = async () => {
        try {
            const h = await chooseFolder();
            if (h) setFolderName(h.label);
        } catch (e: any) {
            setStartError(e?.message ?? String(e));
        }
    };

    const setRange = (days: number | null) => {
        if (days === null) return set({ after: "", before: "" });
        set({ after: toDayString(new Date(Date.now() - days * DAY_MS)), before: "" });
    };

    const savePreset = () => {
        const name = presetName.trim();
        if (!name) return;
        const next = { ...presets, [name]: persistable(opts) };
        setPresets(next);
        settings.store.presets = next;
        setPresetName("");
    };

    const applyPreset = (name: string) => {
        const p = presets[name];
        if (p) setOpts(o => ({ ...DEFAULT_OPTIONS, ...p, after: o.after, before: o.before }));
    };

    const deletePreset = (name: string) => {
        const { [name]: _removed, ...rest } = presets;
        setPresets(rest);
        settings.store.presets = rest;
    };

    if (job.status !== "idle") return <RunView onClose={modalProps.onClose} />;

    const showChannels = tab === "messages" || (tab === "both" && pane === "channels");

    return (
        <div className="edx-root">
            <div className="edx-tabs" role="tablist">
                {([["messages", "Messages"], ["members", "Members"], ["both", "Messages + Members"]] as Array<[ExportTab, string]>).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} className={`edx-tab${tab === id ? " is-active" : ""}`} onClick={() => { setTab(id); setPane(id === "members" ? "members" : "channels"); }}>{label}</button>
                ))}
            </div>

            <div className="edx-body">
                {/* ── left: what to export ── */}
                <div className="edx-pane">
                    <div className="edx-step"><span className="edx-step-n">1</span> What to export</div>
                    <div className="edx-pane-head">
                        <NativeSelect value={sourceId} onChange={setSourceId} options={sources.map(s => ({ value: s.id, label: s.name }))} />
                        {tab === "both" && (
                            <Segmented value={pane} onChange={v => setPane(v)} options={[{ value: "channels", label: `Channels (${channelCount})` }, { value: "members", label: `Members (${memberCount})` }]} />
                        )}
                        <SearchBox value={query} onChange={setQuery} placeholder={showChannels ? "Search channels…" : "Search members by name or ID…"} />
                        {!showChannels && roles.length > 0 && (
                            <NativeSelect value={role} onChange={setRole} options={[{ value: "all", label: "All roles" }, ...roles.map(r => ({ value: r.id, label: r.name }))]} />
                        )}
                    </div>

                    <div className="edx-pane-tools">
                        <span className="edx-hint">
                            {showChannels ? `${channelCount} selected` : `${memberCount} of ${filteredMembers.length} shown selected`}
                        </span>
                        <span className="edx-links">
                            {showChannels ? (
                                <>
                                    <button type="button" onClick={() => setSelChannels(new Set(nodes.filter(n => n.selectable && n.canRead && (!q.trim() || n.name.toLowerCase().includes(q.trim().toLowerCase()))).map(n => n.id)))}>All</button>
                                    <button type="button" onClick={() => setSelChannels(new Set(nodes.filter(n => n.selectable && n.canRead && (n.type === 0 || n.type === 5)).map(n => n.id)))}>Text only</button>
                                    <button type="button" onClick={() => setSelChannels(new Set())}>None</button>
                                </>
                            ) : (
                                <>
                                    <button type="button" onClick={() => setSelMembers(new Set(filteredMembers.map(m => m.user.id)))}>All shown</button>
                                    <button type="button" onClick={() => setSelMembers(new Set())}>None</button>
                                </>
                            )}
                        </span>
                    </div>

                    {showChannels
                        ? <ChannelPicker nodes={nodes} selected={selChannels} setSelected={setSelChannels} query={q} />
                        : sourceId === "@me"
                            ? <div className="edx-empty">Pick a server above to export its members.</div>
                            : <MemberPicker list={filteredMembers} selected={selMembers} setSelected={setSelMembers} />}
                </div>

                {/* ── right: how to export ── */}
                <div className="edx-pane edx-pane--settings">
                    <div className="edx-scroll edx-settings">
                        <div className="edx-step"><span className="edx-step-n">2</span> Format and destination</div>

                        <div className="edx-card">
                            <div className="edx-card-title">Where to save</div>
                            <Segmented
                                value={opts.destination}
                                onChange={v => set({ destination: v })}
                                options={[{ value: "ask", label: "Ask me each time" }, { value: "folder", label: "Always the same folder" }]}
                            />
                            {opts.destination === "folder" && (
                                <div className="edx-folder">
                                    <span className="edx-folder-name" title={folderName ?? undefined}>{folderName ? `📁 ${folderName}` : "No folder chosen yet"}</span>
                                    {canChooseFolder()
                                        ? <button type="button" className="edx-btn" onClick={pickFolder}>{folderName ? "Change…" : "Choose folder…"}</button>
                                        : <span className="edx-hint">Not supported by this client</span>}
                                </div>
                            )}
                            <Field label="Save as">
                                <Segmented
                                    value={opts.packaging}
                                    onChange={v => set({ packaging: v })}
                                    options={[
                                        { value: "auto", label: "Automatic", title: "One file when there is just one, otherwise a ZIP" },
                                        { value: "zip", label: "ZIP archive" },
                                        { value: "files", label: "Unpacked folder", title: "Loose files and media folders, no ZIP" },
                                    ]}
                                />
                            </Field>
                            <div className="edx-where">{whereText(plan, opts.destination, folderName)}</div>
                        </div>

                        <div className="edx-quick">
                            <span className="edx-hint">Quick setups</span>
                            {QUICK.map(qs => (
                                <button key={qs.label} type="button" className="edx-chip-btn" title={qs.hint} onClick={() => setOpts(o => ({ ...o, ...qs.patch }))}>{qs.label}</button>
                            ))}
                        </div>

                        {needsMessages && (
                            <Section title="Format" summary={opts.chatFormat.toUpperCase()} defaultOpen>
                                <Segmented value={opts.chatFormat} onChange={v => set({ chatFormat: v })} options={MSG_FORMATS} />
                                {opts.chatFormat === "html" && (
                                    <Field label="Theme">
                                        <Segmented value={opts.theme} onChange={v => set({ theme: v })} options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }, { value: "auto", label: "System" }]} />
                                    </Field>
                                )}
                                {opts.chatFormat === "whatsapp" && (
                                    <Field label="Style">
                                        <Segmented
                                            value={(settings.store.whatsappStyle as "android" | "ios") ?? "android"}
                                            onChange={v => { settings.store.whatsappStyle = v; force(n => n + 1); }}
                                            options={[{ value: "android", label: "Android" }, { value: "ios", label: "iOS" }]}
                                        />
                                    </Field>
                                )}
                            </Section>
                        )}
                        {needsMembers && (
                            <Section title="Member format" summary={opts.memberFormat.toUpperCase()} defaultOpen={tab === "members"}>
                                <Segmented value={opts.memberFormat} onChange={v => set({ memberFormat: v })} options={MEMBER_FORMATS} />
                            </Section>
                        )}

                        {needsMessages && (
                            <>
                                <Section title="Date range & limits" summary={opts.after || opts.before || opts.maxMessages ? "custom" : "everything"} defaultOpen>
                                    <div className="edx-grid2">
                                        <Field label="From"><TextBox type="date" value={opts.after} onChange={v => set({ after: v })} /></Field>
                                        <Field label="To (inclusive)"><TextBox type="date" value={opts.before} onChange={v => set({ before: v })} /></Field>
                                    </div>
                                    <div className="edx-chips">
                                        <button type="button" className="edx-chip-btn" onClick={() => setRange(1)}>Last day</button>
                                        <button type="button" className="edx-chip-btn" onClick={() => setRange(7)}>7 days</button>
                                        <button type="button" className="edx-chip-btn" onClick={() => setRange(30)}>30 days</button>
                                        <button type="button" className="edx-chip-btn" onClick={() => setRange(365)}>1 year</button>
                                        <button type="button" className="edx-chip-btn" onClick={() => setRange(null)}>All time</button>
                                    </div>
                                    <Field label="Only the newest N messages" hint="0 = no limit. Fetching stops as soon as N is reached.">
                                        <TextBox type="number" min={0} value={opts.maxMessages} onChange={v => set({ maxMessages: Math.max(0, Math.floor(Number(v) || 0)) })} />
                                    </Field>
                                    <Toggle checked={opts.loadedOnly} onChange={v => set({ loadedOnly: v })} label="Loaded messages only" hint="Instant: uses what Discord already has in memory, no downloads from the server." />
                                </Section>

                                <Section title="Filters" summary={filter.active ? "active" : "off"}>
                                    <Field label="Only from authors" hint="Names or user IDs, separated by commas."><TextBox value={opts.authorsInclude} onChange={v => set({ authorsInclude: v })} placeholder="alice, 1234567890" /></Field>
                                    <Field label="Hide authors"><TextBox value={opts.authorsExclude} onChange={v => set({ authorsExclude: v })} placeholder="spambot" /></Field>
                                    <Field label="Message contains" hint={filter.error ?? "Searches text, embeds and file names."}>
                                        <TextBox value={opts.contains} onChange={v => set({ contains: v })} placeholder={opts.useRegex ? "regular expression" : "text"} invalid={!!filter.error} />
                                    </Field>
                                    <div className="edx-grid2">
                                        <Toggle checked={opts.useRegex} onChange={v => set({ useRegex: v })} label="Regular expression" />
                                        <Toggle checked={opts.caseSensitive} onChange={v => set({ caseSensitive: v })} label="Case sensitive" />
                                    </div>
                                    <Field label="Minimum length (characters)"><TextBox type="number" min={0} value={opts.minLength} onChange={v => set({ minLength: Math.max(0, Math.floor(Number(v) || 0)) })} /></Field>
                                    <Toggle checked={opts.onlyWithAttachments} onChange={v => set({ onlyWithAttachments: v })} label="Only with attachments" />
                                    <Toggle checked={opts.onlyWithEmbeds} onChange={v => set({ onlyWithEmbeds: v })} label="Only with embeds" />
                                    <Toggle checked={opts.onlyWithLinks} onChange={v => set({ onlyWithLinks: v })} label="Only with links" />
                                    <Toggle checked={opts.onlyWithReactions} onChange={v => set({ onlyWithReactions: v })} label="Only with reactions" />
                                    <Toggle checked={opts.onlyPinned} onChange={v => set({ onlyPinned: v })} label="Only pinned" />
                                    <Toggle checked={opts.hideBots} onChange={v => set({ hideBots: v })} label="Hide bot messages" />
                                    <Toggle checked={opts.hideSystem} onChange={v => set({ hideSystem: v })} label="Hide system messages" hint="Joins, pins, calls, boosts…" />
                                </Section>

                                <Section title="Message content">
                                    <Toggle checked={opts.includeAttachments} onChange={v => set({ includeAttachments: v })} label="Attachments" />
                                    <Toggle checked={opts.includeEmbeds} onChange={v => set({ includeEmbeds: v })} label="Embeds & link previews" />
                                    <Toggle checked={opts.includeReactions} onChange={v => set({ includeReactions: v })} label="Reactions" />
                                    <Toggle checked={opts.includeStickers} onChange={v => set({ includeStickers: v })} label="Stickers" />
                                    <Toggle checked={opts.includeReplies} onChange={v => set({ includeReplies: v })} label="Reply previews" />
                                    <Toggle checked={opts.includePolls} onChange={v => set({ includePolls: v })} label="Polls" />
                                    <Toggle checked={opts.includeAvatars} onChange={v => set({ includeAvatars: v })} label="Avatars" />
                                    <Toggle checked={opts.includeDeleted} onChange={v => set({ includeDeleted: v })} label="Deleted messages" hint="From Discord's cache and MessageLogger, when available." />
                                </Section>
                            </>
                        )}

                        {needsMembers && (
                            <Section title="Member details" defaultOpen={tab === "members"}>
                                <Field label="Status">
                                    <Segmented value={opts.memberStatus} onChange={v => set({ memberStatus: v })} options={[{ value: "all", label: "Everyone" }, { value: "online", label: "Online" }, { value: "offline", label: "Offline" }]} />
                                </Field>
                                <Toggle checked={opts.memberIncludeIcons} onChange={v => set({ memberIncludeIcons: v })} label="Avatars & banners" />
                                <Toggle checked={opts.memberIncludeDetails} onChange={v => set({ memberIncludeDetails: v })} label="Bio, badges, status, dates" />
                                <Toggle checked={opts.memberIncludeRoles} onChange={v => set({ memberIncludeRoles: v })} label="Roles & colours" />
                                <Toggle checked={opts.memberIncludeBots} onChange={v => set({ memberIncludeBots: v })} label="Include bots" />
                            </Section>
                        )}

                        <Section title="Media" summary={opts.downloadMedia ? "saved into ZIP" : "linked"}>
                            <Toggle checked={opts.downloadMedia} onChange={v => set({ downloadMedia: v })} label="Download media into the export" hint="Makes the export work offline (and survive expiring Discord links). Produces a ZIP." />
                            {opts.downloadMedia && (
                                <>
                                    <Toggle checked={opts.mediaAttachments} onChange={v => set({ mediaAttachments: v })} label="Attachments & stickers" />
                                    <Toggle checked={opts.mediaAvatars} onChange={v => set({ mediaAvatars: v })} label="Avatars" />
                                    <Toggle checked={opts.mediaEmojis} onChange={v => set({ mediaEmojis: v })} label="Emoji" />
                                    <Toggle checked={opts.mediaEmbeds} onChange={v => set({ mediaEmbeds: v })} label="Embed images" />
                                    <Field label="Skip files larger than (MB)" hint="0 = no limit.">
                                        <TextBox type="number" min={0} value={opts.maxMediaMb} onChange={v => set({ maxMediaMb: Math.max(0, Number(v) || 0) })} />
                                    </Field>
                                </>
                            )}
                        </Section>

                        <Section title="Output">
                            {needsMessages && (
                                <>
                                    <Toggle checked={opts.groupMessages} onChange={v => set({ groupMessages: v })} label="Group consecutive messages" hint="HTML only." />
                                    <Field label="File name" hint="Tokens: {guild} {category} {channel} {id} {date} {after} {before}">
                                        <TextBox value={opts.filenameTemplate} onChange={v => set({ filenameTemplate: v })} />
                                    </Field>
                                    <Field label="Split into files of N messages" hint="0 = one file. Very large channels are split automatically.">
                                        <TextBox type="number" min={0} value={opts.partitionSize} onChange={v => set({ partitionSize: Math.max(0, Math.floor(Number(v) || 0)) })} />
                                    </Field>
                                    <Field label="Parallel channels" hint="How many channels are fetched at once (1-4).">
                                        <TextBox type="number" min={1} max={4} value={opts.concurrency} onChange={v => set({ concurrency: Math.min(4, Math.max(1, Math.floor(Number(v) || 1))) })} />
                                    </Field>
                                </>
                            )}
                            <Field label="Clock">
                                <Segmented value={opts.use24h ? "24" : "12"} onChange={v => set({ use24h: v === "24" })} options={[{ value: "24", label: "24-hour" }, { value: "12", label: "12-hour" }]} />
                            </Field>
                        </Section>

                        <Section title="Presets" summary={Object.keys(presets).length ? `${Object.keys(presets).length} saved` : "none"}>
                            <div className="edx-presets">
                                <NativeSelect
                                    value=""
                                    onChange={v => v && applyPreset(v)}
                                    options={[{ value: "", label: Object.keys(presets).length ? "Load preset…" : "No presets yet" }, ...Object.keys(presets).map(n => ({ value: n, label: n }))]}
                                />
                                <TextBox value={presetName} onChange={setPresetName} placeholder="Save current as…" />
                                <button type="button" className="edx-btn" disabled={!presetName.trim()} onClick={savePreset}>Save</button>
                                <button type="button" className="edx-btn" title="Back to defaults" onClick={() => setOpts(o => ({ ...DEFAULT_OPTIONS, after: o.after, before: o.before }))}>Reset</button>
                            </div>
                            {Object.keys(presets).length > 0 && (
                                <div className="edx-chips">
                                    {Object.keys(presets).map(n => (
                                        <span key={n} className="edx-chip">{n}<button type="button" aria-label={`Delete preset ${n}`} onClick={() => deletePreset(n)}>×</button></span>
                                    ))}
                                </div>
                            )}
                        </Section>
                    </div>
                </div>
            </div>

            <div className="edx-footer">
                <span className={`edx-hint${blocker || startError ? " is-warn" : ""}`}>
                    {startError || blocker || summaryText(tab, channelCount, memberCount, guildLabel)}
                </span>
                <div className="edx-actions">
                    <button type="button" className="edx-btn" onClick={modalProps.onClose}>Close</button>
                    <button type="button" className="edx-btn edx-btn--primary" disabled={!!blocker || starting} onClick={doExport}>
                        {starting ? "Choosing location…" : exportLabel(plan)}
                    </button>
                </div>
            </div>
        </div>
    );
}

function ExporterModalImpl({ modalProps, init, onGone }: { modalProps: RenderModalProps; init?: OpenOptions; onGone(): void; }) {
    // however the modal disappears (X, Esc, backdrop click, our own button), the registry is told
    useEffect(() => onGone, []);

    return (
        <Modal {...modalProps} size="xl" title="Exporter Enhanced">
            <ExporterBody modalProps={modalProps} init={init} />
        </Modal>
    );
}

export const ExporterModal = ErrorBoundary.wrap(ExporterModalImpl, { noop: false });

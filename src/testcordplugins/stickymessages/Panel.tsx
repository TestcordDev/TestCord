/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import type { RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, GuildStore, Modal, openModal, SelectedChannelStore, showToast, useEffect, UserStore, useState } from "@webpack/common";

import { getEntries, getEntryError, getLoadError, isReady, postNow, removeEntry, saveEntry, setPaused, type StickyEntry, subscribeEntries } from "./state";

const cl = classNameFactory("vc-sticky-");

export interface PanelOptions {
    channelId?: string;
    message?: string;
    editId?: string;
    create?: boolean;
}

function channelName(channelId: string): string {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return "Unknown channel";
    if (channel.isPrivate()) {
        const recipient = channel.recipients?.[0];
        const user = recipient ? UserStore.getUser?.(recipient) : undefined;
        return channel.name || (typeof user === "object" ? user.globalName || user.username : undefined) || "Direct message";
    }
    return `#${channel.name}`;
}

function serverName(channelId: string): string {
    const channel = ChannelStore.getChannel(channelId);
    const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) : undefined;
    return typeof guild === "object" ? guild.name : "Direct Messages";
}

function entryMatches(entry: StickyEntry, query: string): boolean {
    const needle = query.toLowerCase();
    return entry.message.toLowerCase().includes(needle)
        || channelName(entry.channelId).toLowerCase().includes(needle)
        || serverName(entry.channelId).toLowerCase().includes(needle);
}

function EntryForm({ initial, options, onDone, onCancel }: {
    initial?: StickyEntry;
    options: PanelOptions;
    onDone: () => void;
    onCancel: () => void;
}) {
    const [initialChannelId] = useState(() => initial?.channelId ?? options.channelId ?? SelectedChannelStore.getChannelId() ?? "");
    const [channelId, setChannelId] = useState(initialChannelId);
    const [message, setMessage] = useState(options.message ?? initial?.message ?? "");
    const [delay, setDelay] = useState(String(initial?.delaySeconds ?? 3));
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [confirmLeave, setConfirmLeave] = useState(false);

    useEffect(() => {
        if (!confirmLeave) return;
        const timer = setTimeout(() => setConfirmLeave(false), 4000);
        return () => clearTimeout(timer);
    }, [confirmLeave]);

    async function submit() {
        const delaySeconds = Number(delay);
        if (!channelId.trim()) return setError("Enter a channel ID.");
        if (!Number.isFinite(delaySeconds) || delaySeconds < 0) return setError("Enter a valid delay.");
        if (saving) return;
        setSaving(true);
        setError("");
        try {
            await saveEntry({ id: initial?.id, channelId, message, delaySeconds });
            showToast({ text: initial ? "Sticky message updated" : "Sticky message created", variant: "success" });
            onDone();
        } catch (saveError) {
            setError(saveError instanceof Error ? saveError.message : "Could not save the sticky message.");
        } finally {
            setSaving(false);
        }
    }

    const unchanged = channelId === initialChannelId
        && message === (options.message ?? initial?.message ?? "")
        && delay === String(initial?.delaySeconds ?? 3);

    return (
        <div className={cl("form")}>
            <div className={cl("field")}>
                <label className={cl("label")} htmlFor="vc-sticky-channel-input">Channel ID</label>
                <div className={cl("row")}>
                    <input
                        id="vc-sticky-channel-input"
                        className={cl("input")}
                        value={channelId}
                        onChange={event => setChannelId(event.currentTarget.value.trim())}
                        placeholder="123456789012345678"
                        inputMode="numeric"
                    />
                    <Button
                        size="small"
                        variant="secondary"
                        onClick={() => {
                            const current = SelectedChannelStore.getChannelId();
                            if (current) setChannelId(current);
                        }}
                    >
                        Use current channel
                    </Button>
                </div>
                <span className={cl("hint")}>Current value: {channelId ? `${serverName(channelId)} / ${channelName(channelId)}` : "not selected"}</span>
            </div>

            <div className={cl("field")}>
                <label className={cl("label")} htmlFor="vc-sticky-message-input">Message</label>
                <textarea
                    id="vc-sticky-message-input"
                    className={cl("textarea")}
                    value={message}
                    onChange={event => setMessage(event.currentTarget.value)}
                    placeholder="Message that stays at the bottom of the channel."
                    rows={8}
                />
                <span className={cl("hint")}>Newlines, Markdown, mentions, and custom emoji text are kept exactly as typed.</span>
            </div>

            <div className={cl("field")}>
                <label className={cl("label")} htmlFor="vc-sticky-delay-input">Repost delay</label>
                <div className={cl("row")}>
                    <input
                        id="vc-sticky-delay-input"
                        className={cl("input", "input-narrow")}
                        type="number"
                        min={0}
                        max={600}
                        value={delay}
                        onChange={event => setDelay(event.currentTarget.value)}
                    />
                    <span className={cl("hint")}>seconds after the last message before reposting</span>
                </div>
            </div>

            {error && <div className={cl("error")} role="alert">{error}</div>}

            <div className={cl("form-footer")}>
                <span className={cl("hint")}>{message.length} characters</span>
                <div className={cl("row")}>
                    <Button
                        size="small"
                        variant="secondary"
                        onClick={() => {
                            if (unchanged || confirmLeave) return onCancel();
                            setConfirmLeave(true);
                        }}
                    >
                        {confirmLeave ? "Discard changes?" : "Cancel"}
                    </Button>
                    <Button size="small" disabled={saving} onClick={submit}>{saving ? "Saving…" : initial ? "Save changes" : "Create sticky"}</Button>
                </div>
            </div>
        </div>
    );
}

function EntryRow({ entry, onEdit }: { entry: StickyEntry; onEdit: () => void; }) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [busy, setBusy] = useState(false);
    const error = getEntryError(entry.id);

    useEffect(() => {
        if (!confirmDelete) return;
        const timer = setTimeout(() => setConfirmDelete(false), 4000);
        return () => clearTimeout(timer);
    }, [confirmDelete]);

    async function act(action: () => Promise<void>, fallback: string) {
        setBusy(true);
        try {
            await action();
        } catch (actionError) {
            showToast({ text: actionError instanceof Error ? actionError.message : fallback, variant: "critical" });
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className={cl("card", { paused: entry.paused })}>
            <div className={cl("card-main")}>
                <div className={cl("card-head")}>
                    <span className={cl("card-server")}>{serverName(entry.channelId)}</span>
                    <span className={cl("card-sep")}>/</span>
                    <span className={cl("card-channel")}>{channelName(entry.channelId)}</span>
                    <span className={cl("badge", entry.paused ? "badge-paused" : error ? "badge-error" : "badge-active")}>
                        {entry.paused ? "paused" : error ? "error" : "active"}
                    </span>
                </div>
                <div className={cl("card-content")}>{entry.message}</div>
                <div className={cl("card-meta")}>
                    <span>reposts {entry.delaySeconds}s after the last message</span>
                    {entry.messageId && <><span className={cl("meta-dot")}>·</span><span>message posted</span></>}
                    {error && <><span className={cl("meta-dot")}>·</span><span className={cl("meta-error")}>{error}</span></>}
                </div>
            </div>
            <div className={cl("card-actions")}>
                <button type="button" className={cl("icon-btn", { active: entry.paused })} title={entry.paused ? "Resume" : "Pause"} aria-label={entry.paused ? "Resume" : "Pause"} disabled={busy} onClick={() => act(() => setPaused(entry.id, !entry.paused), "Could not update the sticky message.")}>
                    {entry.paused ? "Resume" : "Pause"}
                </button>
                <button type="button" className={cl("icon-btn")} title="Post now" aria-label="Post now" disabled={busy} onClick={() => act(() => postNow(entry.id), "Could not post the sticky message.")}>Post now</button>
                <button type="button" className={cl("icon-btn")} title="Edit" aria-label="Edit" onClick={onEdit}>Edit</button>
                <button type="button" className={cl("icon-btn", "icon-btn-danger", { confirming: confirmDelete })} title={confirmDelete ? "Click again to delete" : "Delete"} aria-label={confirmDelete ? "Click again to delete" : "Delete"} disabled={busy} onClick={() => {
                    if (!confirmDelete) return setConfirmDelete(true);
                    setConfirmDelete(false);
                    void act(() => removeEntry(entry.id), "Could not delete the sticky message.");
                }}>
                    Delete
                </button>
            </div>
            <div className={cl("card-id")}>Channel ID {entry.channelId} · Message ID {entry.messageId ?? "not posted"}</div>
        </div>
    );
}

function StickyPanelInner({ rootProps, close, options }: { rootProps: RenderModalProps; close: () => void; options: PanelOptions; }) {
    const [entries, setEntries] = useState<StickyEntry[]>(getEntries());
    const [tab, setTab] = useState<"list" | "form">(options.editId || options.create ? "form" : "list");
    const [editing, setEditing] = useState<StickyEntry | undefined>(options.editId ? getEntries().find(entry => entry.id === options.editId) : undefined);
    const [formOptions, setFormOptions] = useState<PanelOptions>(options);
    const [query, setQuery] = useState("");

    useEffect(() => subscribeEntries(() => setEntries(getEntries())), []);

    const visible = entries.filter(entry => entryMatches(entry, query));

    return (
        <Modal {...rootProps} size="lg" title="Sticky Messages" subtitle={isReady() ? `${entries.length} configured` : "Still loading saved sticky messages"} actions={[{ text: "Close", variant: "secondary", onClick: close }]}>
            {!isReady() && getLoadError() && <div className={cl("notice")} role="alert">{getLoadError()}</div>}
            <div className={cl("panel")}>
                <div className={cl("tabs")}>
                    <button type="button" className={cl("tab", { active: tab === "list" })} onClick={() => setTab("list")}>Sticky messages {entries.length ? `(${entries.length})` : ""}</button>
                    <button type="button" className={cl("tab", { active: tab === "form" })} onClick={() => { setEditing(undefined); setFormOptions({}); setTab("form"); }}>New sticky</button>
                </div>

                {tab === "form" ? (
                    <EntryForm key={editing?.id ?? "new"} initial={editing} options={formOptions} onDone={() => { setEditing(undefined); setFormOptions({}); setTab("list"); }} onCancel={() => { setEditing(undefined); setFormOptions({}); setTab("list"); }} />
                ) : (
                    <>
                        <div className={cl("toolbar")}>
                            <input type="text" className={cl("input")} value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder="Search message, server or channel…" />
                        </div>
                        <div className={cl("list")}>
                            {visible.map(entry => <EntryRow key={entry.id} entry={entry} onEdit={() => { setEditing(entry); setFormOptions({}); setTab("form"); }} />)}
                            {!visible.length && <div className={cl("empty")}><span>{entries.length ? "Nothing matches that search." : "No sticky messages yet."}</span><Button size="small" onClick={() => { setEditing(undefined); setFormOptions({}); setTab("form"); }}>Create a sticky message</Button></div>}
                        </div>
                    </>
                )}
            </div>
        </Modal>
    );
}

export const StickyPanel = ErrorBoundary.wrap(StickyPanelInner, { noop: true });

export function openStickyPanel(options: PanelOptions = {}): void {
    openModal(props => <StickyPanel rootProps={props} close={props.onClose} options={options} />);
}

export function StickySettings() {
    const [entries, setEntries] = useState<StickyEntry[]>(getEntries());
    useEffect(() => subscribeEntries(() => setEntries(getEntries())), []);

    return (
        <div className={cl("settings")}>
            <Button size="small" onClick={() => openStickyPanel({ channelId: SelectedChannelStore.getChannelId() ?? undefined })}>Manage sticky messages</Button>
            <span className={cl("hint")}>{entries.length} configured, {entries.filter(entry => !entry.paused).length} active</span>
        </div>
    );
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, showToast, useEffect, useState } from "@webpack/common";

import type { ScheduledAttachment, ScheduledMessage } from "../types";
import {
    clearEntries,
    formatCountdown,
    formatDateTime,
    formatDuration,
    getChannelDisplayInfo,
    getEntries,
    getGuildDisplayInfo,
    removeEntry,
    sendNow,
    setPaused,
    subscribeEntries
} from "../utils";
import { EntryForm } from "./EntryForm";
import { CalendarIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, RepeatIcon, SendIcon, TrashIcon } from "./Icons";

const cl = classNameFactory("vc-ms-");

type Filter = "all" | "once" | "repeat";

export interface ControlPanelOptions {
    /** Tab to open on. Defaults to the queue. */
    tab?: "queue" | "form";
    /** Prefills the form (used by the chat bar schedule mode). */
    draft?: { channelId: string; content: string; attachments?: ScheduledAttachment[]; sourceChannelId?: string; };
}

function matches(entry: ScheduledMessage, query: string, filter: Filter): boolean {
    if (filter === "once" && entry.repeatInterval) return false;
    if (filter === "repeat" && !entry.repeatInterval) return false;
    if (!query.trim()) return true;

    const needle = query.toLowerCase();
    return entry.content.toLowerCase().includes(needle)
        || getChannelDisplayInfo(entry.channelId).name.toLowerCase().includes(needle)
        || getGuildDisplayInfo(entry.channelId).name.toLowerCase().includes(needle);
}

function EntryRow({ entry, onEdit }: { entry: ScheduledMessage; onEdit: () => void; }) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [sending, setSending] = useState(false);

    const guild = getGuildDisplayInfo(entry.channelId);
    const channel = getChannelDisplayInfo(entry.channelId);
    const isRepeat = !!entry.repeatInterval;

    useEffect(() => {
        if (!confirmDelete) return;
        const timer = setTimeout(() => setConfirmDelete(false), 4000);
        return () => clearTimeout(timer);
    }, [confirmDelete]);

    return (
        <div className={cl("card")}>
            <div className={cl("card-main")}>
                <div className={cl("card-head")}>
                    {guild.avatar
                        ? <img className={cl("avatar")} src={guild.avatar} alt="" />
                        : <span className={cl("avatar", "avatar-fallback")}>{isRepeat ? "R" : "1"}</span>}
                    <span className={cl("card-guild")}>{guild.name}</span>
                    <span className={cl("card-sep")}>/</span>
                    <span className={cl("card-channel")}>{channel.name}</span>
                    <span className={cl("badge", isRepeat ? "badge-repeat" : "badge-once")}>
                        {isRepeat ? <><RepeatIcon width={12} height={12} /> every {formatDuration(entry.repeatInterval!)}</> : "once"}
                        {isRepeat && entry.repeatRemaining != null ? ` · ${entry.repeatRemaining} left` : ""}
                    </span>
                </div>

                <div className={cl("card-content")}>{entry.content || "(attachment only)"}</div>

                <div className={cl("card-meta")}>
                    {entry.paused && <><span className={cl("meta-item")}>paused</span><span className={cl("meta-dot")}>·</span></>}
                    <span className={cl("meta-item")}>{formatCountdown(entry.scheduledTime)}</span>
                    <span className={cl("meta-dot")}>·</span>
                    <span className={cl("meta-item")}>{formatDateTime(entry.scheduledTime)}</span>
                    {!!entry.sentCount && (
                        <>
                            <span className={cl("meta-dot")}>·</span>
                            <span className={cl("meta-item")}>sent {entry.sentCount}×</span>
                        </>
                    )}
                    {!!entry.attachments?.length && (
                        <>
                            <span className={cl("meta-dot")}>·</span>
                            <span className={cl("meta-item")}>{entry.attachments.length} file(s)</span>
                        </>
                    )}
                    {entry.lastError && (
                        <>
                            <span className={cl("meta-dot")}>·</span>
                            <span className={cl("meta-item", "meta-error")}>{entry.lastError}</span>
                        </>
                    )}
                </div>
            </div>

            <div className={cl("card-actions")}>
                <button
                    type="button"
                    className={cl("icon-btn", { active: entry.paused })}
                    title={entry.paused ? "Resume" : "Pause"}
                    onClick={async () => {
                        if (!await setPaused(entry.id, !entry.paused)) showToast({ text: "Could not update the schedule", variant: "critical" });
                    }}
                >
                    {entry.paused ? <PlayIcon /> : <PauseIcon />}
                </button>
                <button
                    type="button"
                    className={cl("icon-btn")}
                    title="Send now"
                    disabled={sending || entry.sending}
                    onClick={async () => {
                        setSending(true);
                        try {
                            if (!await sendNow(entry.id)) showToast({ text: entry.lastError ?? "Could not send now", variant: "critical" });
                        } finally {
                            setSending(false);
                        }
                    }}
                >
                    <SendIcon />
                </button>
                <button type="button" className={cl("icon-btn")} title="Edit" onClick={onEdit}>
                    <PencilIcon />
                </button>
                <button
                    type="button"
                    className={cl("icon-btn", "icon-btn-danger", { confirming: confirmDelete })}
                    title={confirmDelete ? "Click again to delete" : "Delete"}
                    onClick={async () => {
                        if (!confirmDelete) return setConfirmDelete(true);
                        if (!await removeEntry(entry.id)) showToast({ text: "Could not remove the schedule", variant: "critical" });
                    }}
                >
                    <TrashIcon />
                </button>
            </div>
        </div>
    );
}

function ControlPanelInner({ rootProps, close, options }: { rootProps: RenderModalProps; close: () => void; options: ControlPanelOptions; }) {
    const [entries, setEntries] = useState<ScheduledMessage[]>(getEntries);
    const [tab, setTab] = useState<"queue" | "form">(options.tab ?? "queue");
    const [editing, setEditing] = useState<ScheduledMessage | undefined>();
    const [draft, setDraft] = useState(options.draft);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState<Filter>("all");
    const [confirmClear, setConfirmClear] = useState(false);
    const [, setClock] = useState(0);

    useEffect(() => subscribeEntries(() => setEntries(getEntries())), []);
    useEffect(() => {
        const timer = setInterval(() => setClock(tick => tick + 1), 1000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => {
        if (!confirmClear) return;
        const timer = setTimeout(() => setConfirmClear(false), 4000);
        return () => clearTimeout(timer);
    }, [confirmClear]);

    const repeating = entries.filter(entry => entry.repeatInterval).length;
    const next = entries.length ? Math.min(...entries.map(entry => entry.scheduledTime)) : null;
    const visible = entries.filter(entry => matches(entry, query, filter));

    const title = (
        <div className={cl("header")}>
            <span className={cl("header-icon")}><CalendarIcon width={22} height={22} /></span>
            <span className={cl("header-text")}>
                <span className={cl("header-title")}>Message Scheduler</span>
                <span className={cl("header-sub")}>
                    {entries.length} queued{repeating ? ` · ${repeating} repeating` : ""}{next ? ` · next ${formatCountdown(next)}` : ""}
                </span>
            </span>
        </div>
    );

    return (
        <Modal
            {...rootProps}
            size="lg"
            title={title}
            actions={[
                { text: "Close", variant: "secondary", onClick: close }
            ]}
        >
            <div className={cl("panel")}>
                <div className={cl("tabs")}>
                    <button type="button" className={cl("tab", { active: tab === "queue" })} onClick={() => setTab("queue")}>
                        Queue {entries.length ? `(${entries.length})` : ""}
                    </button>
                    <button
                        type="button"
                        className={cl("tab", { active: tab === "form" })}
                        onClick={() => {
                            setEditing(undefined);
                            setDraft(undefined);
                            setTab("form");
                        }}
                    >
                        <PlusIcon width={14} height={14} /> New message
                    </button>
                </div>

                {tab === "queue" ? (
                    <>
                        <div className={cl("toolbar")}>
                            <input
                                type="text"
                                className={cl("search-input")}
                                value={query}
                                onChange={event => setQuery(event.currentTarget.value)}
                                placeholder="Search message, server or channel…"
                            />
                            <div className={cl("segment")}>
                                {(["all", "once", "repeat"] as const).map(value => (
                                    <button
                                        type="button"
                                        key={value}
                                        className={cl("segment-btn", { active: filter === value })}
                                        onClick={() => setFilter(value)}
                                    >
                                        {value === "all" ? "All" : value === "once" ? "One-shot" : "Repeating"}
                                    </button>
                                ))}
                            </div>
                            <Button
                                size="small"
                                variant={confirmClear ? "dangerPrimary" : "dangerSecondary"}
                                onClick={async () => {
                                    if (confirmClear) {
                                        if (!await clearEntries()) showToast({ text: "Could not clear schedules", variant: "critical" });
                                        setConfirmClear(false);
                                    } else {
                                        setConfirmClear(true);
                                    }
                                }}
                            >
                                {confirmClear ? "Confirm clear" : "Clear all"}
                            </Button>
                        </div>

                        <div className={cl("list")}>
                            {visible.map(entry => (
                                <EntryRow
                                    key={entry.id}
                                    entry={entry}
                                    onEdit={() => {
                                        setEditing(entry);
                                        setTab("form");
                                    }}
                                />
                            ))}
                            {!visible.length && (
                                <div className={cl("empty")}>
                                    <CalendarIcon width={44} height={44} />
                                    <span>{entries.length ? "Nothing matches that filter" : "Nothing scheduled yet"}</span>
                                    <Button size="small" onClick={() => { setEditing(undefined); setTab("form"); }}>
                                        Schedule a message
                                    </Button>
                                </div>
                            )}
                        </div>
                    </>
                ) : (
                    <EntryForm
                        key={editing?.id ?? "new"}
                        initial={editing}
                        draft={editing ? undefined : draft}
                        onSaved={() => {
                            setEditing(undefined);
                            setDraft(undefined);
                            setTab("queue");
                        }}
                        onCancel={() => {
                            setEditing(undefined);
                            setDraft(undefined);
                            setTab("queue");
                        }}
                    />
                )}
            </div>
        </Modal>
    );
}

export const ControlPanel = ErrorBoundary.wrap(ControlPanelInner, { noop: true });

export function openControlPanel(options: ControlPanelOptions = {}): void {
    openModal(props => <ControlPanel rootProps={props} close={props.onClose} options={options} />);
}

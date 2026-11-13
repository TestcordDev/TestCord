/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { AttachmentIcon, LogsIcon } from "@components/Icons";
import { copyWithToast, openUserProfile } from "@utils/discord";
import type { RenderModalProps } from "@vencord/discord-types";
import { Alerts, ChannelStore, GuildStore, MaskedLink, Modal, NavigationRouter, openModal, Parser, ScrollerThin, showToast, TextInput, Toasts, useEffect, useState } from "@webpack/common";

import { getLogPage, getLogStats, setLogProtected, setLogsProtected } from "./db";
import { clearAllLogs, deleteLog, deleteManyLogs } from "./engine";
import { exportLogRecords, exportLogs, importLogs } from "./io";
import { restoreAttachmentBlobs } from "./saveImage";
import { settings } from "./settings";
import { LogRecord, LogStats, LogStatus, LogViewStatus } from "./types";
import { cl, collectLoggedMessageText, mediaSrc } from "./utils";

const STATUS_OPTIONS: LogViewStatus[] = ["ALL", LogStatus.DELETED, LogStatus.EDITED, LogStatus.GHOST_PINGED];
const STATUS_LABELS: Record<LogViewStatus, string> = {
    ALL: "All logs",
    [LogStatus.DELETED]: "Deleted",
    [LogStatus.EDITED]: "Edited",
    [LogStatus.GHOST_PINGED]: "Ghost pings"
};

function formatTimestamp(ts: unknown): string {
    if (ts == null) return "";
    const date = new Date(String(ts));
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}
const STATUS_CLASSES: Record<LogStatus, string> = {
    [LogStatus.DELETED]: "deleted",
    [LogStatus.EDITED]: "edited",
    [LogStatus.GHOST_PINGED]: "ghostPinged"
};

interface LogsModalProps {
    modalProps: RenderModalProps;
    initialQuery?: string;
}

function formatBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface LogEntryProps {
    record: LogRecord;
    onDelete: (id: string) => void;
    onProtect: (id: string, value: boolean) => void;
}

function LoggedComponent({ component }: { component: any; }) {
    if (!component || typeof component !== "object") return null;
    if (typeof component.content === "string" && component.content) {
        return <div className={cl("component-text")}>{Parser.parse(component.content)}</div>;
    }
    if (component.type === 14) return <hr className={cl("component-separator")} />;
    if (component.type === 2 && component.label) {
        return <div className={cl("component-text")}>{String(component.label)}{component.url ? ` (${component.url})` : ""}</div>;
    }
    const mediaItems = Array.isArray(component.media) ? component.media : component.media ? [component.media] : [];
    const nested = Array.isArray(component.components) ? component.components : [];
    if (mediaItems.length > 0 || nested.length > 0 || component.accessory) {
        return (
            <div className={cl("component-group")}>
                {mediaItems.map((item: any, i: number) => {
                    const src = mediaSrc(item) ?? mediaSrc(item?.media);
                    if (!src) return typeof item?.description === "string" ? <div key={i} className={cl("component-text")}>{item.description}</div> : null;
                    return <img key={i} src={src} alt={item?.description ?? item?.alt ?? ""} style={{ maxWidth: "100%", borderRadius: 4, marginTop: 4 }} />;
                })}
                {nested.map((child: any, i: number) => <LoggedComponent key={i} component={child} />)}
                {component.accessory && <LoggedComponent component={component.accessory} />}
                {component.label && nested.length === 0 && mediaItems.length === 0 && <div className={cl("component-text")}>{String(component.label)}</div>}
            </div>
        );
    }
    if (component.label) return <div className={cl("component-text")}>{String(component.label)}</div>;
    if (component.placeholder) return <div className={cl("muted")}>{String(component.placeholder)}</div>;
    if (component.value) return <div className={cl("component-text")}>{String(component.value)}</div>;
    return null;
}

function LoggedEmbed({ embed }: { embed: any; }) {
    const imageSrc = mediaSrc(embed.image);
    const thumbnailSrc = mediaSrc(embed.thumbnail);
    const videoSrc = mediaSrc(embed.video);
    const authorIcon = embed.author?.icon_url ?? embed.author?.proxy_icon_url ?? embed.author?.proxyIconUrl;
    const footerIcon = embed.footer?.icon_url ?? embed.footer?.proxy_icon_url ?? embed.footer?.proxyIconUrl;
    return (
        <div
            className={cl("embed")}
            style={typeof embed.color === "number" ? { borderLeftColor: `#${embed.color.toString(16).padStart(6, "0")}` } : undefined}
        >
            {embed.author?.name && (
                <div className={cl("embed-author")}>
                    {authorIcon && <img src={authorIcon} alt="" style={{ width: 16, height: 16, borderRadius: "50%" }} />}
                    {embed.author.url ? <MaskedLink href={embed.author.url}>{embed.author.name}</MaskedLink> : <strong>{embed.author.name}</strong>}
                </div>
            )}
            {embed.title && (
                <div className={cl("embed-title")}>
                    {embed.url ? <MaskedLink href={embed.url}><strong>{embed.title}</strong></MaskedLink> : <strong>{embed.title}</strong>}
                </div>
            )}
            {embed.description && <div className={cl("embed-description")}>{Parser.parse(embed.description)}</div>}
            {embed.fields?.map((f: any, j: number) => (
                <div key={j} className={cl("embed-field")}><strong>{f.name}</strong>: {f.value ? Parser.parse(f.value) : null}</div>
            ))}
            {imageSrc && <img src={imageSrc} alt="" style={{ maxWidth: "100%", borderRadius: 4, marginTop: 4 }} />}
            {thumbnailSrc && <img src={thumbnailSrc} alt="" style={{ maxWidth: 80, borderRadius: 4, marginTop: 4 }} />}
            {videoSrc && !imageSrc && (
                <MaskedLink href={videoSrc}>{videoSrc}</MaskedLink>
            )}
            {(embed.footer?.text || embed.timestamp) && (
                <div className={cl("embed-footer")}>
                    {footerIcon && <img src={footerIcon} alt="" style={{ width: 14, height: 14, borderRadius: "50%" }} />}
                    <span>{[embed.footer?.text, embed.timestamp ? (Number.isNaN(Date.parse(String(embed.timestamp))) ? "" : new Date(embed.timestamp).toLocaleString()) : ""].filter(Boolean).join(" • ")}</span>
                </div>
            )}
            {embed.provider?.name && (
                <div className={cl("embed-provider")}>
                    {embed.provider.url ? <MaskedLink href={embed.provider.url}>{embed.provider.name}</MaskedLink> : embed.provider.name}
                </div>
            )}
            {embed.url && !embed.title && !embed.description && !(embed.fields?.length) && !imageSrc && !thumbnailSrc && !videoSrc && (
                <MaskedLink href={embed.url}>{embed.url}</MaskedLink>
            )}
        </div>
    );
}

function LogEntry({ record, onDelete, onProtect }: LogEntryProps) {
    const { message, status } = record;
    const channel = ChannelStore.getChannel(message.channel_id);
    const guild = GuildStore.getGuild(message.guild_id ?? message.guildId ?? channel?.guild_id);
    const authorName = message.author.global_name ?? message.author.globalName ?? message.author.username;
    const location = guild && channel
        ? `#${channel.name} in ${guild.name}`
        : channel?.name ?? "Direct messages";

    return (
        <article className={cl("entry", { protected: record.protected })}>
            <div className={cl("entry-header")}>
                <div className={cl("identity")}>
                    <strong className={cl("author")}>{authorName}</strong>
                    <span className={cl("location")} title={location}>{location}</span>
                </div>
                <span className={cl("status", STATUS_CLASSES[status])}>{STATUS_LABELS[status]}</span>
            </div>
            <div className={cl("content")}>
                {message.content ? Parser.parse(message.content) : <span className={cl("muted")}>No text content.</span>}
            </div>
            {message.embeds && message.embeds.length > 0 && (
                <div className={cl("embeds")}>
                    {message.embeds.map((embed: any, i: number) => <LoggedEmbed key={i} embed={embed} />)}
                </div>
            )}
            {(message as any).components && (message as any).components.length > 0 && (
                <div className={cl("components")}>
                    {(message as any).components.map((component: any, i: number) => <LoggedComponent key={i} component={component} />)}
                </div>
            )}
            {((message as any).stickerItems?.length > 0 || (message as any).stickers?.length > 0) && (
                <div className={cl("stickers")}>
                    {((message as any).stickerItems ?? (message as any).stickers ?? []).map((sticker: any, i: number) => (
                        <span key={sticker?.id ?? i} className={cl("sticker")}>{sticker?.name ?? "Sticker"}</span>
                    ))}
                </div>
            )}
            {(message as any).poll?.question?.text && (
                <div className={cl("poll")}>
                    <strong>{(message as any).poll.question.text}</strong>
                    {(message as any).poll.answers?.map?.((answer: any, i: number) => (
                        <div key={answer?.answer_id ?? i} className={cl("poll-answer")}>{answer?.text ?? answer?.poll_media?.text ?? `Option ${i + 1}`}</div>
                    ))}
                </div>
            )}
            {message.attachments.length > 0 && (
                <div className={cl("attachments")}>
                    {message.attachments.map((attachment, i) => (
                        <MaskedLink key={attachment.id ?? i} href={attachment.blobUrl ?? attachment.url ?? "#"}>
                            <AttachmentIcon width={14} height={14} />
                            {attachment.filename ?? "Attachment"}
                        </MaskedLink>
                    ))}
                </div>
            )}
            {message.editHistory && message.editHistory.length > 0 && (
                <details className={cl("history")}>
                    <summary>{message.editHistory.length} previous version{message.editHistory.length === 1 ? "" : "s"}</summary>
                    {message.editHistory.map(edit => (
                        <div key={`${edit.timestamp}:${edit.content}`} className={cl("history-entry")}>
                            <time>{formatTimestamp(edit.timestamp)}</time>
                            {edit.content && <div>{Parser.parse(edit.content)}</div>}
                            {edit.embeds?.map((embed: any, i: number) => <LoggedEmbed key={i} embed={embed} />)}
                            {edit.components?.length ? (
                                <div className={cl("components")}>
                                    {edit.components.map((component: any, i: number) => <LoggedComponent key={i} component={component} />)}
                                </div>
                            ) : null}
                            {edit.attachments?.length ? (
                                <div className={cl("attachments")}>
                                    {edit.attachments.map((attachment, i) => (
                                        <MaskedLink key={attachment.id ?? i} href={attachment.blobUrl ?? attachment.url ?? "#"}>
                                            <AttachmentIcon width={14} height={14} />
                                            {attachment.filename ?? "Attachment"}
                                        </MaskedLink>
                                    ))}
                                </div>
                            ) : null}
                            {!edit.content && !edit.embeds?.length && !edit.attachments?.length && <div className={cl("muted")}>No text content.</div>}
                        </div>
                    ))}
                </details>
            )}
            <div className={cl("entry-footer")}>
                <div className={cl("entry-meta")}>
                    <time>{formatTimestamp(message.timestamp)}</time>
                    {message.attachments.length > 0 && (
                        <span>{message.attachments.length} attachment{message.attachments.length === 1 ? "" : "s"}</span>
                    )}
                </div>
                <div className={cl("actions")}>
                    <Button
                        size="xs"
                        variant={record.protected ? "positive" : "secondary"}
                        onClick={() => onProtect(message.id, !record.protected)}
                    >
                        {record.protected ? "Protected" : "Protect"}
                    </Button>
                    <Button size="xs" variant="secondary" title="Copy message text" onClick={() => copyWithToast(collectLoggedMessageText(message) || message.content)}>Copy</Button>
                    <Button size="xs" variant="secondary" title="Copy raw message data" onClick={() => copyWithToast(JSON.stringify(message, null, 2))}>Raw</Button>
                    <Button size="xs" variant="secondary" title="Open author profile" onClick={() => openUserProfile(String(message.author.id))}>Profile</Button>
                    <Button
                        size="xs"
                        variant="secondary"
                        title="Jump to message"
                        onClick={() => NavigationRouter.transitionTo(`/channels/${guild?.id ?? "@me"}/${message.channel_id}/${message.id}`)}
                    >
                        Open
                    </Button>
                    <Button size="xs" variant="dangerSecondary" title="Delete this log" onClick={() => onDelete(message.id)}>Delete</Button>
                </div>
            </div>
        </article>
    );
}

function LogsModal({ modalProps, initialQuery = "" }: LogsModalProps) {
    const [status, setStatus] = useState<LogViewStatus>("ALL");
    const [query, setQuery] = useState(initialQuery);
    const [newest, setNewest] = useState(settings.store.sortNewest);
    const [records, setRecords] = useState<LogRecord[]>([]);
    const [cursor, setCursor] = useState<string>();
    const [hasMore, setHasMore] = useState(false);
    const [total, setTotal] = useState(0);
    const [pending, setPending] = useState(true);
    const [revision, setRevision] = useState(0);
    const [statsRevision, setStatsRevision] = useState(0);
    const [stats, setStats] = useState<LogStats>();

    useEffect(() => {
        let active = true;
        setPending(true);

        const timeout = setTimeout(async () => {
            try {
                const page = await getLogPage(status, newest, settings.store.pageSize, query);
                if (!active) return;
                setRecords(page.records);
                setCursor(page.cursor);
                setHasMore(page.hasMore);
                setTotal(page.total);
                void restoreAttachmentBlobs(page.records.flatMap(record => record.message.attachments)).catch(() => { });
            } catch {
                if (!active) return;
                setRecords([]);
                setCursor(undefined);
                setHasMore(false);
            } finally {
                if (active) setPending(false);
            }
        }, 250);

        return () => {
            active = false;
            clearTimeout(timeout);
        };
    }, [status, query, newest, revision]);

    useEffect(() => {
        let active = true;
        void (async () => {
            try {
                const value = await getLogStats();
                if (active) setStats(value);
            } catch {
                // Ignore unreadable IDB records during stats sampling
            }
        })();
        return () => {
            active = false;
        };
    }, [statsRevision]);

    function refresh() {
        setRevision(current => current + 1);
        setStatsRevision(current => current + 1);
    }

    async function loadMore() {
        if (!cursor || pending) return;
        setPending(true);
        try {
            const page = await getLogPage(status, newest, settings.store.pageSize, query, cursor);
            setRecords(current => [...current, ...page.records]);
            setCursor(page.cursor);
            setHasMore(page.hasMore);
            void restoreAttachmentBlobs(page.records.flatMap(record => record.message.attachments)).catch(() => { });
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to load more message logs.", Toasts.Type.FAILURE);
            setHasMore(false);
        } finally {
            setPending(false);
        }
    }

    async function removeLog(id: string) {
        try {
            await deleteLog(id);
            setRecords(current => current.filter(record => record.message_id !== id));
            setTotal(current => Math.max(0, current - 1));
            setStatsRevision(current => current + 1);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to delete message log.", Toasts.Type.FAILURE);
        }
    }

    async function protectLog(id: string, value: boolean) {
        try {
            const updated = await setLogProtected(id, value);
            if (!updated) return;
            setRecords(current => current.map(record => record.message_id === id ? updated : record));
            setStatsRevision(current => current + 1);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to update log protection.", Toasts.Type.FAILURE);
        }
    }

    async function exportBackup() {
        try {
            const count = await exportLogs();
            showToast(`Exported ${count} message logs.`, Toasts.Type.SUCCESS);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to export message logs.", Toasts.Type.FAILURE);
        }
    }

    async function importBackup() {
        try {
            const count = await importLogs();
            if (count == null) return;
            showToast(`Imported ${count} message logs.`, Toasts.Type.SUCCESS);
            refresh();
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to import message logs.", Toasts.Type.FAILURE);
        }
    }

    async function protectVisible(value: boolean) {
        try {
            const ids = records.map(record => record.message_id);
            await setLogsProtected(ids, value);
            setRecords(current => current.map(record => ({ ...record, protected: value })));
            setStatsRevision(current => current + 1);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Failed to update log protection.", Toasts.Type.FAILURE);
        }
    }

    function confirmClearVisible() {
        Alerts.show({
            title: "Clear visible logs",
            body: `Remove the ${records.length} currently loaded logs?`,
            confirmText: "Clear",
            confirmVariant: "critical-primary",
            cancelText: "Cancel",
            onConfirm: async () => {
                try {
                    await deleteManyLogs(records.filter(record => !record.protected).map(record => record.message_id));
                    refresh();
                } catch (error) {
                    showToast(error instanceof Error ? error.message : "Failed to clear visible logs.", Toasts.Type.FAILURE);
                }
            }
        });
    }

    function confirmClearAll() {
        Alerts.show({
            title: "Clear unprotected logs",
            body: "Remove every saved log except protected entries?",
            confirmText: "Clear unprotected",
            confirmVariant: "critical-primary",
            cancelText: "Cancel",
            onConfirm: async () => {
                try {
                    await clearAllLogs();
                    refresh();
                } catch (error) {
                    showToast(error instanceof Error ? error.message : "Failed to clear unprotected logs.", Toasts.Type.FAILURE);
                }
            }
        });
    }

    return (
        <Modal
            {...modalProps}
            size="lg"
            title="MessageLoggerTestcord"
            actions={[
                { text: "Clear visible", variant: "critical-secondary", disabled: records.length === 0, onClick: confirmClearVisible },
                { text: "Clear unprotected", variant: "critical-primary", onClick: confirmClearAll }
            ]}
        >
            <div className={cl("root")}>
                <div className={cl("toolbar")}>
                    <div className={cl("overview")}>
                        <div>
                            <strong>{total.toLocaleString()} matching log{total === 1 ? "" : "s"}</strong>
                            <span>{records.length === total ? "All results loaded" : `Showing ${records.length.toLocaleString()} loaded results`}</span>
                        </div>
                        <Button
                            className={cl("sort")}
                            size="small"
                            variant="secondary"
                            onClick={() => setNewest(value => !value)}
                        >
                            {newest ? "Newest first" : "Oldest first"}
                        </Button>
                    </div>
                    {stats && (
                        <div className={cl("stats")}>
                            <span><strong>{stats.total.toLocaleString()}</strong> Total</span>
                            <span><strong>{stats.deleted.toLocaleString()}</strong> Deleted</span>
                            <span><strong>{stats.edited.toLocaleString()}</strong> Edited</span>
                            <span><strong>{stats.ghostPinged.toLocaleString()}</strong> Ghost pings</span>
                            <span><strong>{stats.protected.toLocaleString()}</strong> Protected</span>
                            <span><strong>{formatBytes(stats.estimatedBytes)}</strong> Storage</span>
                        </div>
                    )}
                    <TextInput
                        aria-label="Search message logs"
                        value={query}
                        onChange={setQuery}
                        placeholder="Search content, author, channel, server, or ID"
                    />
                    <div className={cl("filters")}>
                        <span className={cl("section-label")}>Filter</span>
                        <div className={cl("tabs")}>
                            {STATUS_OPTIONS.map(option => (
                                <Button
                                    key={option}
                                    size="small"
                                    variant={status === option ? "primary" : "secondary"}
                                    aria-pressed={status === option}
                                    onClick={() => setStatus(option)}
                                >
                                    {STATUS_LABELS[option]}
                                </Button>
                            ))}
                        </div>
                    </div>
                    <details className={cl("search-help")}>
                        <summary>Advanced search syntax</summary>
                        <span><code>from:</code>, <code>channel:</code>, <code>guild:</code>, <code>id:</code>, <code>before:</code>, <code>after:</code>, <code>has:attachment</code>, <code>has:embed</code>, <code>has:link</code>, <code>has:edit</code>, <code>is:protected</code>, <code>is:deleted</code>, <code>is:edited</code>, <code>is:ghost</code>. Prefix a term with <code>-</code> to exclude it.</span>
                    </details>
                    <div className={cl("backup-actions")}>
                        <span className={cl("section-label")}>Manage data</span>
                        <Button size="small" variant="secondary" onClick={exportBackup}>Export backup</Button>
                        <Button size="small" variant="secondary" disabled={records.length === 0} onClick={() => exportLogRecords(records, "message-logger-testcord-visible")}>Export visible</Button>
                        <Button size="small" variant="secondary" onClick={importBackup}>Import backup</Button>
                        <Button size="small" variant="secondary" disabled={records.length === 0} onClick={() => protectVisible(true)}>Protect visible</Button>
                        <Button size="small" variant="secondary" disabled={records.length === 0} onClick={() => protectVisible(false)}>Unprotect visible</Button>
                    </div>
                </div>
                <ScrollerThin fade className={cl("scroller")}>
                    {records.map(record => <LogEntry key={record.message_id} record={record} onDelete={removeLog} onProtect={protectLog} />)}
                    {!pending && records.length === 0 && (
                        <div className={cl("empty")}>
                            <LogsIcon width={36} height={36} />
                            <strong>No matching logs</strong>
                            <span>Try another filter or search query.</span>
                        </div>
                    )}
                    {pending && <div className={cl("empty")}><span>Loading logs…</span></div>}
                    {!pending && hasMore && (
                        <Button className={cl("load-more")} variant="secondary" onClick={loadMore}>Load more</Button>
                    )}
                </ScrollerThin>
            </div>
        </Modal>
    );
}

const SafeLogsModal = ErrorBoundary.wrap(LogsModal, { noop: true });

export function openLogs(initialQuery?: string) {
    return openModal(modalProps => <SafeLogsModal modalProps={modalProps} initialQuery={initialQuery} />);
}

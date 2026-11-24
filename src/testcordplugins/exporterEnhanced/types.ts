/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ExportFormat = "html" | "txt" | "md" | "json" | "jsonl" | "csv" | "xml" | "yaml" | "bbcode" | "whatsapp";
export type ExportTab = "messages" | "members" | "both";
export type HtmlTheme = "dark" | "light" | "auto";
export type MemberStatusFilter = "all" | "online" | "offline";

/** Every knob of an export. All of it is persisted (last used / presets). */
export interface ExportOptions {
    // formats
    chatFormat: ExportFormat;
    memberFormat: ExportFormat;

    // range & limits
    after: string; // "" | YYYY-MM-DD (local, inclusive)
    before: string; // "" | YYYY-MM-DD (local, inclusive)
    maxMessages: number; // 0 = unlimited, otherwise the newest N messages
    loadedOnly: boolean; // use only what Discord already has in memory

    // message filters
    authorsInclude: string; // comma separated names / ids
    authorsExclude: string;
    contains: string;
    useRegex: boolean;
    caseSensitive: boolean;
    minLength: number;
    onlyWithAttachments: boolean;
    onlyWithEmbeds: boolean;
    onlyWithLinks: boolean;
    onlyWithReactions: boolean;
    onlyPinned: boolean;
    hideBots: boolean;
    hideSystem: boolean;

    // message content
    includeAttachments: boolean;
    includeEmbeds: boolean;
    includeReactions: boolean;
    includeStickers: boolean;
    includeReplies: boolean;
    includePolls: boolean;
    includeDeleted: boolean;
    includeAvatars: boolean;

    // media download (→ zip)
    downloadMedia: boolean;
    mediaAttachments: boolean;
    mediaAvatars: boolean;
    mediaEmojis: boolean;
    mediaEmbeds: boolean;
    maxMediaMb: number;

    // output
    theme: HtmlTheme;
    use24h: boolean;
    groupMessages: boolean;
    partitionSize: number; // 0 = single file
    packaging: "auto" | "zip" | "files";
    destination: "ask" | "folder";
    filenameTemplate: string;
    concurrency: number;

    // members
    memberIncludeIcons: boolean;
    memberIncludeDetails: boolean;
    memberIncludeRoles: boolean;
    memberIncludeBots: boolean;
    memberStatus: MemberStatusFilter;
}

export const DEFAULT_OPTIONS: ExportOptions = {
    chatFormat: "html",
    memberFormat: "json",

    after: "",
    before: "",
    maxMessages: 0,
    loadedOnly: false,

    authorsInclude: "",
    authorsExclude: "",
    contains: "",
    useRegex: false,
    caseSensitive: false,
    minLength: 0,
    onlyWithAttachments: false,
    onlyWithEmbeds: false,
    onlyWithLinks: false,
    onlyWithReactions: false,
    onlyPinned: false,
    hideBots: false,
    hideSystem: false,

    includeAttachments: true,
    includeEmbeds: true,
    includeReactions: true,
    includeStickers: true,
    includeReplies: true,
    includePolls: true,
    includeDeleted: true,
    includeAvatars: true,

    downloadMedia: false,
    mediaAttachments: true,
    mediaAvatars: true,
    mediaEmojis: true,
    mediaEmbeds: false,
    maxMediaMb: 50,

    theme: "dark",
    use24h: true,
    groupMessages: true,
    partitionSize: 0,
    packaging: "auto",
    destination: "ask",
    filenameTemplate: "{guild} - {category} - {channel} [{id}]",
    concurrency: 2,

    memberIncludeIcons: true,
    memberIncludeDetails: true,
    memberIncludeRoles: true,
    memberIncludeBots: true,
    memberStatus: "all",
};

/* ───────────── serialized data model ───────────── */

export interface EmojiRef {
    id: string | null;
    name: string;
    animated: boolean;
    imageUrl: string | null;
}

export interface ExAuthor {
    id: string;
    name: string; // display name in this context (nickname → global name → username)
    username: string;
    globalName: string | null;
    nickname: string | null;
    discriminator: string;
    color: string | null; // role colour (#rrggbb)
    bot: boolean;
    avatarUrl: string;
}

export interface ExAttachment {
    id: string;
    url: string;
    filename: string;
    size: number;
    contentType: string;
    width: number | null;
    height: number | null;
    description: string | null;
    spoiler: boolean;
}

export interface ExEmbed {
    type: string;
    title?: string;
    description?: string;
    url?: string;
    color?: string | null;
    timestamp?: string;
    provider?: string;
    author?: { name: string; url?: string; iconUrl?: string; };
    footer?: { text: string; iconUrl?: string; };
    fields: Array<{ name: string; value: string; inline: boolean; }>;
    image?: { url: string; width?: number; height?: number; };
    thumbnail?: { url: string; width?: number; height?: number; };
    video?: { url: string; width?: number; height?: number; };
}

export interface ExSticker { id: string; name: string; formatType: number; url: string | null; }
export interface ExReaction { emoji: EmojiRef; count: number; }

export interface ExReplyPreview {
    authorId: string;
    authorName: string;
    authorColor: string | null;
    authorAvatarUrl: string;
    content: string;
    hasAttachments: boolean;
}

export interface ExPoll {
    question: string;
    answers: Array<{ text: string; emoji: string | null; votes: number | null; }>;
    multiselect: boolean;
    finalized: boolean;
}

export interface ExForward {
    timestamp: string | null;
    content: string;
    attachments: ExAttachment[];
    embeds: ExEmbed[];
}

export interface ExMessage {
    id: string;
    type: number;
    timestamp: string;
    editedTimestamp: string | null;
    callEndedTimestamp: string | null;
    isPinned: boolean;
    deleted: boolean;
    content: string; // raw Discord markdown
    author: ExAuthor;
    attachments: ExAttachment[];
    embeds: ExEmbed[];
    stickers: ExSticker[];
    reactions: ExReaction[];
    mentions: Array<{ id: string; name: string; }>;
    reference: { messageId: string | null; channelId: string | null; guildId: string | null; } | null;
    replyPreview: ExReplyPreview | null;
    replyMissing: boolean;
    forwarded: ExForward | null;
    interaction: { command: string; userName: string; } | null;
    poll: ExPoll | null;
    buttons: Array<{ label: string; url: string | null; }>;
    threadName: string | null;
}

export interface ChannelInfo {
    id: string;
    name: string;
    type: number;
    topic: string | null;
    guildId: string | null;
    guildName: string;
    guildIconUrl: string | null;
    categoryId: string | null;
    categoryName: string;
    nsfw: boolean;
}

/** Node in the channel picker. */
export interface ChannelNode {
    id: string;
    name: string;
    type: number;
    topic: string | null;
    categoryId: string | null;
    categoryName: string;
    isThread: boolean;
    parentName: string | null;
    selectable: boolean;
    canRead: boolean;
    nsfw: boolean;
    iconUrl: string | null;
    position: number;
}

export interface SourceItem { id: string; name: string; iconUrl: string | null; isDm: boolean; }

export interface Resolver {
    user(id: string): string | null;
    role(id: string): { name: string; color: string | null; } | null;
    channel(id: string): string | null;
    addUser(id: string, name: string): void;
}

export interface AssetResolver {
    /** Returns the local relative path if the asset was bundled, otherwise the original URL. */
    resolve(url: string | null | undefined): string;
}

/* ───────────── job / progress ───────────── */

export type JobItemState = "queued" | "fetching" | "downloading" | "building" | "done" | "error" | "skipped";

export interface JobItem {
    id: string;
    label: string;
    state: JobItemState;
    count: number;
    pct: number | null;
    note: string;
    startedAt: number;
    rate: number; // msgs / s
}

export type JobStatus = "idle" | "running" | "done" | "error" | "cancelled";

export interface ExportResult {
    filename: string;
    files: number;
    messages: number;
    members: number;
    mediaFiles: number;
    mediaFailed: number;
    bytes: number;
    errors: string[];
    partial: boolean;
    savedTo: string;
    savedPath: string | null;
    method: string;
    note: string | null;
}

/** What the fetcher needs to know; keeps it independent from the whole option set. */
export type ExOptionsLike = Pick<ExportOptions, "after" | "before" | "maxMessages" | "loadedOnly" | "includeDeleted">;

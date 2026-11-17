/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { ImageIcon, StickerIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import { fetchUserProfile } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { pluralize } from "@utils/misc";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Channel, Guild, Message, User } from "@vencord/discord-types";
import { ChannelStore, Menu, MessageStore, showToast, Toasts, UserProfileStore } from "@webpack/common";
import type { KeyboardEvent } from "react";

import { applyTemplate, bannerMedia, collectEmojis, collectMedia, guildMedia, Media, mediaFromUrl, Source, sourceFromMessage, sourceFromUser, userMedia } from "./media";
import style from "./styles.css?managed";

const Native = VencordNative.pluginHelpers.BetterDownload as PluginNative<typeof import("./native")>;
const logger = new Logger("BetterDownload");
const FOLDER_KEYS = ["folder"] as const;
let running = false;

function DownloadIcon({ height = 24, width = 24, className }: { height?: number | string; width?: number | string; className?: string; }) {
    return <svg className={className} height={height} width={width} viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a1 1 0 0 1 1 1v10.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V3a1 1 0 0 1 1-1ZM3 20a1 1 0 1 0 0 2h18a1 1 0 1 0 0-2H3Z" /></svg>;
}

async function pickFolder() {
    const { dir, error } = await Native.pickFolder(settings.store.folder);
    if (error) showToast(error, Toasts.Type.FAILURE);
    if (dir) settings.store.folder = dir;
    return dir;
}

function FolderPicker() {
    const { folder } = settings.use(FOLDER_KEYS);
    return <div className="vc-better-download-folder">
        <code>{folder || "Downloads folder"}</code>
        <Button size="small" onClick={pickFolder}>Browse</Button>
        {folder ? <Button size="small" variant="secondary" onClick={() => settings.store.folder = ""}>Reset</Button> : null}
    </div>;
}

const settings = definePluginSettings({
    folder: { type: OptionType.STRING, description: "Download folder.", default: "", hidden: true },
    folderPicker: { type: OptionType.COMPONENT, component: ErrorBoundary.wrap(FolderPicker, { noop: true }) },
    askEveryTime: { type: OptionType.BOOLEAN, description: "Ask for a folder before each download.", default: false },
    filenameTemplate: {
        type: OptionType.STRING,
        description: "Filename template. Supports {filename}, {name}, {ext}, {username}, {displayname}, {userid}, {server}, {channel}, {messageid}, {date}, {time}, and {index}. Use / for subfolders.",
        default: "{filename}"
    },
    hotkey: { type: OptionType.STRING, description: "Download key while the download button is focused. Leave empty to disable.", default: "v" },
    popoverButton: { type: OptionType.BOOLEAN, description: "Show a download button when hovering a message.", default: true },
    includeEmbeds: { type: OptionType.BOOLEAN, description: "Include images and videos from embeds.", default: true },
    notify: { type: OptionType.BOOLEAN, description: "Show a completion notification. Click it to open the folder.", default: true },
    openFolderAfter: { type: OptionType.BOOLEAN, description: "Open the folder after downloading.", default: false }
});

type Item = Media & { source?: Source; };

async function download(items: Item[], source?: Source) {
    if (!items.length || !running) return;
    try {
        const { askEveryTime, folder, filenameTemplate, openFolderAfter, notify } = settings.store;
        const dir = askEveryTime ? await pickFolder() : folder || await Native.getDefaultFolder();
        if (!dir || !running) return;
        const named = items.map((media, index) => ({ url: media.url, filename: applyTemplate(filenameTemplate, media, media.source ?? source, index) }));
        const { saved, errors } = await Native.downloadFiles(dir, named);
        if (!running) return;
        if (errors.length) logger.warn("Some downloads failed.", errors);
        if (!saved) {
            showToast(errors[0] ?? "Download failed.", Toasts.Type.FAILURE);
            return;
        }
        if (notify) showNotification({
            title: "BetterDownload",
            body: errors.length ? `Saved ${saved} of ${items.length} files. ${errors.length} failed.` : `Saved ${pluralize(saved, "file")}.`,
            noPersist: true,
            onClick: () => Native.openFolder(dir)
        });
        if (openFolderAfter) await Native.openFolder(dir);
    } catch (error) {
        logger.error("Download failed.", error);
        if (running) showToast("Download failed.", Toasts.Type.FAILURE);
    }
}

async function downloadBanners(user: User, guildId: string | undefined, which: "user" | "server" | "all") {
    try {
        await fetchUserProfile(user.id, guildId ? { guild_id: guildId } : undefined, false);
        if (!running) return;
        const media = [
            which !== "server" ? bannerMedia(user, UserProfileStore.getUserProfile(user.id)?.banner) : null,
            which !== "user" && guildId ? bannerMedia(user, UserProfileStore.getGuildMemberProfile(user.id, guildId)?.banner, guildId) : null
        ].filter((item): item is Media => item !== null);
        if (which === "all") media.push(...userMedia(user, guildId).map(item => item.media));
        if (media.length) await download(media, sourceFromUser(user));
        else showToast("This user has no matching banner.", Toasts.Type.FAILURE);
    } catch (error) {
        logger.warn("Could not fetch the user profile.", error);
        if (running) showToast("Could not fetch the user profile.", Toasts.Type.FAILURE);
    }
}

const item = (id: string, label: string, action: () => void, icon = DownloadIcon) => <Menu.MenuItem id={id} key={id} label={label} icon={icon} action={action} />;

const messageContext: NavContextMenuPatchCallback = (children, { message, mediaItem }: { message?: Message; mediaItem?: { url: string; }; }) => {
    if (!message) return;
    const media = collectMedia(message, settings.store.includeEmbeds);
    const emojis = collectEmojis(message);
    const clicked = mediaItem ? mediaFromUrl(mediaItem.url) : null;
    const source = sourceFromMessage(message);
    const group = findGroupChildrenByChildId("copy-link", children) ?? children;
    if (clicked && media.length > 1) group.push(item("vc-better-download-this", "Download This", () => download([clicked], source), ImageIcon));
    if (media.length) group.push(item("vc-better-download-all", media.length === 1 ? "Download" : `Download All (${media.length})`, () => download(media, source)));
    if (emojis.length) group.push(item("vc-better-download-emojis", `Download Emojis and Stickers (${emojis.length})`, () => download(emojis, source), StickerIcon));
};

const userContext: NavContextMenuPatchCallback = (children, { user, guildId }: { user?: User; guildId?: string; }) => {
    if (!user) return;
    children.push(<Menu.MenuItem id="vc-better-download-user" label="Download" icon={DownloadIcon}>
        {userMedia(user, guildId).map(({ label, media }) => item(`vc-better-download-${label}`, label, () => download([media], sourceFromUser(user)), ImageIcon))}
        {item("vc-better-download-banner", "Banner", () => downloadBanners(user, guildId, "user"), ImageIcon)}
        {guildId ? item("vc-better-download-server-banner", "Server Banner", () => downloadBanners(user, guildId, "server"), ImageIcon) : null}
        {item("vc-better-download-user-all", "Download All", () => downloadBanners(user, guildId, "all"))}
    </Menu.MenuItem>);
};

const guildContext: NavContextMenuPatchCallback = (children, { guild }: { guild?: Guild; }) => {
    if (!guild) return;
    const all = guildMedia(guild);
    if (!all.length) return;
    const source = { username: "", displayname: "", userid: "", messageid: "", channel: "", server: guild.name, time: Date.now() };
    children.push(<Menu.MenuItem id="vc-better-download-guild" label="Download" icon={DownloadIcon}>
        {all.map(({ label, media }) => item(`vc-better-download-${label}`, label, () => download([media], source), ImageIcon))}
        {all.length > 1 ? item("vc-better-download-guild-all", "Download All", () => download(all.map(entry => entry.media), source)) : null}
    </Menu.MenuItem>);
};

const channelContext: NavContextMenuPatchCallback = (children, { channel }: { channel?: Channel; }) => {
    if (!channel) return;
    const count = MessageStore.getMessages(channel.id)._array.reduce((total, message) => total + collectMedia(message, settings.store.includeEmbeds).length, 0);
    if (!count) return;
    children.push(item("vc-better-download-channel", `Download Loaded Media (${count})`, () => download(MessageStore.getMessages(channel.id)._array.flatMap(message => {
        const source = sourceFromMessage(message);
        return collectMedia(message, settings.store.includeEmbeds).map(media => ({ ...media, source }));
    }))));
};

export default definePlugin({
    id: "betterDownload",
    name: "BetterDownload",
    description: "Download message media in bulk, plus avatars, banners, server images, emojis, stickers, and loaded channel media.",
    authors: [TestcordDevs.visiuun],
    tags: ["Media", "Utility"],
    settings,
    managedStyle: style,

    messagePopoverButton: {
        icon: DownloadIcon,
        render(message: Message) {
            if (!settings.store.popoverButton) return null;
            const count = collectMedia(message, settings.store.includeEmbeds).length;
            if (!count) return null;
            return {
                label: count === 1 ? "Download" : `Download All (${count})`,
                icon: DownloadIcon,
                message,
                channel: ChannelStore.getChannel(message.channel_id),
                onClick: () => download(collectMedia(message, settings.store.includeEmbeds), sourceFromMessage(message)),
                onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                    const { hotkey } = settings.store;
                    if (!hotkey || event.key.toLowerCase() !== hotkey.toLowerCase() || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
                    event.preventDefault();
                    download(collectMedia(message, settings.store.includeEmbeds), sourceFromMessage(message));
                }
            };
        }
    },

    contextMenus: {
        message: messageContext,
        "user-context": userContext,
        "user-profile-actions": userContext,
        "guild-context": guildContext,
        "guild-header-popout": guildContext,
        "channel-context": channelContext,
        "thread-context": channelContext,
        "image-context": (children, { src }: { src?: string; }) => {
            const media = src ? mediaFromUrl(src) : null;
            if (media) children.push(item("vc-better-download-image", "Download Image", () => download([media]), ImageIcon));
        }
    },

    start() { running = true; },
    stop() {
        running = false;
        Native.cancelDownloads().catch(error => logger.warn("Could not cancel downloads.", error));
    }
});

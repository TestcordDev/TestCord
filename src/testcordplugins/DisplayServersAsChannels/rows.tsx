/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { createAndAppendStyle } from "@utils/css";
import definePlugin, { OptionType } from "@utils/types";
import { GuildReadStateStore, GuildStore, IconUtils, SortedGuildStore, UserGuildSettingsStore } from "@webpack/common";

const settings = definePluginSettings({
    showGuildIcon: { type: OptionType.BOOLEAN, description: "Show server icons in the channel-like rows.", default: true },
    showGuildBadge: { type: OptionType.BOOLEAN, description: "Show partnered and verified server badges.", default: true },
    serverListWidth: { type: OptionType.NUMBER, description: "Server list width in pixels.", default: 240 },
    serverElementHeight: { type: OptionType.NUMBER, description: "Server row height in pixels.", default: 32 }
});

const ROOT = "vc-display-servers-as-channels";
let style: HTMLStyleElement | undefined;
let observer: MutationObserver | undefined;
let frame: number | undefined;
let running = false;
function getStores() { return [GuildStore, SortedGuildStore, GuildReadStateStore, UserGuildSettingsStore]; }

function scheduleUpdate() {
    if (!running || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
        frame = undefined;
        if (running) updateRows();
    });
}

function folders(): any[] {
    return (SortedGuildStore as any).getGuildFolders?.() ?? [];
}

function isMuted(guildId: string) {
    return Boolean((UserGuildSettingsStore as any).isMuted?.(guildId));
}

function hasUnread(guildId: string) {
    const store = GuildReadStateStore as any;
    return Boolean(store.hasUnread?.(guildId) || store.getMentionCount?.(guildId));
}

function addText(row: HTMLElement, text: string) {
    let label = row.querySelector<HTMLElement>(`.${ROOT}-name`);
    if (!label) {
        label = document.createElement("span");
        label.className = `${ROOT}-name`;
        row.append(label);
    }
    if (label.textContent !== text) label.textContent = text;
}

function addIcon(row: HTMLElement, guild: any) {
    let icon = row.querySelector<HTMLImageElement>(`.${ROOT}-icon`);
    const url = settings.store.showGuildIcon && guild?.icon
        ? IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, canAnimate: true, size: 32 })
        : null;
    if (!url) {
        icon?.remove();
        return;
    }
    if (!icon) {
        icon = document.createElement("img");
        icon.className = `${ROOT}-icon`;
        icon.alt = "";
        row.prepend(icon);
    }
    icon.src = url;
}

function addBadges(row: HTMLElement, guild: any) {
    let badges = row.querySelector<HTMLElement>(`.${ROOT}-badges`);
    const features = new Set<string>(guild?.features ?? []);
    const shouldShow = settings.store.showGuildBadge && (features.has("VERIFIED") || features.has("PARTNERED"));
    if (!shouldShow) {
        badges?.remove();
        return;
    }
    if (!badges) {
        badges = document.createElement("span");
        badges.className = `${ROOT}-badges`;
        row.append(badges);
    }
    const badgeText = features.has("VERIFIED") ? "✓" : "★";
    if (badges.textContent !== badgeText) badges.textContent = badgeText;
    badges.title = features.has("VERIFIED") ? "Verified server" : "Partnered server";
}

function updateRows() {
    const folderList = folders();
    const rows = document.querySelectorAll<HTMLElement>('[data-list-item-id^="guildsnav___"]');
    rows.forEach(row => {
        const role = row.getAttribute("role");
        if (role !== "button" && role !== "treeitem" && !row.dataset.listItemId) return;
        const raw = row.dataset.listItemId?.slice("guildsnav___".length)
            ?? row.id?.replace(/^guild-/, "");
        const ariaName = row.getAttribute("aria-label")?.split(",")[0] ?? "";
        const guild = raw
            ? (GuildStore as any).getGuild?.(raw)
            : ((GuildStore as any).getGuildsArray?.() ?? []).find((candidate: any) => candidate?.name === ariaName);
        const folder = folderList.find(folder => String(folder?.folderId) === raw);
        if (!guild && !folder) return;
        const name = guild?.name ?? folder?.name ?? row.getAttribute("aria-label")?.split(",")[0];
        if (!name || row.closest("[data-list-item-id^=channels___]")) return;
        row.classList.add(ROOT);
        row.dataset.vcDsacMuted = guild && isMuted(guild.id) ? "1" : "0";
        row.dataset.vcDsacUnread = guild && hasUnread(guild.id) ? "1" : "0";
        addIcon(row, guild);
        addBadges(row, guild);
        addText(row, name);
    });
}

function removeRows() {
    document.querySelectorAll<HTMLElement>(`.${ROOT}`).forEach(row => {
        row.classList.remove(ROOT);
        delete row.dataset.vcDsacMuted;
        delete row.dataset.vcDsacUnread;
        row.querySelectorAll(`.${ROOT}-name, .${ROOT}-icon, .${ROOT}-badges`).forEach(node => node.remove());
    });
}

export default definePlugin({
    id: "DisplayServersAsChannels",
    name: "DisplayServersAsChannels",
    description: "Display servers, folders, and auxiliary guild rows like named channels.",
    authors: [{ name: "DevilBro", id: 278543574059057154n }],
    tags: ["Servers", "Appearance"],
    settings,
    start() {
        running = true;
        style = createAndAppendStyle("VcDisplayServersAsChannels", document.head);
        const width = Math.max(45, Number(settings.store.serverListWidth) || 240);
        const height = Math.max(16, Number(settings.store.serverElementHeight) || 32);
        style.textContent = `
            .${ROOT} { width: ${width}px !important; min-height: ${height}px !important; height: ${height}px !important; display: flex !important; align-items: center; gap: 6px; padding: 0 8px; box-sizing: border-box; }
            .${ROOT}-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-normal); font-size: ${Math.max(11, height / 2)}px; font-weight: 500; }
            .${ROOT}-icon { width: ${Math.round(height * 0.75)}px; height: ${Math.round(height * 0.75)}px; object-fit: cover; border-radius: 25%; flex: 0 0 auto; }
            .${ROOT}-badges { flex: 0 0 auto; color: var(--text-positive); font-size: ${Math.max(10, height / 2)}px; }
            .${ROOT}[data-vc-dsac-muted="1"] .${ROOT}-name { opacity: .6; }
            .${ROOT}[data-vc-dsac-unread="1"] .${ROOT}-name { font-weight: 700; color: var(--header-primary); }
        `;
        updateRows();
        observer = new MutationObserver(scheduleUpdate);
        observer.observe(document.body, { childList: true, subtree: true });
        for (const store of getStores()) store.addChangeListener(scheduleUpdate);
    },
    stop() {
        running = false;
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
        for (const store of getStores()) store.removeChangeListener(scheduleUpdate);
        observer?.disconnect();
        observer = undefined;
        removeRows();
        style?.remove();
        style = undefined;
    }
});

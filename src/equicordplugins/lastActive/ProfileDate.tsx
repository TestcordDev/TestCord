/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";
import { ChannelStore, PermissionStore, PermissionsBits, RestAPI, SelectedChannelStore, SnowflakeUtils } from "@webpack/common";

import { settings } from ".";
import { formatLastMessageDate, getCachedLastMessage, isProfilePlacementEnabled, type LastMessageResult } from "./messageLookup";

async function searchLastMessage(guildId: string, channelId: string, userId: string): Promise<LastMessageResult | null> {
    const isDM = guildId === "@me";
    const res = await RestAPI.get({
        url: isDM ? `/channels/${channelId}/messages/search` : `/guilds/${guildId}/messages/search`,
        query: { author_id: userId, channel_id: channelId, sort_by: "timestamp", sort_order: "desc", offset: 0 }
    });
    const message = res.body.messages?.flat().find((item: any) => item?.author?.id === userId);
    if (!message) return null;
    return { id: message.id, timestamp: message.timestamp ?? SnowflakeUtils.extractTimestamp(message.id) };
}

export function LastMessageProfileSection({ userId, isSideBar }: { userId: string; isSideBar: boolean; }) {
    const { profileSidebar, profilePopout, profileModal } = settings.store;
    const placement = isSideBar ? "sidebar" : "modal";
    const enabled = isProfilePlacementEnabled(placement, { sidebar: profileSidebar, modal: profileModal, popout: profilePopout });
    const channelId = SelectedChannelStore.getChannelId();
    const channel = channelId ? ChannelStore.getChannel(channelId) : null;
    const selectedGuildId = channel?.guild_id;
    const guildId = selectedGuildId ?? "@me";
    const cacheKey = `${guildId}:${channel?.id ?? ""}:${userId}`;
    const [message, setMessage] = useState<LastMessageResult | null>(null);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        setMessage(null);
        setLoaded(false);
        if (!enabled || !channel || !userId) return;
        let active = true;
        const key = cacheKey;
        const request = getCachedLastMessage(key, () => {
            if (selectedGuildId) {
                const canView = PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel);
                const canReadHistory = PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, channel);
                if (!canView || !canReadHistory) return Promise.resolve(null);
            }
            return searchLastMessage(guildId, channel.id, userId);
        });
        void request
            .then(result => {
                if (active) setMessage(result);
            })
            .catch(error => {
                if (active) console.error("Failed to search for the user's last message.", error);
            })
            .finally(() => {
                if (active) setLoaded(true);
            });
        return () => { active = false; };
    }, [enabled, cacheKey, channel, guildId, selectedGuildId, userId]);

    if (!enabled) return null;

    return (
        <section style={{ padding: "8px 16px", borderTop: "1px solid var(--profile-body-divider-color, var(--divider-color, var(--background-modifier-accent)))" }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-strong)" }}>Last sent message</div>
            <div style={{ fontSize: 14, color: "var(--text-default)" }}>
                {!loaded ? "Searching…" : message ? formatLastMessageDate(message.timestamp) : "No messages found"}
            </div>
        </section>
    );
}

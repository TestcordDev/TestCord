/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addContextMenuPatch, removeContextMenuPatch } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Paragraph } from "@components/Paragraph";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { Alerts, ChannelStore, Constants, FluxDispatcher, Menu, RestAPI, showToast, Toasts, UserGuildSettingsStore, UserStore, useState } from "@webpack/common";

const GuildStoreModule = findByPropsLazy("getGuilds");
const settings = definePluginSettings({
    privateTarget: {
        type: OptionType.SELECT,
        description: "Private channels affected only when you press the mute or unmute private chats button.",
        options: [
            { label: "Both 1:1 and group DMs", value: "both", default: true },
            { label: "1:1 DMs only", value: "dms" },
            { label: "Group DMs only", value: "groups" }
        ]
    },
    privateDuration: {
        type: OptionType.SELECT,
        description: "How long to mute private chats. Existing server mute actions are unchanged.",
        options: [
            { label: "15 minutes", value: 900 },
            { label: "1 hour", value: 3600 },
            { label: "3 hours", value: 10800 },
            { label: "8 hours", value: 28800 },
            { label: "24 hours", value: 86400 },
            { label: "Until manually unmuted", value: -1, default: true }
        ]
    }
});
let privateBusy = false;
let privateGeneration = 0;

function invalidatePrivateUpdates() {
    privateGeneration++;
    privateBusy = false;
}

async function setPrivateChannelsMuted(muted: boolean) {
    if (privateBusy) return;
    const generation = privateGeneration;
    const accountId = UserStore.getCurrentUser()?.id;
    if (!accountId) return;
    const current = () => generation === privateGeneration && accountId === UserStore.getCurrentUser()?.id;
    const { privateTarget, privateDuration } = settings.store;
    const label = privateTarget === "dms" ? "1:1 DMs" : privateTarget === "groups" ? "group DMs" : "1:1 and group DMs";
    if (!await Alerts.confirm({ title: `${muted ? "Mute" : "Unmute"} private chats?`, body: `Apply to all open ${label}? This does not change server settings.`, confirmText: muted ? "Mute" : "Unmute", cancelText: "Cancel" })) return;
    if (privateBusy || !current()) return;
    privateBusy = true;
    try {
        if (!["both", "dms", "groups"].includes(privateTarget) || ![-1, 900, 3600, 10800, 28800, 86400].includes(privateDuration)) throw new Error("Invalid private chat target or duration.");
        const channels = ChannelStore.getSortedPrivateChannels().filter(channel =>
            (channel.type === 1 && privateTarget !== "groups") || (channel.type === 3 && privateTarget !== "dms"));
        if (!channels.length) {
            showToast("No matching open private chats.", Toasts.Type.MESSAGE);
            return;
        }
        const existing = UserGuildSettingsStore.getChannelOverrides(null);
        const muteConfig = muted ? {
            selected_time_window: privateDuration,
            end_time: privateDuration === -1 ? null : new Date(Date.now() + privateDuration * 1000).toISOString()
        } : null;
        const overrides = Object.fromEntries(channels.map(channel => [channel.id, { ...existing[channel.id], muted, mute_config: muteConfig }]));
        await RestAPI.patch({
            url: Constants.Endpoints.USER_GUILD_SETTINGS("@me"),
            body: { channel_overrides: overrides },
            rejectWithError: true
        });
        if (!current()) return;
        FluxDispatcher.dispatch({ type: "USER_GUILD_SETTINGS_CHANNEL_UPDATE_BULK", guildId: null, overrides });
        showToast(`${muted ? "Muted" : "Unmuted"} ${channels.length} ${label}.`, Toasts.Type.SUCCESS);
    } catch (error) {
        if (!current()) return;
        showToast(`Could not update private chats: ${error instanceof Error ? error.message : "Discord rejected the notification settings."}`, Toasts.Type.FAILURE);
    } finally {
        if (generation === privateGeneration) privateBusy = false;
    }
}

function PrivateChatControls() {
    const [busy, setBusy] = useState(false);
    async function apply(muted: boolean) {
        setBusy(true);
        try {
            await setPrivateChannelsMuted(muted);
        } finally {
            setBusy(false);
        }
    }
    return <section>
        <Paragraph>Choose a private chat target and mute duration below, then confirm an action. Server actions stay separate.</Paragraph>
        <Button size="small" disabled={busy} onClick={() => apply(true)}>Mute private chats</Button>{" "}
        <Button size="small" disabled={busy} onClick={() => apply(false)}>Unmute private chats</Button>
    </section>;
}

function MuteIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
        </svg>
    );
}

function UnmuteIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM16 6.5v2.21c1.48.73 2.5 2.25 2.5 4.02 0 1.77-1.02 3.29-2.5 4.03v2.21c2.47-.83 4.5-3.24 4.5-6.24s-2.03-5.41-4.5-6.24z" />
        </svg>
    );
}

async function setAllGuildsMuted(muted: boolean) {
    const guilds = GuildStoreModule.getGuilds();
    const guildIds = Object.keys(guilds);
    const label = muted ? "Muting" : "Unmuting";

    Toasts.show({
        message: `${label} all servers…`,
        type: Toasts.Type.MESSAGE,
        id: Toasts.genId(),
    });

    let count = 0;
    for (const id of guildIds) {
        try {
            const settings = {
                muted,
                mute_config: muted
                    ? { selected_time_window: -1, end_time: null }
                    : null,
                suppress_everyone: muted,
                suppress_roles: muted,
                message_notifications: muted ? 2 : 0,
                mobile_push: !muted,
            };
            await RestAPI.patch({
                url: `/users/@me/guilds/${id}/settings`,
                body: settings,
            });
            count++;
        } catch (e) {
            console.warn(`[MuteUnmuteServers] Error ${label.toLowerCase()} ${id}:`, e);
        }
    }

    Toasts.show({
        message: `${label} done! ${count}/${guildIds.length} servers updated.`,
        type: Toasts.Type.SUCCESS,
        id: Toasts.genId(),
    });
}

const guildContextPatch = (children: any, { guild }: { guild?: any }) => {
    if (!children || !Array.isArray(children) || !guild) return;
    try {
        children.splice(-1, 0, (
            <Menu.MenuGroup key="nc-muteunmute-group">
                <Menu.MenuItem
                    id="nc-mute-all-servers"
                    label="Mute all servers"
                    icon={() => <MuteIcon />}
                    action={() => setAllGuildsMuted(true)}
                />
                <Menu.MenuItem
                    id="nc-unmute-all-servers"
                    label="Unmute all servers"
                    icon={() => <UnmuteIcon />}
                    action={() => setAllGuildsMuted(false)}
                />
            </Menu.MenuGroup>
        ));
    } catch (e) {
        console.error("[MuteUnmuteServers] Context menu patch error:", e);
    }
};

export default definePlugin({
    id: "MuteUnmuteServers",
    name: "MuteUnmuteServers",
    description: "Mute or unmute all your servers at once via right-click context menu.",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["ContextMenuAPI"],
    settings,
    settingsAboutComponent: PrivateChatControls,

    flux: {
        LOGOUT: invalidatePrivateUpdates,
        CONNECTION_OPEN: invalidatePrivateUpdates
    },

    start() {
        addContextMenuPatch("guild-context", guildContextPatch);
        addContextMenuPatch("guild-header-popout", guildContextPatch);
    },

    stop() {
        invalidatePrivateUpdates();
        removeContextMenuPatch("guild-context", guildContextPatch);
        removeContextMenuPatch("guild-header-popout", guildContextPatch);
    },
});

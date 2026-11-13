/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { refreshContextMenus } from "@api/ContextMenu";
import { ContextMenuApi, Menu, UserStore } from "@webpack/common";

import { captureNow, setPaused } from "./capture";
import { openPluginMenu } from "./PluginMenu";
import { settings } from "./settings";
import {
    isChannelTracked,
    isGroupDm,
    isGroupTracked,
    isGuildTracked,
    isUserTracked,
    isVoiceChannel,
    logger,
    openSaveFolder,
    setChannelTracked,
    setGroupTracked,
    setGuildTracked,
    setUserTracked
} from "./utils";

const refresh = () => {
    try { refreshContextMenus?.(); } catch { /* ignore */ }
};

/** Server context menu: track all voice channels in the server. */
export function guildMenu(children: any[], props: any) {
    try {
        const guild = props?.guild;
        if (!guild?.id) return;
        const tracked = isGuildTracked(guild.id);
        children.push(
            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="vc-spc-guild"
                    label="Capture Stream Previews (Entire Server)"
                    checked={tracked}
                    action={() => { setGuildTracked(guild.id, !tracked); refresh(); }}
                />
            </Menu.MenuGroup>
        );
    } catch (e) {
        logger.error("guild menu patch failed", e);
    }
}

/** Voice channel context menu. */
export function channelMenu(children: any[], props: any) {
    try {
        const channel = props?.channel;
        if (!channel || !isVoiceChannel(channel)) return;
        const tracked = isChannelTracked(channel.id);
        const viaGuild = !!channel.guild_id && isGuildTracked(channel.guild_id);
        children.push(
            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="vc-spc-channel"
                    label={viaGuild && !tracked ? "Stream Previews (Tracked via Server)" : "Capture Stream Previews in This Channel"}
                    checked={tracked || viaGuild}
                    disabled={viaGuild && !tracked}
                    action={() => { setChannelTracked(channel.id, !tracked); refresh(); }}
                />
            </Menu.MenuGroup>
        );
    } catch (e) {
        logger.error("channel menu patch failed", e);
    }
}

/** Group DM context menu in the DM list. */
export function groupMenu(children: any[], props: any) {
    try {
        const channel = props?.channel;
        if (!channel || !isGroupDm(channel)) return;
        const tracked = isGroupTracked(channel.id);
        children.push(
            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="vc-spc-group"
                    label="Capture Stream Previews in This Group"
                    checked={tracked}
                    action={() => { setGroupTracked(channel.id, !tracked); refresh(); }}
                />
            </Menu.MenuGroup>
        );
    } catch (e) {
        logger.error("group menu patch failed", e);
    }
}

/** User context menu: capture their streams wherever they go live. */
export function userMenu(children: any[], props: any) {
    try {
        const user = props?.user;
        if (!user?.id || user.id === UserStore.getCurrentUser()?.id) return;
        const tracked = isUserTracked(user.id);
        children.push(
            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="vc-spc-user"
                    label="Capture Stream Previews Everywhere"
                    checked={tracked}
                    action={() => { setUserTracked(user.id, !tracked); refresh(); }}
                />
            </Menu.MenuGroup>
        );
    } catch (e) {
        logger.error("user menu patch failed", e);
    }
}

function QuickMenu() {
    const { paused } = settings.use(["paused"]);
    return (
        <Menu.Menu navId="vc-spc-quick" onClose={ContextMenuApi.closeContextMenu} aria-label="Stream Previews">
            <Menu.MenuItem id="vc-spc-q-overview" label="Overview & Stats" action={() => openPluginMenu("overview")} />
            <Menu.MenuItem id="vc-spc-q-tracking" label="Tracked Sources" action={() => openPluginMenu("tracking")} />
            <Menu.MenuItem id="vc-spc-q-gallery" label="Gallery" action={() => openPluginMenu("gallery")} />
            <Menu.MenuSeparator />
            <Menu.MenuItem id="vc-spc-q-folder" label="Open Save Folder" action={() => openSaveFolder()} />
            <Menu.MenuItem id="vc-spc-q-now" label="Capture Frame Now" disabled={paused} action={() => captureNow()} />
            <Menu.MenuCheckboxItem
                id="vc-spc-q-active"
                label="Recording Enabled"
                checked={!paused}
                action={() => setPaused(!paused)}
            />
        </Menu.Menu>
    );
}

/** Right-click handler for the plugin header button showing quick actions. */
export function openQuickMenu(e: any) {
    try {
        ContextMenuApi.openContextMenu(e, () => <QuickMenu />);
    } catch (err) {
        logger.error("quick menu failed", err);
    }
}

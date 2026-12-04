/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { addChannelToolbarButton, addHeaderBarButton, ChannelToolbarButton, HeaderBarButton, removeChannelToolbarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { isPluginEnabled } from "@api/PluginManager";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { ContextMenuApi, Menu, SelectedChannelStore, SelectedGuildStore } from "@webpack/common";
import type { MouseEvent } from "react";

import { cancelJob } from "./job";
import { appendSelectionMenu, endMessageSelection, handleSelectionClick, isSelectingMessages, MessageSelectionControl, SelectionToolbar } from "./selection";
import { settings } from "./settings";
import pluginStyle from "./styles.css?managed";
import { IconDownload } from "./ui/parts";
import { closeExporter, openExporter } from "./ui/registry";

const Icon = ({ width = 20, height = 20 }: { width?: number; height?: number; }) => <IconDownload size={Math.min(width, height)} />;

function useVisible(where: "chatbar" | "headerbar" | "channeltoolbar") {
    const { location } = settings.use(["location"]);
    return location === "all" || location === where;
}

function currentChannelTarget() {
    const channelId = SelectedChannelStore.getChannelId();
    const guildId = SelectedGuildStore.getGuildId();
    return { guildId: guildId ?? "@me", channelIds: channelId ? [channelId] : [] };
}

function ExporterMenu() {
    return (
        <Menu.Menu navId="pc-exporter-enhanced-menu" onClose={ContextMenuApi.closeContextMenu} aria-label="Exporter Enhanced">
            <Menu.MenuItem id="edx-messages" label="Export this chat…" action={() => openExporter({ tab: "messages", ...currentChannelTarget() })} />
            <Menu.MenuItem id="edx-members" label="Export member list…" action={() => openExporter({ tab: "members", guildId: SelectedGuildStore.getGuildId() })} />
            <Menu.MenuItem id="edx-both" label="Export messages + members…" action={() => openExporter({ tab: "both", ...currentChannelTarget() })} />
        </Menu.Menu>
    );
}

const openMenu = (e: MouseEvent) => ContextMenuApi.openContextMenu(e, () => <ExporterMenu />);

const ChatBarEntry: ChatBarButtonFactory = ({ isMainChat }) => {
    const visible = useVisible("chatbar");
    if (!isMainChat || !visible) return null;

    return (
        <ChatBarButton tooltip="Exporter Enhanced" onClick={() => openExporter(currentChannelTarget())} onContextMenu={openMenu}>
            <Icon />
        </ChatBarButton>
    );
};

function HeaderEntry() {
    if (!useVisible("headerbar")) return null;
    return <HeaderBarButton icon={Icon} tooltip="Exporter Enhanced" onClick={() => openExporter(currentChannelTarget())} onContextMenu={openMenu} />;
}

function ToolbarEntry() {
    if (!useVisible("channeltoolbar")) return null;
    return <ChannelToolbarButton icon={Icon as any} tooltip="Exporter Enhanced" onClick={() => openExporter(currentChannelTarget())} onContextMenu={openMenu} />;
}

const channelItem = (children: any[], props: any) => {
    const channel = props?.channel;
    if (!channel?.id) return;
    appendSelectionMenu(children, channel);
    children.push(
        <Menu.MenuSeparator key="edx-sep" />,
        <Menu.MenuItem
            key="edx-export"
            id="edx-export-chat"
            label="Export chat…"
            action={() => openExporter({ tab: "messages", guildId: channel.guild_id ?? "@me", channelIds: [channel.id] })}
        />
    );
};

const dmItem = (children: any[], props: any) => {
    const channel = props?.channel;
    if (!channel || (channel.type !== 1 && channel.type !== 3)) return;
    channelItem(children, props);
};

const guildItem = (children: any[], props: any) => {
    const guild = props?.guild;
    if (!guild?.id) return;
    children.push(
        <Menu.MenuSeparator key="edx-sep" />,
        <Menu.MenuItem key="edx-g" id="edx-export-guild" label="Export (Exporter Enhanced)">
            <Menu.MenuItem id="edx-g-ch" label="Channels…" action={() => openExporter({ tab: "messages", guildId: guild.id })} />
            <Menu.MenuItem id="edx-g-mem" label="Member list…" action={() => openExporter({ tab: "members", guildId: guild.id })} />
        </Menu.MenuItem>
    );
};

export default definePlugin({
    id: "ExporterEnhanced",
    name: "ExporterEnhanced",
    description: "Export DMs, channels, threads and member lists to HTML, JSON, TXT, CSV and more, with date ranges, rich filters, offline media and a DiscordChatExporter-style layout.",
    tags: ["Media", "Utility"],
    authors: [TestcordDevs.sirphantom89, TestcordDevs.dsghwww_41599],
    dependencies: ["HeaderBarAPI", "ChatInputButtonAPI"],
    settings,
    managedStyle: pluginStyle,

    chatBarButton: {
        icon: Icon as any,
        render: ChatBarEntry,
    },

    contextMenus: {
        "message"(children, { channel, message }) {
            if (channel && message) appendSelectionMenu(children, channel, message);
        },
        "channel-context": channelItem,
        "thread-context": channelItem,
        "gdm-context": dmItem,
        "user-context": dmItem,
        "guild-context": guildItem,
    },

    onMessageClick(message, channel, event) {
        if (!isPluginEnabled("MessageClickActions")) handleSelectionClick(message, channel, event);
    },

    renderMessageAccessory: props => <ErrorBoundary noop><MessageSelectionControl message={props.message} /></ErrorBoundary>,

    flux: {
        CHANNEL_SELECT({ channelId }) {
            if (!channelId || !isSelectingMessages(channelId)) endMessageSelection();
        },
        CONNECTION_OPEN: endMessageSelection
    },

    start() {
        addHeaderBarButton("exporter-enhanced-selection", () => <ErrorBoundary noop><SelectionToolbar /></ErrorBoundary>, 6);
        addHeaderBarButton("exporter-enhanced-headerbar", () => <HeaderEntry />, 4);
        addChannelToolbarButton("exporter-enhanced-channeltoolbar", () => <ToolbarEntry />, 5);
    },

    stop() {
        endMessageSelection();
        removeHeaderBarButton("exporter-enhanced-selection");
        removeHeaderBarButton("exporter-enhanced-headerbar");
        removeChannelToolbarButton("exporter-enhanced-channeltoolbar");
        cancelJob();
        closeExporter();
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { CopyIcon, EyeIcon, ServerIcon, TextIcon, UploadIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Guild } from "@vencord/discord-types";
import { Menu, React } from "@webpack/common";

import { openCopyModal, stopCopy } from "./CopyModal";
import { openCloneModal } from "./messages/CloneModal";
import { type MirrorPayload, queueMirrorEvent, runner } from "./messages/engine";
import { openImportModal } from "./messages/ImportModal";
import { resetStartup, startupLiveCheck } from "./messages/live";
import { settings } from "./settings";
import { openXRayModal } from "./XRayModal";

const guildContextPatch: NavContextMenuPatchCallback = (children, props: { guild?: Guild; }) => {
    const guild = props?.guild;
    if (!guild) return;

    const group =
        findGroupChildrenByChildId("privacy", children) ??
        findGroupChildrenByChildId("hide-muted-channels", children) ??
        children;

    group.push(
        <Menu.MenuItem id="server-toolkit" label="Server Toolkit" leadingAccessory={{ type: "icon", icon: ServerIcon }}>
            <Menu.MenuItem
                id="server-toolkit-xray"
                label="Server X-Ray"
                leadingAccessory={{ type: "icon", icon: EyeIcon }}
                action={() => openXRayModal(guild)}
            />
            <Menu.MenuItem
                id="server-toolkit-duplicate"
                label="Duplicate Server"
                leadingAccessory={{ type: "icon", icon: CopyIcon }}
                action={() => openCopyModal(guild)}
            />
            <Menu.MenuItem
                id="server-toolkit-clone-messages"
                label="Clone Messages…"
                leadingAccessory={{ type: "icon", icon: TextIcon }}
                action={() => openCloneModal(guild)}
            />
            <Menu.MenuItem
                id="server-toolkit-import-messages"
                label="Import Messages from Export…"
                leadingAccessory={{ type: "icon", icon: UploadIcon }}
                action={() => openImportModal(guild)}
            />
        </Menu.MenuItem>,
    );
};

export default definePlugin({
    id: "ServerToolkit",
    name: "ServerToolkit",
    description:
        "All-in-one server utility: Server X-Ray inspector, Duplicate Server, Clone Messages (webhooks that look like the original authors, attachments, embeds, replies, pins, threads), instant Live clone with startup confirmation, and import from DiscordChatExporter exports (JSON/HTML/TXT/CSV). Right-click any server -> Server Toolkit.",
    authors: [TestcordDevs.sirphantom89, TestcordDevs.dsghwww_41599],
    tags: ["Servers", "Utility"],
    settings,

    contextMenus: {
        "guild-context": guildContextPatch,
        "guild-header-popout": guildContextPatch,
    },

    flux: {
        MESSAGE_CREATE(payload: MirrorPayload) {
            queueMirrorEvent("create", payload);
        },
        MESSAGE_UPDATE(payload: MirrorPayload) {
            queueMirrorEvent("update", payload);
        },
        MESSAGE_DELETE(payload: MirrorPayload) {
            queueMirrorEvent("delete", payload);
        },
    },

    start() {
        void startupLiveCheck();
    },

    stop() {
        stopCopy();
        runner.stop();
        runner.setLive(false);
        resetStartup();
    },
});

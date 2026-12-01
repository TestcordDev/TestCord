/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { disableStyle, enableStyle } from "@api/Styles";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

import { getStatus } from "./api";
import * as engine from "./engine";
import { VoiceStatusHeaderButton } from "./HeaderButton";
import { destroyBanners, setOpener } from "./notify";
import { settings } from "./settings";
import style from "./style.css?managed";
import type { RawChannel } from "./types";
import { openVoiceStatus } from "./ui/Modal";

function channelContext(children: React.ReactNode[], props: { channel?: RawChannel; }) {
    const ch = props?.channel;
    if (!ch || ch.type !== 2 || !ch.guild_id) return;
    const pin = engine.findPin("channel", ch.id);
    const pinned = !!pin && pin.text !== null;
    const clean = !!pin && pin.text === null;

    children.splice(-1, 0,
        <Menu.MenuGroup key="voicestatus">
            <Menu.MenuItem id="vc-vs-ctx" label="Voice Status">
                <Menu.MenuCheckboxItem id="vc-vs-ctx-pin" label="📌 Pin Current Status" checked={pinned} disabled={!pinned && !getStatus(ch.id)}
                    action={() => (pinned ? engine.unpin("channel", ch.id) : void engine.pinHere("channel", ch.id))} />
                <Menu.MenuCheckboxItem id="vc-vs-ctx-clean" label="🧹 Keep Empty" checked={clean}
                    action={() => (clean ? engine.unpin("channel", ch.id) : void engine.cleanHere("channel", ch.id))} />
                <Menu.MenuSeparator />
                <Menu.MenuItem id="vc-vs-ctx-open" label="Open Panel…" action={() => openVoiceStatus()} />
            </Menu.MenuItem>
        </Menu.MenuGroup>
    );
}

export default definePlugin({
    id: "VoiceStatus",
    name: "VoiceStatus",
    description: "Manage voice channel statuses by pinning a fixed status, keeping the status empty, or rotating through a timed status queue.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,

    contextMenus: {
        "channel-context": channelContext
    },

    start() {
        enableStyle(style);
        setOpener(openVoiceStatus);
        addHeaderBarButton("VoiceStatus", () => <VoiceStatusHeaderButton />);
        engine.start();
    },

    stop() {
        removeHeaderBarButton("VoiceStatus");
        engine.stop();
        destroyBanners();
        setOpener(null);
        disableStyle(style);
    }
});

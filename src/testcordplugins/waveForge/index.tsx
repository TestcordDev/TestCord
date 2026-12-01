/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { del, get } from "@api/DataStore";
import { Microphone } from "@components/Icons";
import { Devs, TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Menu, openModal, PermissionsBits, PermissionStore, showToast } from "@webpack/common";
import { ComponentType } from "react";

import { WaveForgeModal } from "./components/WaveForgeModal";
import { NATIVE_GUARD_KEY, previewHolder, settings } from "./shared";

const logger = new Logger("WaveForge");

const NATIVE_ITEM_ID = "record_voice_message";

/** Removes Discord's own recorder entry, also when it sits inside a nested menu group. */
function stripNativeRecorder(children: any[]) {
    for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if (child?.props?.id === NATIVE_ITEM_ID) children.splice(i, 1);
        else if (Array.isArray(child?.props?.children)) stripNativeRecorder(child.props.children);
    }
}

const ctxMenuPatch: NavContextMenuPatchCallback = (children, props) => {
    if (settings.store.hideNativeRecorder) {
        try {
            stripNativeRecorder(children);
        } catch (e) {
            logger.error("Couldn't hide the native recorder entry", e);
        }
    }

    if (props.channel.guild_id && !(PermissionStore.can(PermissionsBits.SEND_VOICE_MESSAGES, props.channel) && PermissionStore.can(PermissionsBits.SEND_MESSAGES, props.channel))) return;

    children.push(
        <Menu.MenuItem
            id="vc-wf-send"
            iconLeft={Microphone}
            leadingAccessory={{
                type: "icon",
                icon: Microphone
            }}
            label="WaveForge Voice Message"
            action={() => openModal(modalProps => <WaveForgeModal modalProps={modalProps} channelId={props.channel.id} />)}
        />
    );
};

/** If the native recorder was running when Discord last died, stop using it. */
async function recoverFromNativeCrash() {
    try {
        const crashed = await get(NATIVE_GUARD_KEY);
        if (!crashed) return;

        await del(NATIVE_GUARD_KEY);
        if (settings.store.engine === "browser") return;

        settings.store.engine = "browser";
        logger.warn("Discord closed while the native recorder was running. Switched the recording engine to Browser.");
        setTimeout(() => showToast({
            text: "WaveForge: the last native recording ended unexpectedly, so recording now uses the browser engine.",
            variant: "critical"
        }), 6000);
    } catch (e) {
        logger.error("Could not check the native recorder guard", e);
    }
}

export default definePlugin({
    id: "WaveForge",
    name: "WaveForge",
    description: "Send voice messages with a waveform you design and any length you choose. Records reliably, converts any audio to OggOpus, and fixes the native recorder crash. Right click the upload button and pick WaveForge Voice Message.",
    tags: ["Voice"],
    authors: [Devs.Ven, Devs.Vap, Devs.Nickyux, TestcordDevs.dsghwww_41599],
    isModified: true,
    settings,

    patches: [
        {
            find: "#{intl::VOICE_MESSAGES_A11Y_LABEL}",
            replacement: {
                match: /(?<=\i=)(?=\i\.memo\(.{0,50}?=1,onVolumeChange:[^}]+?waveform:[^}]+?playbackCacheKey:)/,
                replace: "$self.VoiceMessage=",
            }
        }
    ],

    set VoiceMessage(value: ComponentType<{ src: string; waveform: string; durationSecs?: number; }>) {
        previewHolder.Component = value;
    },

    start() {
        recoverFromNativeCrash();
    },

    contextMenus: {
        "channel-attach": ctxMenuPatch
    }
});

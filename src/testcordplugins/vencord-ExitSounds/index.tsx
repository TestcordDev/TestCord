/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Devs, TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Constants, MediaEngineStore, Menu, RestAPI, SelectedChannelStore } from "@webpack/common";

const settings = definePluginSettings({
    soundGuildId: {
        description: "Guild ID of sound source",
        type: OptionType.STRING,
        default: ""
    },
    soundId: {
        description: "ID of sound",
        type: OptionType.STRING,
        default: ""
    }
});

interface Sound {
    soundId: string;
    guildId: string;
}

const SoundButtonContext: NavContextMenuPatchCallback = (children, data: { sound: Sound; }) => {
    children.splice(1, 0, (
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="set-global-exit"
                label="Set as global exit sound"
                action={() => {
                    settings.store.soundGuildId = data.sound.guildId;
                    settings.store.soundId = data.sound.soundId;
                }}
            />
        </Menu.MenuGroup>
    ));
};

export default definePlugin({
    id: "ExitSounds",
    name: "ExitSounds",
    description: "Play noises when you disconnect or swap channels.",
    tags: ["Voice", "Utility"],
    authors: [Devs.prism, TestcordDevs.x2b],
    settings,

    contextMenus: {
        "sound-button-context": SoundButtonContext
    },

    patches: [
        {
            find: "this.selectVoiceChannel",
            replacement: {
                match: /(selectVoiceChannel\()(\i)([^)]{0,50})\)(\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\}){1,500}?\}),/,
                replace: "$1$2$3){$self.handleChannelChange($2,()=>$4)},"
            }
        }
    ],

    handleChannelChange(id: string | null, callback: () => void) {
        const voiceID = SelectedChannelStore.getVoiceChannelId();
        const soundboardID = settings.store.soundId?.trim();
        const guildID = settings.store.soundGuildId?.trim();

        if (voiceID && voiceID !== id && soundboardID && !MediaEngineStore.isDeaf()) {
            const body: { sound_id: string; source_guild_id?: string; } = {
                sound_id: soundboardID,
            };
            if (guildID) {
                body.source_guild_id = guildID;
            }

            RestAPI.post({
                url: Constants.Endpoints.SEND_SOUNDBOARD_SOUND(voiceID),
                body,
            }).catch(() => {}).finally(() => { callback(); });
        } else {
            callback();
        }
    }
});

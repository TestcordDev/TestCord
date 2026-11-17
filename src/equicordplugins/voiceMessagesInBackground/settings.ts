/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export const settings = definePluginSettings({
    voiceMessages: {
        type: OptionType.BOOLEAN,
        description: "Keep voice messages playing in the background",
        default: true
    },
    audioFiles: {
        type: OptionType.BOOLEAN,
        description: "Keep audio files (mp3, wav, ogg, flac, m4a...) playing in the background",
        default: true
    },
    videoFiles: {
        type: OptionType.BOOLEAN,
        description: "Also keep video attachments playing as audio (muted/looping clips and GIFs are ignored)",
        default: false
    },
    showInOriginChannel: {
        type: OptionType.BOOLEAN,
        description: "Show the mini player even while the original message is visible",
        default: false
    },
    mediaSession: {
        type: OptionType.BOOLEAN,
        description: "Integrate with OS media keys / media overlay (Media Session API)",
        default: true
    },
    skipSeconds: {
        type: OptionType.SLIDER,
        description: "Skip back/forward step (seconds)",
        markers: [5, 10, 15, 30],
        stickToMarkers: true,
        default: 10
    }
});

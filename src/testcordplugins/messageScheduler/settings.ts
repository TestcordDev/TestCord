/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export const settings = definePluginSettings({
    checkIntervalSeconds: {
        type: OptionType.SLIDER,
        description: "How often to check for due messages (seconds).",
        markers: [1, 2, 5, 10, 15, 30],
        default: 1,
        stickToMarkers: true
    },
    showNotifications: {
        type: OptionType.BOOLEAN,
        description: "Show toast notifications when messages are sent.",
        default: true
    },
    showPhantomMessages: {
        type: OptionType.BOOLEAN,
        description: "Show scheduled messages as faded phantom messages in chat.",
        default: true
    }
});

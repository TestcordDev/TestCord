/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import disconnect from "./disconnect";
import current from "./implementation";
import pin from "./pin";
import unmute from "./unmute";

export default definePlugin({
    ...mergePluginFeatures("VoiceGuard", [
        { key: "current", plugin: current },
        { key: "disconnect", plugin: disconnect },
        { key: "pin", plugin: pin },
        { key: "unmute", plugin: unmute }
    ]),
    id: "VoiceGuard",
    name: "VoiceGuard",
    description: "Voice reconnect, channel protection and server mute recovery, with the original AntiDisconnect, AntiMoveDeco and AutoUnmute behaviors."
});

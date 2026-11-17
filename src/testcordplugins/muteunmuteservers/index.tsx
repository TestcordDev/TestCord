/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import current from "./implementation";
import muteAll from "./muteAll";

export default definePlugin({
    ...mergePluginFeatures("MuteUnmuteServers", [
        { key: "current", plugin: current },
        { key: "muteAll", plugin: muteAll }
    ]),
    id: "MuteUnmuteServers",
    name: "MuteUnmuteServers",
    description: "Mute or unmute all servers, with the original mute and mark everything as read action available separately."
});

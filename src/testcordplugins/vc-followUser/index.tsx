/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import advanced from "./advanced";
import current from "./implementation";

export * from "./implementation";

export default definePlugin({
    ...mergePluginFeatures("FollowUser", [
        { key: "current", plugin: current },
        { key: "advanced", plugin: advanced }
    ]),
    id: "FollowUser",
    name: "FollowUser",
    description: "Follow users into voice channels with the original FollowUser controls or FollowVoiceUser-Extand behavior."
});

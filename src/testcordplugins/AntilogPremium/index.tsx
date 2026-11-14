/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import current from "./implementation";
import silent from "./silent";

export default definePlugin({
    ...mergePluginFeatures("AntilogPremium", [
        { key: "current", plugin: current },
        { key: "silent", plugin: silent }
    ]),
    id: "AntilogPremium",
    name: "AntilogPremium",
    description: "Anti-log deletion tools with the original SilentDelete controls, history action and silentpurge command."
});

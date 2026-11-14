/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import full from "./full";
import rounded from "./implementation";

export default definePlugin({
    ...mergePluginFeatures("RoundedVCPFP", [
        { key: "full", plugin: full },
        { key: "current", plugin: rounded }
    ]),
    id: "RoundedVCPFP",
    name: "RoundedVCPFP",
    description: "Full-size voice tile avatars with customizable rounding and effects, or the original square FullVCPFP behavior."
});

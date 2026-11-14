/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import antilog from "./antilog";
import dm from "./dm";
import current from "./implementation";
import timed from "./timed";

export default definePlugin({
    ...mergePluginFeatures("AutoDeleter", [
        { key: "current", plugin: current },
        { key: "timed", plugin: timed },
        { key: "antilog", plugin: antilog },
        { key: "dm", plugin: dm }
    ]),
    id: "AutoDeleter",
    name: "AutoDeleter",
    description: "Automatic message deletion with persistent schedules, quick timed controls, timed anti-log deletion and per-recipient DM delays."
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import current from "./implementation";
import notifications from "./notifications";

export default definePlugin({
    ...mergePluginFeatures("ReactionTracker", [
        { key: "current", plugin: current },
        { key: "notifications", plugin: notifications }
    ]),
    id: "ReactionTracker",
    name: "ReactionTracker",
    description: "Track reaction counts and receive batched reaction notifications, with each original behavior independently configurable."
});

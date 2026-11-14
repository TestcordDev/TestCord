/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import channel from "./channel";
import current from "./implementation";

export default definePlugin({
    ...mergePluginFeatures("AutoReact", [
        { key: "current", plugin: current },
        { key: "channel", plugin: channel }
    ]),
    id: "AutoReact",
    name: "AutoReact",
    description: "React to users, channels, trigger words and your own messages, with the original AutoChannelReact behavior available separately."
});

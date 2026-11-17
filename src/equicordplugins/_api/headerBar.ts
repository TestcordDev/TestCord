/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "HeaderBarAPI",
    name: "HeaderBarAPI",
    description: "API to add buttons to the header bar and channel toolbar.",
    authors: [Devs.prism],

    patches: [
        {
            find: '?"BACK_FORWARD_NAVIGATION":',
            replacement: {
                match: /(trailing:\(0,\i\.jsxs\)\(\i\.Fragment,\{children:\[[^\]]*)(\])/,
                replace: "$1,...Vencord.Api.HeaderBar._addHeaderBarButtons()$2"
            }
        },
        {
            find: "Missing channel in Channel.renderHeaderToolbar",
            replacement: {
                match: /(?<="Missing channel in Channel\.renderHeaderToolbar"\);let (\i)=\[\];)/,
                replace: "Vencord.Api.HeaderBar._addChannelToolbarButtons($1);"
            }
        }
    ]
});

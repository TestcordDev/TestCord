/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "profileInCall",
    name: "ProfileInCall",
    description: "Keeps the DM profile sidebar usable during private calls and activities.",
    tags: ["Utility", "Voice"],
    authors: [TestcordDevs.grandesorciere],
    patches: [
        {
            // The DM header profile button is disabled while the call/activity panel is shown.
            find: "showCallOrActivityPanel",
            replacement: {
                match: /disabled:(!\i)\|\|\i,tooltip:\1\|\|\i(?=\?)/,
                replace: "disabled:$1,tooltip:$1"
            }
        },
        {
            // Channel.renderSidebar skips the profile section while a call/activity panel is up.
            find: "Missing channel in Channel.renderSidebar",
            replacement: {
                match: /(\i===\i\.\i\.PROFILE&&\i\.isPrivate\(\))&&!\i&&!\i&&!\i(?=\))/,
                replace: "$1"
            }
        }
    ]
});

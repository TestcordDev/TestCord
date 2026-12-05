/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";

export default definePlugin({
    id: "ClickableMentions",
    name: "ClickableMentions",
    description: "Open a user popout by clicking a user mention in the unsent message composer.",
    tags: ["Chat", "Accessibility"],
    authors: [{ name: "DevilBro", id: 278543574059057154n }],
    patches: [
        {
            // Current Discord renders composer mentions as a non-selectable Slate leaf.
            // The leaf's mouse handlers swallow the click before its existing user popout can open.
            find: "preventSelection:!0",
            replacement: {
                match: /(case"userMention":.{0,100}?preventSelection:)!0/,
                replace: "$1!1"
            }
        }
    ]
});

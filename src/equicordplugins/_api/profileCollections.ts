/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "ProfileCollectionsAPI",
    name: "ProfileCollectionsAPI",
    description: "API to add collections to the user profile panel like discords game collection.",
    authors: [Devs.thororen],
    patches: [
        // user profile popout
        {
            find: '"UserProfilePopout"',
            replacement: {
                match: /user:(\i),widgets:(\i)\??\.widgets,onOpenUserProfileModal:\i\}\)/,
                replace: "$&,Vencord.Api.ProfileCollections.renderProfileCollections({user:$1,displayProfile:$2,isSideBar:false})",
            },
        },
        // user panel popout — inject after Discord's widgets component
        {
            find: '"UserProfileAccountPopout"',
            replacement: {
                match: /user:(\i),widgets:(\i)\??\.widgets,onOpenUserProfileModal:\i\}\)/,
                replace: "$&,Vencord.Api.ProfileCollections.renderProfileCollections({user:$1,displayProfile:$2,isSideBar:false})",
            },
        },
        // dm sidebar
        {
            find: ".SIDEBAR,disableToolbar:",
            replacement: {
                match: /user:(\i),widgets:(\i)\??\.widgets,onOpenUserProfileModal:\i\}\)/,
                replace: "$&,Vencord.Api.ProfileCollections.renderProfileCollections({user:$1,displayProfile:$2,isSideBar:true})"
            }
        }
    ]
});

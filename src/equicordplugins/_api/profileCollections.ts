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
        // user profile popout (clicking someone's profile in chat) — inject after
        // Discord's widgets component. Require the widgets prop call alongside
        // "UserProfilePopout" so we don't also match the widgets overlay helper
        // (which uses exposureLocation="UserProfilePopout" without rendering widgets).
        {
            find: /user:\i,widgets:\i\??\.widgets,onOpenUserProfileModal:\i\}\).{0,2500}"UserProfilePopout"/s,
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
        // DM sidebar: add collections after the profile body in the scroll area's children array.
        {
            find: ".SIDEBAR,disableToolbar:",
            replacement: {
                match: /(?<=\.SIDEBAR,disableToolbar:\i\.bot\}\)\]\}\),)\(0,\i\.jsx\)\(\i,\{user:(\i),currentUser:\i,displayProfile:(\i),channel:\i,[^}]{0,150}\}\)(?=\]}\))/,
                replace: "$&,Vencord.Api.ProfileCollections.renderProfileCollections({user:$1,displayProfile:$2,isSideBar:true})"
            }
        }
    ]
});

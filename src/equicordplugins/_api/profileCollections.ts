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
        // Discord's widgets component. Only matches the module that renders this
        // popout variant; the other one ("ConjureBotProfileFooter") is patched below.
        {
            find: '"UserProfilePopout"',
            replacement: {
                match: /user:(\i),widgets:(\i)\??\.widgets,onOpenUserProfileModal:\i\}\)/,
                replace: "$&,Vencord.Api.ProfileCollections.renderProfileCollections({user:$1,displayProfile:$2,isSideBar:false})",
            },
        },
        // second popout variant (has no widgets strip) — inject after the bio
        {
            find: "ConjureBotProfileFooter",
            replacement: {
                match: /\(0,\i\.jsx\)\(\i\.A,\{userId:(\i)\.id,userBio:(\i)\?\.bio,hidePersonalInformation:\i,onClose:\i\}\)/,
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
            replacement: [
                {
                    match: /user:\i,widgets:.{0,100}?\}\),(?=.{0,100}user:\i,currentUser:\i)/,
                    replace: "$&arguments[0]?.isRedesignEnabled&&Vencord.Api.ProfileCollections.renderProfileCollections({...arguments[0],isSideBar:true}),"
                },
                {
                    match: /user:\i,widgets:.{0,100}?\}\),(?=.{0,100}unownedWishlistItems:\i,wishlistId:\i)/,
                    replace: "$&!arguments[0]?.isRedesignEnabled&&Vencord.Api.ProfileCollections.renderProfileCollections({...arguments[0],isSideBar:true}),"
                }
            ]
        }
    ]
});

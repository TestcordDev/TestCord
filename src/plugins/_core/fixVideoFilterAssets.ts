/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "FixVideoFilterAssets",
    name: "FixVideoFilterAssets",
    description: "Prevent Discord crashes and unhandled 403 Missing Permissions promise rejections when fetching video filter assets",
    authors: [Devs.Ven],
    required: true,

    patches: [
        // 1. fetchVideoFilterAssets: do not re-throw error on fetch failure to prevent unhandled promise rejection
        {
            find: "VIDEO_FILTER_ASSETS_FETCH_FAILURE",
            replacement: {
                match: /catch\((\i)\)\{throw (\i(?:\.\i)?\.dispatch\(\{type:"VIDEO_FILTER_ASSETS_FETCH_FAILURE",error:\1\}\)),\1\}/,
                replace: "catch($1){return $2,null}"
            }
        },
        // 2. VideoBackgroundPicker: only fetch custom video filter assets if the user can use them, and safely catch rejections
        {
            find: "VIDEO_BACKGROUND_CUSTOM_UPSELL",
            replacement: {
                match: /(\i)=(\i(?:\.\i)?)\.canUseCustomBackgrounds\((\i)\);(\i)\.useEffect\(\(\)=>\{\(0,(\i(?:\.\i)?)\)\(\)\},\[\]\);/,
                replace: "$1=$2.canUseCustomBackgrounds($3);$4.useEffect(()=>{if($1){try{(0,$5)().catch?.(()=>{})}catch{}}},[$1]);"
            }
        }
    ]
});

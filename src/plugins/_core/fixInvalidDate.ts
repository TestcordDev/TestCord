/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "FixInvalidDate",
    name: "FixInvalidDate",
    description: "Prevent Discord crashes when formatting invalid embed timestamps or dates",
    authors: [Devs.Ven],
    required: true,

    patches: [
        // 1. Embed record deserializer: do not store invalid moment objects on embed.timestamp
        {
            find: "contentScanVersion:n.content_scan_version",
            replacement: {
                match: /null!=(\i)\.timestamp&&\((\i)\.timestamp=(\i)\(\)\(new Date\(\i\.timestamp\)\)\)/,
                replace: "null!=$1.timestamp&&($2.timestamp=(t=>t.isValid()?t:void 0)($3()(new Date($1.timestamp))))"
            }
        },
        // 2. Embed component renderFooter: sanitize embed.timestamp before rendering footer
        {
            find: "renderFooter(){let{autoPlayGif:",
            replacement: {
                match: /renderFooter\(\)\{let\{autoPlayGif:(\i)\}=this\.props,\{footer:(\i),timestamp:(\i)\}=this\.props\.embed;/,
                replace: 'renderFooter(){let{autoPlayGif:$1}=this.props,{footer:$2,timestamp:$3}=this.props.embed;$3=null!=$3&&(typeof $3.isValid==="function"?$3.isValid():!isNaN(new Date($3).getTime()))?$3:void 0;'
            }
        },
        // 3. DateUtils: prevent RangeError: Invalid time value when formatting invalid dates
        {
            find: "createDateFormatter",
            replacement: [
                {
                    match: /function (\i)\((\i)\)\{let (\i),(\i)=arguments\.length>1&&void 0!==arguments\[1\]&&arguments\[1\]/,
                    replace: 'function $1($2){if(!$2||(typeof $2.isValid==="function"?!$2.isValid():isNaN(new Date($2).getTime())))return"";let $3,$4=arguments.length>1&&void 0!==arguments[1]&&arguments[1]'
                },
                {
                    match: /function (\i)\((\i),(\i),(\i)\)\{let (\i)=(\i)\(\2\)\.locale\(\),/,
                    replace: 'function $1($2,$3,$4){if(!$2||(typeof $2.isValid==="function"?!$2.isValid():isNaN(new Date($2).getTime())))return"";let $5=$6($2).locale(),'
                }
            ]
        }
    ]
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "NoDraftLengthLimit",
    name: "NoDraftLengthLimit",
    description: "Removes the 4500 character saved draft message truncation",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    patches: [
        {
            find: "ApplicationLauncherCommand=3",
            replacement: {
                match: /(\(\i=\i\)\.length>4500)&&\((\i)=(\i)\.substr\(0,4500\)\),(\i)=(\i)/,
                replace: "$1&&($2=$3.substr(0,Number.MAX_SAFE_INTEGER)),$4=$5"
            }
        }
    ]
});

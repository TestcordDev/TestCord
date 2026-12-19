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
                match: /\.length>4500&&\((\i)=\1\.(substr|slice)\(0,4500\)\)/,
                replace: ".length>Number.MAX_SAFE_INTEGER&&($1=$1.$2(0,Number.MAX_SAFE_INTEGER))"
            }
        }
    ]
});

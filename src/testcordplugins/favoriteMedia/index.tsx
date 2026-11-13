/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import style from "./style.css?managed";

export default definePlugin({
    id: "FavoriteMedia",
    name: "FavoriteMedia",
    description: "Favorite any type of media",
    tags: ["Media", "Utility"],
    authors: [TestcordDevs.x2b],
    managedStyle: style,

    patches: [
        {
            find: "/\\.gif($|\\?|#)/i",
            replacement: {
                match: "/\\.gif($|\\?|#)/i",
                replace: "/\\.(gif|png|jpe?g|webp|mp4|mov)($|\\?|#)/i"
            },
        }
    ],
});

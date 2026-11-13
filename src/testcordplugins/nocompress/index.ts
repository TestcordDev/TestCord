/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { migratePluginSettings } from "@api/Settings";
import definePlugin from "@utils/types";

migratePluginSettings("DisableCompression", "Disable Compression");

export default definePlugin({
    id: "DisableCompression",
    name: "DisableCompression",
    aliases: ["Disable Compression"],
    description: "Disables the compression of attachments.",
    tags: ["Media", "Utility"],
    authors: [{ id: 566409342161780747n, name: "zv_yz" }],

    patches: [
        {
            find: "tryConvertToWebP",
            replacement: {
                match: /static\s+async\s+tryConvertToWebP\([^)]*\)\s*\{/,
                replace: "static async tryConvertToWebP() { return;"
            }
        }
    ]
});

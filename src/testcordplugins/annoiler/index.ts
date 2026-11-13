/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findOption, RequiredMessageOption } from "@api/Commands";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

function annoil(input: string): string {
    return Array.from(input).map(char => {
        if (char === "\n" || char === "\r") return char;
        const escaped = char === "|" || char === "\\" ? `\\${char}` : char;
        return `||${escaped}||`;
    }).join("");
}

export default definePlugin({
    id: "Annoiler",
    name: "Annoiler",
    description: "Makes you send messages with spoilers around every single character. Originally made by Kyza for Powercord, Usage: /annoil",
    tags: ["Chat", "Fun"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],
    commands: [
        {
            name: "annoil",
            description: "Makes you send messages with spoilers around every single character.",
            options: [RequiredMessageOption],
            execute: opts => ({
                content: annoil(findOption(opts, "message", ""))
            }),
        },
    ],
});

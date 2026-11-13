/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findOption, RequiredMessageOption } from "@api/Commands";
import definePlugin from "@utils/types";

const caps: Record<string, string> = {
    a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ",
    j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ", n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ",
    s: "ꜱ", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ"
};

const PROTECTED_TOKEN_RE = /```[\s\S]*?```|`+[^`\n]+`+|https?:\/\/[^\s<>"{}|\\^`[\]]+|<(?:@[!&]?\d+|#\d+|\/[^>\s]+|t:-?\d+(?::[a-zA-Z])?|a?:\w+:\d+|https?:\/\/[^\s>]+)>/g;

function toSmallCaps(content: string): string {
    const parts: string[] = [];
    let lastIndex = 0;

    PROTECTED_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PROTECTED_TOKEN_RE.exec(content)) !== null) {
        if (match.index > lastIndex) {
            parts.push(content.slice(lastIndex, match.index).toLowerCase().replace(/[a-z]/g, c => caps[c] ?? c));
        }
        parts.push(match[0]);
        lastIndex = match.index + match[0].length;
    }

    if (lastIndex < content.length) {
        parts.push(content.slice(lastIndex).toLowerCase().replace(/[a-z]/g, c => caps[c] ?? c));
    }

    return parts.join("");
}

export default definePlugin({
    id: "SmallCaps",
    name: "SmallCaps",
    description: "/smallcaps writes your message in ꜱᴍᴀʟʟ ᴄᴀᴘꜱ.",
    authors: [{ name: "Sharp", id: 0n }],
    tags: ["Commands"],
    dependencies: ["CommandsAPI"],
    commands: [
        {
            name: "smallcaps",
            description: "Convert to small caps",
            options: [RequiredMessageOption],
            execute: opts => ({
                content: toSmallCaps(findOption<string>(opts, "message", ""))
            })
        }
    ]
});

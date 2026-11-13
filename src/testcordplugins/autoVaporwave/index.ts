/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
import definePlugin from "@utils/types";

const PROTECTED_SPAN_REGEX = /```[\s\S]*?```|(`+)[^\n]*?\1|<(?:\/[\w -]+:\d+|[^\s<>]+)>|https?:\/\/\S+/g;

function convertAsciiToFullwidth(text: string) {
    return text.replace(/[ -~]/g, c =>
        c === " " ? "　" : String.fromCharCode(c.charCodeAt(0) + 0xFEE0)
    );
}

function toFullwidth(text: string) {
    let result = "";
    let lastIndex = 0;
    for (const match of text.matchAll(PROTECTED_SPAN_REGEX)) {
        const index = match.index ?? 0;
        if (index > lastIndex) {
            result += convertAsciiToFullwidth(text.slice(lastIndex, index));
        }
        result += match[0];
        lastIndex = index + match[0].length;
    }
    if (lastIndex < text.length) {
        result += convertAsciiToFullwidth(text.slice(lastIndex));
    }
    return result;
}

let preSendListener: ReturnType<typeof addMessagePreSendListener> | null = null;

export default definePlugin({
    id: "AutoVaporwave",
    name: "AutoVaporwave",
    description: "Turn every message you send into ｆｕｌｌｗｉｄｔｈ text automatically.",
    authors: [{ name: "Sharp", id: 0n }],
    dependencies: ["MessageEventsAPI"],
    start() {
        preSendListener = addMessagePreSendListener((_, msg) => {
            if (msg.content) msg.content = toFullwidth(msg.content);
        });
    },
    stop() {
        if (preSendListener) {
            removeMessagePreSendListener(preSendListener);
            preSendListener = null;
        }
    }
});

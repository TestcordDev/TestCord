/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";

const urlMap = new Map<string, string>([
    ["https://tiktok.com", "https://www.tnktok.com"],
    ["https://www.tiktok.com", "https://www.tnktok.com"],
    ["https://vt.tiktok.com", "https://www.tnktok.com"],
    ["https://vm.tiktok.com", "https://www.tnktok.com"],
    ["https://x.com", "https://www.fxtwitter.com"],
    ["https://www.x.com", "https://www.fxtwitter.com"],
    ["https://twitter.com", "https://www.fxtwitter.com"],
    ["https://www.twitter.com", "https://www.fxtwitter.com"],
    ["https://instagram.com", "https://www.kkinstagram.com"],
    ["https://www.instagram.com", "https://www.kkinstagram.com"]
]);

export default definePlugin({
    id: "EmbeddedURLs",
    name: "EmbeddedURLs",
    description: "Turns plain social links into embeddable URLs so posts and videos are fully viewable in Discord instead of forcing users to open the external site.",
    tags: ["Chat", "Utility"],
    authors: [{ name: "Dadian1", id: 131825869302792192n }],
    dependencies: ["MessageEventsAPI"],

    replaceUrl(originalUrl: string): string {
        let newUrl: URL;
        try {
            newUrl = new URL(originalUrl);
        } catch {
            return originalUrl;
        }
        const mappedOrigin = urlMap.get(newUrl.origin);
        if (mappedOrigin) {
            return mappedOrigin + newUrl.pathname + newUrl.search + newUrl.hash;
        }
        return originalUrl;
    },

    onBeforeMessageSend(_, msg) {
        if (!msg?.content || !/https?:\/\//.test(msg.content)) return;
        msg.content = msg.content.replace(/https?:\/\/[^\s<>]+/g, match => {
            const trailingMatch = match.match(/[.,;:!?)\]]+$/);
            const trailing = trailingMatch ? trailingMatch[0] : "";
            const coreUrl = trailing ? match.slice(0, -trailing.length) : match;
            return this.replaceUrl(coreUrl) + trailing;
        });
    }
});

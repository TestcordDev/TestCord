/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

function validProvider(value: unknown) {
    return typeof value === "string" && value.length <= 253 && /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63}$/i.test(value)
        || "Enter a hostname only, without a protocol, path or port.";
}

const settings = definePluginSettings({
    rewriteInMessages: {
        type: OptionType.BOOLEAN,
        description: "Rewrite every social link in a message, not just messages containing a single URL.",
        default: false
    },
    enableTwitter: { type: OptionType.BOOLEAN, description: "Rewrite Twitter and X links.", default: true },
    twitterProvider: { type: OptionType.STRING, description: "Embed provider hostname for Twitter and X.", default: "www.fxtwitter.com", isValid: validProvider },
    enableInstagram: { type: OptionType.BOOLEAN, description: "Rewrite Instagram links.", default: true },
    instagramProvider: { type: OptionType.STRING, description: "Embed provider hostname for Instagram.", default: "www.kkinstagram.com", isValid: validProvider },
    enableTiktok: { type: OptionType.BOOLEAN, description: "Rewrite TikTok links.", default: true },
    tiktokProvider: { type: OptionType.STRING, description: "Embed provider hostname for TikTok.", default: "www.tnktok.com", isValid: validProvider },
    enableReddit: { type: OptionType.BOOLEAN, description: "Rewrite Reddit links.", default: false },
    redditProvider: { type: OptionType.STRING, description: "Embed provider hostname for Reddit.", default: "vxreddit.com", isValid: validProvider },
    enableBluesky: { type: OptionType.BOOLEAN, description: "Rewrite Bluesky links.", default: false },
    blueskyProvider: { type: OptionType.STRING, description: "Embed provider hostname for Bluesky.", default: "bskye.app", isValid: validProvider }
});

function replaceUrl(originalUrl: string): string {
    let url: URL;
    try {
        url = new URL(originalUrl);
    } catch {
        return originalUrl;
    }
    const { enableTwitter, twitterProvider, enableInstagram, instagramProvider, enableTiktok, tiktokProvider, enableReddit, redditProvider, enableBluesky, blueskyProvider, rewriteInMessages } = settings.store;
    if (!(url.protocol === "https:" || (rewriteInMessages && url.protocol === "http:")) || url.username || url.password || url.port) return originalUrl;
    const host = url.hostname.replace(/^www\./, "");
    if (!rewriteInMessages && ["x.com", "twitter.com", "instagram.com", "tiktok.com", "vt.tiktok.com", "vm.tiktok.com"].includes(host)
        && !["https://www.tiktok.com", "https://vt.tiktok.com", "https://x.com", "https://www.twitter.com", "https://www.instagram.com"].includes(url.origin)) return originalUrl;
    const provider = (host === "x.com" || host === "twitter.com") && enableTwitter ? twitterProvider
        : host === "instagram.com" && enableInstagram ? instagramProvider
            : ["tiktok.com", "vt.tiktok.com", "vm.tiktok.com"].includes(host) && enableTiktok ? tiktokProvider
                : ["reddit.com", "old.reddit.com", "m.reddit.com", "redd.it"].includes(host) && enableReddit ? redditProvider
                    : host === "bsky.app" && enableBluesky ? blueskyProvider : "";
    if (validProvider(provider) !== true) return originalUrl;
    return `https://${provider}${url.pathname}${url.search}${rewriteInMessages ? url.hash : ""}`;
}

function rewriteContent(content: string): string {
    if (!settings.store.rewriteInMessages) {
        return /^https:\/\/[^\s<>`]+$/.test(content.trim()) ? replaceUrl(content) : content;
    }
    return content.replace(/(`+)[\s\S]*?(?:(?<!`)\1(?!`)|(?![\s\S]))|^~{3,}[^\n]*\n[\s\S]*?(?:\n~{3,}[ \t]*(?=\n|$)|(?![\s\S]))|<https?:\/\/[^<>\s]+>|https?:\/\/[^\s<>`]+/gm, token => {
        if (!/^https?:\/\//.test(token)) return token;
        let link = token.replace(/[.,!;:'"\]]+$/, "");
        while (link.endsWith(")") && (link.match(/\)/g)?.length ?? 0) > (link.match(/\(/g)?.length ?? 0)) link = link.slice(0, -1);
        return replaceUrl(link) + token.slice(link.length);
    });
}

export default definePlugin({
    id: "EmbeddedURLs",
    name: "EmbeddedURLs",
    description: `Turns plain social links into embeddable URLs so posts
    and videos are fully viewable in Discord instead of forcing users to open the external site.`,
    tags: ["Chat", "Utility"],
    authors: [{ name: "Dadian1", id: 131825869302792192n }],

    settings,
    replaceUrl,

    onBeforeMessageSend(_, msg) {
        msg.content = rewriteContent(msg.content);
    }
});

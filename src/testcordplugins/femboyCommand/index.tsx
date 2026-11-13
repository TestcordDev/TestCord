/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { MessageActions } from "@webpack/common";

const CORS_PROXY = "https://cors.keiran0.workers.dev?url=";
const DISCORD_EPOCH = 1420070400000n;

interface ApiSource {
    name: string;
    endpoint: (nsfw: boolean) => string;
    parse: (data: any, nsfw: boolean) => string | null;
}

function pickPost(data: any, nsfw: boolean): any {
    if (!Array.isArray(data) || data.length === 0) return null;
    const pool = nsfw
        ? data
        : data.filter(p => p?.rating === "s" || p.rating === "safe" || p.rating === "g" || p.rating === "general");
    if (pool.length === 0) return null;
    return pool[Math.floor(Math.random() * pool.length)];
}

const API_LIST: ApiSource[] = [
    {
        name: "Danbooru",
        endpoint: () => CORS_PROXY + encodeURIComponent("https://danbooru.donmai.us/posts.json?tags=trap+solo+rating:general&limit=20"),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.large_file_url ?? null;
        }
    },
    {
        name: "Safebooru",
        endpoint: nsfw => CORS_PROXY + encodeURIComponent(`https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=20&tags=trap+solo${nsfw ? "" : "+rating:safe"}`),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.sample_url ?? null;
        }
    },
    {
        name: "XBooru",
        endpoint: nsfw => CORS_PROXY + encodeURIComponent(`https://xbooru.com/index.php?page=dapi&s=post&q=index&tags=trap+solo${nsfw ? "" : "+rating:safe"}&limit=20&json=1`),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.sample_url ?? null;
        }
    },
    {
        name: "TBIB",
        endpoint: nsfw => CORS_PROXY + encodeURIComponent(`https://tbib.org/index.php?page=dapi&s=post&q=index&tags=trap+solo${nsfw ? "" : "+rating:safe"}&limit=20&json=1`),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.sample_url ?? null;
        }
    },
    {
        name: "Konachan",
        endpoint: nsfw => CORS_PROXY + encodeURIComponent(`https://konachan.com/post.json?tags=trap${nsfw ? "" : "+rating:safe"}&limit=20`),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.sample_url ?? null;
        }
    },
    {
        name: "Yande.re",
        endpoint: nsfw => CORS_PROXY + encodeURIComponent(`https://yande.re/post.json?tags=trap${nsfw ? "" : "+rating:safe"}&limit=20`),
        parse: (data, nsfw) => {
            const post = pickPost(data, nsfw);
            return post?.file_url ?? post?.sample_url ?? null;
        }
    },
    {
        name: "FemboyFinder",
        endpoint: () => CORS_PROXY + encodeURIComponent("https://femboyfinder.firestreaker2.gq/api/femboy"),
        parse: data => (data && data.error === false && typeof data.url === "string") ? data.url : null
    }
];

function shuffle<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

async function fetchFemboy(nsfw: boolean): Promise<{ url: string; source: string; } | null> {
    const sources = nsfw ? API_LIST : API_LIST.filter(api => api.name !== "FemboyFinder");
    for (const api of shuffle(sources)) {
        try {
            const res = await fetch(api.endpoint(nsfw), {
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(10_000)
            });
            if (!res.ok) {
                console.warn(`[FemboyCommand] ${api.name} returned HTTP ${res.status}`);
                continue;
            }
            const data = await res.json();
            const url = api.parse(data, nsfw);
            if (url) return { url, source: api.name };
            console.warn(`[FemboyCommand] ${api.name} returned no usable URL`);
        } catch (e) {
            console.error(`[FemboyCommand] ${api.name} failed:`, e);
        }
    }
    return null;
}

export default definePlugin({
    id: "FemboyCommand",
    name: "FemboyCommand",
    description: "Sends a random femboy picture via /femboy. Uses 7 APIs with random order and automatic fallback.",
    authors: [TestcordDevs.x2b],
    tags: ["Commands", "Utility"],
    dependencies: ["CommandsAPI"],
    commands: [
        {
            name: "femboy",
            description: "Send a random femboy picture in chat",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "mode",
                    description: "send (posts in chat) or preview (only you see it). Defaults to send.",
                    type: ApplicationCommandOptionType.STRING,
                    required: false,
                    choices: [
                        { name: "send", value: "send", label: "send" },
                        { name: "preview", value: "preview", label: "preview" }
                    ]
                }
            ],
            execute: async (args, ctx) => {
                const mode = (findOption(args, "mode", "send") as string).toLowerCase();
                const isNsfw = Boolean(ctx.channel?.nsfw || (typeof (ctx.channel as any)?.isNSFW === "function" && (ctx.channel as any).isNSFW()));

                const result = await fetchFemboy(isNsfw);
                if (!result) {
                    sendBotMessage(ctx.channel.id, {
                        content: "❌ Couldn't fetch a femboy picture — all APIs failed. Try again in a moment."
                    });
                    return;
                }

                if (mode === "preview") {
                    sendBotMessage(ctx.channel.id, {
                        content: `${result.url}\n-# Source: ${result.source}`
                    });
                    return;
                }

                try {
                    await MessageActions.sendMessage(ctx.channel.id, {
                        content: result.url,
                        invalidEmojis: [],
                        validNonShortcutEmojis: []
                    }, undefined, {
                        nonce: ((BigInt(Date.now()) - DISCORD_EPOCH) << 22n).toString()
                    });
                } catch (e) {
                    console.error("[FemboyCommand] Failed to send message:", e);
                    sendBotMessage(ctx.channel.id, {
                        content: `⚠️ Couldn't post to chat, here's the link (from ${result.source}):\n${result.url}`
                    });
                }
            }
        }
    ]
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { EmoteSetData, ParsedEmoteSet, ParsedEmoteUrls, SevenTVEmoteData } from "./interfaces/data";
import { GQLBody, GQLFuncResult } from "./interfaces/gql";
import { logger } from "./logger";
import { settings } from "./settings";

const emoteImageSizes: number = 4;
const emoteSetFields = `
    id
    name
    emotes {
        items {
            id
            alias
            emote {
                images {
                    scale
                    url
                    height
                    width
                }
                flags {
                    animated
                }
            }
        }
    }
    owner {
        id
        style {
            activeProfilePicture {
                id
            }
        }
        mainConnection {
            platformAvatarUrl
        }
    }
`;

export class SevenTVApi {
    public readonly baseUrl: string;

    constructor() {
        this.baseUrl = "https://api.7tv.app";
    }

    async gql(query: string, variables: Record<string, unknown> = {}, version: number = 4): Promise<GQLFuncResult> {
        const url = `${this.baseUrl}/v${version}/gql`;

        const res: Response = await fetch(url, {
            method: "POST",
            body: JSON.stringify({
                query: query,
                variables: variables,
            })
        });

        let data: Record<string, object>;
        let body: GQLBody | null = null;
        try {
            body = await res.json() as GQLBody;
            data = body.data ?? {};
        } catch (e) {
            if (!(e instanceof TypeError || e instanceof SyntaxError)) {
                throw e;
            }
            data = {};
        }

        const result: GQLFuncResult = {
            status: res.status,
            ok: res.ok,
            data: data,
        };

        if (res.status !== 200) {
            return result;
        }

        if (body && body.errors) {
            result.errors = body.errors;
        }

        return result;
    }

    async getGlobals(): Promise<ParsedEmoteSet | null> {
        const query = `
            query GetGlobalEmotes {
                emoteSets {
                    global {
                        ${emoteSetFields}
                    }
                }
            }
        `;

        const res = await this.gql(query);

        if (!res.ok || res.errors) {
            logger.error(`Failed to get global emotes, ${JSON.stringify(res)}`);
            return null;
        }

        const { data } = res;
        const globalSet: EmoteSetData = data.emoteSets.global;

        return parseEmoteSet(globalSet);
    }

    async getEmoteSets(emoteSetIds: string[]): Promise<ParsedEmoteSet[] | null> {
        if (!emoteSetIds.length) {
            return [];
        }

        const query = `
            query GetEmoteSets($ids: [Id!]) {
                emoteSets {
                    emoteSets(ids: $ids) {
                        ${emoteSetFields}
                    }
                }
            }
        `;
        const variables = {
            ids: emoteSetIds
        };

        const res = await this.gql(query, variables);

        if (!res.ok || res.errors) {
            logger.error(`Failed to get emote sets, ${JSON.stringify(res)}`);
            return null;
        }
        const { data } = res;
        const { emoteSets } = data.emoteSets;

        const parsedEmoteSets = emoteSets.map(emoteSet => {
            emoteSetIds.splice(emoteSetIds.indexOf(emoteSet.id), 1);
            return parseEmoteSet(emoteSet);
        });

        if (emoteSetIds.length) {
            logger.warn(`${emoteSetIds.length} emote sets not found: ${emoteSetIds}`);
        }

        return parsedEmoteSets;
    }
}

function getEmoteUrls(emote: SevenTVEmoteData): ParsedEmoteUrls {
    const result: ParsedEmoteUrls = {
        width: 0,
        static: {},
        animated: {},
    };

    const { images } = emote.emote;
    const { animated } = emote.emote.flags;

    let imageCount: number = 0;
    for (let i = 0; i < images.length; i++) {
        if (imageCount >= emoteImageSizes * 2) {
            break;
        }

        const image = images[i];

        if (!result.width) {
            result.width = (image.width / image.scale) * 1.25;
        }

        if (animated) {
            if (image.url.endsWith(`x.${settings.store.animatedImageFormat}`)) {
                result.animated[image.scale] = image.url;
            } else if (image.url.endsWith(`x_static.${settings.store.animatedImageFormat}`)) {
                result.static[image.scale] = image.url;
            } else {
                continue;
            }

        } else {
            if (!image.url.endsWith(`x.${settings.store.staticImageFormat}`)) { continue; }

            result.static[image.scale] = image.url;
            result.animated[image.scale] = image.url;
        }

        imageCount += 1;
    }

    return result;
}

function parseEmoteSet(setData: EmoteSetData): ParsedEmoteSet {
    const emotes = setData.emotes.items ?? [];
    const parsedEmotes = emotes.map(emote => {
        return {
            id: emote.id,
            alias: emote.alias,
            animated: emote.emote.flags.animated,
            urls: getEmoteUrls(emote),
        };
    });

    const setOwner = setData.owner;
    const customAvatarId = setOwner.style.activeProfilePicture?.id;

    let staticAvatar: string, animatedAvatar: string;
    if (customAvatarId) {
        const basePfpUrl = `https://cdn.7tv.app/user/${setOwner.id}/profile-picture/${customAvatarId}/${settings.store.loadEmoteScale}x`;
        staticAvatar = `${basePfpUrl}_static.${settings.store.staticImageFormat}`;
        animatedAvatar = `${basePfpUrl}.${settings.store.animatedImageFormat}`;
    } else {
        const { platformAvatarUrl } = setOwner.mainConnection;
        staticAvatar = platformAvatarUrl;
        animatedAvatar = platformAvatarUrl;
    }

    const result = {
        id: setData.id,
        name: setData.name,
        emotes: parsedEmotes,
        avatarUrl: {
            static: staticAvatar,
            animated: animatedAvatar,
        }
    };

    return result;
}

export const stv = new SevenTVApi();

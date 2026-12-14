/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Devs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType } from "@utils/types";

const cl = classNameFactory("vc-usrbg-");
const API_URL = "https://usrbg.is-hardly.online/users";
let requestController: AbortController | undefined;
let cancelUsrbgLoad: (() => void) | null = null;
let usrbgActive = false;
const backgroundListeners = new Set<() => void>();

export function subscribeBackgrounds(listener: () => void) {
    backgroundListeners.add(listener);
    return () => { backgroundListeners.delete(listener); };
}

export function safeBannerUrl(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim() || /[\u0000-\u0020\u007f]/.test(value.trim())) return;
    try {
        const url = new URL(value.trim());
        if (url.protocol === "https:" && !url.username && !url.password) return url.href;
    } catch { return; }
}

function emitBackgrounds() {
    for (const listener of backgroundListeners) listener();
}

interface UsrbgApiReturn {
    endpoint: string;
    bucket: string;
    prefix: string;
    users: Record<string, string>;
}

const settings = definePluginSettings({
    nitroFirst: {
        description: "Banner to use if both Nitro and USRBG banners are present",
        type: OptionType.SELECT,
        options: [
            { label: "Nitro banner", value: true, default: true },
            { label: "USRBG banner", value: false },
        ]
    },
    voiceBackground: {
        description: "Use USRBG banners as voice chat backgrounds",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    }
});

export default definePlugin({
    id: "USRBG",
    name: "USRBG",
    description: "Displays user banners from USRBG, allowing anyone to get a banner without Nitro",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.AutumnVN, Devs.katlyn, Devs.pylix, Devs.TheKodeToad],
    settings,
    patches: [
        {
            find: ':"SHOULD_LOAD");',
            replacement: {
                match: /\i(?:\?)?.getPreviewBanner\(\i,\i,\i\)(?=.{0,100}"COMPLETE")/,
                replace: "$self.patchBannerUrl(arguments[0])||$&"

            }
        },
        {
            find: "\"data-selenium-video-tile\":",
            predicate: () => settings.store.voiceBackground,
            replacement: [
                {
                    match: /function(?:\s+\i)?\s*\((\i)(?:,\i)?\)\{(?=let[^;]+?style:)/,
                    replace: "$&Object.assign($1.style=$1.style||{},$self.getVoiceBackgroundStyles($1));"
                }
            ]
        },
        {
            find: ".VIDEO_TILE_BACKGROUND,primaryColor:",
            predicate: () => settings.store.voiceBackground,
            replacement: {
                match: /backgroundColor:.{0,25},\{style:(?=\i\?)/,
                replace: "$&$self.userHasBackground(arguments[0]?.userId)?null:",
            }
        }
    ],

    data: null as UsrbgApiReturn | null,

    settingsAboutComponent: () => (
        <Button
            variant="link"
            className={cl("settings-button")}
            onClick={() => VencordNative.native.openExternal("https://github.com/AutumnVN/usrbg#how-to-request-your-own-usrbg-banner")}
        >
            Get your own USRBG banner
        </Button>
    ),

    getVoiceBackgroundStyles({ className, participantUserId }: { className?: string; participantUserId?: string; } = {}) {
        const url = participantUserId && settings.store.voiceBackground && this.getImageUrl(participantUserId);
        if (className?.includes("tile") && url) {
            return {
                backgroundImage: `url(${JSON.stringify(url)})`,
                backgroundSize: "cover",
                backgroundPosition: "center",
                backgroundRepeat: "no-repeat"
            };
        }
    },

    patchBannerUrl({ displayProfile }: any) {
        if (displayProfile?.banner && settings.store.nitroFirst) return;
        if (this.userHasBackground(displayProfile?.userId)) return this.getImageUrl(displayProfile?.userId);
    },

    userHasBackground(userId: string) {
        return !!this.data?.users[userId];
    },

    getImageUrl(userId: string): string | null {
        if (!this.userHasBackground(userId)) return null;

        // We can assert that data exists because userHasBackground returned true
        const { endpoint, bucket, prefix, users: { [userId]: etag } } = this.data!;
        return `${endpoint}/${bucket}/${prefix}${userId}?${etag}`;
    },

    start() {
        usrbgActive = true;
        cancelUsrbgLoad?.();
        cancelUsrbgLoad = runAfterFirstRender(() => {
            cancelUsrbgLoad = null;
            if (!usrbgActive) return;
            requestController?.abort();
            const controller = new AbortController();
            requestController = controller;
            void fetch(API_URL, { signal: controller.signal })
                .then(res => res.ok ? res.json() : null)
                .then(data => {
                    if (!usrbgActive || controller.signal.aborted || !data) return;
                    this.data = data;
                    emitBackgrounds();
                })
                .catch(() => null);
        }, { delayMs: 600, fallbackMs: 12_000 });
    },

    stop() {
        usrbgActive = false;
        cancelUsrbgLoad?.();
        cancelUsrbgLoad = null;
        requestController?.abort();
        requestController = undefined;
    }
});

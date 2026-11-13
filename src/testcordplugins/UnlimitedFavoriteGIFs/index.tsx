/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { Button, showToast, Toasts } from "@webpack/common";

const LOCAL_FAVS_KEY = "UnlimitedFavoriteGIFs_localFavs";

function log(...args: any[]) { console.log("[UnlimitedFavoriteGIFs]", ...args); }

async function getLocalFavs(): Promise<any[]> {
    return (await DataStore.get(LOCAL_FAVS_KEY)) ?? [];
}

async function saveLocalFavs(list: any[]): Promise<void> {
    await DataStore.set(LOCAL_FAVS_KEY, list);
}

const settings = definePluginSettings({
    exportFavs: {
        type: OptionType.COMPONENT,
        description: "Export local favorites to clipboard as JSON",
        component: () => (
            <Button onClick={async () => {
                const favs = await getLocalFavs();
                if (!favs.length) {
                    showToast("No local favorites to export.", Toasts.Type.FAILURE);
                    return;
                }
                navigator.clipboard.writeText(JSON.stringify(favs, null, 2));
                showToast(`Copied ${favs.length} favorites to clipboard.`, Toasts.Type.SUCCESS);
            }}>
                Export Local Favorites (JSON)
            </Button>
        )
    },
    clearLocalFavs: {
        type: OptionType.COMPONENT,
        description: "Clear all locally saved favorites",
        component: () => (
            <Button color={Button.Colors.RED} onClick={async () => {
                await saveLocalFavs([]);
                showToast("Local favorites cleared.", Toasts.Type.SUCCESS);
            }}>
                Clear Local Favorites
            </Button>
        )
    }
});

export default definePlugin({
    id: "UnlimitedFavoriteGIFs",
    name: "UnlimitedFavoriteGIFs",
    description: "Bypasses the native GIF favorites size limit, allowing you to save unlimited GIFs.",
    tags: ["Media", "Utility"],
    authors: [{ name: "www.miau.com", id: 1485706082080002140n }],
    settings,

    settingsAboutComponent() {
        return (
            <div style={{ fontSize: "14px", lineHeight: "1.8" }}>
                <p style={{ marginBottom: "12px", color: "var(--header-secondary, #b9bbbe)" }}>
                    Patches Discord's internal <b style={{ color: "var(--header-primary, #fff)" }}>FrecencyUserSettings</b> to
                    remove the GIF favorites size limit, allowing you to save as many GIFs as you want.
                </p>
                <p style={{ marginBottom: "16px", color: "var(--header-secondary, #b9bbbe)" }}>
                    Works seamlessly with <b style={{ color: "var(--header-primary, #fff)" }}>GifTransfer</b> —
                    import hundreds of GIFs without hitting Discord's limit.
                </p>
            </div>
        );
    },

    patches: [
        {
            find: "#{intl::FAVORITE_GIFS_LIMIT_REACHED_BODY}",
            predicate: () => !isPluginEnabled("GifTransfer"),
            replacement: {
                match: /\.toBinary\((\i)\)\.length>\d+/,
                replace: ".toBinary($1).length>Number.MAX_SAFE_INTEGER",
            }
        },
    ],

    async start() {
        log("Plugin started.");
        log(`Local favs in DataStore: ${(await getLocalFavs()).length}`);
    },

    stop() {
        log("Plugin stopped.");
    }
});

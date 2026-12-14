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

import "./ipcMain";

import { app, net, protocol } from "electron";
import { join } from "path";
import { pathToFileURL } from "url";

import { initCsp } from "./csp";
import { RendererSettings } from "./settings";
import { IS_VANILLA, THEMES_DIR } from "./utils/constants";
import { ensureSafePath } from "./utils/ensureSafePath";
import { installExt } from "./utils/extensions";

if (!IS_VANILLA && !IS_EXTENSION) {
    if (!app.isReady()) {
        protocol.registerSchemesAsPrivileged([
            { scheme: "vencord", privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } },
            { scheme: "equicord", privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } }
        ]);
    }

    app.whenReady().then(() => {
        const ASSETS_DIR = join(__dirname, "assets");
        const handleProtocolRequest = async ({ url: unsafeUrl }: { url: string; }, schemePrefix: string) => {
            let url = decodeURI(unsafeUrl).slice(schemePrefix.length).replace(/\?v=\d+$/, "");

            if (url.endsWith("/")) url = url.slice(0, -1);

            if (url.startsWith("/themes/")) {
                const theme = url.slice("/themes/".length);

                const safeUrl = ensureSafePath(THEMES_DIR, theme);
                if (!safeUrl) {
                    return new Response(null, {
                        status: 404
                    });
                }

                return net.fetch(pathToFileURL(safeUrl).toString());
            }

            if (url.startsWith("/assets/")) {
                const asset = url.slice("/assets/".length);
                const safeAsset = ensureSafePath(ASSETS_DIR, asset);
                if (!safeAsset) {
                    return new Response(null, {
                        status: 404
                    });
                }
                const res = await net.fetch(pathToFileURL(safeAsset).toString());
                const headers = new Headers(res.headers);
                headers.set("Access-Control-Allow-Origin", "*");
                headers.set("Cache-Control", "public, max-age=31536000, immutable");
                return new Response(res.body, { status: res.status, headers });
            }

            // Source Maps! Maybe there's a better way but since the renderer is executed
            // from a string I don't think any other form of sourcemaps would work

            switch (url) {
                case "renderer.js.map":
                case "preload.js.map":
                case "patcher.js.map":
                case "main.js.map":
                    return net.fetch(pathToFileURL(join(__dirname, url)).toString());
                default:
                    return new Response(null, {
                        status: 404
                    });
            }
        };

        protocol.handle("vencord", req => handleProtocolRequest(req, "vencord://"));
        protocol.handle("equicord", req => handleProtocolRequest(req, "equicord://"));

        try {
            if (RendererSettings.store.enableReactDevtools)
                installExt("fmkadmapgofadopljbjfkapdkoienihi")
                    .then(() => console.info("[Testcord] Installed React Developer Tools"))
                    .catch(err => console.error("[Testcord] Failed to install React Developer Tools", err));
        } catch { }

        initCsp();
        require("./privacy/trafficGuard").trafficGuard.init();
        require("./privacy/dnsResolver").dnsResolver.init();
    });
}

if (IS_DISCORD_DESKTOP) {
    require("./patcher");
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import * as themeLinks from "../src/shared/themeLinks.ts";
import type * as MarketplaceData from "../src/components/settings/tabs/themes/MarketplaceData";
import { loadModule } from "./updaterHarness.ts";

const catalogUrl = "https://themes.equicord.org/api/themes";
const rawUrl = "https://themes.equicord.org/api/1";
const snapshotUrl = "https://raw.githubusercontent.com/Equicord/Equithemes.org/master/themes.json";
const css = "/* Décor 🌈 */\n:root { color: red; }";
const theme = { id: 1, type: "theme", name: "Theme", content: Buffer.from(css).toString("base64") };
const snippet = { ...theme, id: 2, type: "snippet", name: "Snippet" };

function loadMarketplace(fetch: (url: string) => Response | Promise<Response>) {
    return loadModule<typeof MarketplaceData>("components/settings/tabs/themes/MarketplaceData.ts", {
        "@shared/themeLinks": themeLinks,
    }, {
        fetch: async (url: string) => fetch(url),
        atob,
        TextDecoder,
    });
}

test("both sections share the live catalog without loading the snapshot", async () => {
    const requests: string[] = [];
    const data = loadMarketplace(url => {
        requests.push(url);
        assert.equal(url, catalogUrl);
        return Response.json([theme, snippet]);
    });

    const catalog = data.fetchMarketplaceCatalog();
    assert.equal(catalog, data.fetchMarketplaceCatalog());
    assert.deepEqual(Array.from(await catalog, item => item.type), ["theme", "snippet"]);
    assert.deepEqual(requests, [catalogUrl]);
});

test("a live 500 uses one official snapshot for listings and CSS, and can recover", async () => {
    const requests: string[] = [];
    let online = false;
    const data = loadMarketplace(url => {
        requests.push(url);
        if (url === catalogUrl && online) return Response.json([{ ...theme, name: "Live theme" }]);
        if (url === rawUrl && online) return new Response("live CSS");
        if (url === snapshotUrl) return Response.json([theme, snippet, { ...theme, id: 3 }, { ...snippet, id: 3 }]);
        return new Response(null, { status: 500 });
    });

    const catalog = data.fetchMarketplaceCatalog();
    assert.equal(catalog, data.fetchMarketplaceCatalog());
    const [items, content] = await Promise.all([catalog, data.fetchOnlineThemeCss(`${catalogUrl}/1`)]);
    assert.deepEqual(Array.from(items, item => item.id), [1, 2]);
    assert.equal(content, css);
    assert.deepEqual(requests, [catalogUrl, rawUrl, snapshotUrl]);
    await assert.rejects(data.fetchMarketplaceCss(3));

    online = true;
    assert.equal((await data.fetchMarketplaceCatalog())[0].name, "Live theme");
    const liveCss = await data.fetchMarketplaceCss(1);
    assert.equal(liveCss.css, "live CSS");
    assert.equal(liveCss.fromSnapshot, false);
});

test("failed requests can retry, but missing or non-marketplace CSS does not use the snapshot", async () => {
    const requests: string[] = [];
    const unrelated = "https://themes.equicord.org.example/api/1";
    let snapshotAvailable = false;
    const data = loadMarketplace(url => {
        requests.push(url);
        if (url === snapshotUrl && snapshotAvailable) return Response.json([theme]);
        return new Response(null, { status: url === rawUrl || url === unrelated ? 404 : 500 });
    });

    await assert.rejects(data.fetchOnlineThemeCss(rawUrl));
    await assert.rejects(data.fetchOnlineThemeCss(unrelated), /HTTP 404/);
    assert.deepEqual(requests, [rawUrl, unrelated]);

    await assert.rejects(data.fetchMarketplaceCatalog(), /Equicord Theme Library is unavailable/);
    snapshotAvailable = true;
    assert.equal((await data.fetchMarketplaceCatalog())[0].name, theme.name);
    assert.equal(requests.filter(url => url === snapshotUrl).length, 2);
});

test("enabled marketplace CSS falls back in place and is cleared when disabled", { timeout: 3000 }, async () => {
    const onlineUrl = "https://example.org/theme.css";
    const override = ":root { color: blue; }";
    const data = loadMarketplace(url => url === snapshotUrl ? Response.json([theme]) : new Response(null, { status: 500 }));
    const settings = { enabledThemeLinks: [rawUrl, onlineUrl], enabledThemes: [] };
    const writes = Array.from({ length: 3 }, () => Promise.withResolvers<string>());
    const blobs = new Map<string, Blob>();
    let blobId = 0;
    let write = 0;
    const { reapplyThemes } = loadModule<typeof import("../src/api/Themes")>("api/Themes.ts", {
        "@api/Settings": { Settings: settings },
        "@components/settings/tabs/themes/MarketplaceData": data,
        "@components/settings/tabs/themes/MarketplaceOverrides": { getOverride: async () => override },
        "@shared/themeLinks": themeLinks,
        "@utils/css": { createAndAppendStyle: () => ({
            set textContent(value: string) { writes[write++].resolve(value); },
        }) },
        "@utils/guards": { isNonNullish: (value: unknown) => value != null },
        "@utils/Logger": {},
        "@utils/themeIds": {},
        "@webpack/common": {},
        "@webpack/common/stores": {},
        "./Styles": {},
    }, {
        IS_WEB: true,
        document: { addEventListener() {} },
        Blob,
        URL: {
            createObjectURL(blob: Blob) {
                const url = `blob:${++blobId}`;
                blobs.set(url, blob);
                return url;
            },
            revokeObjectURL: (url: string) => blobs.delete(url),
        },
    });

    const imports = (...urls: string[]) => urls.map(url => `@import url("${url}");`).join("\n");
    reapplyThemes();
    assert.equal(await writes[0].promise, imports(rawUrl, onlineUrl, "blob:1"));
    assert.equal(await writes[1].promise, imports("blob:2", onlineUrl, "blob:1"));
    assert.equal(await blobs.get("blob:2")?.text(), css);
    assert.equal(await blobs.get("blob:1")?.text(), override);

    settings.enabledThemeLinks = [onlineUrl];
    reapplyThemes();
    assert.equal(await writes[2].promise, imports(onlineUrl));
    assert.equal(blobs.size, 0);
});

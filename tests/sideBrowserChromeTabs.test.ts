/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flushMicrotasks } from "node:timers/promises";
import vm from "node:vm";

import { transformSync } from "esbuild";

import * as links from "../src/testcordplugins/SideBrowser/links";
import type { PageState } from "../src/testcordplugins/SideBrowser/native";
import type { PersistedTabs, WebTabPage } from "../src/testcordplugins/chromeTabs/util/types";

function load<T>(path: string, imports: Record<string, unknown>) {
    const module = { exports: {} };
    const source = readFileSync(new URL(`../src/testcordplugins/${path}`, import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: path.endsWith("x") ? "tsx" : "ts", format: "cjs" });
    vm.runInNewContext(code, {
        module, setTimeout, clearTimeout, setImmediate, queueMicrotask, process,
        require(name: string) {
            assert.ok(name in imports, `Unexpected require: ${name}`);
            return imports[name];
        }
    });
    return module.exports as T;
}

test("SideBrowser keeps its raw name and legacy lookup alias", () => {
    const { default: plugin } = load<{ default: { id: string; name: string; aliases?: string[]; }; }>("SideBrowser/index.tsx", {
        "./style.css": {},
        "@components/ErrorBoundary": { wrap: () => () => null },
        "@utils/constants": { TestcordDevs: { sirphantom89: {} } },
        "@utils/types": (plugin: unknown) => plugin,
        "./settings": { settings: {} },
        "./SettingsPanel": { SettingsPanel: () => null },
        "./sideBrowser": { PanelProvider: () => null, sideBrowser: {} }
    });
    assert.equal(plugin.id, "SideBrowser");
    assert.equal(plugin.name, "SideBrowser");
    assert.ok(plugin.aliases?.includes("Side Browser"));
});

test("ChromeTabs switches web tabs without Discord navigation and saves only Discord tabs", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const target = { guildId: "@me", channelId: "123" };
    const navigations: string[] = [];
    let saved: PersistedTabs | undefined;
    const store = load<typeof import("../src/testcordplugins/chromeTabs/util/store")>("chromeTabs/util/store.ts", {
        "@api/index": { DataStore: {
            get: async () => saved,
            update: async (_key: string, update: (previous?: PersistedTabs) => PersistedTabs) => { saved = update(saved); }
        } },
        "@webpack/common": {
            NavigationRouter: { transitionToGuild: (_guild: string, channel: string) => { navigations.push(channel); } },
            SelectedChannelStore: { getChannelId: () => target.channelId },
            SelectedGuildStore: { getGuildId: () => target.guildId }
        },
        "./pages": { getSyntheticPage: () => undefined },
        "./settings": { settings: { store: { onStartup: "remember" } } }
    });

    await store.initTabs("user", target);
    const discordId = store.getActiveTabId();
    const page: WebTabPage = {
        pageId: 42, url: "https://example.com/", title: "Example Domain", canGoBack: true,
        canGoForward: false, loading: false, ready: true, failed: false, errorDescription: ""
    };
    assert.equal(store.openWebTab(page), true);
    const webId = store.getActiveTabId();
    assert.equal(store.getActiveWebTab()?.web?.pageId, 42);
    store.handleNavigation(target);
    assert.equal(store.getActiveTabId(), discordId);
    store.activateTab(webId);
    store.updateWebTab({ ...page, title: "Second page" });
    assert.equal(store.getActiveWebTab()?.web?.title, "Second page");
    assert.deepEqual(navigations, []);

    t.mock.timers.tick(400);
    await flushMicrotasks();
    assert.equal(saved?.user.tabs.length, 1);
    assert.equal(saved?.user.tabs[0]?.channelId, target.channelId);
    assert.equal(saved?.user.activeIndex, 0);
    assert.ok(!JSON.stringify(saved).includes(page.url));

    store.closeOtherTabs(webId);
    store.closeTab(webId);
    assert.equal(store.getActiveWebTab(), undefined);
    assert.equal(store.getActiveTab()?.channelId, target.channelId);
    store.reopenClosedTab();
    assert.equal(store.getActiveWebTab(), undefined);
});

test("promoting and switching native pages reuses the live view and hides the inactive one", async () => {
    class Contents extends EventEmitter {
        url = "";
        destroyed = false;
        mainFrame = { origin: "https://discord.com" };
        isDestroyed = () => this.destroyed;
        isFocused = () => false;
        getURL = () => this.url;
        getTitle = () => "Example";
        isLoadingMainFrame = () => false;
        setWindowOpenHandler = () => {};
        loadURL = async (url: string) => { this.url = url; };
        capturePage = async () => ({ isEmpty: () => true });
        close = () => { this.destroyed = true; };
    }

    const views: View[] = [];
    class View {
        webContents = new Contents();
        visible = false;
        constructor() { views.push(this); }
        setVisible(visible: boolean) { this.visible = visible; }
        setBounds() {}
        setBorderRadius() {}
        setBackgroundColor() {}
    }

    const owner = new Contents();
    const win = Object.assign(new EventEmitter(), {
        webContents: owner,
        contentView: { addChildView() {}, removeChildView() {} },
        isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => false,
        getContentBounds: () => ({ width: 1000, height: 800 })
    });
    const session = Object.assign(new EventEmitter(), {
        setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {},
        getUserAgent: () => "Chrome", setUserAgent() {}
    });
    const downloads: string[] = [];
    const native = load<{
        open(event: object, id: number, url: string, privateMode: boolean): boolean;
        sync(event: object, id: number, bounds: links.PanelBounds, visible: boolean): Promise<PageState | null>;
        hideView(event: object, id: number): void;
        close(event: object, id: number): Promise<void>;
    }>("SideBrowser/native.ts", {
        "./links": links,
        electron: {
            BrowserWindow: { fromWebContents: (contents: Contents) => contents === owner ? win : null },
            WebContentsView: View,
            session: { fromPartition: () => session },
            shell: { openExternal: async (url: string) => { downloads.push(url); } }
        }
    });

    const event = { sender: owner, senderFrame: owner.mainFrame };
    assert.equal(native.open(event, 1, "https://example.com/", false), true);
    const first = views[0];
    first.webContents.emit("did-navigate");
    const bounds = { x: 0, y: 60, width: 1000, height: 740, viewportWidth: 1000 };
    await native.sync(event, 1, bounds, true);
    assert.equal(first.visible, true);

    first.webContents.url = "https://example.com/current";
    native.hideView(event, 1);
    assert.equal(first.visible, false);
    assert.equal((await native.sync(event, 1, bounds, true))?.url, "https://example.com/current");
    assert.equal(views.length, 1);

    assert.equal(native.open(event, 2, "https://example.org/", false), true);
    const second = views[1];
    second.webContents.emit("did-navigate");
    const staleSync = native.sync(event, 1, bounds, false);
    await native.sync(event, 2, bounds, true);
    assert.equal(await staleSync, null);
    assert.equal(first.visible, false);
    assert.equal(first.webContents.destroyed, false);
    assert.equal(second.visible, true);
    session.emit("will-download", { preventDefault() {} }, { getURL: () => "https://example.com/file" }, first.webContents);
    assert.deepEqual(downloads, []);

    await native.close(event, 2);
    assert.equal(second.webContents.destroyed, true);
    assert.equal((await native.sync(event, 1, bounds, true))?.url, "https://example.com/current");
    assert.equal(first.visible, true);
    owner.emit("render-process-gone");
    assert.equal(first.webContents.destroyed, true);
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// Execute the real module with real filesystem I/O; only Electron's userData
// path is stubbed. Pinned copies of the resolver cannot catch source regressions.
const source = readFileSync(new URL("../src/main/utils/constants.ts", import.meta.url), "utf8");
const compiled = [false, true].map(dev => transformSync(source, {
    loader: "ts",
    format: "cjs",
    define: { IS_DEV: String(dev) }
}).code);
const nodeRequire = createRequire(import.meta.url);

function loadConfig(userData: string, dev: boolean, env: Record<string, string> = {}, channel?: "stable" | "ptb" | "canary" | "development") {
    let resourcesIndex: string | undefined;
    if (channel) {
        // Fake the host layout the injector sees: resources/build_info.json next
        // to the injected app.asar index.js (require.main.filename).
        const resources = mkdtempSync(join(tmpdir(), "configFolder-host-"));
        writeFileSync(join(resources, "build_info.json"), JSON.stringify({ releaseChannel: channel }));
        resourcesIndex = join(resources, "app.asar", "index.js");
        mkdirSync(dirname(resourcesIndex), { recursive: true });
        writeFileSync(resourcesIndex, "// loader");
    }
    const module = { exports: {} as Record<string, any> };
    const sandboxRequire: ((id: string) => unknown) & { main?: { filename: string; }; } = (id: string) => id === "electron"
        ? { app: { getPath: () => userData } }
        : nodeRequire(id);
    if (resourcesIndex) sandboxRequire.main = { filename: resourcesIndex };
    runInNewContext(compiled[Number(dev)], {
        module,
        require: sandboxRequire,
        process: { env, argv: [] },
        console
    });
    return module.exports;
}

function seed(dir: string, settings: object) {
    mkdirSync(join(dir, "settings"), { recursive: true });
    writeFileSync(join(dir, "settings", "settings.json"), JSON.stringify(settings));
}

const perClient = { plugins: { TestcordHelper: { configFolder: "per-client" } } };

test("dev builds without per-client keep using the shared dev folder", t => {
    const root = mkdtempSync(join(tmpdir(), "configFolder-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const generic = join(root, "TestCord", "dev");
    seed(generic, { plugins: { TestcordHelper: { configFolder: "shared" } } });

    assert.equal(loadConfig(join(root, "DiscordCanary"), true).DATA_DIR, generic);
    assert.equal(existsSync(join(root, "testcord-canary")), false);
});

test("channel comes from the host build_info.json, not the loader userData", t => {
    const root = mkdtempSync(join(tmpdir(), "configFolder-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const generic = join(root, "TestCord", "dev");
    seed(generic, perClient);

    // The injected loader reports userData "discord" (name: "discord" in its
    // package.json) even though the host is Discord Development: the channel
    // must come from build_info.json, or every client would get testcord-stable.
    const paths = loadConfig(join(root, "discord"), true, {}, "development");
    assert.equal(paths.DATA_DIR, join(root, "testcord-dev", "dev"));
    assert.equal(existsSync(join(root, "testcord-stable")), false);

    const canary = loadConfig(join(root, "discord"), true, {}, "canary");
    assert.equal(canary.DATA_DIR, join(root, "testcord-canary", "dev"));
});

test("Canary dev uses its client folder and copies only dev settings", t => {
    const root = mkdtempSync(join(tmpdir(), "configFolder-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const generic = join(root, "TestCord", "dev");
    seed(join(root, "TestCord"), { ...perClient, marker: "production" });
    seed(generic, { ...perClient, marker: "development-build" });
    writeFileSync(join(generic, "settings", "quickCss.css"), "/* dev CSS */");

    const paths = loadConfig(join(root, "DiscordCanary"), true);
    const expected = join(root, "testcord-canary", "dev");
    assert.equal(paths.DATA_DIR, expected);
    assert.equal(paths.SETTINGS_DIR, join(expected, "settings"));
    assert.equal(paths.SETTINGS_FILE, join(expected, "settings", "settings.json"));
    assert.equal(paths.THEMES_DIR, join(expected, "themes"));
    assert.equal(readFileSync(paths.SETTINGS_FILE, "utf8"), readFileSync(join(generic, "settings", "settings.json"), "utf8"));
    assert.equal(readFileSync(paths.QUICK_CSS_PATH, "utf8"), "/* dev CSS */");
    assert.equal(JSON.parse(readFileSync(join(root, "TestCord", "settings", "settings.json"), "utf8")).marker, "production");
    assert.equal(existsSync(join(root, "testcord-canary", "settings", "settings.json")), false);
});

test("custom folders also separate dev builds from production", t => {
    const root = mkdtempSync(join(tmpdir(), "configFolder-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const generic = join(root, "TestCord", "dev");
    for (const customConfigDir of ["my-config", join(root, "absolute-config")]) {
        seed(generic, { plugins: { TestcordHelper: { customConfigDir } } });
        const expected = join(root, customConfigDir === "my-config" ? customConfigDir : "absolute-config", "dev");
        assert.equal(loadConfig(join(root, "DiscordCanary"), true).DATA_DIR, expected);
        assert.equal(existsSync(join(expected, "settings", "settings.json")), true);
    }
});

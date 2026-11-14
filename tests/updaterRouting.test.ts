/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { IpcEvents } from "../src/shared/IpcEvents.ts";
import * as repo from "../src/shared/repo.ts";
import { loadModule } from "./updaterHarness.ts";

function loadUpdater(directory: string, files: string[], standalone = true, disabled = false) {
    const loaded: string[] = [];
    const handlers: string[] = [];
    loadModule("main/updater/index.ts", {
        "@shared/IpcEvents": { IpcEvents },
        "@shared/repo": repo,
        "~git-remote": repo.TESTCORD_REPO_URL,
        "./common": loadModule("main/updater/common.ts", {}),
        fs: { existsSync: (file: string) => files.includes(file) },
        electron: { ipcMain: { handle: (event: string) => handlers.push(event) } },
        get "./git"() { loaded.push("git"); return {}; },
        get "./http"() { loaded.push("http"); return {}; }
    }, { __dirname: directory, IS_STANDALONE: standalone, IS_UPDATER_DISABLED: disabled });
    return { loaded, handlers };
}

const root = join(process.cwd(), "updater-routing-fixture");
const sourceFiles = [join(root, ".git"), join(root, "scripts/build/build.mjs")];

test("standalone archives inside a source checkout use the commit pull and build updater", () => {
    const result = loadUpdater(join(root, "dist/desktop.asar"), sourceFiles);
    assert.deepEqual(result.loaded, ["git"]);
});

test("standalone legacy flat builds inside a source checkout also use git", () => {
    const result = loadUpdater(join(root, "dist"), sourceFiles);
    assert.deepEqual(result.loaded, ["git"]);
});

test("archive-only installs use the HTTP commit updater", () => {
    const result = loadUpdater(join(root, "desktop.asar"), []);
    assert.deepEqual(result.loaded, ["http"]);
});

test("unrelated parent repositories do not get treated as Testcord source installs", () => {
    const result = loadUpdater(join(root, "dist/desktop.asar"), [join(root, ".git")]);
    assert.deepEqual(result.loaded, ["http"]);
});

test("non-standalone source builds retain the git updater", () => {
    const result = loadUpdater(join(root, "dist/desktop"), [], false);
    assert.deepEqual(result.loaded, ["git"]);
});

test("disabled updaters do not load either implementation", () => {
    const result = loadUpdater(join(root, "dist/desktop.asar"), sourceFiles, true, true);
    assert.deepEqual(result.loaded, []);
    assert.equal(result.handlers.length, 5);
});

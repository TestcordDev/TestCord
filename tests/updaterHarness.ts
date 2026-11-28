/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import type { UpdateCheckResult, UpdateOutcome } from "../src/main/updater/common.ts";
import { IpcEvents } from "../src/shared/IpcEvents.ts";

const require = createRequire(import.meta.url);

export async function temporaryDirectory() {
    const root = process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? tmpdir(), "Temp", "opencode") : tmpdir();
    await mkdir(root, { recursive: true });
    return mkdtemp(join(root, "updater-test-"));
}

export function loadModule<T>(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: "ts", format: "cjs" });
    const module = { exports: {} };
    runInNewContext(code, {
        module,
        exports: module.exports,
        require: (name: string) => name in dependencies ? dependencies[name] : require(name),
        process,
        Buffer,
        Error,
        URL,
        URLSearchParams,
        AbortSignal,
        setTimeout,
        IS_VESKTOP: false,
        IS_EQUIBOP: false,
        IS_DEV: false,
        ...globals
    }, { filename: file });
    return module.exports as T;
}

type Response<T> = { ok: true; value: T; } | { ok: false; error: { message: string; }; };

export function loadNativeUpdater(file: "git" | "http", directory: string, hash: string, dependencies: Record<string, unknown> = {}, globals: Record<string, unknown> = {}) {
    const handlers = new Map<string, (event: unknown, branch?: string) => Promise<Response<unknown>>>();
    const common = loadModule("main/updater/common.ts", {}, globals);
    loadModule(`main/updater/${file}.ts`, {
        "./common": common,
        "~git-branch": "main",
        "~git-hash": hash,
        "~git-remote": "https://codeberg.org/Testcord/TestCord",
        "@main/settings": { RendererSettings: { store: { updaterBranch: "main" } } },
        "@shared/IpcEvents": { IpcEvents },
        electron: { ipcMain: { handle: (name: string, callback: (event: unknown, branch?: string) => Promise<Response<unknown>>) => handlers.set(name, callback) } },
        ...dependencies
    }, { __dirname: directory, ...globals });

    function invoke<T>(event: IpcEvents, branch?: string) {
        const handler = handlers.get(event);
        if (!handler) throw new Error(`Missing handler: ${event}`);
        return handler({}, branch) as Promise<Response<T>>;
    }

    return {
        check: (branch?: string) => invoke<UpdateCheckResult>(IpcEvents.GET_UPDATES, branch),
        update: (branch?: string) => invoke<UpdateOutcome>(IpcEvents.UPDATE, branch),
        forceUpdate: (branch?: string) => invoke<UpdateOutcome>(IpcEvents.FORCE_UPDATE, branch),
        rebuild: () => invoke<boolean>(IpcEvents.BUILD)
    };
}

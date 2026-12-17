/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
assert.ok(process.env.TMPDIR, "TMPDIR must point to scratch, not live client data");
const root = mkdtempSync(join(process.env.TMPDIR, "userplugin-installer-"));
const digest = text => createHash("sha256").update(text, "utf8").digest("hex");
const nativeSettings = { store: { plugins: {} } };
const requests = [], commands = [], dialogs = [], notifications = [];
const responses = new Map();
const modules = new Map();
let dialogResponse = 0;
let buildExitCode = 0;
let buildError;
let formatBuildError = false;
const buildCommand = { file: "fixture-pnpm-runner", prefix: ["fixture-prefix"] };
const jsx = (type, props, ...children) => ({ type, props: { ...props, children } });
const settingsPlugin = { customEntries: [] };
let native;
const bridge = new Proxy({}, { get: (_, key) => (...args) => native[key](undefined, ...args) });

function spawn(command, args, options) {
    assert.ok(options.cwd === root || options.cwd.startsWith(root + "/"));
    assert.equal(options.shell, false);
    assert.equal(options.env.INSTALLER_FIXTURE_ENV, "present");
    commands.push({ command, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
        if (args.includes("build")) {
            if (buildError) child.emit("error", buildError);
            else {
                if (buildExitCode) child.stderr.emit("data", "fixture build failure");
                child.emit("close", buildExitCode);
            }
            return;
        }
        if (args[0] === "clone") {
            const directory = new URL(args[1]).pathname.split("/").at(-1).replace(/\.git$/, "");
            mkdirSync(join(options.cwd, directory));
            writeFileSync(join(options.cwd, directory, "index.ts"), 'export default definePlugin({ id: "ClonedId", name: "ClonedPlugin", description: "Fixture" });');
        }
        if (args[0] === "--version") child.stdout.emit("data", "git version fixture\n");
        if (args[0] === "log") child.stdout.emit("data", "Author\x1fabc123\x1fFixture update");
        child.emit("close", 0);
    });
    return child;
}

function load(file) {
    if (modules.has(file)) return modules.get(file);
    const module = { exports: {} };
    modules.set(file, module.exports);
    const importModule = name => {
        if (name.endsWith(".css")) return {};
        if (name.startsWith("./")) {
            const path = resolve(dirname(file), name);
            return load([path, path + ".ts", path + ".tsx"].find(existsSync));
        }
        if (name === "@main/settings") return { NativeSettings: nativeSettings };
        if (name === "@main/updater/common") return {
            getBuildEnv: async () => ({ ...process.env, INSTALLER_FIXTURE_ENV: "present" }),
            getPnpmCommand: env => {
                assert.equal(env.INSTALLER_FIXTURE_ENV, "present");
                return buildCommand;
            },
            formatWindowsBuildError: (error, env) => {
                assert.equal(env.INSTALLER_FIXTURE_ENV, "present");
                assert.ok(error instanceof Error);
                return formatBuildError ? new Error("formatted windows build error") : undefined;
            }
        };
        if (name === "child_process") return { spawn };
        if (name === "electron") return { dialog: { showMessageBox: async options => { dialogs.push(options); return { response: dialogResponse }; } } };
        if (name === "@main/utils/safeFetch") return { safeFetch: async (url, options) => {
            requests.push({ url, options });
            assert.ok(responses.has(url), "unexpected request: " + url);
            return new Response(responses.get(url));
        } };
        if (name === "@api/Settings") return { definePluginSettings: def => {
            const store = Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default]));
            return { def, store, plain: store };
        } };
        if (name === "@api/Notifications") return { showNotification: value => notifications.push(value) };
        if (name === "@plugins/_core/settings") return { __esModule: true, default: settingsPlugin };
        if (name === "@utils/types") return { __esModule: true, default: plugin => plugin, OptionType: {}, StartAt: {} };
        if (name === "@utils/constants") return { TestcordDevs: { x2b: {} } };
        if (name.startsWith("@")) return {};
        assert.ok(["crypto", "fs", "fs/promises", "path", "typescript"].includes(name), "unexpected import: " + name);
        return require(name);
    };
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
        fileName: file,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React, jsxFactory: "jsx" }
    }).outputText;
    runInNewContext(code, {
        module, exports: module.exports, require: importModule, __dirname: join(root, "dist/desktop"),
        process: { platform: process.platform, cwd: () => root }, Buffer, Error, TextDecoder, AbortSignal, URL, jsx,
        VencordNative: { pluginHelpers: { UserpluginInstaller: bridge } }
    }, { filename: file });
    return module.exports;
}

try {
    mkdirSync(join(root, "src/userplugins/legacy/.git"), { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "src/userplugins/legacy/index.tsx"), '/* name: "Comment decoy" */ export default definePlugin({ id: "StableId", authors: [{ name: "Nested author", description: "Nested description" }], settings: { name: "Nested setting" }, name: "OriginalPlugin", description: "Id before name", onBeforeMessageSend() {} });');
    writeFileSync(join(root, "src/userplugins/legacy/native.ts"), "");
    writeFileSync(join(root, "src/userplugins/legacy/.git/config"), '[remote "origin"]\nurl = https://codeberg.org/fixture/legacy\n');
    native = load(join(here, "native.ts"));
    const plugin = load(join(here, "index.tsx")).default;
    assert.equal(requests.length, 0);
    assert.equal(commands.length, 0);

    const [meta] = await native.getUserplugins();
    assert.equal(meta.name, "OriginalPlugin");
    assert.equal(meta.description, "Id before name");
    assert.equal(meta.remote, "https://codeberg.org/fixture/legacy");
    assert.ok(meta.usesNative && meta.usesPreSend);
    console.log("PASS metadata accepts id before name");
    console.log("PASS metadata ignores nested author/settings fields and comments");

    const message = channel_id => ({ message: { channel_id, content: "https://codeberg.org/fixture/plugin" } });
    const { settings } = plugin;
    assert.equal(settings.plain.notifyIfUpdate, true);
    assert.equal(settings.plain.neverNotifyForPlugins, "");
    settings.plain.allowlistedChannels = " 123 , 456 ";
    assert.ok(plugin.shouldRenderMessageAccessory(message("123")));
    assert.ok(plugin.renderMessageAccessory(message("123")));
    assert.equal(plugin.shouldRenderMessageAccessory(message("1256395889354997771")), false);
    assert.equal(plugin.renderMessageAccessory(message("789")), null);
    settings.plain.allowlistedChannels = "";
    assert.ok(plugin.shouldRenderMessageAccessory(message("789")));
    assert.ok(plugin.renderMessageAccessory(message("789")));
    assert.equal(plugin.shouldRenderMessageAccessory({ message: { content: "no repository" } }), false);
    console.log("PASS actual-channel allowlist and empty-for-all semantics");

    const configuredGit = "/fixture/custom git;not-a-shell";
    await settings.def.gitPath.onChange(configuredGit);
    assert.equal(nativeSettings.store.plugins.UserpluginInstaller.gitPath, configuredGit);
    assert.equal(await native.checkGit(), "git version fixture");
    await native.clonePlugin(undefined, "https://codeberg.org/fixture/cloned");
    assert.equal((await native.pendingCommits(undefined, "legacy"))[0].shortHash, "abc123");
    await native.updatePlugin(undefined, "legacy");
    assert.ok(commands.every(call => call.command === configuredGit));
    assert.deepEqual(commands.map(call => call.args[0]), ["--version", "clone", "fetch", "log", "rebase"]);
    await native.setGitPath(undefined, " ");
    await native.checkGit();
    assert.equal(commands.at(-1).command, "git");
    await assert.rejects(native.setGitPath(undefined, 123), /Invalid git path/);
    await assert.rejects(native.updatePlugin(undefined, "../escape"), /Invalid plugin name/);
    await assert.rejects(native.clonePlugin(undefined, "https://example.invalid/a/b"), /supported git repository/);
    console.log("PASS configured gitPath covers version, clone, fetch, log and rebase with argv only");

    settings.plain.neverNotifyForPlugins = " LEGACY ";
    await plugin.checkForUpdates();
    assert.equal(notifications.length, 0);
    settings.plain.neverNotifyForPlugins = "";
    settings.plain.notifyIfUpdate = false;
    await plugin.checkForUpdates();
    assert.equal(notifications.length, 0);
    settings.plain.notifyIfUpdate = true;
    await plugin.checkForUpdates();
    assert.equal(notifications.length, 1);
    console.log("PASS existing update-notification settings");

    const url = "https://fixtures.invalid/catalog.json";
    const sourceUrl = "https://fixtures.invalid/plugin.tsx";
    const source = '\uFEFFexport default definePlugin({\r\n id: "ReviewedId", name: "ReviewedFixture", description: "Exact source ☃"\r\n});\r\nthrow new Error("must never execute");\r\n';
    const manifest = JSON.stringify({ plugins: [{ name: "ReviewedFixture", files: [{ path: "index.tsx", url: sourceUrl, sha256: digest(source) }] }] });
    responses.set(url, manifest);
    responses.set(sourceUrl, Buffer.from(source));
    await assert.rejects(native.loadRepositoryManifest(undefined, url, false), /consent/);
    assert.equal(requests.length, 0);
    const catalog = await native.loadRepositoryManifest(undefined, url, true);
    assert.equal(catalog.manifestSha256, digest(manifest));
    const review = await native.previewRepositoryImport(undefined, catalog.token, "ReviewedFixture");
    assert.ok(review.installable);
    assert.equal(review.files[0].source, source);
    assert.equal(review.files[0].sha256, digest(source));
    await assert.rejects(native.saveRepositoryImport(undefined, review.token, "wrong-pin", true, true), /matching SHA-256 pin/);
    await assert.rejects(native.saveRepositoryImport(undefined, review.token, review.reviewSha256, false, true), /Explicit source review/);
    assert.equal(existsSync(join(root, ".userplugin-imports")), false);
    assert.ok(requests.every(call => call.options.maxRedirects === 0 && call.options.credentials === "omit"));
    console.log("PASS explicit manifest consent, exact UTF-8 bytes and matching review pin");

    const commandsBeforeImport = commands.length;
    dialogResponse = 1;
    const cancelled = await native.saveRepositoryImport(undefined, review.token, review.reviewSha256, true, true);
    assert.equal(cancelled.saved, false);
    assert.equal(existsSync(join(root, "src/userplugins/ReviewedFixture")), false);
    const acceptedReview = await native.previewRepositoryImport(undefined, catalog.token, "ReviewedFixture");
    dialogResponse = 0;
    const saved = await native.saveRepositoryImport(undefined, acceptedReview.token, acceptedReview.reviewSha256, true, true);
    assert.ok(saved.saved && saved.installed);
    assert.deepEqual(readFileSync(join(root, "src/userplugins/ReviewedFixture/index.tsx")), Buffer.from(source));
    const receipt = JSON.parse(readFileSync(join(root, ".userplugin-imports", saved.savedName), "utf8"));
    assert.equal(receipt.files[0].source, source);
    assert.equal(receipt.reviewSha256, acceptedReview.reviewSha256);
    assert.equal(dialogs.at(-1).defaultId, 1);
    assert.equal(dialogs.at(-1).cancelId, 1);
    assert.equal((await native.pendingCommits(undefined, "ReviewedFixture")).length, 0);
    await assert.rejects(native.updatePlugin(undefined, "ReviewedFixture"), /Preview a new manifest manually/);
    assert.equal(commands.length, commandsBeforeImport);
    console.log("PASS native confirmation and manual import never builds, executes or git-updates source");

    responses.set(url, JSON.stringify({ plugins: [{ name: "WrongHash", files: [{ path: "index.tsx", url: sourceUrl, sha256: "0".repeat(64) }] }] }));
    const mismatch = await native.loadRepositoryManifest(undefined, url, true);
    await assert.rejects(native.previewRepositoryImport(undefined, mismatch.token, "WrongHash"), /SHA-256 mismatch/);
    native.cancelRepositoryImport(undefined, mismatch.token);
    await assert.rejects(native.previewRepositoryImport(undefined, mismatch.token, "WrongHash"), /Review expired/);
    console.log("PASS hash mismatches and cancelled review tokens cannot import");

    await native.build();
    assert.equal(commands.at(-1).command, buildCommand.file);
    assert.deepEqual(Array.from(commands.at(-1).args), ["fixture-prefix", "build", "--dev"]);
    buildExitCode = 1;
    await assert.rejects(native.build(), /fixture build failure/);
    formatBuildError = true;
    await assert.rejects(native.build(), /formatted windows build error/);
    buildError = new Error("fixture spawn failure");
    await assert.rejects(native.build(), /formatted windows build error/);
    formatBuildError = false;
    await assert.rejects(native.build(), /fixture spawn failure/);
    buildError = undefined;
    buildExitCode = 0;
    console.log("PASS shared build environment, command prefix, --dev and spawn/exit error handling");

    const previousHash = process.env.TESTCORD_HASH;
    const previousBranch = process.env.TESTCORD_BRANCH;
    process.env.TESTCORD_HASH = "fixture";
    process.env.TESTCORD_BRANCH = "fixture";
    const argv = [...process.argv];
    const cwd = process.cwd();
    try {
        process.chdir(repo);
        for (const dev of [false, true]) {
            process.argv = argv.filter(arg => arg !== "--dev" && arg !== "--watch");
            if (dev) process.argv.push("--dev");
            const common = await import(new URL(`../../../scripts/build/common.mjs?installer-check=${dev}`, import.meta.url));
            let callback;
            common.globPlugins("discordDesktop").setup({ onResolve() {}, onLoad(_, handler) { callback = handler; } });
            const { contents } = await callback();
            const imports = contents.match(/^import \w+ from "\.\/[^"\n]*[Uu]serpluginInstaller[^"\n]*";/gm) ?? [];
            assert.equal(imports.length, 1, imports.join("\n"));
            assert.ok(imports[0].includes("testcordplugins/userpluginInstaller"));
        }
    } finally {
        process.argv = argv;
        process.chdir(cwd);
        if (previousHash === undefined) delete process.env.TESTCORD_HASH; else process.env.TESTCORD_HASH = previousHash;
        if (previousBranch === undefined) delete process.env.TESTCORD_BRANCH; else process.env.TESTCORD_BRANCH = previousBranch;
    }
    assert.equal(existsSync(join(repo, "src/equicordplugins/userpluginInstaller.dev")), false);
    assert.equal(readdirSync(join(root, "src/userplugins")).some(name => name.startsWith(".reviewed-")), false);
    console.log("PASS real plugin discovery selects exactly one installer in dev and non-dev modes");
    console.log("10 focused checks passed; all mutations used scratch fixtures, all fetch/spawn/dialog calls were stubbed.");
} finally {
    rmSync(root, { recursive: true, force: true });
}

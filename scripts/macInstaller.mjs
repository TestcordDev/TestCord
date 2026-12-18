/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createPackageFromStreams, extractFile, listPackage, uncache } from "@electron/asar";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";

const BRANCH_ORDER = { stable: 0, canary: 1, ptb: 2, dev: 3 };

const BRANCH_BY_NAME = new Map([
    ["discord.app", "stable"],
    ["discord stable.app", "stable"],
    ["discord canary.app", "canary"],
    ["discordcanary.app", "canary"],
    ["discord ptb.app", "ptb"],
    ["discordptb.app", "ptb"],
    ["discord development.app", "dev"],
    ["discorddevelopment.app", "dev"],
    ["discord dev.app", "dev"]
]);

const BUNDLE_ID_BRANCHES = {
    "": "stable",
    canary: "canary",
    ptb: "ptb",
    development: "dev"
};

function getSavedLocationsPath(home = homedir()) {
    return join(home, "Library", "Caches", "Testcord", "mac-locations.json");
}

function readSavedLocations(home = homedir()) {
    try {
        const raw = JSON.parse(readFileSync(getSavedLocationsPath(home), "utf8"));
        return Array.isArray(raw) ? raw.filter(item => typeof item === "string" && item.trim()) : [];
    } catch {
        return [];
    }
}

function saveCustomLocation(appPath, home = homedir()) {
    try {
        const normalized = resolve(appPath);
        const existing = readSavedLocations(home).map(p => resolve(p));
        if (existing.includes(normalized)) return;
        const file = getSavedLocationsPath(home);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify([...existing, normalized], null, 2));
    } catch {
        // Ignore cache write failures so injection never fails on read-only cache dirs.
    }
}

function hasDiscordResources(appPath) {
    const resources = join(appPath, "Contents", "Resources");
    return existsSync(join(resources, "app.asar")) || existsSync(join(resources, "_app.asar"));
}

function readBundleIdentifier(plistPath) {
    try {
        const plist = readFileSync(plistPath, "utf8");
        const xmlMatch = plist.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/i);
        if (xmlMatch) return xmlMatch[1].trim().toLowerCase();
        if (plist.startsWith("bplist") && process.platform === "darwin") {
            return execFileSync("plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plistPath], {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
                timeout: 1000
            }).trim().toLowerCase();
        }
    } catch {
        // Fall through to bundle name check if Info.plist is unreadable.
    }
    return null;
}

function detectMacDiscordBranch(appPath) {
    if (!hasDiscordResources(appPath)) return null;
    const plistPath = join(appPath, "Contents", "Info.plist");
    if (existsSync(plistPath)) {
        const bundleId = readBundleIdentifier(plistPath);
        if (bundleId) {
            const match = bundleId.match(/^com\.(?:hnc|discord)\.discord(canary|ptb|development)?$/);
            return match ? (BUNDLE_ID_BRANCHES[match[1] || ""] ?? "stable") : null;
        }
    }
    return BRANCH_BY_NAME.get(basename(appPath).toLowerCase()) ?? null;
}

function scanDirectoryForApps(directory, maxDepth, results) {
    if (!directory || !existsSync(directory)) return;
    let entries;
    try {
        entries = readdirSync(directory, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const fullPath = join(directory, entry.name);
        let isDir = entry.isDirectory();
        if (!isDir && entry.isSymbolicLink()) {
            try {
                isDir = statSync(fullPath).isDirectory();
            } catch {
                continue;
            }
        }
        if (!isDir) continue;
        if (entry.name.toLowerCase().endsWith(".app")) {
            results.push(fullPath);
        } else if (maxDepth > 1) {
            scanDirectoryForApps(fullPath, maxDepth - 1, results);
        }
    }
}

const APPLICATION_SUPPORT_DIRS = [
    ["stable", "discord"],
    ["canary", "discordcanary"],
    ["ptb", "discordptb"],
    ["dev", "discorddevelopment"]
];

function findNewestApplicationSupportApps(applicationSupport) {
    const newestByBranchDir = new Map();
    const results = [];
    if (!applicationSupport || !existsSync(applicationSupport)) {
        return { results, newestByBranchDir };
    }
    for (const [, dirName] of APPLICATION_SUPPORT_DIRS) {
        const branchDir = join(applicationSupport, dirName);
        if (!existsSync(branchDir)) continue;
        let versions;
        try {
            versions = readdirSync(branchDir, { withFileTypes: true })
                .filter(entry => entry.isDirectory() && /^app-\d+(?:\.\d+)*$/.test(entry.name))
                .map(entry => entry.name)
                .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        } catch {
            continue;
        }
        for (const version of versions) {
            const versionDir = join(branchDir, version);
            const apps = [];
            scanDirectoryForApps(versionDir, 1, apps);
            const usable = apps.find(appPath => detectMacDiscordBranch(appPath) !== null);
            if (usable) {
                newestByBranchDir.set(resolve(branchDir), resolve(versionDir));
                results.push(usable);
                break;
            }
        }
    }
    return { results, newestByBranchDir };
}

function isSupersededApplicationSupportApp(appPath, newestByBranchDir) {
    if (newestByBranchDir.size === 0) return false;
    const versionDir = dirname(appPath);
    const branchDir = dirname(versionDir);
    const newestVersionDir = newestByBranchDir.get(branchDir);
    if (!newestVersionDir) return false;
    return /^app-\d+(?:\.\d+)*$/.test(basename(versionDir)) && versionDir !== newestVersionDir;
}

function discoverSystemMacApps(newestByBranchDir) {
    const results = [];
    try {
        const query = [
            "kMDItemCFBundleIdentifier == 'com.hnc.Discord'",
            "kMDItemCFBundleIdentifier == 'com.hnc.DiscordCanary'",
            "kMDItemCFBundleIdentifier == 'com.hnc.DiscordPTB'",
            "kMDItemCFBundleIdentifier == 'com.hnc.DiscordDevelopment'",
            "kMDItemCFBundleIdentifier == 'com.discord.Discord'",
            "kMDItemCFBundleIdentifier == 'com.discord.DiscordCanary'",
            "kMDItemCFBundleIdentifier == 'com.discord.DiscordPTB'",
            "kMDItemCFBundleIdentifier == 'com.discord.DiscordDevelopment'"
        ].join(" || ");
        const out = execFileSync("mdfind", [query], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 2000
        });
        for (const line of out.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.toLowerCase().endsWith(".app") || trimmed.includes(".app/")) continue;
            if (isSupersededApplicationSupportApp(resolve(trimmed), newestByBranchDir)) continue;
            results.push(trimmed);
        }
    } catch {
        // Spotlight may be disabled or unavailable.
    }
    try {
        const out = execFileSync("ps", ["-axo", "comm="], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 2000
        });
        for (const line of out.split(/\r?\n/)) {
            const match = line.trim().match(/^(.*?\.app)\/Contents\//i);
            if (match) results.push(match[1]);
        }
    } catch {
        // Ignore ps failures.
    }
    return results;
}

export function findMacDiscords(directories, options = {}) {
    const opts = typeof options === "string" ? { applicationSupport: options } : options;
    const explicitDirectories = Array.isArray(directories);
    const home = homedir();
    const candidates = [];

    const applicationSupport = opts.applicationSupport ?? (explicitDirectories ? null : join(home, "Library", "Application Support"));
    const { results: appSupportApps, newestByBranchDir } = findNewestApplicationSupportApps(applicationSupport);
    candidates.push(...appSupportApps);

    if (explicitDirectories) {
        for (const directory of directories) {
            scanDirectoryForApps(directory, 2, candidates);
        }
    } else {
        for (const [directory, depth] of [
            ["/Applications", 2],
            [join(home, "Applications"), 2],
            [join(home, "Desktop"), 1],
            [join(home, "Downloads"), 1],
            [home, 1]
        ]) {
            scanDirectoryForApps(directory, depth, candidates);
        }
        candidates.push(...readSavedLocations(home));
        if (opts.useSystemDiscovery ?? process.platform === "darwin") {
            candidates.push(...discoverSystemMacApps(newestByBranchDir));
        }
    }

    if (Array.isArray(opts.extraPaths)) {
        candidates.push(...opts.extraPaths);
    }

    const seen = new Set();
    const installs = [];
    for (const candidate of candidates) {
        if (!candidate) continue;
        const normalized = resolve(candidate);
        let key = normalized;
        try {
            key = realpathSync(normalized);
        } catch {
            // Keep resolved path if realpath fails.
        }
        if (seen.has(key)) continue;
        const branch = detectMacDiscordBranch(normalized);
        if (!branch) continue;
        seen.add(key);
        installs.push({ branch, path: normalized });
    }

    return installs.sort((a, b) => BRANCH_ORDER[a.branch] - BRANCH_ORDER[b.branch]);
}

function archiveType(path) {
    if (!existsSync(path)) return "missing";
    const stats = lstatSync(path);
    const directory = stats.isDirectory();
    try {
        if (!directory && !stats.isFile()) return "unknown";
        const read = name => directory ? readFileSync(join(path, name)) : extractFile(path, name);
        if (!directory) uncache(path);
        const pkg = JSON.parse(read("package.json").toString());
        if (pkg.name !== "discord" || typeof pkg.main !== "string" || !/^[\w./-]+\.js$/.test(pkg.main) || pkg.main.startsWith("/") || pkg.main.includes("..")) return "unknown";
        const mainPath = pkg.main.replace(/^\.\//, "");
        const main = read(mainPath).toString();
        const hook = main.match(/^\s*require\(("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\);?\s*$/);
        if (hook) {
            const raw = hook[1];
            const target = raw[0] === '"'
                ? JSON.parse(raw)
                : raw.slice(1, -1).replace(/\\(['\\])/g, "$1");
            if (/[/\\](?:patcher\.js|(?:desktop|testcord|equicord|vencord)\.asar)$/i.test(target)) return "hook";
        }
        const files = directory ? [] : listPackage(path).map(file => file.replaceAll("\\", "/"));
        const entryDir = dirname(mainPath).replaceAll("\\", "/");
        const splash = `/${entryDir === "." ? "" : `${entryDir}/`}splash/index.html`;
        if (files.includes(splash) && ((main.includes("discord_desktop_core") && main.includes("build_info.json")) || (entryDir === "app_bootstrap" && main.includes("NEW_UPDATE_ENDPOINT")))) return "discord-candidate";
    } catch {
        return "unknown";
    } finally {
        if (!directory) uncache(path);
    }
    return "unknown";
}

export async function patchMacDiscord(appPath, patcher, uninstall = false) {
    const resources = join(appPath, "Contents", "Resources");
    const app = join(resources, "app.asar");
    const backup = join(resources, "_app.asar");
    if (!existsSync(app) && !existsSync(backup)) throw new Error(`Invalid Discord install: ${appPath}`);
    const current = archiveType(app);
    const original = archiveType(backup);
    if (original !== "missing" && (original !== "discord-candidate" || !statSync(backup).isFile())) {
        throw new Error("Discord's original _app.asar backup is invalid or unrecognized. Nothing was changed.");
    }
    if (current === "unknown") throw new Error("Discord's app.asar is invalid or unrecognized. Nothing was changed.");
    if (current === "discord-candidate" && !statSync(app).isFile()) throw new Error("Discord's app.asar is not a file. Nothing was changed.");
    if (uninstall) {
        if (original === "missing") throw new Error("Discord's original _app.asar backup is missing. Nothing was changed.");
        if (current === "discord-candidate") {
            console.log(`[INFO] Discord was updated and is already unpatched. Removing stale backup: ${backup}`);
            rmSync(backup);
            return;
        }
        console.log(`[INFO] Restoring Discord from ${backup}`);
        if (current !== "hook" || statSync(app).isFile()) {
            renameSync(backup, app);
        } else {
            const previous = join(resources, "app.asar.testcord-old");
            if (existsSync(previous)) throw new Error(`Temporary path already exists: ${previous}. Nothing was changed.`);
            renameSync(app, previous);
            try {
                renameSync(backup, app);
            } catch (error) {
                renameSync(previous, app);
                throw error;
            }
            rmSync(previous, { recursive: true });
        }
        return;
    }
    if (!existsSync(patcher) || !statSync(patcher).isFile()) {
        throw new Error("Testcord has not been built. Run pnpm build before pnpm inject.");
    }
    if (original === "missing" && current !== "discord-candidate") {
        throw new Error("Discord's original app.asar backup is missing. Reinstall Discord before injecting.");
    }
    console.log(`[INFO] Using local Testcord build: ${resolve(patcher)}`);
    console.log(
        current === "discord-candidate" && original !== "missing"
            ? "[INFO] Discord was updated. Backing up the new archive and re-injecting the Testcord hook."
            : original !== "missing"
                ? "[INFO] Discord is already patched. Replacing the hook."
                : "[INFO] Installing the Testcord hook."
    );
    const staged = join(resources, "app.asar.testcord-new");
    const previous = join(resources, "app.asar.testcord-old");
    const staleBackup = join(resources, "_app.asar.testcord-old");
    if (existsSync(staged) || existsSync(previous) || existsSync(staleBackup)) {
        throw new Error("A temporary installer path already exists. Nothing was changed.");
    }
    let backedUp = false;
    let movedHook = false;
    let movedStaleBackup = false;
    try {
        console.log("[INFO] Creating app.asar hook...");
        await createPackageFromStreams(staged, [
            ["package.json", JSON.stringify({ name: "discord", main: "index.js" })],
            ["index.js", `require(${JSON.stringify(resolve(patcher))});\n`]
        ].map(([path, content]) => ({
            path,
            type: "file",
            unpacked: false,
            stat: { size: Buffer.byteLength(content), mode: 0o644 },
            streamGenerator: () => Readable.from([content])
        })));
        if (current === "discord-candidate") {
            if (original !== "missing") {
                console.log(`[INFO] Replacing stale backup with updated Discord archive: ${backup}`);
                renameSync(backup, staleBackup);
                movedStaleBackup = true;
            } else {
                console.log(`[INFO] Saving original Discord archive: ${backup}`);
            }
            renameSync(app, backup);
            backedUp = true;
        } else if (current === "hook" && statSync(app).isDirectory()) {
            console.log("[INFO] Replacing the legacy directory hook.");
            renameSync(app, previous);
            movedHook = true;
        }
        console.log(`[INFO] Writing hook: ${app}`);
        renameSync(staged, app);
    } catch (error) {
        if (backedUp) {
            console.error("[ERROR] Injection failed. Restoring Discord's original archive.");
            renameSync(backup, app);
        }
        if (movedStaleBackup) {
            renameSync(staleBackup, backup);
        }
        if (movedHook) {
            renameSync(previous, app);
        }
        throw error;
    } finally {
        rmSync(staged, { force: true });
    }
    if (movedStaleBackup) rmSync(staleBackup, { force: true });
    if (movedHook) rmSync(previous, { recursive: true });
}

async function selectDiscord(items, action) {
    const label = `Select Discord install to ${action} (Press Enter to confirm)`;
    const input = process.stdin;
    const output = process.stdout;
    const wasRaw = input.isRaw;
    let index = 0;
    let rendered = false;
    const draw = () => {
        if (rendered) output.write(`\x1b[${items.length + 2}A\x1b[0J`);
        output.write("Use the arrow keys to navigate: ↓ ↑\n");
        output.write(`\x1b[36m?\x1b[0m \x1b[1m${label}\x1b[0m\n`);
        items.forEach((item, i) => {
            const text = item.length > output.columns - 4 ? item.slice(0, output.columns - 5) + "…" : item;
            output.write(i === index ? `\x1b[36m  ▸ ${text}\x1b[0m\n` : `    ${text}\n`);
        });
        rendered = true;
    };
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.resume();
    output.write("\x1b[?25l");
    let onKey;
    try {
        draw();
        await new Promise((resolve, reject) => {
            onKey = (_text, key) => {
                if (key.ctrl && key.name === "c" || key.name === "escape") {
                    reject(new Error("Installation cancelled."));
                } else if (key.name === "return") {
                    resolve();
                } else if (key.name === "up" || key.name === "down") {
                    index = (index + (key.name === "up" ? -1 : 1) + items.length) % items.length;
                    draw();
                }
            };
            input.on("keypress", onKey);
        });
        output.write(`\x1b[${items.length + 2}A\x1b[0J\x1b[32m✔\x1b[0m \x1b[1m${label}\x1b[0m · ${items[index]}\n`);
        return index;
    } finally {
        if (onKey) input.off("keypress", onKey);
        input.setRawMode(wasRaw);
        input.pause();
        output.write("\x1b[?25h");
    }
}

export async function runMacInstaller(args, baseDir) {
    const started = performance.now();
    console.log("[INFO] Starting Testcord macOS installer...");
    const actions = args.filter(arg => ["--install", "--repair", "--uninstall"].includes(arg));
    if (actions.length !== 1) throw new Error("Choose one of --install, --repair, or --uninstall.");
    const locationIndex = args.findIndex(arg => arg === "--location" || arg === "-location");
    const branchIndex = args.findIndex(arg => ["--branch", "-branch", "-b"].includes(arg));
    if (locationIndex !== -1 && branchIndex !== -1) throw new Error("Use either --location or --branch.");
    let appPath;
    let usedCustomLocation = false;
    if (locationIndex !== -1) {
        if (!args[locationIndex + 1] || args[locationIndex + 1].startsWith("-")) throw new Error("--location needs a Discord.app path.");
        appPath = resolve(args[locationIndex + 1]);
        usedCustomLocation = true;
    } else {
        let installs = findMacDiscords();
        if (branchIndex !== -1) {
            const rawBranch = args[branchIndex + 1];
            if (!rawBranch || rawBranch.startsWith("-")) throw new Error("--branch needs a Discord branch (stable, canary, ptb, or dev).");
            const normalized = rawBranch.toLowerCase() === "development" ? "dev" : rawBranch.toLowerCase();
            installs = installs.filter(install => install.branch === normalized);
        }
        if (process.stdin.isTTY && branchIndex === -1) {
            const names = { stable: "Stable", canary: "Canary", ptb: "PTB", dev: "Development" };
            const items = installs.map(install => {
                const resources = join(install.path, "Contents", "Resources");
                const hasBackup = existsSync(join(resources, "_app.asar"));
                const current = hasBackup ? archiveType(join(resources, "app.asar")) : "missing";
                const status = hasBackup
                    ? current === "hook"
                        ? " [TestCord Installed]"
                        : current === "discord-candidate"
                            ? " [Needs Re-inject]"
                            : ""
                    : "";
                return `${names[install.branch]} - ${install.path}${status}`;
            });
            items.push("Custom Location");
            const index = await selectDiscord(items, actions[0] === "--uninstall" ? "unpatch" : actions[0] === "--repair" ? "repair" : "patch");
            if (index === installs.length) {
                const rl = createInterface({ input: process.stdin, output: process.stdout });
                try {
                    let location = (await rl.question("\x1b[36m?\x1b[0m \x1b[1mCustom Discord Location\x1b[0m: ")).trim();
                    if ((location.startsWith('"') && location.endsWith('"')) || (location.startsWith("'") && location.endsWith("'"))) {
                        location = location.slice(1, -1);
                    } else {
                        location = location.replace(/\\(.)/g, "$1");
                    }
                    if (!location) throw new Error("Enter a Discord.app path.");
                    if (location.startsWith("~/")) location = join(homedir(), location.slice(2));
                    appPath = resolve(location);
                    usedCustomLocation = true;
                } finally {
                    rl.close();
                }
            } else {
                appPath = installs[index].path;
            }
        } else {
            if (installs.length === 0) throw new Error("Discord was not found. Pass --location /path/to/Discord.app.");
            appPath = installs[0].path;
        }
    }
    console.log(`[INFO] Selected Discord: ${appPath}`);
    await patchMacDiscord(appPath, join(baseDir, "dist", "desktop", "patcher.js"), actions[0] === "--uninstall");
    if (usedCustomLocation && process.platform === "darwin" && actions[0] !== "--uninstall") {
        saveCustomLocation(appPath);
    }
    console.log(actions[0] === "--uninstall" ? "Testcord removed. Restart Discord to unload it." : "Testcord injected. Restart Discord to load it.");
    console.log(`[INFO] Completed in ${Math.round(performance.now() - started)} ms. Discord was left running.`);
}

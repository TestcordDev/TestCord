/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createPackageFromStreams } from "@electron/asar";
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";

const branches = [
    ["stable", "Discord.app"],
    ["canary", "Discord Canary.app"],
    ["ptb", "Discord PTB.app"],
    ["dev", "Discord Development.app"]
];

export function findMacDiscords(directories = ["/Applications", join(homedir(), "Applications")]) {
    return branches.flatMap(([branch, name]) => directories
        .map(directory => ({ branch, path: join(directory, name) }))
        .filter(install => {
            const resources = join(install.path, "Contents", "Resources");
            return existsSync(join(resources, "app.asar")) || existsSync(join(resources, "_app.asar"));
        }));
}

export async function patchMacDiscord(appPath, patcher, uninstall = false) {
    const resources = join(appPath, "Contents", "Resources");
    const app = join(resources, "app.asar");
    const backup = join(resources, "_app.asar");
    if (!existsSync(app) && !existsSync(backup)) throw new Error(`Invalid Discord install: ${appPath}`);
    if (uninstall) {
        if (!existsSync(backup) || !statSync(backup).isFile()) {
            throw new Error("Discord's original _app.asar backup is missing. Nothing was changed.");
        }
        console.log(`[INFO] Restoring Discord from ${backup}`);
        if (existsSync(app)) rmSync(app, { recursive: true });
        renameSync(backup, app);
        return;
    }
    if (!existsSync(patcher) || !statSync(patcher).isFile()) {
        throw new Error("Testcord has not been built. Run pnpm build before pnpm inject.");
    }
    if (!existsSync(backup) && !statSync(app).isFile()) {
        throw new Error("Discord's original app.asar backup is missing. Reinstall Discord before injecting.");
    }
    if (existsSync(backup) && !statSync(backup).isFile()) {
        throw new Error("Discord's _app.asar backup is invalid. Nothing was changed.");
    }
    console.log(`[INFO] Using local Testcord build: ${resolve(patcher)}`);
    console.log(existsSync(backup) ? "[INFO] Discord is already patched. Replacing the hook." : "[INFO] Installing the Testcord hook.");
    const staged = join(resources, "app.asar.testcord-new");
    let backedUp = false;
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
        if (!existsSync(backup) || (existsSync(app) && statSync(app).isFile() && statSync(app).size >= 1_000_000)) {
            console.log(`[INFO] Saving original Discord archive: ${backup}`);
            renameSync(app, backup);
            backedUp = true;
        } else if (existsSync(app) && statSync(app).isDirectory()) {
            console.log("[INFO] Removing the legacy directory hook.");
            rmSync(app, { recursive: true });
        }
        console.log(`[INFO] Writing hook: ${app}`);
        renameSync(staged, app);
    } catch (error) {
        if (backedUp) {
            console.error("[ERROR] Injection failed. Restoring Discord's original archive.");
            renameSync(backup, app);
        }
        throw error;
    } finally {
        rmSync(staged, { force: true });
    }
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
    if (locationIndex !== -1) {
        if (!args[locationIndex + 1] || args[locationIndex + 1].startsWith("-")) throw new Error("--location needs a Discord.app path.");
        appPath = resolve(args[locationIndex + 1]);
    } else {
        let installs = findMacDiscords();
        if (branchIndex !== -1) installs = installs.filter(install => install.branch === args[branchIndex + 1]?.toLowerCase());
        if (process.stdin.isTTY && branchIndex === -1) {
            const names = { stable: "Stable", canary: "Canary", ptb: "PTB", dev: "Development" };
            const items = installs.map(install => {
                const patched = existsSync(join(install.path, "Contents", "Resources", "_app.asar"));
                return `${names[install.branch]} - ${install.path}${patched ? " [TestCord Installed]" : ""}`;
            });
            items.push("Custom Location");
            const index = await selectDiscord(items, actions[0] === "--uninstall" ? "unpatch" : actions[0] === "--repair" ? "repair" : "patch");
            if (index === installs.length) {
                const rl = createInterface({ input: process.stdin, output: process.stdout });
                try {
                    let location = (await rl.question("\x1b[36m?\x1b[0m \x1b[1mCustom Discord Location\x1b[0m: ")).trim();
                    if ((location.startsWith('"') && location.endsWith('"')) || (location.startsWith("'") && location.endsWith("'"))) location = location.slice(1, -1);
                    if (!location) throw new Error("Enter a Discord.app path.");
                    if (location.startsWith("~/")) location = join(homedir(), location.slice(2));
                    appPath = resolve(location);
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
    console.log(actions[0] === "--uninstall" ? "Testcord removed. Discord's original app.asar restored." : "Testcord injected. Restart Discord to load it.");
    console.log(`[INFO] Completed in ${Math.round(performance.now() - started)} ms. Discord was left running.`);
}

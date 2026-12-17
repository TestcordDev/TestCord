/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 nin0
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NativeSettings } from "@main/settings";
import { formatWindowsBuildError, getBuildEnv, getPnpmCommand } from "@main/updater/common";
import { spawn } from "child_process";
import { BrowserWindow, dialog, shell, WebContentsView } from "electron";
import { existsSync, readdirSync, readFileSync } from "fs";
import { mkdir, readdir, readFile, rm } from "fs/promises";
import { basename, join } from "path";
import yaml from "yaml-js";

// @ts-ignore fuck off
import pluginValidateContent from "./misc/pluginValidate.txt"; // i would use HTML but esbuild is being whiny
// @ts-ignore fuck off
import setGitPathContent from "./misc/setGitPath.txt";
// @ts-ignore fuck off
import updateValidateContent from "./misc/updateValidate.txt"; // see above

// if edited, also edit in misc/constants.ts!!!
const CLONE_LINK_REGEX = /https:\/\/(?:((?:git(?:hub|lab)\.com|git\.(?:[a-zA-Z0-9]|\.)+|codeberg\.org))\/(?!user-attachments)((?:[a-zA-Z0-9]|-)+)\/((?:[a-zA-Z0-9]|-|\.)+)(?:\.git)?|(plugins\.(nin0)\.dev)\/((?:[a-zA-Z0-9]|-|\.)+))(?:\/)?/;

const vencordPath = ["desktop", "equibop"].includes(basename(__dirname)) ? join(__dirname, "../") : __dirname;

function getRepoRoot(): string {
    const candidate = join(vencordPath, "..");
    if (existsSync(join(candidate, "src", "userplugins")) || existsSync(join(candidate, "package.json"))) {
        return candidate;
    }
    return process.cwd();
}

function getUserpluginsDir(): string {
    return join(getRepoRoot(), "src", "userplugins");
}

function getGitExecutable(): string {
    const configured = NativeSettings.store.plugins.UserpluginInstaller?.gitPath?.trim();
    return configured || "git";
}

async function runGit(args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string; }> {
    const env = await getBuildEnv();
    return new Promise((resolve, reject) => {
        const proc = spawn(getGitExecutable(), args, {
            cwd,
            env,
            windowsHide: true
        });
        let stdout = "";
        let stderr = "";
        proc.stdout?.on("data", d => {
            stdout += String(d);
        });
        proc.stderr?.on("data", d => {
            stderr += String(d);
        });
        proc.once("error", err => reject(err));
        proc.once("close", code => resolve({ code, stdout, stderr }));
    });
}

function decodeStringLiteral(quote: string, raw: string): string {
    if (quote === "`") return raw;
    return raw.replace(/\\(.)/g, (_, ch: string) => {
        switch (ch) {
            case "n": return "\n";
            case "r": return "\r";
            case "t": return "\t";
            default: return ch;
        }
    });
}

/**
 * Extract top-level string fields (`name`, `description`) from `definePlugin({ ... })`,
 * ignoring comments, arbitrary property order, and nested objects such as `authors` or `settings`.
 */
function parseDefinePluginMeta(source: string): { name?: string; description?: string; } {
    const result: { name?: string; description?: string; } = {};
    const defineMatch = /definePlugin\s*\(\s*\{/.exec(source);
    if (!defineMatch) return result;

    let i = defineMatch.index + defineMatch[0].length;
    let depth = 1;

    const skipWhitespaceAndComments = () => {
        while (i < source.length) {
            const ch = source[i];
            if (/\s/.test(ch)) {
                i++;
            } else if (ch === "/" && source[i + 1] === "/") {
                i += 2;
                while (i < source.length && source[i] !== "\n") i++;
            } else if (ch === "/" && source[i + 1] === "*") {
                i += 2;
                while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
                i += 2;
            } else {
                break;
            }
        }
    };

    const readString = (): string | undefined => {
        const quote = source[i];
        if (quote !== "\"" && quote !== "'" && quote !== "`") return undefined;
        i++;
        let raw = "";
        while (i < source.length) {
            const ch = source[i];
            if (ch === "\\" && i + 1 < source.length) {
                raw += ch + source[i + 1];
                i += 2;
                continue;
            }
            if (ch === quote) {
                i++;
                return decodeStringLiteral(quote, raw);
            }
            raw += ch;
            i++;
        }
        return undefined;
    };

    while (i < source.length && depth > 0) {
        skipWhitespaceAndComments();
        if (i >= source.length) break;

        const ch = source[i];
        if (ch === "{" || ch === "[" || ch === "(") {
            depth++;
            i++;
            continue;
        }
        if (ch === "}" || ch === "]" || ch === ")") {
            depth--;
            i++;
            continue;
        }
        if (ch === "\"" || ch === "'" || ch === "`") {
            if (depth === 1) {
                const key = readString();
                skipWhitespaceAndComments();
                if ((key === "name" || key === "description") && source[i] === ":") {
                    i++;
                    skipWhitespaceAndComments();
                    const val = readString();
                    if (val !== undefined && result[key] === undefined) result[key] = val;
                    if (result.name !== undefined && result.description !== undefined) break;
                }
            } else {
                readString();
            }
            continue;
        }
        if (depth === 1 && /[A-Za-z_$]/.test(ch)) {
            const start = i;
            while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) i++;
            const ident = source.slice(start, i);
            skipWhitespaceAndComments();
            if ((ident === "name" || ident === "description") && source[i] === ":") {
                i++;
                skipWhitespaceAndComments();
                const val = readString();
                if (val !== undefined && result[ident] === undefined) result[ident] = val;
                if (result.name !== undefined && result.description !== undefined) break;
            }
            continue;
        }
        i++;
    }

    return result;
}

export async function ensurePluginsDirectory(_: any) {
    if (!IS_DEV) return;
    try {
        await mkdir(getUserpluginsDir(), { recursive: true });
    } catch { }
}

export async function rmPlugin(_, name: string): Promise<string> {
    if (basename(name) !== name || name.includes("..")) {
        throw new Error("Invalid plugin directory");
    }

    const ups = await getUserplugins();
    const pl = ups.find(p => p.directory! === name);
    if (!pl) throw new Error("Plugin not found");

    const deleteReqDialog = await dialog.showMessageBox({
        title: "Uninstall plugin",
        message: `Uninstall ${pl.name}`,
        type: "error",
        detail: `The uninstall of the userplugin ${pl.name} has been requested. Would you like to do so?\n\nIf you did not initiate this, press No.`,
        buttons: ["No", "Yes"]
    });

    if (deleteReqDialog.response !== 1) throw new Error("User rejected");
    await rm(join(getUserpluginsDir(), name), { recursive: true, force: true });

    await build();
    return "Done";
}

export async function isUpdateAvailableForPlugin(_, name: string): Promise<boolean> {
    // name is renderer-controlled and lands in a cwd — never let it traverse
    if (basename(name) !== name || name.includes("..")) return false;
    const userpluginsDir = getUserpluginsDir();
    if (!existsSync(userpluginsDir) || !readdirSync(userpluginsDir).includes(name)) return false;
    const pluginDir = join(userpluginsDir, name);
    try {
        const res = await runGit(["fetch"], pluginDir);
        if (res.code !== 0) return false;
        const head = (await readFile(join(pluginDir, ".git/HEAD"), "utf8")).match(/^ref: (.+)/)?.[1]?.trim();
        const remoteHead = (await readFile(join(pluginDir, ".git/refs/remotes/origin/HEAD"), "utf8")).match(/^ref: (.+)/)?.[1]?.trim();
        if (!head || !remoteHead) return false;
        const localCommit = (await readFile(join(pluginDir, ".git", head), "utf8")).trim();
        const remoteCommit = (await readFile(join(pluginDir, ".git", remoteHead), "utf8")).trim();
        return localCommit !== remoteCommit;
    } catch {
        return false;
    }
}

export function initPluginInstall(_, link: string, source: string, owner: string, repo: string): Promise<string> {
    // eslint-disable-next-line
    return new Promise(async (resolve, reject) => {
        try {
            const verifiedRegex = link.match(CLONE_LINK_REGEX);
            const idpl = source === "plugins.nin0.dev" ? 1 : 0;
            if (/^\.+$/.test(repo)) return reject("Invalid link");
            if (!verifiedRegex || ![4, 7].includes(verifiedRegex.length) || verifiedRegex[0] !== link || verifiedRegex[[1, 4][idpl]] !== source || verifiedRegex[[2, 5][idpl]] !== owner || verifiedRegex[[3, 6][idpl]] !== repo) return reject("Invalid link");

            // Ask for clone
            const cloneDialog = await dialog.showMessageBox({
                title: "Clone userplugin",
                message: `You are about to clone a userplugin from ${source}.`,
                type: "question",
                detail: `The repository name is "${repo}" and it is owned by "${owner}".\nThe repository URL is ${link}\n\n(If you did not request this intentionally, choose Cancel)`,
                buttons: ["Cancel", "Clone repository and continue install", "Open repository in browser"]
            });
            switch (cloneDialog.response) {
                case 0: {
                    return reject("Rejected by user");
                }
                case 1: {
                    await cloneRepo(link, repo);
                    break;
                }
                case 2: {
                    await shell.openExternal(link);
                    return reject("silentStop");
                }
            }

            const pluginDir = join(getUserpluginsDir(), repo);

            // Get plugin meta
            const meta = await getPluginMeta(pluginDir);

            // Review plugin
            const win = new BrowserWindow({
                maximizable: false,
                minimizable: false,
                width: 560,
                height: meta.usesNative || meta.usesPreSend ? 650 : 360,
                resizable: false,
                webPreferences: {
                    devTools: true
                },
                title: "Review userplugin",
                modal: true,
                parent: BrowserWindow.getAllWindows()[0],
                show: false,
                autoHideMenuBar: true
            });
            // reView WebContentsView added by ours; keep
            const reView /* haha got it */ = new WebContentsView({
                webPreferences: {
                    devTools: true
                }
            });
            win.contentView.addChildView(reView);
            win.loadURL(generateReviewPluginContent(meta));
            win.on("page-title-updated", async () => {
                switch (win.webContents.getTitle() as "abortInstall" | "reviewCode" | "install") {
                    case "abortInstall": {
                        win.close();
                        await rm(pluginDir, { recursive: true, force: true }).catch(() => {});
                        return reject("Rejected by user");
                    }
                    case "install": {
                        win.close();
                        try {
                            await build();
                        } catch (e) {
                            await rm(pluginDir, { recursive: true, force: true }).catch(() => {});
                            return reject(e instanceof Error ? e.message : String(e));
                        }
                        return resolve(JSON.stringify({
                            name: meta.name,
                            native: meta.usesNative
                        }));
                    }
                }
            });
            win.show();
        } catch (e) {
            return reject(e instanceof Error ? e.message : String(e));
        }
    });
}

async function build(): Promise<string> {
    const env = await getBuildEnv();
    const { file, prefix } = getPnpmCommand(env);

    return new Promise((resolve, reject) => {
        const proc = spawn(file, [...prefix, "build", "--dev"], {
            cwd: getRepoRoot(),
            env,
            windowsHide: true
        });
        let stderr = "";
        let stdout = "";
        proc.stdout?.on("data", d => {
            stdout += String(d);
        });
        proc.stderr?.on("data", d => {
            stderr += String(d);
        });
        proc.once("error", err => {
            const formatted = formatWindowsBuildError(err, env);
            reject(formatted?.message ?? `Failed to build Testcord: ${err.message}`);
        });
        proc.once("close", code => {
            if (code !== 0) {
                const errObj = Object.assign(new Error(stderr || stdout || `Exited with code ${code}`), {
                    code,
                    cmd: file,
                    stderr
                });
                const formatted = formatWindowsBuildError(errObj, env);
                if (formatted) return reject(formatted.message);
                const detail = (stderr || stdout).trim().split(/\r?\n/).slice(-10).join("\n");
                return reject(detail
                    ? `Failed to build Testcord:\n\n${detail}`
                    : "Failed to build Testcord, try building from console");
            }
            return resolve("Success");
        });
    });
}

async function getPluginMeta(path: string, extra: object = {}): Promise<{
    name: string;
    description: string;
    usesPreSend: boolean;
    usesNative: boolean;
    directory?: string;
    remote: string;
    supportChannelID?: string;
}> {
    return new Promise((resolve, reject) => {
        const files = readdirSync(path);
        let fileToRead: "index.ts" | "index.tsx" | "index.js" | "index.jsx" | undefined;
        files.forEach(f => {
            if (f === "index.ts") fileToRead = "index.ts";
            if (f === "index.tsx") fileToRead = "index.tsx";
            if (f === "index.js") fileToRead = "index.js";
            if (f === "index.jsx") fileToRead = "index.jsx";
        });
        if (!fileToRead) return reject("Invalid plugin");

        const file = readFileSync(join(path, fileToRead), "utf8");
        let remoteURL;
        try {
            const remoteC = readFileSync(join(path, ".git/config"), "utf8");
            remoteURL = remoteC.match(/\[remote "origin"]\s+url = (https:\/\/(?:(?:git(?:hub|lab)\.com|git\.(?:[a-zA-Z0-9]|\.)+|codeberg\.org)\/(?!user-attachments)(?:[a-zA-Z0-9]|-)+\/(?:[a-zA-Z0-9]|-|\.)+(?:\.git)?|(plugins\.(nin0)\.dev)\/((?:[a-zA-Z0-9]|-|\.)+))(?:\/)?)\r?\n/);
        } catch {
            remoteURL = null;
        }

        let supportChannelID;
        try {
            const meta = readFileSync(join(path, "meta.yml"), "utf8");
            const parsed = yaml.load(meta);
            if (parsed.thread && typeof parsed.thread === "string" && /^\d+$/.test(parsed.thread)) {
                supportChannelID = parsed.thread;
            }
        } catch {
            supportChannelID = null;
        }

        const parsedMeta = parseDefinePluginMeta(file);
        return resolve({
            name: parsedMeta.name || basename(path),
            description: parsedMeta.description || "No description provided.",
            usesPreSend: file.includes("PreSendListener") || file.includes("onBeforeMessage"),
            usesNative: files.includes("native.ts") || files.includes("native.js") || existsSync(join(path, "native", "index.ts")) || existsSync(join(path, "native", "index.js")),
            remote: remoteURL ? remoteURL[1] : "",
            supportChannelID,
            ...extra
        });

    });
}

async function cloneRepo(link: string, repo: string): Promise<void> {
    const userpluginsDir = getUserpluginsDir();
    await mkdir(userpluginsDir, { recursive: true });
    const res = await runGit(["clone", link], userpluginsDir);
    if (res.code !== 0) {
        const targetDir = join(userpluginsDir, repo);
        if (!existsSync(targetDir)) {
            throw new Error(res.stderr.trim() ? `Failed to clone:\n\n${res.stderr.trim()}` : "Failed to clone");
        }
        const deleteReqDialog = await dialog.showMessageBox({
            title: "Error",
            message: "Plugin already exists",
            type: "error",
            detail: `The plugin that you tried to clone already exists at ${userpluginsDir}.\nWould you like to reclone it? Only do this if you want to reinstall or update the plugin.`,
            buttons: ["No", "Yes"]
        });
        if (deleteReqDialog.response !== 1) throw new Error("User rejected");
        await rm(targetDir, { recursive: true, force: true });
        await cloneRepo(link, repo);
    }
}

function generateReviewPluginContent(meta: {
    name: string;
    description: string;
    usesPreSend: boolean;
    usesNative: boolean;
}): string {
    const template = pluginValidateContent.replace("%PLUGINNAME%", escapeHtml(meta.name)).replace("%PLUGINDESC%", escapeHtml(meta.description)).replace("%WARNINGHIDER%", !meta.usesNative && !meta.usesPreSend ? "[data-useless=\"warning\"] { display: none !important; }" : "").replace("%NATIVETSHIDER%", meta.usesNative ? "" : "#native-ts-warning { display: none !important; }").replace("%PRESENDHIDER%", meta.usesPreSend ? "" : "#pre-send-warning { display: none !important; }");
    const buf = Buffer.from(template).toString("base64");
    return `data:text/html;base64,${buf}`;
}

const escapeHtml = (s: string) => s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

// The page title is written by the untrusted commit log rendered inside the window, so it
// can name any protocol the OS knows how to launch.
function openExternalLink(url: string) {
    try {
        const { protocol } = new URL(url);
        if (protocol !== "https:" && protocol !== "http:") return;
    } catch {
        return;
    }
    return shell.openExternal(url);
}

function generateUpdatePluginContent(meta: {
    name: string;
    description: string;
    remote: string;
    commit: string;
}): string {
    const template = updateValidateContent.replace("%PLUGINNAME%", escapeHtml(meta.name)).replace("%PLUGINDESC%", escapeHtml(meta.description)).replace("%REMOTE%", escapeHtml(meta.remote)).replace("%COMMITMESSAGE%", meta.commit.replaceAll("\n", "<br />"));
    const buf = Buffer.from(template).toString("base64");
    return `data:text/html;base64,${buf}`;
}

export async function getUserplugins() {
    const userpluginsDir = getUserpluginsDir();

    if (!existsSync(userpluginsDir)) return [];

    try {
        const folderContents = await readdir(userpluginsDir, {
            withFileTypes: true
        });
        const plugins = await Promise.allSettled(
            folderContents
                .filter(item => item.isDirectory())
                .map(item => ({
                    path: join(item.parentPath || userpluginsDir, item.name),
                    directory: item.name
                }))
                .map(({ path, directory }) => getPluginMeta(path, { directory }))
        );

        return plugins
            .filter(p => p.status === "fulfilled")
            .map((p: any) => p.value);
    } catch {
        return [];
    }
}

export async function updatePlugin(_, directory: string) {
    return new Promise((resolve, reject) => {
        // directory is renderer-controlled and lands in a cwd — never let it traverse
        if (basename(directory) !== directory || directory.includes("..")) return reject("Invalid plugin directory");
        const userpluginsDir = getUserpluginsDir();
        if (!existsSync(userpluginsDir) || !readdirSync(userpluginsDir).includes(directory)) return reject("Invalid plugin");
        const pluginDir = join(userpluginsDir, directory);

        async function doStuff() {
            const pluginMeta = await getPluginMeta(pluginDir);

            const win = new BrowserWindow({
                maximizable: false,
                minimizable: false,
                width: 560,
                height: 600,
                resizable: false,
                webPreferences: {
                    devTools: true
                },
                title: "Review userplugin",
                modal: true,
                parent: BrowserWindow.getAllWindows()[0],
                show: false,
                autoHideMenuBar: true
            });
            // reView WebContentsView added by ours; keep
            const reView /* haha got it */ = new WebContentsView({
                webPreferences: {
                    devTools: true
                }
            });
            win.contentView.addChildView(reView);

            const logRes = await runGit(["log", "origin/HEAD...HEAD", "--oneline", "--pretty=format:%an////////%h////////%H////////%s"], pluginDir);
            const rawOutput = logRes.stdout;
            win.loadURL(generateUpdatePluginContent({
                name: pluginMeta.name,
                description: pluginMeta.description,
                remote: pluginMeta.remote,
                commit: rawOutput.split("\n").filter(Boolean).map(line => line.split("////////")).map(([user, shortCommit, longCommit, message]) => `${escapeHtml(user)} (<a href="${escapeHtml(pluginMeta.remote.replace("plugins.nin0.dev", "git.nin0.dev/userplugins"))}/commit/${encodeURIComponent(longCommit ?? "")}" style="font-family: monospace;">${escapeHtml(shortCommit ?? "")}</a>) ~ ${escapeHtml(message ?? "")}`).join("\n")
            }));
            win.on("page-title-updated", async () => {
                if (win.webContents.getTitle().startsWith("openLink:")) {
                    await openExternalLink(win.webContents.getTitle().replace("openLink:", ""));
                }
                switch (win.webContents.getTitle() as "abortInstall" | "install") {
                    case "abortInstall": {
                        win.close();
                        return reject("Rejected by user");
                    }
                    case "install": {
                        win.close();
                        try {
                            const rebaseRes = await runGit(["rebase", "origin/HEAD"], pluginDir);
                            if (rebaseRes.code !== 0) {
                                return reject(`Failed to apply the update, chances are you have local changes that conflict with your remote. Git errors:\n\n${rebaseRes.stderr || rebaseRes.stdout}`);
                            }
                            await build();
                            return resolve(JSON.stringify({
                                name: pluginMeta.name,
                                native: pluginMeta.usesNative
                            }));
                        } catch (e) {
                            return reject(e instanceof Error ? e.message : String(e));
                        }
                    }
                }
            });
            win.show();
        }
        doStuff().catch(e => reject(e instanceof Error ? e.message : String(e)));
    });
}

export async function openGitPathModal(_: any) {
    const gitPathSet: string | undefined = NativeSettings.store.plugins.UserpluginInstaller?.gitPath;
    const win = new BrowserWindow({
        maximizable: false,
        minimizable: false,
        width: 560,
        height: 400,
        resizable: false,
        webPreferences: {
            devTools: true
        },
        title: "Set Git path",
        modal: true,
        parent: BrowserWindow.getAllWindows()[0],
        show: false,
        autoHideMenuBar: true
    });
    const reView = new WebContentsView({
        webPreferences: {
            devTools: true
        }
    });
    win.contentView.addChildView(reView);
    win.loadURL(`data:text/html;base64,${Buffer.from(setGitPathContent).toString("base64")}`);
    win.on("page-title-updated", async _ => {
        const t = win.webContents.getTitle();
        if (t === "abort") win.close();
        if (t.startsWith("ok")) {
            if (!NativeSettings.store.plugins.UserpluginInstaller) {
                NativeSettings.store.plugins.UserpluginInstaller = {
                    gitPath: undefined
                };
            }
            if (t === "ok-") {
                NativeSettings.store.plugins.UserpluginInstaller.gitPath = undefined;
            } else {
                const gitPath2 = t.split("-").toSpliced(0, 1).join("-");
                NativeSettings.store.plugins.UserpluginInstaller.gitPath = gitPath2;
            }
            win.close();
        }
        if (t.startsWith("check")) {
            try {
                const gitProc = spawn(t === "check-" ? "git" : t.split("-").toSpliced(0, 1).join("-"), ["--version"]);
                let rawOutput = "";
                gitProc.stdout?.on("data", d => {
                    rawOutput += String(d);
                });
                gitProc.on("error", e => {
                    dialog.showMessageBox({
                        title: "Error",
                        message: "Git error",
                        type: "error",
                        detail: `${e}\n\nDouble-check the path you entered.`,
                        buttons: ["OK"]
                    });
                });
                gitProc.once("close", () => {
                    if (gitProc.exitCode === 0) {
                        dialog.showMessageBox({
                            title: "Success",
                            message: "Git works!",
                            type: "info",
                            detail: `Successfully called ${rawOutput.trim()}`,
                            buttons: ["OK"]
                        });
                    }
                });
            } catch (e) {
                dialog.showMessageBox({
                    title: "Error",
                    message: "Git error",
                    type: "error",
                    detail: `${e}\n\nDouble-check the path you entered.`,
                    buttons: ["OK"]
                });
            }
        }
    });
    win.show();
    if (gitPathSet) {
        win.webContents.executeJavaScript(`document.querySelector("input").value = ${JSON.stringify(gitPathSet)};`);
    }

    console.log(yaml.load(`
    name: test
    items:
      - a
      - b
    `));
}

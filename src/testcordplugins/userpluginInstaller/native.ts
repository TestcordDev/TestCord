/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NativeSettings } from "@main/settings";
import { formatWindowsBuildError, getBuildEnv, getPnpmCommand } from "@main/updater/common";
import { spawn } from "child_process";
import { dialog } from "electron";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "fs";
import { mkdir, readdir, rm } from "fs/promises";
import { basename, join, sep } from "path";
import ts from "typescript";

import { type Commit, parseRepoLink, type PluginMeta } from "./repo";
import { cancelRepositoryReview, finishRepositoryReview, loadRepository, previewRepositoryPlugin } from "./repositoryImports";

function repoRoot() {
    const candidates = [join(__dirname, "../.."), join(__dirname, ".."), process.cwd()];
    for (const candidate of candidates) {
        if (existsSync(join(candidate, "package.json")) && existsSync(join(candidate, "src"))) return candidate;
    }
    return join(__dirname, "..");
}

function userpluginsDir() {
    const dir = join(repoRoot(), "src", "userplugins");
    if (!existsSync(dir)) {
        try {
            mkdirSync(dir, { recursive: true });
        } catch { }
    }
    return dir;
}

/** Every directory argument crosses the IPC boundary, so it gets checked against the root. */
function pluginDir(directory: string) {
    const root = userpluginsDir();
    if (typeof directory !== "string" || !directory || basename(directory) !== directory || directory.includes("..")) {
        throw new Error("Invalid plugin name");
    }

    const dir = join(root, directory);
    if (!dir.startsWith(root + sep)) throw new Error("Invalid plugin name");
    return dir;
}

function gitPath() {
    return NativeSettings.store.plugins?.UserpluginInstaller?.gitPath || "git";
}

export async function setGitPath(_: unknown, path: string) {
    if (typeof path !== "string" || path.includes("\0")) throw new Error("Invalid git path");
    if (!NativeSettings.store.plugins.UserpluginInstaller) {
        NativeSettings.store.plugins.UserpluginInstaller = { gitPath: undefined };
    }
    NativeSettings.store.plugins.UserpluginInstaller.gitPath = path.trim() || undefined;
}

/** argv arrays only, never a shell string, so a configured path cannot smuggle in commands */
async function run(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
    env ??= await getBuildEnv();
    return new Promise<{ code: number; out: string; err: string }>((resolve, reject) => {
        const proc = spawn(command, args, { cwd, env, shell: false, windowsHide: true });

        let out = "";
        let err = "";
        proc.stdout?.on("data", chunk => { out += String(chunk); });
        proc.stderr?.on("data", chunk => { err += String(chunk); });
        proc.on("error", reject);
        proc.once("close", code => resolve({ code: code ?? -1, out, err }));
    });
}

function git(args: string[], cwd: string) {
    return run(gitPath(), args, cwd);
}

function readMeta(directory: string, path: string): PluginMeta {
    const files = readdirSync(path);
    const entry = files.find(file => ["index.ts", "index.tsx", "index.js", "index.jsx"].includes(file));
    if (!entry) throw new Error("No index file found");

    const source = readFileSync(join(path, entry), "utf8");
    const parsed = ts.createSourceFile(entry, source, ts.ScriptTarget.Latest, true);
    const exported = parsed.statements.find(ts.isExportAssignment)?.expression;
    const definition = exported && ts.isCallExpression(exported) && ts.isIdentifier(exported.expression)
        && exported.expression.text === "definePlugin" ? exported.arguments[0] : undefined;
    const metadata: { name?: string; description?: string; } = {};
    if (definition && ts.isObjectLiteralExpression(definition)) {
        for (const property of definition.properties) {
            if (!ts.isPropertyAssignment(property) || (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name))) continue;
            const key = property.name.text;
            if ((key === "name" || key === "description") && ts.isStringLiteralLike(property.initializer)) {
                metadata[key] = property.initializer.text.trim();
            }
        }
    }

    let remote = "";
    const configPath = join(path, ".git", "config");
    if (existsSync(configPath)) {
        const config = readFileSync(configPath, "utf8");
        const url = config.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/)?.[1];
        if (url) remote = parseRepoLink(url)?.link ?? "";
    }

    return {
        directory,
        name: metadata.name || directory,
        description: metadata.description || "No description",
        remote,
        usesNative: files.some(file => /^native\.[jt]sx?$/.test(file)),
        usesPreSend: /onBeforeMessage|addPreSendListener/.test(source)
    };
}

async function confirm(prompt: string, detail: string, confirmLabel: string) {
    const { response } = await dialog.showMessageBox({
        type: "warning",
        message: prompt,
        detail,
        buttons: [confirmLabel, "Cancel"],
        defaultId: 1,
        cancelId: 1,
        noLink: true
    });

    return response === 0;
}

export async function ensurePluginsDirectory() {
    await mkdir(userpluginsDir(), { recursive: true });
}

export async function getUserplugins(): Promise<PluginMeta[]> {
    const root = userpluginsDir();
    if (!existsSync(root)) return [];

    const entries = await readdir(root, { withFileTypes: true });
    const metas = await Promise.allSettled(
        entries
            .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
            .map(entry => readMeta(entry.name, join(root, entry.name)))
    );

    return metas
        .filter((result): result is PromiseFulfilledResult<PluginMeta> => result.status === "fulfilled")
        .map(result => result.value);
}

export async function clonePlugin(_: unknown, link: string): Promise<PluginMeta> {
    const parsed = parseRepoLink(link);
    if (!parsed) throw new Error("That does not look like a supported git repository");

    const target = pluginDir(parsed.repo);
    if (existsSync(target)) throw new Error(`${parsed.repo} is already installed`);

    const { code, err } = await git(["clone", parsed.link], userpluginsDir());
    if (code !== 0) {
        await rm(target, { recursive: true, force: true });
        throw new Error(err.trim() || `git clone exited with ${code}`);
    }

    return readMeta(parsed.repo, target);
}

export async function discardPlugin(_: unknown, directory: string) {
    await rm(pluginDir(directory), { recursive: true, force: true });
}

export async function removePlugin(_: unknown, directory: string) {
    const dir = pluginDir(directory);
    const meta = readMeta(directory, dir);

    if (!await confirm(`Uninstall ${meta.name}?`, `${dir}\n\nThis deletes the files from disk.`, "Uninstall")) {
        throw new Error("Cancelled");
    }

    await rm(dir, { recursive: true, force: true });
}

export async function build() {
    const env = await getBuildEnv();
    const { file, prefix } = getPnpmCommand(env);
    try {
        const result = await run(file, [...prefix, "build", "--dev"], repoRoot(), env);
        if (result.code !== 0) {
            throw Object.assign(new Error((result.err || result.out).trim().slice(-1500) || `Build exited with ${result.code}`), {
                code: result.code, cmd: file, stderr: result.err
            });
        }
    } catch (error) {
        throw formatWindowsBuildError(error, env) ?? error;
    }
}

export async function pendingCommits(_: unknown, directory: string): Promise<Commit[]> {
    const dir = pluginDir(directory);
    if (!existsSync(dir) || !existsSync(join(dir, ".git"))) return [];

    const fetched = await git(["fetch", "--quiet"], dir);
    if (fetched.code !== 0) return [];

    const log = await git(["log", "HEAD..@{upstream}", "--pretty=format:%an%x1f%h%x1f%s"], dir);
    if (log.code !== 0) return [];

    return log.out
        .split("\n")
        .filter(Boolean)
        .map(line => {
            const [author, shortHash, message] = line.split("\x1f");
            return { author: author ?? "", shortHash: shortHash ?? "", message: message ?? "" };
        });
}

export async function hasUpdates(_: unknown, directory: string) {
    return (await pendingCommits(_, directory)).length > 0;
}

export async function updatePlugin(_: unknown, directory: string) {
    const dir = pluginDir(directory);
    if (!existsSync(dir)) throw new Error("That plugin is not installed");
    if (!existsSync(join(dir, ".git"))) throw new Error("Reviewed source imports do not use git updates. Preview a new manifest manually.");

    const result = await git(["rebase", "@{upstream}"], dir);
    if (result.code !== 0) {
        throw new Error(result.err.trim() || `git rebase exited with ${result.code}`);
    }
}

export async function loadRepositoryManifest(_: unknown, url: unknown, consent: unknown) {
    return loadRepository(repoRoot(), url, consent);
}

export async function previewRepositoryImport(_: unknown, token: unknown, name: unknown) {
    return previewRepositoryPlugin(repoRoot(), token, name);
}

export async function saveRepositoryImport(_: unknown, token: unknown, pin: unknown, consent: unknown, install: unknown) {
    return finishRepositoryReview(repoRoot(), token, pin, consent, install);
}

export function cancelRepositoryImport(_: unknown, token: unknown) {
    cancelRepositoryReview(token);
}

export async function checkGit() {
    const { code, out, err } = await git(["--version"], repoRoot());
    if (code !== 0) throw new Error(err.trim() || "git is not runnable at that path");
    return out.trim();
}

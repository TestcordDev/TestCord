/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { DATA_DIR } from "@main/utils/constants";
import { Logger } from "@utils/Logger";
import { execFile, spawn } from "child_process";
import type { IpcMainInvokeEvent } from "electron";
import { unzip } from "fflate";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { mkdir, rm, writeFile } from "fs/promises";
import { get as httpsGet } from "https";
import { basename, dirname, isAbsolute, join, relative, resolve } from "path";

const logger = new Logger("GhostSelfbotNative");
const GHOST_BASE_DIR = join(DATA_DIR, "GhostSelfbot");
const GHOST_APP_DIR = join(GHOST_BASE_DIR, "Ghost");
const SAFE_PYTHON_NAMES = new Set(["python", "python3", "py", "python.exe", "python3.exe", "py.exe"]);
const PYTHON_BASENAME_RE = /^python(\d+(\.\d+)*)?(\.exe)?$/i;

function isPluginEnabled(): boolean {
    return RendererSettings.store.plugins?.GhostSelfbot?.enabled === true;
}

function assertPluginEnabled(): void {
    if (!isPluginEnabled()) throw new Error("GhostSelfbot plugin is disabled");
}
const GITHUB_RELEASE_API_URL = "https://api.github.com/repos/ghostselfbot/ghost/releases/latest";
const GHOST_WINDOWS_ZIP_URL = "https://github.com/ghostselfbot/ghost/releases/latest/download/Ghost-Windows.zip";
const GHOST_WINDOWS_DIR = "Ghost-Windows";
const GHOST_SOURCE_DIR = "Ghost-Source";
const GHOST_WINDOWS_ASSET = "Ghost-Windows.zip";
const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const ALLOWED_DOWNLOAD_HOSTS = new Set([
    "api.github.com",
    "github.com",
    "codeload.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com"
]);

export interface GhostToken {
    token: string;
    username: string;
    id: string;
}

export interface GhostStatus {
    ghostExeFound: boolean;
    ghostSourceFound: boolean;
    pythonFound: boolean;
    requirementsFound: boolean;
    version?: string;
}

export interface GhostInstallResult extends GhostStatus {
    success: boolean;
    downloaded: boolean;
    error?: string;
}

function detectGhostPluginPath(): string {
    mkdirSync(GHOST_BASE_DIR, { recursive: true });
    return GHOST_BASE_DIR;
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function getSafePythonPath(pythonPath: unknown): string {
    if (typeof pythonPath !== "string") throw new Error("Invalid Python path");
    const trimmed = pythonPath.trim() || "python";
    if (trimmed.includes("\0") || trimmed.includes("\n") || trimmed.includes("\r") || trimmed.startsWith("-")) {
        throw new Error("Invalid Python path");
    }

    if (!trimmed.includes("/") && !trimmed.includes("\\")) {
        if (SAFE_PYTHON_NAMES.has(trimmed.toLowerCase()) || PYTHON_BASENAME_RE.test(trimmed)) {
            return trimmed;
        }
        throw new Error("Disallowed Python executable name");
    }

    const resolved = resolve(trimmed);
    if (!PYTHON_BASENAME_RE.test(basename(resolved)) || !existsSync(resolved) || !statSync(resolved).isFile()) {
        throw new Error("Disallowed or missing Python executable path");
    }
    return resolved;
}

function execFileAsync(file: string, args: string[], timeoutMs: number): Promise<void> {
    return new Promise((resolvePromise, reject) => {
        execFile(file, args, { timeout: timeoutMs, windowsHide: true }, error => {
            if (error) reject(error);
            else resolvePromise();
        });
    });
}

function assertInside(basePath: string, targetPath: string): void {
    const relativePath = relative(resolve(basePath), resolve(targetPath));
    if (relativePath.startsWith("..") || isAbsolute(relativePath))
        throw new Error("Unsafe archive path");
}

async function recreateDirectory(pluginDir: string, targetPath: string): Promise<void> {
    assertInside(pluginDir, targetPath);
    await rm(targetPath, { recursive: true, force: true });
    await mkdir(targetPath, { recursive: true });
}

function getStringProperty(value: Record<string, unknown>, key: string): string | undefined {
    const property = value[key];
    return typeof property === "string" ? property : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedDownloadUrl(downloadUrl: string): URL {
    const url = new URL(downloadUrl);
    if (url.protocol !== "https:" || !ALLOWED_DOWNLOAD_HOSTS.has(url.hostname))
        throw new Error("Download URL is not allowed");
    return url;
}

function downloadBuffer(downloadUrl: string, redirects = 0): Promise<Buffer> {
    const url = assertAllowedDownloadUrl(downloadUrl);

    return new Promise((resolvePromise, reject) => {
        const request = httpsGet(url, {
            headers: {
                Accept: "application/octet-stream",
                "User-Agent": "Equicord-GhostSelfbot"
            }
        }, response => {
            const statusCode = response.statusCode ?? 0;

            if ([301, 302, 303, 307, 308].includes(statusCode)) {
                const { location } = response.headers;
                response.resume();

                if (!location) {
                    reject(new Error("Download redirect did not include a location"));
                    return;
                }

                if (redirects >= MAX_REDIRECTS) {
                    reject(new Error("Download redirected too many times"));
                    return;
                }

                const nextUrl = new URL(location, url).toString();
                downloadBuffer(nextUrl, redirects + 1).then(resolvePromise, reject);
                return;
            }

            if (statusCode < 200 || statusCode >= 300) {
                response.resume();
                reject(new Error(`Download failed with HTTP ${statusCode}`));
                return;
            }

            const chunks: Buffer[] = [];
            let totalBytes = 0;

            response.on("data", (chunk: Buffer) => {
                totalBytes += chunk.length;
                if (totalBytes > MAX_DOWNLOAD_BYTES) {
                    request.destroy(new Error("Download is too large"));
                    return;
                }

                chunks.push(chunk);
            });

            response.on("end", () => resolvePromise(Buffer.concat(chunks)));
        });

        request.setTimeout(60_000, () => request.destroy(new Error("Download timed out")));
        request.on("error", reject);
    });
}

async function getLatestRelease(): Promise<{ tagName: string; sourceZipUrl: string; windowsZipUrl: string; }> {
    const data = await downloadBuffer(GITHUB_RELEASE_API_URL);
    const release = JSON.parse(data.toString("utf-8")) as unknown;

    if (!isRecord(release)) throw new Error("GitHub release response is invalid");

    const tagName = getStringProperty(release, "tag_name") ?? "latest";
    const sourceZipUrl = getStringProperty(release, "zipball_url");
    let windowsZipUrl = GHOST_WINDOWS_ZIP_URL;

    const { assets } = release;
    if (Array.isArray(assets)) {
        for (const asset of assets) {
            if (!isRecord(asset)) continue;
            if (getStringProperty(asset, "name") !== GHOST_WINDOWS_ASSET) continue;

            windowsZipUrl = getStringProperty(asset, "browser_download_url") ?? windowsZipUrl;
            break;
        }
    }

    if (!sourceZipUrl) throw new Error("GitHub release source zip was not found");

    return { tagName, sourceZipUrl, windowsZipUrl };
}

function getZipEntries(zipData: Buffer): Promise<Record<string, Uint8Array>> {
    return new Promise((resolvePromise, reject) => {
        unzip(new Uint8Array(zipData), (error, entries) => {
            if (error) reject(error);
            else resolvePromise(entries);
        });
    });
}

function shouldStripRoot(entryNames: string[]): boolean {
    let root: string | undefined;

    for (const entryName of entryNames) {
        const parts = entryName.replace(/\\/g, "/").split("/").filter(Boolean);
        if (parts.length < 2) return false;

        if (root === undefined) {
            root = parts[0];
            continue;
        }

        if (root !== parts[0]) return false;
    }

    return root !== undefined;
}

async function extractZip(zipData: Buffer, targetDir: string, stripRoot: boolean): Promise<void> {
    const entries = await getZipEntries(zipData);
    const entryNames = Object.keys(entries).filter(entryName => !entryName.replace(/\\/g, "/").endsWith("/"));
    const shouldStrip = stripRoot || shouldStripRoot(entryNames);

    for (const entryName of entryNames) {
        const parts = entryName.replace(/\\/g, "/").split("/").filter(Boolean);
        const relativeParts = shouldStrip ? parts.slice(1) : parts;
        if (relativeParts.length === 0) continue;

        const outputPath = resolve(targetDir, ...relativeParts);
        assertInside(targetDir, outputPath);
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(outputPath, entries[entryName]);
    }
}

function resolveGhostExePath(): string {
    const pluginDir = detectGhostPluginPath();
    const exePath = join(pluginDir, GHOST_WINDOWS_DIR, "Ghost.exe");
    logger.log("Checking Ghost.exe at:", exePath);
    return exePath;
}

function resolveGhostSourcePath(): string {
    const pluginDir = detectGhostPluginPath();
    const sourcePath = join(pluginDir, GHOST_SOURCE_DIR);
    logger.log("Checking Ghost source at:", sourcePath);
    return sourcePath;
}

function resolveGhostConfigPath(): string {
    return join(GHOST_APP_DIR, "config.json");
}

function resolveGhostTokensPath(): string {
    return join(GHOST_APP_DIR, "data", "sensitive", "tokens.json");
}

function resolveGhostRequirementsPath(): string {
    const ghostSourcePath = resolveGhostSourcePath();
    return ghostSourcePath ? join(ghostSourcePath, "requirements.txt") : "";
}

export function getGhostExePath(): string {
    if (!isPluginEnabled()) return "";
    return resolveGhostExePath();
}

export function getGhostSourcePath(): string {
    if (!isPluginEnabled()) return "";
    return resolveGhostSourcePath();
}

export function getGhostConfigPath(): string {
    if (!isPluginEnabled()) return "";
    return resolveGhostConfigPath();
}

export function getGhostTokensPath(): string {
    if (!isPluginEnabled()) return "";
    return resolveGhostTokensPath();
}

export function getGhostRequirementsPath(): string {
    if (!isPluginEnabled()) return "";
    return resolveGhostRequirementsPath();
}

export async function installGhostPayloads(_event: IpcMainInvokeEvent, force = false): Promise<GhostInstallResult> {
    if (!isPluginEnabled()) {
        return {
            success: false,
            downloaded: false,
            ghostExeFound: false,
            ghostSourceFound: false,
            pythonFound: false,
            requirementsFound: false,
            error: "GhostSelfbot plugin is disabled"
        };
    }
    const pluginDir = detectGhostPluginPath();
    const ghostExePath = resolveGhostExePath();
    const ghostSourcePath = resolveGhostSourcePath();
    const shouldForce = force === true;
    let version: string | undefined;

    try {
        const needsExe = shouldForce || !existsSync(ghostExePath);
        const needsSource = shouldForce || !existsSync(join(ghostSourcePath, "ghost.py"));

        if (!needsExe && !needsSource) {
            return {
                success: true,
                downloaded: false,
                ghostExeFound: true,
                ghostSourceFound: true,
                pythonFound: false,
                requirementsFound: existsSync(resolveGhostRequirementsPath())
            };
        }

        const release = await getLatestRelease();
        version = release.tagName;

        if (needsSource) {
            await recreateDirectory(pluginDir, ghostSourcePath);
            const sourceZip = await downloadBuffer(release.sourceZipUrl);
            await extractZip(sourceZip, ghostSourcePath, true);
            if (!existsSync(join(ghostSourcePath, "ghost.py")))
                throw new Error("Downloaded source code did not include ghost.py");
        }

        if (needsExe) {
            const ghostWindowsPath = join(pluginDir, GHOST_WINDOWS_DIR);
            await recreateDirectory(pluginDir, ghostWindowsPath);
            const windowsZip = await downloadBuffer(release.windowsZipUrl);
            await extractZip(windowsZip, ghostWindowsPath, false);
            if (!existsSync(ghostExePath))
                throw new Error("Downloaded Windows build did not include Ghost.exe");
        }

        return {
            success: true,
            downloaded: true,
            ghostExeFound: existsSync(ghostExePath),
            ghostSourceFound: existsSync(join(ghostSourcePath, "ghost.py")),
            pythonFound: false,
            requirementsFound: existsSync(resolveGhostRequirementsPath()),
            version
        };
    } catch (error) {
        const message = getErrorMessage(error);
        logger.error("Failed to install Ghost payloads:", message);

        return {
            success: false,
            downloaded: false,
            ghostExeFound: existsSync(ghostExePath),
            ghostSourceFound: existsSync(join(ghostSourcePath, "ghost.py")),
            pythonFound: false,
            requirementsFound: existsSync(resolveGhostRequirementsPath()),
            version,
            error: message
        };
    }
}

export async function checkPythonInstalled(_event: IpcMainInvokeEvent, pythonPath: string): Promise<boolean> {
    if (!isPluginEnabled()) return false;
    try {
        await execFileAsync(getSafePythonPath(pythonPath), ["--version"], 10_000);
        return true;
    } catch {
        return false;
    }
}

export async function installRequirements(_event: IpcMainInvokeEvent, pythonPath: string): Promise<boolean> {
    if (!isPluginEnabled()) return false;
    try {
        const safePython = getSafePythonPath(pythonPath);
        const requirementsPath = resolveGhostRequirementsPath();

        if (!requirementsPath) {
            logger.error("Could not find requirements.txt path");
            return false;
        }

        if (!existsSync(requirementsPath)) {
            logger.error("requirements.txt not found in Ghost source directory");
            return false;
        }

        logger.log("Installing Python requirements...");
        await execFileAsync(safePython, ["-m", "pip", "install", "-r", requirementsPath], 300_000);

        logger.log("Python requirements installed successfully");
        return true;
    } catch (error) {
        logger.error("Failed to install requirements:", error);
        return false;
    }
}

export function updateGhostConfig(_event: IpcMainInvokeEvent, token: string, userId = "unknown", username = "unknown"): boolean {
    if (!isPluginEnabled()) return false;
    try {
        const ghostConfigPath = resolveGhostConfigPath();
        const ghostTokensPath = resolveGhostTokensPath();

        if (!existsSync(ghostConfigPath)) {
            logger.error("Ghost config not found. Please run Ghost.exe first to create config.");
            return false;
        }

        const config = JSON.parse(readFileSync(ghostConfigPath, "utf-8"));
        config.token = token;
        writeFileSync(ghostConfigPath, JSON.stringify(config, null, 4), { mode: 0o600 });
        chmodSync(ghostConfigPath, 0o600);

        if (existsSync(ghostTokensPath)) {
            const tokens: GhostToken[] = JSON.parse(readFileSync(ghostTokensPath, "utf-8"));
            const existingIndex = tokens.findIndex((t: GhostToken) => t.id === userId);

            if (existingIndex >= 0) {
                tokens[existingIndex].token = token;
                tokens[existingIndex].username = username;
            } else {
                tokens.push({
                    token: token,
                    username: username,
                    id: userId
                });
            }

            writeFileSync(ghostTokensPath, JSON.stringify(tokens, null, 4), { mode: 0o600 });
            chmodSync(ghostTokensPath, 0o600);
        }

        return true;
    } catch (error) {
        logger.error("Failed to update Ghost config:", error);
        return false;
    }
}

export function launchGhostExe(_event: IpcMainInvokeEvent, autoFillToken: boolean, token: string | null, userId: string, username: string, nitroWebhookUrl: string, privnoteWebhookUrl: string, autoSetupWebhooks: boolean): void {
    assertPluginEnabled();
    const ghostExePath = resolveGhostExePath();

    if (!ghostExePath || !existsSync(ghostExePath)) {
        throw new Error("Ghost.exe not found");
    }

    if (autoFillToken && token) {
        updateGhostConfig(_event, token, userId, username);
        logger.log("Token updated in Ghost config");
    }

    if (nitroWebhookUrl || privnoteWebhookUrl) {
        updateGhostWebhooks(_event, nitroWebhookUrl, privnoteWebhookUrl);
    }

    if (autoSetupWebhooks) {
        enableWebhookSetup(_event);
    }

    // Ensure fonts and data are accessible by setting working directory
    const ghostPluginDir = dirname(ghostExePath);
    const options = {
        cwd: ghostPluginDir,
        env: {
            ...process.env,
            APPDATA: GHOST_BASE_DIR,
            GHOST_PLUGIN_DIR: ghostPluginDir
        }
    };

    logger.log("Launching Ghost.exe from directory:", ghostPluginDir);
    const child = spawn(ghostExePath, [], options);

    child.on("error", error => {
        logger.error("Failed to start Ghost.exe:", error.message);
    });

    child.on("exit", code => {
        logger.log("Ghost.exe exited with code:", code);
    });
}

export async function launchGhostSource(_event: IpcMainInvokeEvent, autoFillToken: boolean, autoInstallRequirements: boolean, pythonPath: string, token: string | null, userId: string, username: string, nitroWebhookUrl: string, privnoteWebhookUrl: string, autoSetupWebhooks: boolean): Promise<void> {
    assertPluginEnabled();
    const safePython = getSafePythonPath(pythonPath);
    const ghostSourcePath = resolveGhostSourcePath();

    if (!ghostSourcePath || !existsSync(ghostSourcePath)) {
        throw new Error("Ghost source code not found");
    }

    if (!await checkPythonInstalled(_event, safePython)) {
        throw new Error(`Python not found at ${safePython}`);
    }

    if (autoInstallRequirements) {
        if (!await installRequirements(_event, safePython)) {
            throw new Error("Failed to install Python requirements");
        }
    }

    if (autoFillToken && token) {
        updateGhostConfig(_event, token, userId, username);
        logger.log("Token updated in Ghost config");
    }

    if (nitroWebhookUrl || privnoteWebhookUrl) {
        updateGhostWebhooks(_event, nitroWebhookUrl, privnoteWebhookUrl);
    }

    if (autoSetupWebhooks) {
        enableWebhookSetup(_event);
    }

    const ghostPy = join(ghostSourcePath, "ghost.py");

    if (!existsSync(ghostPy)) {
        throw new Error("ghost.py not found in source directory");
    }

    const child = spawn(safePython, [ghostPy], {
        cwd: ghostSourcePath,
        detached: true,
        stdio: "ignore",
        env: {
            ...process.env,
            APPDATA: GHOST_BASE_DIR
        }
    });

    child.on("error", error => {
        logger.error("Failed to start Ghost source:", error.message);
    });

    child.unref();
}

export async function checkGhostSetup(_event: IpcMainInvokeEvent, pythonPath: string): Promise<GhostStatus> {
    if (!isPluginEnabled()) {
        return {
            ghostExeFound: false,
            ghostSourceFound: false,
            pythonFound: false,
            requirementsFound: false
        };
    }
    const ghostExePath = resolveGhostExePath();
    const ghostSourcePath = resolveGhostSourcePath();
    const requirementsPath = resolveGhostRequirementsPath();

    return {
        ghostExeFound: !!(ghostExePath && existsSync(ghostExePath)),
        ghostSourceFound: !!(ghostSourcePath && existsSync(ghostSourcePath)),
        pythonFound: await checkPythonInstalled(_event, pythonPath),
        requirementsFound: !!(requirementsPath && existsSync(requirementsPath))
    };
}

export function updateGhostWebhooks(_event: IpcMainInvokeEvent, nitroWebhookUrl: string, privnoteWebhookUrl: string): boolean {
    if (!isPluginEnabled()) return false;
    try {
        const ghostConfigPath = resolveGhostConfigPath();

        if (!existsSync(ghostConfigPath)) {
            logger.error("Ghost config not found. Please run Ghost.exe first to create config.");
            return false;
        }

        const config = JSON.parse(readFileSync(ghostConfigPath, "utf-8"));

        if (nitroWebhookUrl) {
            if (!config.snipers) config.snipers = {};
            if (!config.snipers.nitro) config.snipers.nitro = {};
            config.snipers.nitro.webhook = nitroWebhookUrl;
            logger.log("Nitro sniper webhook updated");
        }

        if (privnoteWebhookUrl) {
            if (!config.snipers) config.snipers = {};
            if (!config.snipers.privnote) config.snipers.privnote = {};
            config.snipers.privnote.webhook = privnoteWebhookUrl;
            logger.log("Privnote sniper webhook updated");
        }

        writeFileSync(ghostConfigPath, JSON.stringify(config, null, 4), { mode: 0o600 });
        chmodSync(ghostConfigPath, 0o600);
        return true;
    } catch (error) {
        logger.error("Failed to update Ghost webhooks:", error);
        return false;
    }
}

export function enableWebhookSetup(_event: IpcMainInvokeEvent): boolean {
    if (!isPluginEnabled()) return false;
    try {
        const cacheDir = join(GHOST_APP_DIR, "data", "cache");
        const webhookFlagPath = join(cacheDir, "CREATE_WEBHOOKS");

        if (!existsSync(cacheDir)) {
            mkdirSync(cacheDir, { recursive: true });
        }

        writeFileSync(webhookFlagPath, "True");
        logger.log("Webhook auto-setup enabled");
        return true;
    } catch (error) {
        logger.error("Failed to enable webhook setup:", error);
        return false;
    }
}

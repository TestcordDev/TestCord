/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import "./checkNodeVersion.js";

import { execFileSync } from "child_process";
import { chmodSync, closeSync, copyFileSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { createInterface } from "readline";
import { Readable } from "stream";
import { finished } from "stream/promises";
import { fileURLToPath } from "url";

const USER_AGENT = "TestCord (https://codeberg.org/Testcord/Testcord)";

const BASE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE_DIR = join(BASE_DIR, "dist", "Installer");
const ETAG_FILE = join(FILE_DIR, "etag.txt");

function byArch(files) {
    return files[process.arch] ?? files.default;
}

function getCandidateFilenames() {
    switch (process.platform) {
        case "win32":
            return byArch({
                arm64: ["testaller-windows-arm64-cli.exe"],
                ia32: ["testaller-windows-x86-cli.exe"],
                default: ["testaller-windows-x64-cli.exe"]
            });
        case "linux":
            return byArch({
                default: ["testaller-linux-x64-cli"]
            });
        case "darwin":
            return byArch({
                arm64: ["testaller-macos-arm64-cli"],
                default: ["testaller-macos-x64-cli"]
            });
        default:
            throw new Error(
                `No TestCord installer exists for ${process.platform}. ` +
                "Use the GoofCord method (see GoofCordGuide.md) or build the installer from https://codeberg.org/Testcord/Testcordinstaller"
            );
    }
}

async function resolveInstallerInfo() {
    if (process.env.TESTCORD_INSTALLER_URL) {
        const url = process.env.TESTCORD_INSTALLER_URL;
        const filename = url.split("/").pop().split("?")[0] || getCandidateFilenames()[0];
        return { filename, downloadUrl: url };
    }

    const candidates = getCandidateFilenames();

    // Fetch latest release metadata from Codeberg
    try {
        const res = await fetch("https://codeberg.org/api/v1/repos/Testcord/Testcordinstaller/releases/latest", {
            headers: { "User-Agent": USER_AGENT }
        });
        if (res.ok) {
            const data = await res.json();
            for (const name of candidates) {
                const asset = data.assets?.find(a => a.name === name);
                if (asset?.browser_download_url) {
                    return {
                        filename: asset.name,
                        downloadUrl: asset.browser_download_url,
                        size: asset.size
                    };
                }
            }
        }
    } catch { }

    // Fallback to direct release download URL
    const filename = candidates[0];
    return {
        filename,
        downloadUrl: `https://codeberg.org/Testcord/Testcordinstaller/releases/download/v0.1.0/${filename}`
    };
}

// Platform/arch tokens used to recognise an already-built installer, so a
// local build is used instead of downloading one. Kept loose on purpose:
// release assets have been named both testaller-<os>-<arch>-cli and
// <Os>_Testcord_installer-rel_cli.
const PLATFORM_TOKENS = {
    win32: ["windows", "win32", "win64"],
    darwin: ["macos", "darwin", "osx", "apple"],
    linux: ["linux"],
};
const ARCH_TOKENS = {
    x64: ["x64", "x86_64", "amd64"],
    arm64: ["arm64", "aarch64"],
    ia32: ["x86", "i386", "ia32"],
};

function hasExecutableMagic(file) {
    try {
        const fd = openSync(file, "r");
        const head = Buffer.alloc(4);
        readSync(fd, head, 0, 4, 0);
        closeSync(fd);
        const hex = head.toString("hex");
        // ELF, PE, and Mach-O (both byte orders, plus fat binaries).
        return hex.startsWith("7f454c46")
            || hex.startsWith("4d5a")
            || ["cffaedfe", "cefaedfe", "feedface", "feedfacf", "cafebabe"].includes(hex);
    } catch {
        return false;
    }
}

function findLocalInstaller() {
    if (process.env.TESTCORD_INSTALLER_PATH) {
        const explicit = process.env.TESTCORD_INSTALLER_PATH;
        if (existsSync(explicit)) return explicit;
        console.warn(`TESTCORD_INSTALLER_PATH does not exist: ${explicit}`);
    }

    let entries;
    try {
        entries = readdirSync(FILE_DIR, { withFileTypes: true });
    } catch {
        return null;
    }

    const platforms = PLATFORM_TOKENS[process.platform] ?? [process.platform];
    const arches = ARCH_TOKENS[process.arch] ?? [process.arch];
    // Any arch token that names a DIFFERENT architecture disqualifies the file
    // from the platform-only fallback tier: running a wrong-arch installer is
    // worse than downloading the right one.
    const foreignArches = Object.entries(ARCH_TOKENS)
        .filter(([arch]) => arch !== process.arch)
        .flatMap(([, tokens]) => tokens);
    const wantExe = process.platform === "win32";
    const strict = [];
    const loose = [];

    for (const entry of entries) {
        if (!entry.isFile()) continue;
        const name = entry.name.toLowerCase();
        if (!/testaller|installer/.test(name)) continue;
        if (name.endsWith(".exe") !== wantExe) continue;
        if (!platforms.some(token => name.includes(token))) continue;
        const file = join(FILE_DIR, entry.name);
        if (!hasExecutableMagic(file)) continue;
        if (arches.some(token => name.includes(token))) strict.push(file);
        else if (!foreignArches.some(token => name.includes(token))) loose.push(file);
    }

    // Prefer an exact arch match; fall back to the platform-only name used by
    // older releases, which builds that arch natively.
    const pick = (list) => list
        .map(file => ({ file, mtime: statSync(file).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)[0]?.file ?? null;

    return pick(strict) ?? pick(loose);
}

// The Phoenix loader must sit next to the installer binary; stage it from a
// local cargo build so a fresh checkout works without a manual copy.
function stagePhoenixLoader(installerFile) {
    if (process.platform !== "linux") return;
    const dir = dirname(installerFile);
    if (existsSync(join(dir, "libtestcord_phoenix.so"))) return;
    for (const candidate of [
        join(BASE_DIR, "phoenix-loader", "target", "release", "libtestcord_phoenix.so"),
        join(BASE_DIR, "..", "testcord-rust", "target", "release", "libtestcord_phoenix.so"),
    ]) {
        if (!existsSync(candidate)) continue;
        try {
            copyFileSync(candidate, join(dir, "libtestcord_phoenix.so"));
            console.log("Staged the Phoenix loader next to the installer binary.");
        } catch (err) {
            console.warn(`Could not stage the Phoenix loader: ${err.message}`);
        }
        return;
    }
}

async function ensureBinary() {
    const local = findLocalInstaller();
    if (local) {
        console.log(`Using local installer: ${local}`);
        if (process.platform !== "win32") {
            try {
                chmodSync(local, 0o755);
            } catch { }
        }
        stagePhoenixLoader(local);
        return local;
    }

    const info = await resolveInstallerInfo();
    const filename = info.filename;
    const outputFile = join(FILE_DIR, filename);

    mkdirSync(FILE_DIR, { recursive: true });

    const cachedEtag = existsSync(outputFile) && existsSync(ETAG_FILE)
        ? readFileSync(ETAG_FILE, "utf-8")
        : null;

    console.log("Downloading " + filename + " from web...");

    const res = await fetch(info.downloadUrl, {
        headers: {
            "User-Agent": USER_AGENT,
            ...(cachedEtag ? { "If-None-Match": cachedEtag } : {})
        }
    });

    if (res.status === 304 || (cachedEtag && res.headers.get("etag") === cachedEtag)) {
        console.log("Up to date, not redownloading!");
        return outputFile;
    }
    if (!res.ok)
        throw new Error(`Failed to download installer from ${info.downloadUrl}: ${res.status} ${res.statusText}`);

    const body = Readable.fromWeb(res.body);
    await finished(body.pipe(createWriteStream(outputFile, {
        mode: 0o755,
        autoClose: true
    })));

    if (process.platform !== "win32") {
        try {
            chmodSync(outputFile, 0o755);
        } catch { }
    }

    if (info.size && typeof info.size === "number") {
        const stats = statSync(outputFile);
        if (stats.size !== info.size) {
            console.warn(`Warning: Downloaded file size (${stats.size}) differs from expected (${info.size})`);
        }
    }

    if (res.headers.get("etag")) {
        writeFileSync(ETAG_FILE, res.headers.get("etag"));
    }

    console.log("Finished downloading!");

    return outputFile;
}

function findWindowsDiscords() {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return [];

    const branches = ["Discord", "DiscordCanary", "DiscordPTB", "DiscordDevelopment"];
    const found = [];

    for (const branch of branches) {
        const dir = join(localAppData, branch);
        if (!existsSync(dir)) continue;

        try {
            const entries = readdirSync(dir, { withFileTypes: true });
            const appDirs = entries
                .filter(e => e.isDirectory() && e.name.startsWith("app-"))
                .map(e => e.name)
                .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

            if (appDirs.length > 0) {
                const appPath = join(dir, appDirs[0]);
                if (existsSync(join(appPath, "resources"))) {
                    found.push({ branch, path: appPath });
                }
            }
        } catch { }
    }

    return found;
}

async function resolveDiscordLocation(args) {
    if (args.includes("--location") || args.includes("-location")) {
        return;
    }

    if (process.platform !== "win32") {
        return;
    }

    const discords = findWindowsDiscords();
    if (discords.length === 0) {
        return;
    }

    const branchIdx = args.findIndex(a => a === "--branch" || a === "-b" || a === "-branch");
    if (branchIdx !== -1 && args[branchIdx + 1]) {
        const target = args[branchIdx + 1].toLowerCase();
        const match = discords.find(d => d.branch.toLowerCase().includes(target));
        if (match) {
            args.splice(branchIdx, 2);
            args.push("--location", match.path);
            return;
        }
    }

    if (discords.length === 1 || !process.stdin.isTTY) {
        if (branchIdx !== -1) {
            args.splice(branchIdx, 2);
        }
        args.push("--location", discords[0].path);
        return;
    }

    console.log("\nDetected Discord installations:");
    discords.forEach((d, i) => console.log(`  [${i + 1}] ${d.branch} (${d.path})`));

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => {
        rl.question(`Select installation [1-${discords.length}] (default 1): `, ans => {
            rl.close();
            resolve(ans.trim());
        });
    });

    if (branchIdx !== -1) {
        args.splice(branchIdx, 2);
    }
    const chosenIdx = parseInt(answer, 10) - 1;
    const selected = (chosenIdx >= 0 && chosenIdx < discords.length) ? discords[chosenIdx] : discords[0];
    args.push("--location", selected.path);
}

function closeDiscord(installPath) {
    if (process.platform === "win32") {
        const branches = ["Discord", "DiscordCanary", "DiscordPTB", "DiscordDevelopment"];
        for (const branch of branches) {
            if (!installPath || installPath.toLowerCase().includes(branch.toLowerCase())) {
                try {
                    execFileSync("taskkill", ["/F", "/IM", `${branch}.exe`], { stdio: "ignore" });
                } catch { }
            }
        }
    } else if (process.platform === "linux") {
        try {
            execFileSync("killall", ["-9", "Discord", "DiscordCanary", "DiscordPTB", "DiscordDevelopment"], { stdio: "ignore" });
        } catch { }
    }
}

function sanitizeDiscordInstall(installPath) {
    if (!installPath) return;

    // Resolve the Electron layout first: a Discord Phoenix AppImage has no
    // resources/ directory, and must never trigger a client kill.
    const resourcesDir = join(installPath, "resources");
    if (!existsSync(resourcesDir)) return;

    closeDiscord(installPath);

    const appAsar = join(resourcesDir, "app.asar");
    const backupAsar = join(resourcesDir, "_app.asar");

    try {
        if (existsSync(appAsar) && statSync(appAsar).isDirectory()) {
            console.log(`Detected legacy directory '${appAsar}'. Restoring backup before patching...`);
            rmSync(appAsar, { recursive: true, force: true });
            if (existsSync(backupAsar)) {
                renameSync(backupAsar, appAsar);
                console.log("Restored original app.asar from backup!");
            }
        }
    } catch (e) {
        console.warn("Failed to sanitize app.asar:", e.message);
    }
}

const argStart = process.argv.indexOf("--");
const args = argStart === -1 ? [] : process.argv.slice(argStart + 1).filter(a => a !== "--");

if (process.platform === "darwin") {
    try {
        const { runMacInstaller } = await import("./macInstaller.mjs");
        await runMacInstaller(args, BASE_DIR);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
} else {
    const installerBin = await ensureBinary();

    await resolveDiscordLocation(args);

    const locIdx = args.indexOf("--location");
    if (locIdx !== -1 && args[locIdx + 1]) {
        sanitizeDiscordInstall(args[locIdx + 1]);
    }

    console.log("Now running Installer...");

    try {
        execFileSync(installerBin, args, {
            stdio: "inherit",
            env: {
                ...process.env,
                TESTCORD_USER_DATA_DIR: BASE_DIR,
                TESTCORD_DIRECTORY: join(BASE_DIR, "dist/desktop"),
                TESTCORD_DEV_INSTALL: "1",
                EQUICORD_USER_DATA_DIR: BASE_DIR,
                EQUICORD_DIRECTORY: join(BASE_DIR, "dist/desktop"),
                EQUICORD_DEV_INSTALL: "1"
            }
        });
    } catch {
        console.error("Something went wrong. Please check the logs above.");
    }
}

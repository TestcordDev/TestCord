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
import { chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { Readable } from "stream";
import { finished } from "stream/promises";
import { fileURLToPath } from "url";

const USER_AGENT = "TestCord (https://codeberg.org/Testcord/Testcord)";

const BASE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE_DIR = join(BASE_DIR, "dist", "Installer");

function getFilename() {
    switch (process.platform) {
        case "win32":
            return "Windows_Testcord_installer-rel_cli.exe";
        case "linux":
            return "Linux_Testcord_installer-rel_cli";
        default:
            throw new Error(
                `No TestCord installer exists for ${process.platform}. ` +
                "Use the GoofCord method (see GoofCordGuide.md) or build the installer from https://github.com/TestcordDev/Testcordinstaller"
            );
    }
}

async function ensureBinary() {
    const filename = getFilename();
    const outputFile = join(FILE_DIR, filename);

    mkdirSync(FILE_DIR, { recursive: true });

    // 1. If already in dist/Installer, use it directly
    if (existsSync(outputFile)) {
        return outputFile;
    }

    // 2. Check user's Downloads folder
    const userDownloads = join(homedir(), "Downloads", filename);
    if (existsSync(userDownloads)) {
        console.log(`Found ${filename} in Downloads, copying to ${FILE_DIR}...`);
        copyFileSync(userDownloads, outputFile);
        return outputFile;
    }

    // 3. Download from remote URL if configured or GitHub releases
    const downloadUrls = [
        process.env.TESTCORD_INSTALLER_URL,
        `https://github.com/TestcordDev/TestCord/releases/download/latest/${filename}`,
        `https://github.com/TestcordDev/Testcordinstaller/releases/download/latest/${filename}`
    ].filter(Boolean);

    console.log("Downloading " + filename);

    let lastError = null;
    for (const url of downloadUrls) {
        try {
            const res = await fetch(url, {
                headers: {
                    "User-Agent": USER_AGENT,
                    ...(process.env.GITHUB_TOKEN ? { "Authorization": `token ${process.env.GITHUB_TOKEN}` } : {})
                }
            });

            if (!res.ok) {
                lastError = new Error(`Failed to download installer from ${url}: ${res.status} ${res.statusText}`);
                continue;
            }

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

            console.log("Finished downloading!");
            return outputFile;
        } catch (err) {
            lastError = err;
        }
    }

    throw lastError || new Error(`Failed to acquire ${filename}. Please place it in ${FILE_DIR} or ~/Downloads`);
}

const installerBin = await ensureBinary();

console.log("Now running Installer...");

const argStart = process.argv.indexOf("--");
const args = argStart === -1 ? [] : process.argv.slice(argStart + 1);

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

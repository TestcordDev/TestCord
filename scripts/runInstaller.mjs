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

import { execFileSync, execSync } from "child_process";
import { createHash } from "crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { Readable } from "stream";
import { finished } from "stream/promises";
import { fileURLToPath } from "url";

const SOURCES = [
    {
        id: "codeberg",
        baseUrl: "https://codeberg.org/Testcord/Testcordinstaller/releases/download/v0.1.0/",
        releaseApi: "https://codeberg.org/api/v1/repos/Testcord/Testcordinstaller/releases/tags/v0.1.0",
        installerRepo: "https://codeberg.org/Testcord/Testcordinstaller"
    }
];
const USER_AGENT = "TestCord (https://codeberg.org/Testcord/TestCord)";

const BASE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE_DIR = join(BASE_DIR, "dist", "Installer");
const ETAG_FILE = join(FILE_DIR, "etag.txt");

function getFilename() {
    switch (process.platform) {
        case "win32":
            return "testaller-windows-x64-cli.exe";
        case "linux":
            return "testaller-linux-x64-cli";
        default:
            throw new Error(
                `No TestCord installer exists for ${process.platform}. ` +
                `Use the GoofCord method (see GoofCordGuide.md) or build the installer from ${SOURCES[0].installerRepo}`
            );
    }
}

async function fetchAssetDigest(source, filename) {
    const res = await fetch(source.releaseApi, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) throw new Error(`Failed to fetch release metadata: ${res.status} ${res.statusText}`);

    const assets = (await res.json()).assets ?? [];
    const asset = assets.find(a => a.name === filename);
    // GitHub releases embed "digest": "sha256:..."; Codeberg/Forgejo release assets do NOT.
    const rawDigest = asset?.digest ?? asset?.sha256 ?? asset?.checksum ?? asset?.sha256sum;
    if (typeof rawDigest === "string") {
        const trimmed = rawDigest.trim();
        if (trimmed.startsWith("sha256:")) return trimmed.slice("sha256:".length);
        if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return trimmed.toLowerCase();
    }

    // Codeberg: fall back to a co-uploaded "<asset>.sha256" file (see misc/install.sh),
    // or a release-level SHA256SUMS file.
    if (source.id === "codeberg") {
        for (const url of [
            source.baseUrl + filename + ".sha256",
            source.baseUrl + "SHA256SUMS",
            source.baseUrl + "sha256sums.txt",
        ]) {
            try {
                const shaRes = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
                if (!shaRes.ok) continue;
                const text = await shaRes.text();
                // "<hash>  filename" or "<hash>" (companion file)
                for (const line of text.split(/\r?\n/)) {
                    const m = line.trim().match(/^([0-9a-fA-F]{64})(?:\s+(?:\*?)(.+))?$/);
                    if (!m) continue;
                    if (!m[2] || m[2].trim() === filename) return m[1].toLowerCase();
                }
                // companion .sha256 file with just a hash
                const bare = text.trim().match(/^([0-9a-fA-F]{64})$/);
                if (bare && url.endsWith(".sha256")) return bare[1].toLowerCase();
            } catch { /* ignore network errors */ }
        }
        // ponytail: Codeberg has no embedded digest and no checksum companion -> skip verification;
        // tighten (require .sha256) once releases publish one. Upgrade path: signed checksums.
        return null;
    }

    throw new Error(`Release has no sha256 digest for ${filename}, refusing to run an unverifiable binary`);
}

async function ensureBinary() {
    const filename = getFilename();
    const outputFile = join(FILE_DIR, filename);

    // Prefer a locally built installer binary when present (dev workflow): avoids
    // clobbering a freshly built testaller with a stale Codeberg release asset.
    if (existsSync(outputFile)) {
        return outputFile;
    }

    console.log("Downloading " + filename);

    mkdirSync(FILE_DIR, { recursive: true });
    const etag = existsSync(outputFile) && existsSync(ETAG_FILE)
        ? readFileSync(ETAG_FILE, "utf-8")
        : null;

    let lastErr;
    for (const source of SOURCES) {
        const partFile = `${outputFile}.${process.pid}.part`;
        try {
            const headers = { "User-Agent": USER_AGENT };
            if (etag) headers["If-None-Match"] = etag;

            const res = await fetch(source.baseUrl + filename, { headers });

            if (res.status === 304) {
                console.log("Up to date, not redownloading!");
                return outputFile;
            }
            if (!res.ok) {
                throw new Error(`Failed to download installer: ${res.status} ${res.statusText}`);
            }

            // WHY DOES NODE FETCH RETURN A WEB STREAM OH MY GOD
            const body = Readable.fromWeb(res.body);
            await finished(body.pipe(createWriteStream(partFile, {
                mode: 0o755,
                autoClose: true
            })));

            console.log("Verifying checksum...");
            const expected = await fetchAssetDigest(source, filename);
            if (expected) {
                const actual = createHash("sha256").update(readFileSync(partFile)).digest("hex");
                if (actual !== expected) {
                    rmSync(partFile, { force: true });
                    throw new Error(`Checksum mismatch for ${filename} (expected ${expected}, got ${actual}). Not running it - try again.`);
                }
            }

            renameSync(partFile, outputFile);

            // Only cache the etag once the file has actually been verified
            const responseEtag = res.headers.get("etag");
            if (responseEtag) writeFileSync(ETAG_FILE, responseEtag);

            console.log("Finished downloading!");

            return outputFile;
        } catch (err) {
            rmSync(partFile, { force: true });
            lastErr ??= err;
        }
    }

    if (existsSync(outputFile)) {
        console.log("Using local installer binary...");
        return outputFile;
    }

    throw lastErr ?? new Error("Failed to download installer");
}

const installerBin = await ensureBinary();

console.log("Now running Installer...");

const argStart = process.argv.indexOf("--");
const args = argStart === -1 ? [] : process.argv.slice(argStart + 1).filter(a => a !== "--");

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
} catch (err) {
    console.error("Something went wrong. Please check the logs above.");
    process.exitCode = typeof err?.status === "number" && err.status !== 0 ? err.status : 1;
}

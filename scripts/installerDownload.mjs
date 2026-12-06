/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { endianness } from "node:os";
import { join, resolve } from "node:path";

const RELEASE_API = "https://git.testcord.dev/api/v4/projects/5/releases/permalink/latest";
const USER_AGENT = "TestCordInstallerLauncher (https://git.testcord.dev/testcord-devs/testcord)";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export function installerFilename(platform = process.platform, arch = process.arch, musl = false) {
    const os = { win32: "windows", darwin: "macos", linux: musl ? "linux-musl" : "linux" }[platform];
    const cpu = { x64: "x64", ia32: "x86", arm64: "arm64", arm: "armv7", riscv64: "riscv64", loong64: "loongarch64", ppc64: "powerpc64le", s390x: "s390x" }[arch];
    if (!os || !cpu || (platform !== "linux" && !["x64", "ia32", "arm64"].includes(arch)) || (platform === "darwin" && arch === "ia32"))
        throw new Error(`No Testaller CLI release for ${platform}/${arch}`);
    if (platform === "linux" && arch === "ppc64" && endianness() !== "LE")
        throw new Error("Testaller supports little-endian PPC64 only");
    return `testaller-${os}-${cpu}-cli${platform === "win32" ? ".exe" : ""}`;
}

async function get(url) {
    const response = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, "Cache-Control": "no-cache" },
        cache: "no-store",
        signal: AbortSignal.timeout(60_000)
    });
    if (!response.ok) throw new Error(`Installer download failed: ${response.status} ${response.statusText} (${url})`);
    return response;
}

function replaceFile(path, bytes) {
    const temporary = `${path}.${process.pid}.tmp`;
    let created = false;
    try {
        writeFileSync(temporary, bytes, { flag: "wx", mode: 0o755 });
        created = true;
        renameSync(temporary, path);
    } finally {
        if (created) rmSync(temporary, { force: true });
    }
}

export async function ensureInstaller(baseDir) {
    if (process.env.TESTCORD_INSTALLER_PATH) {
        const path = resolve(process.env.TESTCORD_INSTALLER_PATH);
        if (!statSync(path).isFile()) throw new Error(`TESTCORD_INSTALLER_PATH is not a file: ${path}`);
        console.log(`Using explicit installer override: ${path}`);
        if (process.platform !== "win32") chmodSync(path, 0o755);
        return path;
    }
    const musl = process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
    const filename = installerFilename(process.platform, process.arch, musl);
    const dir = join(baseDir, "dist", "Installer");
    mkdirSync(dir, { recursive: true });
    if (process.env.TESTCORD_INSTALLER_URL) {
        const path = join(dir, filename);
        const bytes = Buffer.from(await (await get(process.env.TESTCORD_INSTALLER_URL)).arrayBuffer());
        if (!bytes.length) throw new Error("Explicit installer URL returned an empty file");
        replaceFile(path, bytes);
        console.log(`Using explicit installer URL override: ${process.env.TESTCORD_INSTALLER_URL}`);
        return path;
    }

    // Existing dist files are a cache, not an implicit development override.
    // Resolve this invocation's release and checksum before reusing any binary.
    const release = await (await get(RELEASE_API)).json();
    if (!release || typeof release !== "object" || !Array.isArray(release.assets?.links))
        throw new Error("GitLab returned invalid installer release metadata");
    const assets = release.assets.links;
    const asset = name => {
        const match = assets.find(a => a.name === name);
        const url = match?.url || match?.direct_asset_url;
        if (!url || !/^https:\/\//.test(url)) throw new Error(`Installer release ${release.tag_name} has no HTTPS asset ${name}`);
        return url;
    };
    const sums = new Map((await (await get(asset("SHA256SUMS"))).text()).split(/\r?\n/)
        .map(line => line.match(/^([\da-f]{64})\s+\*?(.+)$/i)).filter(Boolean)
        .map(([, hash, name]) => [name, hash.toLowerCase()]));
    async function ensureAsset(name) {
        const expected = sums.get(name);
        if (!expected) throw new Error(`No SHA-256 for ${name}; refusing to run an unverified installer`);
        const path = join(dir, name);
        let cached = false;
        try { cached = statSync(path).isFile() && sha256(readFileSync(path)) === expected; } catch { /* no usable cache */ }
        if (!cached) {
            const bytes = Buffer.from(await (await get(asset(name))).arrayBuffer());
            if (sha256(bytes) !== expected) throw new Error(`SHA-256 mismatch for ${name}; previous cache preserved`);
            replaceFile(path, bytes);
        }
        if (process.platform !== "win32") chmodSync(path, 0o755);
        console.log(`${cached ? "Verified cached" : "Downloaded and verified"} ${name}: ${expected}`);
        return path;
    }
    console.log(`Installer release: ${release.tag_name} (${release.commit?.id || "unknown commit"})`);
    const path = await ensureAsset(filename);
    if (filename === "testaller-linux-x64-cli" && assets.some(a => a.name === "libtestcord_phoenix.so"))
        await ensureAsset("libtestcord_phoenix.so");
    if (existsSync(join(dir, "etag.txt"))) rmSync(join(dir, "etag.txt"));
    return path;
}

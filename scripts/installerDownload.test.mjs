/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ensureInstaller, installerFilename } from "./installerDownload.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), "testcord-installer-cache-"));
    const dir = join(root, "dist/Installer");
    mkdirSync(dir, { recursive: true });
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const key of ["TESTCORD_INSTALLER_PATH", "TESTCORD_INSTALLER_URL"]) {
        const value = process.env[key];
        delete process.env[key];
        t.after(() => value === undefined ? delete process.env[key] : process.env[key] = value);
    }
    return { root, dir };
}

function releaseServer(t, filename, { corrupt = false, metadataError = false } = {}) {
    const binary = Buffer.from("current release fixture, not an executable");
    const loader = Buffer.from("current Linux x64 payload fixture");
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls.push(String(url));
        assert.ok(options.signal);
        if (String(url).includes("/releases/permalink/latest")) {
            if (metadataError) throw new Error("fixture metadata unavailable");
            return Response.json({ tag_name: "latest", commit: { id: "current-source" }, assets: { links: [
                { name: filename, url: "https://example.invalid/binary" },
                { name: "libtestcord_phoenix.so", url: "https://example.invalid/loader" },
                { name: "SHA256SUMS", url: "https://example.invalid/checksums" }
            ] } });
        }
        if (url === "https://example.invalid/checksums")
            return new Response(`${digest(binary)}  ${filename}\n${digest(loader)}  libtestcord_phoenix.so\n`);
        if (url === "https://example.invalid/binary") return new Response(corrupt ? "corrupt fixture" : binary);
        if (url === "https://example.invalid/loader") return new Response(loader);
        throw new Error(`unexpected URL: ${url}`);
    });
    return { binary, loader, calls };
}

function hostName() {
    return installerFilename(process.platform, process.arch,
        process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime);
}

test("OS and architecture selection is exact and CLI-only", () => {
    for (const [os, arch, name] of [
        ["linux", "x64", "testaller-linux-x64-cli"],
        ["linux", "arm64", "testaller-linux-arm64-cli"],
        ["linux", "ia32", "testaller-linux-x86-cli"],
        ["linux", "arm", "testaller-linux-armv7-cli"],
        ["linux", "riscv64", "testaller-linux-riscv64-cli"],
        ["linux", "loong64", "testaller-linux-loongarch64-cli"],
        ["win32", "arm64", "testaller-windows-arm64-cli.exe"],
        ["darwin", "arm64", "testaller-macos-arm64-cli"]
    ]) assert.equal(installerFilename(os, arch), name);
    assert.equal(installerFilename("linux", "x64", true), "testaller-linux-musl-x64-cli");
    assert.throws(() => installerFilename("linux", "mips"), /No Testaller/);
    assert.throws(() => installerFilename("freebsd", "x64"), /No Testaller/);
});

test("stale executable and newer GUI never override the current CLI", async t => {
    const { root, dir } = fixture(t);
    const name = hostName();
    const server = releaseServer(t, name);
    writeFileSync(join(dir, name), Buffer.from("\x7fELF stale installer"));
    writeFileSync(join(dir, name.replace("-cli", "-gui")), Buffer.from("\x7fELF newer GUI"));
    writeFileSync(join(dir, "etag.txt"), "stale-etag");
    const selected = await ensureInstaller(root);
    assert.equal(selected, join(dir, name));
    assert.deepEqual(readFileSync(selected), server.binary);
    assert.ok(server.calls.some(url => url.includes("git.testcord.dev/api/v4/projects/5/")));
    assert.equal(existsSync(join(dir, "etag.txt")), false);
    if (name === "testaller-linux-x64-cli") assert.deepEqual(readFileSync(join(dir, "libtestcord_phoenix.so")), server.loader);
});

test("valid cache is reused only after checking current release checksums", async t => {
    const { root, dir } = fixture(t);
    const name = hostName();
    const server = releaseServer(t, name);
    writeFileSync(join(dir, name), server.binary);
    if (name === "testaller-linux-x64-cli") writeFileSync(join(dir, "libtestcord_phoenix.so"), server.loader);
    await ensureInstaller(root);
    assert.ok(server.calls.includes("https://example.invalid/checksums"));
    assert.ok(!server.calls.includes("https://example.invalid/binary"));
});

test("checksum failure preserves the previous file without running it", async t => {
    const { root, dir } = fixture(t);
    const name = hostName();
    const previous = Buffer.from("previous cache");
    writeFileSync(join(dir, name), previous);
    releaseServer(t, name, { corrupt: true });
    await assert.rejects(ensureInstaller(root), /SHA-256 mismatch/);
    assert.deepEqual(readFileSync(join(dir, name)), previous);
});

test("network failure cannot silently select an old implicit local installer", async t => {
    const { root, dir } = fixture(t);
    const name = hostName();
    writeFileSync(join(dir, name), Buffer.from("\x7fELF stale installer"));
    releaseServer(t, name, { metadataError: true });
    await assert.rejects(ensureInstaller(root), /metadata unavailable/);
});

test("explicit local development override still works offline", async t => {
    const { root, dir } = fixture(t);
    const local = join(dir, "explicit-development-installer");
    writeFileSync(local, "not executed by this unit test");
    process.env.TESTCORD_INSTALLER_PATH = local;
    t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected network request"); });
    assert.equal(await ensureInstaller(root), local);
});

test("malformed GitLab metadata is rejected", async t => {
    const { root } = fixture(t);
    t.mock.method(globalThis, "fetch", async () => Response.json("not a release object"));
    await assert.rejects(ensureInstaller(root), /invalid installer release metadata/);
});

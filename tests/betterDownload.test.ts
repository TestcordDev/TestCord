/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, realpath, rm, symlink, unlink } from "node:fs/promises";
import { isAbsolute, join, normalize, parse, relative, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

interface Item { url: string; filename: string; }
interface Result { saved: number; errors: string[]; }
interface NativeEvent { sender: { id: number; once(name: string, callback: () => void): void; }; }

async function harness(t: { after(callback: () => Promise<void>): void; }) {
    const tempRoot = process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? "", "Temp", "opencode") : process.env.TMPDIR ?? "/tmp";
    const temp = await mkdtemp(join(tempRoot, "better-download-test-"));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const root = join(temp, "downloads");
    const outside = join(temp, "outside");
    await mkdir(root);
    await mkdir(outside);
    const requests: { url: string; options: { allowedHosts: string[]; maxRedirects: number; signal: AbortSignal; }; }[] = [];
    let response = () => new Response("hello");
    const destroyed: (() => void)[] = [];
    const event = { sender: { id: 42, once: (_name: string, callback: () => void) => destroyed.push(callback) } };
    const sandbox = {
        NativeSettings: { store: { plugins: {} } },
        app: { getPath: () => root },
        dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [outside] }) },
        shell: { openPath: async () => "" },
        mkdir, open, realpath, unlink, isAbsolute, join, normalize, parse, relative, resolve, sep, Readable, Transform, pipeline,
        URL, Buffer, AbortSignal, AbortController,
        safeFetch: async (url: string, options: { allowedHosts: string[]; maxRedirects: number; signal: AbortSignal; }) => { requests.push({ url, options }); return response(); }
    };
    const source = readFileSync(new URL("../src/testcordplugins/betterDownload.desktop/native.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "")
        .replace("500 * 1024 * 1024", "8")
        + "\nglobalThis.native = { downloadFiles, pickFolder, openFolder, cancelDownloads };";
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source, { loader: "ts" }).code, sandbox);
    const native = (sandbox as typeof sandbox & { native: {
        downloadFiles(event: NativeEvent, dir: string, items: Item[]): Promise<Result>;
        pickFolder(event: NativeEvent, dir: string): Promise<{ dir: string | null; }>;
        openFolder(event: NativeEvent, dir: string): Promise<{ success: boolean; }>;
        cancelDownloads(event: NativeEvent): void;
    }; }).native;
    return { native, event, root, outside, requests, destroyed, response: (next: () => Response) => response = next };
}

test("Native downloads require an approved root and HTTPS Discord URLs", async t => {
    const h = await harness(t);
    const valid = { url: "https://cdn.discordapp.com/attachments/file.txt", filename: "file.txt" };
    assert.equal((await h.native.downloadFiles(h.event, h.outside, [valid])).saved, 0);
    assert.equal(h.requests.length, 0);
    assert.equal((await h.native.openFolder(h.event, h.outside)).success, false);
    assert.equal((await h.native.pickFolder(h.event, "")).dir, h.outside);
    assert.equal((await h.native.downloadFiles(h.event, h.outside, [valid])).saved, 1);
    assert.equal(h.requests[0].options.maxRedirects, 3);
    assert.ok(h.requests[0].options.allowedHosts.includes("cdn.discordapp.com"));
    for (const url of ["http://cdn.discordapp.com/file", "https://cdn.discordapp.com.evil.example/file", "https://127.0.0.1/file", "https://user@cdn.discordapp.com/file", "https://cdn.discordapp.com:444/file", "invalid"]) {
        const result = await h.native.downloadFiles(h.event, h.root, [{ ...valid, url }]);
        assert.equal(result.saved, 0);
        assert.ok(result.errors.every(error => !error.includes(h.root) && !error.includes(h.outside)));
    }
    assert.equal(h.requests.length, 1);
    assert.equal((await h.native.downloadFiles(h.event, h.root, Array.from({ length: 1001 }, () => valid))).saved, 0);
});

test("Filenames cannot escape the root, follow junctions, or overwrite existing files", async t => {
    const h = await harness(t);
    const url = "https://cdn.discordapp.com/file";
    const result = await h.native.downloadFiles(h.event, h.root, [{ url, filename: "../file.txt" }, { url, filename: "file.txt" }, { url, filename: "CON.txt" }]);
    assert.equal(result.saved, 3);
    assert.equal(await readFile(join(h.root, "file.txt"), "utf8"), "hello");
    assert.equal(await readFile(join(h.root, "file (1).txt"), "utf8"), "hello");
    assert.equal(await readFile(join(h.root, "_CON.txt"), "utf8"), "hello");
    await symlink(h.outside, join(h.root, "escape"), process.platform === "win32" ? "junction" : "dir");
    assert.equal((await h.native.downloadFiles(h.event, h.root, [{ url, filename: "escape/file.txt" }])).saved, 0);
    assert.equal((await readdir(h.outside)).length, 0);
});

test("Declared and streamed size caps remove partial downloads", async t => {
    const h = await harness(t);
    const item = { url: "https://cdn.discordapp.com/file", filename: "file.txt" };
    h.response(() => new Response("012345678", { headers: { "content-length": "9" } }));
    assert.equal((await h.native.downloadFiles(h.event, h.root, [item])).saved, 0);
    h.response(() => new Response("012345678"));
    assert.equal((await h.native.downloadFiles(h.event, h.root, [item])).saved, 0);
    assert.equal((await readdir(h.root)).length, 0);
    assert.equal(h.destroyed.length, 1);
});

test("Canceling a download removes partial files and does not cancel the next batch", async t => {
    const h = await harness(t);
    const fetched = new Promise<void>(resolve => h.response(() => { resolve(); return new Response("hello"); }));
    const items = [{ url: "https://cdn.discordapp.com/file", filename: "file.txt" }];
    const pending = h.native.downloadFiles(h.event, h.root, items);
    await fetched;
    h.native.cancelDownloads(h.event);
    assert.equal((await pending).saved, 0);
    assert.equal((await readdir(h.root)).length, 0);
    assert.equal((await h.native.downloadFiles(h.event, h.root, items)).saved, 1);
});

test("Media URL normalization preserves signed query parameters and rejects external URLs", () => {
    const source = readFileSync(new URL("../src/testcordplugins/betterDownload.desktop/media.ts", import.meta.url), "utf8")
        .replace(/^import .*;\r?\n/gm, "").replace(/^export /gm, "") + "\nglobalThis.media = { originalUrl, mediaFromUrl, applyTemplate };";
    const sandbox = {
        URL,
        parseUrl: (value: string) => { try { return new URL(value); } catch { return null; } },
        moment: () => ({ format: (format: string) => format === "YYYY-MM-DD" ? "2026-11-14" : "12-00-00" })
    };
    vm.createContext(sandbox);
    vm.runInContext(transformSync(source, { loader: "ts" }).code, sandbox);
    const media = (sandbox as typeof sandbox & { media: {
        originalUrl(url: string): string | null;
        mediaFromUrl(url: string): Item | null;
        applyTemplate(template: string, item: Item, source: { username: string; }, index: number): string;
    }; }).media;
    assert.equal(media.originalUrl("https://media.discordapp.net/attachments/a/b/file.png?ex=123&is=456&hm=abc&width=100"), "https://cdn.discordapp.com/attachments/a/b/file.png?ex=123&is=456&hm=abc");
    assert.equal(media.originalUrl("https://evil.example/file.png"), null);
    assert.equal(media.mediaFromUrl("https://cdn.discordapp.com/%ZZ.png")?.filename, "%ZZ.png");
    assert.equal(media.applyTemplate("{username}/{name}-{index}", { url: "", filename: "a.png" }, { username: "foo/bar" }, 0), "foo_bar/a-1.png");
});

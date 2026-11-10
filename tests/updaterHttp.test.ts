/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createPackage } from "@electron/asar";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import test, { TestContext } from "node:test";

import * as repo from "../src/shared/repo.ts";
import { loadNativeUpdater, temporaryDirectory } from "./updaterHarness.ts";

const oldHash = "a".repeat(40);
const nextHash = "b".repeat(40);

async function fixture(t: TestContext) {
    const root = await temporaryDirectory();
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const source = join(root, "source");
    await fs.mkdir(source);
    await fs.writeFile(join(source, "package.json"), '{"main":"patcher.js"}');
    await fs.writeFile(join(source, "patcher.js"), "module.exports = {};\n");
    await createPackage(source, join(root, "new.asar"));
    const archive = await fs.readFile(join(root, "new.asar"));
    const target = join(root, "desktop.asar");
    await fs.writeFile(target, "original install");
    const requests: string[] = [];
    const config = {
        hashes: [nextHash, nextHash],
        missing: new Set<number>(),
        downloads: [archive, archive],
        compareFails: false,
        renameFails: false,
        title: "Testcord main"
    };
    const updater = loadNativeUpdater("http", target, oldHash, {
        "@shared/repo": repo,
        "@shared/vencordUserAgent": { VENCORD_USER_AGENT: "Updater Test" },
        "@main/utils/http": {
            fetchJson: async (url: string) => {
                requests.push(url);
                if (url.includes("/compare/")) {
                    if (config.compareFails) throw new Error("Comparison unavailable");
                    return { commits: [] };
                }
                const index = repo.ORDERED_FORGES.findIndex(forge => url.startsWith(forge.apiBase));
                assert.ok(index >= 0);
                if (config.missing.has(index)) throw new Error("Release unavailable");
                return {
                    name: `${config.title} ${config.hashes[index]}`,
                    assets: [{
                        name: "desktop.asar",
                        browser_download_url: `https://download.invalid/${index}`,
                        size: archive.length,
                        digest: `sha256:${createHash("sha256").update(archive).digest("hex")}`
                    }]
                };
            },
            fetchBuffer: async (url: string) => {
                requests.push(url);
                return config.downloads[Number(url.split("/").pop())];
            }
        },
        "original-fs": {
            promises: {
                ...fs,
                rename: async (from: string, to: string) => {
                    if (config.renameFails) throw new Error("File is locked");
                    return fs.rename(from, to);
                }
            }
        }
    });
    return { root, target, archive, requests, config, updater };
}

test("packaged updates remain available when the comparison is empty or unavailable", async t => {
    const f = await fixture(t);
    for (const compareFails of [false, true]) {
        f.config.compareFails = compareFails;
        const result = await f.updater.check();
        assert.ok(result.ok);
        assert.equal(result.value.changes.length, 1);
        assert.equal(result.value.changes[0].hash, nextHash);
    }
    assert.ok(f.requests.some(url => url.endsWith(`/compare/${oldHash}...${nextHash}`)));
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("packaged branch selection uses its own release and installation is remembered before restart", async t => {
    const f = await fixture(t);
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.requests.some(url => url.endsWith("/releases/tags/dev2")));
    assert.ok(!f.requests.some(url => url.endsWith("/releases/tags/latest")));
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 0);
    const repeated = await f.updater.update("dev2");
    assert.ok(repeated.ok);
    assert.equal(repeated.value, "upToDate");
    assert.equal(f.requests.filter(url => url.startsWith("https://download.invalid")).length, 1);
});

test("a truncated download falls back only to a mirror of the same build", async t => {
    const f = await fixture(t);
    f.config.downloads[0] = f.archive.subarray(0, 16);
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.ok(f.requests.includes("https://download.invalid/1"));
});

test("a stale mirror cannot replace a failed download with a different version", async t => {
    const f = await fixture(t);
    f.config.downloads[0] = Buffer.from("Bad gateway");
    f.config.hashes[1] = oldHash;
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.includes("https://download.invalid/1"));
});

test("checksum failures preserve the current installation", async t => {
    const f = await fixture(t);
    const corrupt = Buffer.from(f.archive);
    corrupt[corrupt.length - 1] ^= 1;
    f.config.downloads = [corrupt, corrupt];
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("locked installations survive replacement failures and can be retried", async t => {
    const f = await fixture(t);
    f.config.renameFails = true;
    const failed = await f.updater.update();
    assert.equal(failed.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!(await fs.readdir(f.root)).some(name => name.endsWith(".tmp")));
    f.config.renameFails = false;
    const retried = await f.updater.update();
    assert.ok(retried.ok);
    assert.equal(retried.value, "updated");
});

test("unpublished branches report an error rather than claiming to be up to date", async t => {
    const f = await fixture(t);
    f.config.missing = new Set([0, 1]);
    const check = await f.updater.check("dev");
    assert.equal(check.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

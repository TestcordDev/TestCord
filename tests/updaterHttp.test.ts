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
    const commits: { id: string; author_name: string; message: string; }[] = [];
    const buildCommit = "c".repeat(40);
    const assetUrl = "https://git.testcord.dev/testcord-devs/testcord-builds/-/raw/latest/desktop.asar";
    const downloadUrl = assetUrl.replace("/raw/latest/", `/raw/${buildCommit}/`);
    const config = {
        hash: nextHash,
        releaseMissing: false,
        download: archive,
        assetUrl,
        metadataSize: archive.length,
        metadataDigest: createHash("sha256").update(archive).digest("hex"),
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
                assert.ok(url.startsWith(repo.TESTCORD_API_BASE));
                if (url.includes("/repository/compare?")) {
                    if (config.compareFails) throw new Error("Comparison unavailable");
                    return { commits };
                }
                if (config.releaseMissing) throw new Error("Release unavailable");
                return {
                    name: `${config.title} ${config.hash}`,
                    assets: { links: [{
                        name: "desktop.asar",
                        url: config.assetUrl,
                        direct_asset_url: config.assetUrl
                    }] }
                };
            },
            checkedFetch: async (url: string, options: RequestInit) => {
                requests.push(url);
                assert.equal(options.method, "HEAD");
                assert.equal(url, "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftestcord-builds/repository/files/desktop.asar?ref=latest");
                return { headers: new Headers({
                    "x-gitlab-size": String(config.metadataSize),
                    "x-gitlab-content-sha256": config.metadataDigest,
                    "x-gitlab-commit-id": buildCommit
                }) };
            },
            fetchBuffer: async (url: string) => {
                requests.push(url);
                assert.equal(url, downloadUrl);
                return config.download;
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
    return { root, target, archive, requests, config, updater, downloadUrl, commits };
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
    assert.ok(f.requests.includes(`${repo.TESTCORD_API_BASE}/repository/compare?from=${oldHash}&to=${nextHash}&straight=true`));
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("packaged branch selection uses its own release and installation is remembered before restart", async t => {
    const f = await fixture(t);
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.requests.some(url => url.endsWith("/releases/dev2")));
    assert.ok(!f.requests.some(url => url.endsWith("/releases/latest")));
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 0);
    const repeated = await f.updater.update("dev2");
    assert.ok(repeated.ok);
    assert.equal(repeated.value, "upToDate");
    assert.equal(f.requests.filter(url => url === f.downloadUrl).length, 1);
});

test("a truncated GitLab download preserves the current installation", async t => {
    const f = await fixture(t);
    f.config.download = f.archive.subarray(0, 16);
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.some(url => /codeberg\.org|api\.github\.com/.test(url)));
});

test("release assets outside Testcord GitLab cannot replace the installation", async t => {
    const f = await fixture(t);
    f.config.assetUrl = "https://other.invalid/testcord-devs/testcord-builds/-/raw/latest/desktop.asar";
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.includes(f.downloadUrl));
});

test("checksum failures preserve the current installation", async t => {
    const f = await fixture(t);
    const corrupt = Buffer.from(f.archive);
    corrupt[corrupt.length - 1] ^= 1;
    f.config.download = corrupt;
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
    f.config.releaseMissing = true;
    const check = await f.updater.check("dev");
    assert.equal(check.ok, false);
    if (!check.ok) assert.match(check.error.message, /dev release on Testcord GitLab/);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.some(url => /codeberg\.org|api\.github\.com/.test(url)));
});

test("missing GitLab integrity metadata blocks the download", async t => {
    const f = await fixture(t);
    f.config.metadataDigest = "";
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.includes(f.downloadUrl));
});

test("GitLab release checks use the migrated repository", async t => {
    const f = await fixture(t);
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.equal(f.requests[0], "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftestcord/releases/latest");
    assert.ok(!f.requests.some(url => /codeberg\.org|api\.github\.com/.test(url)));
});

test("GitLab comparisons provide the commit hash, author and first message line", async t => {
    const f = await fixture(t);
    f.commits.push({ id: nextHash, author_name: "Testcord", message: "Fix updater\nMore details" });
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.deepEqual(Array.from(check.value.changes, commit => ({ ...commit })), [{ hash: nextHash, author: "Testcord", message: "Fix updater" }]);
});

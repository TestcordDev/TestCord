/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import * as repo from "../src/shared/repo.ts";
import { loadNativeUpdater, temporaryDirectory } from "./updaterHarness.ts";

const execute = promisify(execFile);
const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Updater Test",
    GIT_AUTHOR_EMAIL: "updater@example.invalid",
    GIT_COMMITTER_NAME: "Updater Test",
    GIT_COMMITTER_EMAIL: "updater@example.invalid"
};

async function git(cwd: string, ...args: string[]) {
    const result = await execute("git", ["-c", "commit.gpgsign=false", ...args], { cwd, env: gitEnv });
    return result.stdout.trim();
}

async function fixture(t: TestContext, shallow = false) {
    const root = await temporaryDirectory();
    t.after(() => rm(root, { recursive: true, force: true }));
    const remote = join(root, "remote");
    const local = join(root, "local");
    await mkdir(join(remote, "scripts/build"), { recursive: true });
    await writeFile(join(remote, "scripts/build/build.mjs"), "export {};\n");
    await writeFile(join(remote, "package.json"), '{"name":"fixture"}\n');
    await git(remote, "init", "-b", "main");
    await git(remote, "add", ".");
    await git(remote, "commit", "-m", "Initial version");
    const hash = await git(remote, "rev-parse", "HEAD");
    await git(root, "clone", ...(shallow ? ["--depth=1"] : []), pathToFileURL(remote).href, local);
    const commands: string[][] = [];
    let originUrl: string | undefined;
    const updater = loadNativeUpdater("git", join(local, "dist/desktop"), hash, {
        "@shared/repo": repo,
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (file: string, args: string[], opts: Record<string, unknown>) => {
                    commands.push([file, ...args]);
                    if (file === "git") {
                        if (originUrl !== undefined && args[0] === "remote") return { stdout: originUrl, stderr: "" };
                        if (originUrl !== undefined && args[0] === "fetch") return { stdout: "", stderr: "" };
                        return execute(file, args, opts);
                    }
                    return { stdout: "", stderr: "" };
                }
            })
        }
    });
    async function publish(branch = "main") {
        if (branch !== "main") await git(remote, "checkout", "-b", branch);
        await writeFile(join(remote, "package.json"), `{"name":"updated-${branch}"}\n`);
        await git(remote, "add", ".");
        await git(remote, "commit", "-m", `Update ${branch}`);
        return git(remote, "rev-parse", "HEAD");
    }
    return { local, hash, updater, commands, publish, setOrigin: (url: string) => { originUrl = url; } };
}

test("a shallow source install can switch to a newly fetched branch", async t => {
    const f = await fixture(t, true);
    const next = await f.publish("dev");
    const check = await f.updater.check("dev");
    assert.ok(check.ok);
    assert.equal(check.value.diverged, false);
    assert.ok(check.value.changes.length > 0);
    const result = await f.updater.update("dev");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.equal(await git(f.local, "branch", "--show-current"), "dev");
    assert.equal(await git(f.local, "rev-parse", "HEAD"), next);
});

test("missing branches fail instead of using stale refs or a different repository", async t => {
    const f = await fixture(t);
    await git(f.local, "update-ref", "refs/remotes/origin/dev2", f.hash);
    const result = await f.updater.check("dev2");
    assert.equal(result.ok, false);
    assert.equal(await git(f.local, "rev-parse", "HEAD"), f.hash);
    const fetches = f.commands.filter(args => args.includes("fetch"));
    assert.equal(fetches.length, 1);
    assert.ok(fetches[0].includes("origin"));
    assert.ok(fetches[0].includes("+refs/heads/dev2:refs/remotes/origin/dev2"));
});

test("tracked local edits are preserved during source updates", async t => {
    const f = await fixture(t);
    await f.publish();
    await writeFile(join(f.local, "package.json"), "local edits\n");
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "diverged");
    assert.equal(await readFile(join(f.local, "package.json"), "utf8"), "local edits\n");
    assert.equal(await git(f.local, "rev-parse", "HEAD"), f.hash);
});

test("official source installs fetch GitLab even with a legacy origin", async t => {
    const f = await fixture(t);
    for (const origin of [
        "https://codeberg.org/Testcord/TestCord.git",
        "git@github.com:TestcordDev/TestCord.git",
        "https://git.testcord.dev/testcord-devs/testcord.git",
        "http://localhost:8080/testcord-devs/testcord.git"
    ]) {
        f.setOrigin(origin);
        const check = await f.updater.check();
        assert.ok(check.ok);
        const fetch = f.commands.filter(args => args.includes("fetch")).at(-1);
        assert.ok(fetch);
        assert.ok(fetch.includes("https://git.testcord.dev/testcord-devs/testcord.git"));
        assert.ok(!fetch.some(arg => /codeberg\.org|github\.com/.test(arg)));
    }
});

test("official repository and commit links point at GitLab", () => {
    assert.equal(repo.normalizeGitRemoteToUrl(), "https://git.testcord.dev/testcord-devs/testcord");
    assert.equal(repo.normalizeGitRemoteToUrl("https://codeberg.org/Testcord/TestCord.git"), repo.TESTCORD_REPO_URL);
    assert.equal(repo.getRepoCommitUrl("123456789"), "https://git.testcord.dev/testcord-devs/testcord/-/commit/123456789");
    assert.equal(repo.getRepoSourceUrl("src/utils/updater.ts"), "https://git.testcord.dev/testcord-devs/testcord/-/tree/main/src/utils/updater.ts");
    assert.equal(repo.normalizeGitRemoteToUrl("https://github.com/custom/fork.git"), "https://github.com/custom/fork");
});

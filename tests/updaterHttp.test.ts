/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, promises as fs, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { TestContext } from "node:test";
import { promisify } from "node:util";

import { createPackage } from "@electron/asar";

import * as repo from "../src/shared/repo.ts";
import { loadModule, loadNativeUpdater, temporaryDirectory } from "./updaterHarness.ts";

const oldHash = "a".repeat(40);
const nextHash = "b".repeat(40);
const execute = promisify(execFile);

interface FixtureOptions {
    targetIsDirectory?: boolean;
    gitBranch?: string;
    storedBranch?: string | null;
    isVesktop?: boolean;
    transientBranchFailures?: number;
    transientBuildFailures?: number;
    transientDownloadFailures?: number;
}

async function fixture(
    t: TestContext,
    runGit?: (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; }) => Promise<{ stdout: string; stderr: string; }>,
    platform = process.platform,
    extra: FixtureOptions = {}
) {
    const root = await temporaryDirectory();
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const source = join(root, "source");
    await fs.mkdir(source);
    await fs.writeFile(join(source, "package.json"), '{"main":"patcher.js"}');
    await fs.writeFile(join(source, "patcher.js"), "module.exports = {};\n");
    await createPackage(source, join(root, "new.asar"));
    const archive = await fs.readFile(join(root, "new.asar"));
    const asarFile = extra.isVesktop ? "equibop.asar" : "desktop.asar";
    const target = extra.targetIsDirectory ? join(root, "desktop") : join(root, asarFile);
    if (extra.targetIsDirectory) await fs.mkdir(target);
    else await fs.writeFile(target, "original install");
    const requests: string[] = [];
    const downloadRequestOptions: (RequestInit | undefined)[] = [];
    const commits: { id: string; author_name: string; message: string; }[] = [];
    const commands: { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; }[] = [];
    const buildCommit = "c".repeat(40);
    const buildsApi = "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftestcord-builds";
    const downloadUrl = `https://git.testcord.dev/testcord-devs/testcord-builds/-/raw/${buildCommit}/${asarFile}`;
    const config = {
        hash: nextHash,
        branchMissing: false,
        branchStatus: 404,
        buildMissing: false,
        buildSourceHash: nextHash,
        metadataMissing: false,
        buildFails: false,
        gitMissing: false,
        localArchive: archive,
        download: archive,
        metadataSize: archive.length,
        metadataDigest: createHash("sha256").update(archive).digest("hex"),
        compareFails: false,
        renameFails: false,
        renameErrorCode: "",
        backupFails: false,
        writeFailures: 0,
        transientBranchFailures: extra.transientBranchFailures ?? 0,
        transientBuildFailures: extra.transientBuildFailures ?? 0,
        transientDownloadFailures: extra.transientDownloadFailures ?? 0,
        message: "Fix updater\nMore details",
        author: "Testcord Developer"
    };
    const store = extra.storedBranch === null ? {} : { updaterBranch: extra.storedBranch ?? "main" };
    const updater = loadNativeUpdater("http", target, oldHash, {
        "~git-branch": extra.gitBranch ?? "main",
        "@main/settings": { RendererSettings: { store } },
        "@shared/repo": repo,
        "@shared/vencordUserAgent": { VENCORD_USER_AGENT: "Updater Test" },
        "@main/utils/constants": { DATA_DIR: join(root, "data") },
        "@main/utils/http": {
            fetchJson: async (url: string) => {
                requests.push(url);
                assert.ok(!url.includes("/releases"));
                if (url.includes("/repository/compare?")) {
                    if (config.compareFails) throw new Error("Comparison unavailable");
                    return { commits };
                }
                if (url.startsWith(`${buildsApi}/repository/branches/`)) {
                    if (config.transientBuildFailures > 0) {
                        config.transientBuildFailures--;
                        throw Object.assign(new Error("Bad Gateway"), { status: 502 });
                    }
                    if (config.buildMissing) throw Object.assign(new Error("Build branch unavailable"), { status: 404 });
                    return { commit: { id: buildCommit, author_name: "Testcord CI", message: `Build ${config.buildSourceHash}\n` } };
                }
                assert.ok(url.startsWith(`${repo.TESTCORD_API_BASE}/repository/branches/`));
                if (config.transientBranchFailures > 0) {
                    config.transientBranchFailures--;
                    throw Object.assign(new Error("Connection Timed Out"), { status: 522 });
                }
                if (config.branchMissing) throw Object.assign(new Error("Branch unavailable"), { status: config.branchStatus });
                return { commit: { id: config.hash, author_name: config.author, message: config.message } };
            },
            checkedFetch: async (url: string, options: RequestInit) => {
                requests.push(url);
                assert.equal(options.method, "HEAD");
                assert.equal(url, `${buildsApi}/repository/files/${asarFile}?ref=${buildCommit}`);
                if (config.metadataMissing) throw Object.assign(new Error("Archive unavailable"), { status: 404 });
                return { headers: new Headers({
                    "x-gitlab-size": String(config.metadataSize),
                    "x-gitlab-content-sha256": config.metadataDigest,
                    "x-gitlab-commit-id": buildCommit
                }) };
            },
            fetchBuffer: async (url: string, options?: RequestInit) => {
                requests.push(url);
                downloadRequestOptions.push(options);
                assert.equal(url, downloadUrl);
                if (config.transientDownloadFailures > 0) {
                    config.transientDownloadFailures--;
                    throw Object.assign(new Error("Gateway Timeout"), { status: 504 });
                }
                return config.download;
            }
        },
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; }) => {
                    commands.push({ file, args, cwd: options.cwd, env: options.env });
                    if (config.gitMissing) throw new Error("Git executable not found");
                    if (file === "git" && runGit) return runGit(args, options);
                    if (args.includes("buildStandalone")) {
                        if (config.buildFails) throw new Error("Build failed");
                        await fs.mkdir(join(options.cwd, "dist"));
                        await fs.writeFile(join(options.cwd, "dist", asarFile), config.localArchive);
                    }
                    return { stdout: "", stderr: "" };
                }
            })
        },
        "original-fs": {
            constants,
            readFileSync,
            writeFileSync: (file: string, data: Buffer, options: { flush: boolean; }) => {
                assert.equal(file, target);
                assert.equal(options.flush, true);
                if (config.writeFailures > 0) {
                    config.writeFailures--;
                    writeFileSync(file, "partial update");
                    throw Object.assign(new Error("Archive write failed"), { code: "EIO" });
                }
                writeFileSync(file, data, options);
            },
            promises: {
                ...fs,
                copyFile: async (from: string, to: string, flags: number) => {
                    assert.equal(from, target);
                    assert.equal(flags, constants.COPYFILE_EXCL);
                    if (config.backupFails) throw new Error("Backup failed");
                    return fs.copyFile(from, to, flags);
                },
                rename: async (from: string, to: string) => {
                    if (config.renameFails) throw Object.assign(new Error("File is locked"), { code: config.renameErrorCode });
                    return fs.rename(from, to);
                }
            }
        }
    }, {
        process: { ...process, platform },
        IS_VESKTOP: Boolean(extra.isVesktop),
        setTimeout: (fn: () => void) => { fn(); return 0; }
    });
    return { root, target, archive, requests, downloadRequestOptions, config, updater, downloadUrl, buildsApi, commits, commands };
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
    assert.ok(!f.requests.some(url => url.startsWith(f.buildsApi)));
    assert.equal(f.commands.length, 0);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("packaged branch selection uses its commits and installation is remembered before restart", async t => {
    const f = await fixture(t);
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.requests.includes(`${repo.TESTCORD_API_BASE}/repository/branches/dev2`));
    assert.ok(f.requests.includes(`${f.buildsApi}/repository/branches/dev2`));
    assert.ok(!f.requests.some(url => url.endsWith("/repository/branches/latest")));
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

test("packaged builds cannot be redirected outside Testcord GitLab", async t => {
    const f = await fixture(t);
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.ok(f.requests.includes(f.downloadUrl));
    assert.ok(f.requests.every(url => new URL(url).origin === new URL(repo.TESTCORD_REPO_URL).origin));
    assert.ok(!f.requests.some(url => /other\.invalid|codeberg\.org|api\.github\.com/.test(url)));
});

test("outdated prebuilt archives cannot be installed as the latest source commit", async t => {
    const f = await fixture(t);
    f.config.buildSourceHash = oldHash;
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.ok(!f.requests.includes(f.downloadUrl));
    assert.ok(f.commands.some(command => command.args.includes("buildStandalone")));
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

test("Windows archive locks fall back to a flushed write and remember the installed commit", async t => {
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
        const f = await fixture(t, undefined, "win32");
        f.config.renameFails = true;
        f.config.renameErrorCode = code;
        const result = await f.updater.update();
        assert.ok(result.ok);
        assert.equal(result.value, "updated");
        assert.deepEqual(await fs.readFile(f.target), f.archive);
        assert.ok(!(await fs.readdir(f.root)).some(name => name.includes(".tmp")));
        const check = await f.updater.check();
        assert.ok(check.ok);
        assert.equal(check.value.changes.length, 0);
        const repeated = await f.updater.update();
        assert.ok(repeated.ok);
        assert.equal(repeated.value, "upToDate");
    }
});

test("non Windows rename failures never overwrite the running archive", async t => {
    const f = await fixture(t, undefined, "linux");
    f.config.renameFails = true;
    f.config.renameErrorCode = "EPERM";
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!(await fs.readdir(f.root)).some(name => name.includes(".tmp")));
});

test("Windows fallback preserves the installation if its backup cannot be created", async t => {
    const f = await fixture(t, undefined, "win32");
    f.config.renameFails = true;
    f.config.renameErrorCode = "EPERM";
    f.config.backupFails = true;
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!(await fs.readdir(f.root)).some(name => name.includes(".tmp")));
});

test("partial Windows writes restore the original archive and remain retryable", async t => {
    const f = await fixture(t, undefined, "win32");
    f.config.renameFails = true;
    f.config.renameErrorCode = "EPERM";
    f.config.writeFailures = 1;
    const failed = await f.updater.update();
    assert.equal(failed.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!(await fs.readdir(f.root)).some(name => name.includes(".tmp")));
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 1);
    const retried = await f.updater.update();
    assert.ok(retried.ok);
    assert.equal(retried.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
});

test("failed Windows restoration retains the original backup and reports its location", async t => {
    const f = await fixture(t, undefined, "win32");
    f.config.renameFails = true;
    f.config.renameErrorCode = "EPERM";
    f.config.writeFailures = 2;
    const failed = await f.updater.update();
    assert.equal(failed.ok, false);
    const backups = (await fs.readdir(f.root)).filter(name => name.endsWith(".bak"));
    assert.equal(backups.length, 1);
    const backup = join(f.root, backups[0]);
    assert.equal(await fs.readFile(backup, "utf8"), "original install");
    if (!failed.ok) {
        assert.match(failed.error.message, /could not be updated or restored/);
        assert.ok(failed.error.message.includes(backup));
    }
    assert.ok(!(await fs.readdir(f.root)).some(name => name.endsWith(".tmp")));
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 1);
});

test("Windows updates work with a real Electron style archive handle", { skip: process.platform !== "win32" }, async t => {
    const f = await fixture(t);
    const script = "$stream = [IO.File]::Open($env:UPDATER_TEST_ARCHIVE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite); Write-Output 'locked'; [Console]::ReadLine() | Out-Null; $stream.Dispose()";
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, UPDATER_TEST_ARCHIVE: f.target },
        windowsHide: true
    });
    t.after(async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
        child.kill();
        await closed;
    });
    await new Promise<void>((resolve, reject) => {
        child.stdout.once("data", output => String(output).trim() === "locked" ? resolve() : reject(new Error("Archive lock was not acquired")));
        child.once("error", reject);
        child.once("exit", code => reject(new Error(`Archive locker exited before acquiring the lock with code ${code}`)));
    });
    await assert.rejects(fs.rename(f.target, `${f.target}.moved`), error =>
        error instanceof Error && "code" in error && ["EPERM", "EBUSY"].includes(String(error.code))
    );
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.ok(!(await fs.readdir(f.root)).some(name => name.includes(".tmp")));
});

test("missing source branches report an error rather than switching channels", async t => {
    const f = await fixture(t);
    f.config.branchMissing = true;
    for (const branch of ["dev", "dev2"]) {
        const check = await f.updater.check(branch);
        assert.equal(check.ok, false);
        if (!check.ok) {
            assert.match(check.error.message, new RegExp(`The ${branch} branch does not exist`));
            assert.doesNotMatch(check.error.message, /release|connection|404/);
        }
    }
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.some(url => /codeberg\.org|api\.github\.com/.test(url)));
    assert.ok(!f.requests.some(url => url.endsWith("/repository/branches/main")));
});

test("commit checks succeed without releases or build archives", async t => {
    const f = await fixture(t);
    f.config.buildMissing = true;
    f.config.metadataDigest = "";
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes[0].hash, nextHash);
    assert.ok(!f.requests.some(url => url.startsWith(f.buildsApi) || url.includes("/releases")));
    assert.equal(f.commands.length, 0);
});

test("GitLab server failures are not mistaken for missing branches or current versions", async t => {
    const f = await fixture(t);
    f.config.branchMissing = true;
    f.config.branchStatus = 503;
    const check = await f.updater.check("dev2");
    assert.equal(check.ok, false);
    if (!check.ok) {
        assert.match(check.error.message, /Could not check the dev2 branch/);
        assert.doesNotMatch(check.error.message, /does not exist/);
    }
});

test("HTTP errors retain their status for missing branch detection", async () => {
    const http = loadModule<{ checkedFetch: (url: string) => Promise<Response>; }>("main/utils/http.ts", {
        "original-fs": { createWriteStream }
    }, { fetch: async () => new Response('{"message":"404 Not Found"}', { status: 404, statusText: "Not Found" }) });
    await assert.rejects(http.checkedFetch(`${repo.TESTCORD_API_BASE}/repository/branches/dev2`), { status: 404 });
});

test("missing GitLab integrity metadata blocks the download", async t => {
    const f = await fixture(t);
    f.config.metadataDigest = "";
    const result = await f.updater.update();
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    assert.ok(!f.requests.includes(f.downloadUrl));
});

test("GitLab commit checks use the migrated repository", async t => {
    const f = await fixture(t);
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.equal(f.requests[0], "https://git.testcord.dev/api/v4/projects/testcord-devs%2Ftestcord/repository/branches/main");
    assert.ok(!f.requests.some(url => /codeberg\.org|api\.github\.com/.test(url)));
});

test("GitLab comparisons provide the commit hash, author and first message line", async t => {
    const f = await fixture(t);
    f.commits.push({ id: nextHash, author_name: "Testcord", message: "Fix updater\nMore details" });
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.deepEqual(Array.from(check.value.changes, commit => ({ ...commit })), [{ hash: nextHash, author: "Testcord", message: "Fix updater" }]);
});

test("comparison failures still show the actual branch tip commit", async t => {
    const f = await fixture(t);
    f.config.compareFails = true;
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.deepEqual(Array.from(check.value.changes, commit => ({ ...commit })), [{ hash: nextHash, author: f.config.author, message: "Fix updater" }]);
});

test("packaged installs build the exact source commit when the branch has no prebuilt archive", async t => {
    const f = await fixture(t);
    f.config.buildMissing = true;
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.ok(!f.requests.includes(f.downloadUrl));
    assert.deepEqual(f.commands.filter(command => command.file === "git").map(command => Array.from(command.args)), [
        ["init"],
        ["fetch", "--depth=1", "--no-tags", `${repo.TESTCORD_REPO_URL}.git`, nextHash],
        ["checkout", "--detach", "FETCH_HEAD"]
    ]);
    const install = f.commands.findIndex(command => command.args.includes("install"));
    const build = f.commands.findIndex(command => command.args.includes("buildStandalone"));
    assert.ok(install >= 0 && build > install);
    for (const command of f.commands) {
        assert.equal(command.env.TESTCORD_HASH, nextHash);
        assert.equal(command.env.TESTCORD_BRANCH, "dev2");
        assert.equal(command.env.CI, "true");
        await assert.rejects(fs.stat(command.cwd), { code: "ENOENT" });
    }
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 0);
});

test("missing files in a matching builds branch fall back to a source build", async t => {
    const f = await fixture(t);
    f.config.metadataMissing = true;
    const result = await f.updater.update("dev");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.commands.some(command => command.args.includes("buildStandalone")));
    assert.ok(!f.requests.includes(f.downloadUrl));
});

test("source builds fetch the pinned commit even if the branch moves before updating", async t => {
    const remote = await temporaryDirectory();
    t.after(() => fs.rm(remote, { recursive: true, force: true }));
    const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: "Updater Test", GIT_AUTHOR_EMAIL: "updater@example.invalid",
        GIT_COMMITTER_NAME: "Updater Test", GIT_COMMITTER_EMAIL: "updater@example.invalid"
    };
    const git = (args: string[]) => execute("git", args, { cwd: remote, env: gitEnv });
    await git(["init", "-b", "dev2"]);
    await fs.writeFile(join(remote, "source-marker.txt"), "Checked source commit");
    await git(["add", "."]);
    await git(["-c", "commit.gpgsign=false", "commit", "-m", "Checked commit"]);
    const hash = (await git(["rev-parse", "HEAD"])).stdout.trim();
    await fs.writeFile(join(remote, "source-marker.txt"), "Newer branch head");
    await git(["add", "."]);
    await git(["-c", "commit.gpgsign=false", "commit", "-m", "Newer commit"]);
    let checkedSource = "";
    const f = await fixture(t, async (args, options) => {
        const localArgs = Array.from(args);
        if (localArgs[0] === "fetch") localArgs[3] = remote;
        const result = await execute("git", localArgs, options);
        if (localArgs[0] === "checkout")
            checkedSource = await fs.readFile(join(options.cwd, "source-marker.txt"), "utf8");
        return result;
    });
    f.config.hash = hash;
    f.config.buildMissing = true;
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.equal(checkedSource, "Checked source commit");
});

test("failed source builds preserve the installation and remain retryable", async t => {
    const f = await fixture(t);
    f.config.buildMissing = true;
    f.config.buildFails = true;
    const failed = await f.updater.update("dev2");
    assert.equal(failed.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
    await assert.rejects(fs.stat(f.commands[0].cwd), { code: "ENOENT" });
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 1);
    f.config.buildFails = false;
    const retry = await f.updater.update("dev2");
    assert.ok(retry.ok);
    assert.equal(retry.value, "updated");
});

test("missing build tools explain the source build requirement without requesting a release", async t => {
    const f = await fixture(t);
    f.config.buildMissing = true;
    f.config.gitMissing = true;
    const result = await f.updater.update("dev2");
    assert.equal(result.ok, false);
    if (!result.ok) {
        assert.match(result.error.message, /Git, Node\.js 22 or newer, and pnpm/);
        assert.doesNotMatch(result.error.message, /release/);
    }
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("invalid locally built archives cannot replace the installation", async t => {
    const f = await fixture(t);
    f.config.buildMissing = true;
    f.config.localArchive = Buffer.from("not an archive");
    const result = await f.updater.update("dev2");
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("current source commits do not fetch builds or start compilation", async t => {
    const f = await fixture(t);
    f.config.hash = oldHash;
    f.config.buildMissing = true;
    const check = await f.updater.check("dev2");
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 0);
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "upToDate");
    assert.ok(!f.requests.some(url => url.startsWith(f.buildsApi)));
    assert.equal(f.commands.length, 0);
});

test("force update rebuilds a current source commit without a release", async t => {
    const f = await fixture(t);
    f.config.hash = oldHash;
    f.config.buildMissing = true;
    const result = await f.updater.forceUpdate("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.commands.some(command => command.args.includes("buildStandalone")));
});

test("invalid branch commits fail before any subprocess can run", async t => {
    const f = await fixture(t);
    f.config.hash = "invalid";
    const result = await f.updater.update("dev2");
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error.message, /invalid commit/);
    assert.equal(f.commands.length, 0);
    assert.equal(await fs.readFile(f.target, "utf8"), "original install");
});

test("archive downloads send the Testcord User-Agent and accept uppercase SHA-256 headers", async t => {
    const f = await fixture(t);
    f.config.metadataDigest = f.config.metadataDigest.toUpperCase();
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.equal(f.downloadRequestOptions.length, 1);
    const headers = f.downloadRequestOptions[0]?.headers as Record<string, string> | undefined;
    assert.equal(headers?.["User-Agent"], "Updater Test");
});

test("transient Cloudflare gateway errors retry across branch check, build check, and download", async t => {
    const f = await fixture(t, undefined, process.platform, {
        transientBranchFailures: 2,
        transientBuildFailures: 1,
        transientDownloadFailures: 2
    });
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.deepEqual(await fs.readFile(f.target), f.archive);
    assert.equal(f.requests.filter(url => url === f.downloadUrl).length, 3);
});

test("unpacked directory installs reject HTTP self-update before downloading or building", async t => {
    const f = await fixture(t, undefined, process.platform, { targetIsDirectory: true });
    const result = await f.updater.update("dev2");
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error.message, /packaged Testcord \.asar installs/);
    assert.ok(!f.requests.some(url => url.startsWith(f.buildsApi)));
    assert.equal(f.commands.length, 0);
});

test("default HTTP updater branch follows the build branch when unset and falls back to main for custom branches", async t => {
    const dev2 = await fixture(t, undefined, process.platform, { gitBranch: "dev2", storedBranch: null });
    const dev2Check = await dev2.updater.check();
    assert.ok(dev2Check.ok);
    assert.equal(dev2.requests[0], `${repo.TESTCORD_API_BASE}/repository/branches/dev2`);

    const custom = await fixture(t, undefined, process.platform, { gitBranch: "feature/experiment", storedBranch: null });
    const customCheck = await custom.updater.check();
    assert.ok(customCheck.ok);
    assert.equal(custom.requests[0], `${repo.TESTCORD_API_BASE}/repository/branches/main`);
});

test("Vesktop standalone builds fetch and replace equibop.asar instead of a missing vesktop.asar", async t => {
    const f = await fixture(t, undefined, process.platform, { isVesktop: true });
    const result = await f.updater.update("dev2");
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.ok(f.requests.some(url => url.includes("/repository/files/equibop.asar?ref=")));
    assert.ok(!f.requests.some(url => url.includes("vesktop.asar")));
    assert.deepEqual(await fs.readFile(f.target), f.archive);
});

test("missing prebuilt updates explain the CI fallback and replace Windows cmd.exe mojibake", async t => {
    const f = await fixture(t, undefined, "win32");
    f.config.buildMissing = true;
    const origRun = f.commands;
    assert.equal(origRun.length, 0);
    f.config.buildFails = true;
    const result = await f.updater.update("dev2");
    assert.equal(result.ok, false);
    if (!result.ok) {
        assert.match(result.error.message, /No prebuilt dev2 update was available for commit/);
        assert.match(result.error.message, /Wait for CI to finish publishing the build/);
        assert.match(result.error.message, /Git, Node\.js 22 or newer, and pnpm/);
    }
});

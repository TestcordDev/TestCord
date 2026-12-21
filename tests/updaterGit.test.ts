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
import { loadModule, loadNativeUpdater, temporaryDirectory } from "./updaterHarness.ts";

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
    let buildAction: () => Promise<void> = async () => undefined;
    const restart = (builtHash = hash) => loadNativeUpdater("git", join(local, "dist/desktop"), builtHash, {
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
                    if (args.includes("build")) await buildAction();
                    return { stdout: "", stderr: "" };
                }
            })
        }
    });
    const updater = restart();
    async function publish(branch = "main") {
        if (branch !== "main") await git(remote, "checkout", "-b", branch);
        await writeFile(join(remote, "package.json"), `{"name":"updated-${branch}"}\n`);
        await git(remote, "add", ".");
        await git(remote, "commit", "-m", `Update ${branch}`);
        return git(remote, "rev-parse", "HEAD");
    }
    return { remote, local, hash, updater, commands, publish, restart, setBuild: (action: () => Promise<void>) => { buildAction = action; }, setOrigin: (url: string) => { originUrl = url; } };
}

test("source updates install dependencies before building and do not rebuild twice", async t => {
    const f = await fixture(t);
    const next = await f.publish();
    await writeFile(join(f.local, "personal-notes.txt"), "Keep this file");
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    assert.equal(await git(f.local, "rev-parse", "HEAD"), next);
    assert.equal(await readFile(join(f.local, "personal-notes.txt"), "utf8"), "Keep this file");
    const subprocesses = f.commands.filter(([file]) => file !== "git");
    assert.equal(subprocesses.length, 2);
    assert.ok(subprocesses[0].includes("install"));
    assert.ok(subprocesses[0].includes("--frozen-lockfile"));
    assert.ok(subprocesses[1].includes("build"));
    assert.ok((await f.updater.rebuild()).ok);
    assert.equal(f.commands.filter(([file]) => file !== "git").length, 2);
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 0);
});

test("a failed build remains available and retries even after HEAD has advanced", async t => {
    const f = await fixture(t);
    const next = await f.publish();
    f.setBuild(async () => { throw new Error("Build failed"); });
    const failed = await f.updater.update();
    assert.equal(failed.ok, false);
    assert.equal(await git(f.local, "rev-parse", "HEAD"), next);
    const check = await f.updater.check();
    assert.ok(check.ok);
    assert.ok(check.value.changes.length > 0);
    f.setBuild(async () => undefined);
    const retried = await f.updater.update();
    assert.ok(retried.ok);
    assert.equal(retried.value, "updated");
    assert.equal(f.commands.filter(args => args.includes("build")).length, 2);
});

test("checks wait for the complete pull and build transaction", async t => {
    const f = await fixture(t);
    await f.publish();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    f.setBuild(async () => {
        entered.resolve();
        await release.promise;
    });
    const update = f.updater.update();
    await entered.promise;
    const count = f.commands.length;
    const check = f.updater.check();
    await Promise.resolve();
    assert.equal(f.commands.length, count);
    release.resolve();
    assert.ok((await update).ok);
    const result = await check;
    assert.ok(result.ok);
    assert.equal(result.value.changes.length, 0);
});

test("a partially written build stays retryable after restarting on the new main bundle", async t => {
    const f = await fixture(t);
    const next = await f.publish();
    f.setBuild(async () => { throw new Error("Renderer build failed after main was written"); });
    assert.equal((await f.updater.update()).ok, false);
    const restarted = f.restart(next);
    const check = await restarted.check();
    assert.ok(check.ok);
    assert.ok(check.value.changes.length > 0);
    f.setBuild(async () => undefined);
    const result = await restarted.update();
    assert.ok(result.ok);
    assert.equal(result.value, "updated");
    await assert.rejects(readFile(join(f.local, "dist/.updater-pending-build")), { code: "ENOENT" });
});

test("a shallow single-branch install can switch to a newly fetched branch", async t => {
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

test("tracked local edits are preserved and reported as divergence", async t => {
    const f = await fixture(t);
    await f.publish();
    await writeFile(join(f.local, "package.json"), "local edits\n");
    const result = await f.updater.update();
    assert.ok(result.ok);
    assert.equal(result.value, "diverged");
    assert.equal(await readFile(join(f.local, "package.json"), "utf8"), "local edits\n");
    assert.equal(await git(f.local, "rev-parse", "HEAD"), f.hash);
    assert.equal(f.commands.filter(([file]) => file !== "git").length, 0);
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

test("official plugin links use GitHub while other repository links stay on GitLab", () => {
    assert.equal(repo.normalizeGitRemoteToUrl(), "https://git.testcord.dev/testcord-devs/testcord");
    assert.equal(repo.normalizeGitRemoteToUrl("https://codeberg.org/Testcord/TestCord.git"), repo.TESTCORD_REPO_URL);
    assert.equal(repo.getRepoCommitUrl("123456789"), "https://git.testcord.dev/testcord-devs/testcord/-/commit/123456789");
    assert.equal(repo.getRepoSourceUrl("src/utils/updater.ts"), "https://git.testcord.dev/testcord-devs/testcord/-/tree/main/src/utils/updater.ts");
    assert.equal(repo.getRepoSourceUrl("src/testcordplugins/TestcordHelper", "http://localhost:8080/testcord-devs/testcord.git"), "https://github.com/TestcordDev/TestCord/tree/main/src/testcordplugins/TestcordHelper");
    assert.equal(repo.getRepoSourceUrl("src/plugins/example", "https://github.com/custom/fork.git"), "https://github.com/custom/fork/tree/main/src/plugins/example");
    assert.equal(repo.normalizeGitRemoteToUrl("https://github.com/custom/fork.git"), "https://github.com/custom/fork");
});

test("default git updater branch follows the build branch when no branch setting is stored", async t => {
    const f = await fixture(t);
    const dev2Hash = await f.publish("dev2");
    const updater = loadNativeUpdater("git", join(f.local, "dist/desktop"), f.hash, {
        "~git-branch": "dev2",
        "@main/settings": { RendererSettings: { store: {} } },
        "@shared/repo": repo,
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (file: string, args: string[], opts: Record<string, unknown>) => {
                    if (file === "git") return execute(file, args, opts);
                    return { stdout: "", stderr: "" };
                }
            })
        }
    });
    const check = await updater.check();
    assert.ok(check.ok);
    assert.equal(check.value.changes.length, 1);
    assert.ok(dev2Hash.startsWith(check.value.changes[0].hash));
});

test("macOS build PATH falls back to Homebrew if the login shell fails and leaves Linux PATH untouched", async () => {
    const env = { PATH: "/usr/bin:/bin" };
    const shells: string[] = [];
    const load = (platform: string) => loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        os: { homedir: () => "/Users/Example", userInfo: () => ({ shell: "/bin/zsh" }) },
        fs: { existsSync: () => false },
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (shell: string) => {
                    shells.push(shell);
                    throw new Error("Login shell did not respond");
                }
            })
        }
    }, { process: { platform, env } });
    assert.equal((await load("linux").getBuildEnv()).PATH, env.PATH);
    assert.deepEqual(shells, []);
    const entries = (await load("darwin").getBuildEnv()).PATH?.split(":") ?? [];
    assert.deepEqual(shells, ["/bin/zsh"]);
    assert.deepEqual(entries.slice(0, 4), ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]);
});

test("macOS builds use the login shell's Node and pnpm paths from a GUI launch", async () => {
    const home = "/Users/Example";
    const nodeBin = `${home}/Developer Tools/node/bin`;
    const pnpmBin = `${home}/Developer Tools/pnpm`;
    const env = { SHELL: "/opt/homebrew/bin/fish", PATH: "/usr/bin:/bin" };
    let shellCalls = 0;
    const { getBuildEnv } = loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        fs: { existsSync: () => false },
        os: { homedir: () => home },
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (shell: string, args: string[], options: { cwd: string; timeout: number; }) => {
                    shellCalls++;
                    assert.equal(shell, env.SHELL);
                    assert.equal(args[0], "-ilc");
                    assert.equal(options.cwd, home);
                    assert.ok(options.timeout > 0);
                    return { stdout: `Shell greeting\n\0${nodeBin}:${pnpmBin}::.:bin:/usr/bin:${nodeBin}\0\nGoodbye\n`, stderr: "" };
                }
            })
        }
    }, { process: { platform: "darwin", env } });
    const first = await getBuildEnv();
    assert.deepEqual(first.PATH?.split(":"), [nodeBin, pnpmBin, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
    assert.equal((await getBuildEnv()).PATH, first.PATH);
    assert.equal(shellCalls, 1);
    assert.equal(env.PATH, "/usr/bin:/bin");
});

test("Windows build environment finds Git in a custom installation missing from Discord's Path", async () => {
    const env = { Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" };
    const install = "D:\\Developer Tools\\Git";
    const { getBuildEnv } = loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        fs: { existsSync: (file: string) => file === `${install}\\cmd\\git.exe` },
        child_process: {
            execFile: Object.assign(() => undefined, {
                [promisify.custom]: async (file: string, args: string[]) => {
                    assert.equal(file, "C:\\Windows\\System32\\reg.exe");
                    assert.deepEqual(Array.from(args), ["query", "HKCU\\SOFTWARE\\GitForWindows", "/v", "InstallPath"]);
                    return { stdout: `\r\nHKEY_CURRENT_USER\\SOFTWARE\\GitForWindows\r\n    InstallPath    REG_SZ    ${install}\r\n`, stderr: "" };
                }
            })
        }
    }, { process: { platform: "win32", env } });

    assert.deepEqual({ ...await getBuildEnv() }, { ...env, Path: `${env.Path};${install}\\cmd` });
    assert.equal(env.Path, "C:\\Windows\\System32");
});

test("Windows build environment preserves Git already on Path and falls back to a standard install", async () => {
    const env = { Path: '"D:\\Tools\\Git\\cmd"', LOCALAPPDATA: "C:\\Users\\Example\\AppData\\Local" };
    const fallback = `${env.LOCALAPPDATA}\\Programs\\Git\\cmd`;
    const files = new Set(["D:\\Tools\\Git\\cmd\\git.exe", `${fallback}\\git.exe`]);
    const { getBuildEnv } = loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        fs: { existsSync: (file: string) => files.has(file) }
    }, { process: { platform: "win32", env } });

    assert.equal((await getBuildEnv()).Path, env.Path);
    files.delete("D:\\Tools\\Git\\cmd\\git.exe");
    assert.equal((await getBuildEnv()).Path, `${env.Path};${fallback}`);
    files.clear();
    assert.equal((await getBuildEnv()).Path, env.Path);
});

test("Windows build environment discovers Node.js and pnpm in standard locations and prefers pnpm.exe directly", async () => {
    const env = {
        Path: "C:\\Windows\\System32;D:\\Tools\\Git\\cmd",
        ProgramFiles: "C:\\Program Files",
        LOCALAPPDATA: "C:\\Users\\Example\\AppData\\Local",
        APPDATA: "C:\\Users\\Example\\AppData\\Roaming"
    };
    const files = new Set([
        "D:\\Tools\\Git\\cmd\\git.exe",
        "C:\\Program Files\\nodejs\\node.exe",
        "C:\\Users\\Example\\AppData\\Local\\pnpm\\pnpm.exe"
    ]);
    const { getBuildEnv, getPnpmCommand } = loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        fs: { existsSync: (file: string) => files.has(file) }
    }, { process: { platform: "win32", env } });

    const resolved = await getBuildEnv();
    assert.equal(
        resolved.Path,
        `${env.Path};C:\\Program Files\\nodejs;C:\\Users\\Example\\AppData\\Local\\pnpm`
    );
    const exeCmd = getPnpmCommand(resolved);
    assert.deepEqual({ file: exeCmd.file, prefix: Array.from(exeCmd.prefix) }, {
        file: "C:\\Users\\Example\\AppData\\Local\\pnpm\\pnpm.exe",
        prefix: []
    });

    files.delete("C:\\Users\\Example\\AppData\\Local\\pnpm\\pnpm.exe");
    files.add("C:\\Users\\Example\\AppData\\Roaming\\npm\\pnpm.cmd");
    const cmdResolved = await getBuildEnv();
    assert.equal(
        cmdResolved.Path,
        `${env.Path};C:\\Program Files\\nodejs;C:\\Users\\Example\\AppData\\Roaming\\npm`
    );
    const batchCmd = getPnpmCommand(cmdResolved);
    assert.deepEqual({ file: batchCmd.file, prefix: Array.from(batchCmd.prefix) }, {
        file: "cmd.exe",
        prefix: ["/d", "/s", "/c", "pnpm"]
    });
});

test("Windows build error formatter replaces localized cmd.exe mojibake with actionable messages", () => {
    const files = new Set<string>();
    const env = { Path: "C:\\Windows\\System32;C:\\Program Files\\nodejs" };
    const { formatWindowsBuildError } = loadModule<typeof import("../src/main/updater/common.ts")>("main/updater/common.ts", {
        fs: { existsSync: (file: string) => files.has(file) }
    }, { process: { platform: "win32", env } });

    const mojibakeErr = Object.assign(
        new Error("Command failed: cmd.exe /d /s /c pnpm install --frozen-lockfile\n'pnpm' \uFFFDAR\uFFFD}h..."),
        { code: 1, cmd: "cmd.exe /d /s /c pnpm install --frozen-lockfile", stderr: "'pnpm' \uFFFDAR\uFFFD}h..." }
    );

    const missingPnpm = formatWindowsBuildError(mojibakeErr, env);
    assert.ok(missingPnpm);
    assert.match(missingPnpm.message, /pnpm was not found on PATH/);
    assert.ok(!missingPnpm.message.includes("\uFFFD"));

    files.add("C:\\Program Files\\nodejs\\pnpm.cmd");
    const missingNode = formatWindowsBuildError(mojibakeErr, env);
    assert.ok(missingNode);
    assert.match(missingNode.message, /Node\.js was not found on PATH/);

    files.add("C:\\Program Files\\nodejs\\node.exe");
    const genericMojibake = formatWindowsBuildError(mojibakeErr, env);
    assert.ok(genericMojibake);
    assert.match(genericMojibake.message, /exit code 1/);
    assert.ok(!genericMojibake.message.includes("\uFFFD"));
});

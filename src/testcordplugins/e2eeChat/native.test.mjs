/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test src/testcordplugins/e2eeChat/native.test.mjs
// Requires /usr/bin/python3, the installed SimpleX core below, and network access.
// Electron safeStorage is a FIXTURE ONLY: this is NOT live OS-keyring proof.
// All subprocesses, Python, framing, files, encrypted databases and SimpleX are real.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const PYTHON = "/usr/bin/python3";
const SIMPLEX = "/opt/simplex/lib/app/resources/libsimplex.so";
const SCRATCH = "/home/x2b/.hermes/cache/scratch";
const ALICE = "111111111111111111", BOB = "222222222222222222";
const FIXTURE = "FIXTURE-ONLY-NOT-OS-KEYRING:";
const bundle = (await build({
    entryPoints: [join(here, "native.ts")], bundle: true, write: false,
    platform: "node", format: "cjs", logLevel: "silent",
    plugins: [{ name: "isolated-electron-and-script-imports", setup(b) {
        b.onResolve({ filter: /^(electron|@main\/utils\/constants)$/ }, args => ({ path: args.path, namespace: "fixture" }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ loader: "js", contents: args.path === "electron"
            ? "export const app=fixture.app, dialog=fixture.dialog, safeStorage=fixture.safeStorage;"
            : "export const DATA_DIR=fixture.root;" }));
        b.onResolve({ filter: /^file:\/\// }, args => ({ path: join(dirname(args.importer), args.path.slice(7).split("?")[0]), namespace: "script" }));
        b.onLoad({ filter: /.*/, namespace: "script" }, args => ({ contents: readFileSync(args.path, "utf8"), loader: "text" }));
    } }],
})).outputFiles[0].text;

function peer(root, ownerId) {
    const fixture = {
        root,
        app: { once() {} },
        dialog: { async showOpenDialog() { throw Error("GUI access forbidden in seam test"); } },
        safeStorage: {
            isEncryptionAvailable: () => true,
            getSelectedStorageBackend: () => "fixture-only-not-live-keyring",
            encryptString: value => Buffer.from(FIXTURE + value),
            decryptString: bytes => {
                assert.equal(bytes.subarray(0, FIXTURE.length).toString(), FIXTURE, "expected only a disposable keyring fixture");
                return bytes.subarray(FIXTURE.length).toString();
            },
        },
    };
    const module = { exports: {} };
    // No child_process/fs/python/core mocks: require resolves the actual Node modules.
    runInNewContext(bundle, { fixture, module, exports: module.exports, require, Buffer, process, setTimeout, clearTimeout });
    const api = module.exports;
    return {
        api, root: join(root, "e2eeChat", ownerId), ownerId,
        start: () => api.start(null, { ownerId, pythonPath: PYTHON, simplexBinary: SIMPLEX, cwtchLibrary: "", torPath: "" }),
        call: (action, payload = {}) => api.call(null, action, { ownerId, provider: "simplex", ...payload }),
    };
}

function children(pid) {
    try {
        return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ESRCH") return [];
        throw error;
    }
}
function sidecarPid(peer) {
    const found = children(process.pid).filter(pid => {
        try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(join(peer.root, "server.py")); }
        catch (error) { if (error.code === "ENOENT" || error.code === "ESRCH") return false; throw error; }
    });
    assert.equal(found.length, 1, "exactly one real owned Python sidecar must exist");
    const argv = readFileSync(`/proc/${found[0]}/cmdline`, "utf8").split("\0");
    assert.equal(argv[0], realpathSync(PYTHON));
    assert.equal(argv.includes("--stdio"), true, "sidecar must use private stdio, not a GUI");
    return found[0];
}
function descendants(pid) {
    return children(pid).flatMap(child => [child, ...descendants(child)]);
}
async function eventually(read, predicate, label, timeout = 45_000) {
    const until = Date.now() + timeout;
    do {
        const value = await read();
        if (predicate(value)) return value;
        await delay(250);
    } while (Date.now() < until);
    assert.fail(`${label} did not complete within ${timeout}ms (provider data redacted)`);
}
async function rejected(promise, label) {
    const result = await promise;
    assert.equal(typeof result.error, "string", `${label} must return an error (provider data redacted)`);
}

// Bounded external-network seam, not an offline unit test. Never log addresses or keys.
test("native -> framed Python -> REAL SimpleX; FIXTURE keyring, NOT live keyring proof", { timeout: 300_000 }, async t => {
    assert.equal(existsSync(PYTHON), true, "required system Python is missing");
    assert.equal(existsSync(SIMPLEX), true, "required installed SimpleX core is missing");
    mkdirSync(SCRATCH, { recursive: true });
    const disposable = mkdtempSync(join(SCRATCH, "e2ee-native-seam-"));
    const a = peer(join(disposable, "alice"), ALICE);
    const b = peer(join(disposable, "bob"), BOB);
    const peers = [a, b];
    const owned = new Set();
    t.after(async () => {
        // Record only descendants of the two owned sidecars, never unrelated processes.
        for (const p of peers) {
            for (const pid of children(process.pid)) {
                try {
                    if (readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(join(p.root, "server.py"))) {
                        owned.add(pid);
                        for (const child of descendants(pid)) owned.add(child);
                    }
                } catch (error) { if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error; }
            }
        }
        try {
            await Promise.all(peers.map(p => p.api.stop(null)));
            await eventually(async () => [...owned].filter(pid => existsSync(`/proc/${pid}`)), remaining => remaining.length === 0, "owned process reaping", 5_000);
        } finally {
            // Last-resort cleanup is not a passing teardown assertion.
            for (const pid of owned) {
                if (existsSync(`/proc/${pid}`)) {
                    try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
                }
            }
            rmSync(disposable, { recursive: true, force: true });
        }
    });
    t.diagnostic("Electron safeStorage uses disposable FIXTURE-ONLY storage; no live OS keyring or user accounts are accessed.");

    await t.test("detect, real stdio startup, isolated owners, and native validation", async () => {
        for (const p of peers) {
            assert.equal(p.api.detect(null, "simplex", { simplexBinary: SIMPLEX, cwtchLibrary: "" }).detected, true);
            assert.equal((await p.start()).ok, true, "real sidecar failed startup");
            const pid = sidecarPid(p);
            owned.add(pid);
            assert.equal((await p.start()).ok, true);
            assert.equal(sidecarPid(p), pid, "same-owner start must be idempotent");
            assert.equal((await p.call("detect")).detected, true, "server-side detect failed");
            assert.equal((await p.call("status")).connected, false);
            await rejected(p.call("status", { ownerId: "333333333333333333" }), "owner mismatch");
            await rejected(p.call("unknown"), "unknown action");
            await rejected(p.call("status", { provider: "unknown" }), "unknown provider");
            for (const text of ["", "  ", null, "x".repeat(10_001), "é".repeat(5_001)]) {
                await rejected(p.call("send", { conversationId: "1", text }), "malformed send");
            }
            await rejected(p.call("connect", { options: { name: "\n" } }), "server-side malformed name");
            assert.equal((await p.call("status")).connected, false, "invalid input must not initialize a provider");
            assert.equal(statSync(p.root).mode & 0o777, 0o700);
            for (const script of ["server.py", "simplex.py", "cwtch.py"]) {
                assert.equal(readFileSync(join(p.root, script)).equals(readFileSync(join(here, "sidecar", script))), true, "bundled script differs from production");
            }
        }
        assert.notEqual(sidecarPid(a), sidecarPid(b), "two VM module contexts must own independent processes");
    });

    await t.test("connect both accounts to the installed SimpleX library", async () => {
        const results = await Promise.all([a.call("connect", { options: { name: "seamAlice" } }), b.call("connect", { options: { name: "seamBob" } })]);
        for (let i = 0; i < peers.length; i++) {
            assert.equal(results[i].connected, true, `peer ${i + 1}: real SimpleX connect failed`);
            assert.equal((await peers[i].call("status")).connected, true);
            const maps = readFileSync(`/proc/${sidecarPid(peers[i])}/maps`, "utf8");
            assert.equal(maps.includes(realpathSync(SIMPLEX)), true, "Python must load the real installed libsimplex.so");
            assert.equal(statSync(join(peers[i].root, "simplex.secret")).mode & 0o777, 0o600);
        }
    });

    let aid, bid;
    await t.test("real reusable addresses, open, and exact contacts at both peers", async () => {
        const [aa, ba] = await Promise.all([a.call("address"), b.call("address")]);
        for (const response of [aa, ba]) {
            assert.equal(typeof response.address, "string", "real SimpleX address generation failed (address redacted)");
            assert.equal(response.address.length > 20, true);
        }
        assert.equal(aa.address !== ba.address, true, "disposable accounts must have distinct addresses");
        await rejected(a.call("open", { address: "https://example.invalid/not-simplex" }), "server-side malformed address");
        const opened = await a.call("open", { address: ba.address });
        assert.equal(typeof opened.conversationId, "string", "real SimpleX open failed (address redacted)");
        aid = opened.conversationId;
        const bc = await eventually(() => b.call("contacts"), result => result.contacts?.some(c => c.name === "seamAlice" && c.connected), "peer contact acceptance", 60_000);
        bid = bc.contacts.find(c => c.name === "seamAlice" && c.connected).conversationId;
        const ac = await a.call("contacts");
        assert.equal(ac.contacts?.some(c => c.conversationId === aid && c.name === "seamBob" && c.connected), true);
        assert.equal((await a.call("open", { localId: aid })).conversationId, aid);
        await rejected(a.call("send", { conversationId: "1; /help", text: "must not send" }), "server-side malformed contact");
        await rejected(a.call("history", { conversationId: aid, limit: true }), "server-side malformed limit");
        await rejected(b.call("open", { localId: "999999999" }), "unknown local contact");
    });

    await t.test("send both ways; receiving history and poll events prove delivery, not just ACK", async () => {
        assert.equal(typeof aid, "string", "address/open prerequisite failed");
        assert.equal(typeof bid, "string", "peer contact prerequisite failed");
        const ab = `native-seam-a-${randomUUID()}`, ba = `native-seam-b-${randomUUID()}`;
        assert.equal((await a.call("send", { conversationId: aid, text: ab })).ok, true, "A send was not confirmed");
        await eventually(() => b.call("history", { conversationId: bid }), r => r.messages?.some(m => m.text === ab && m.outgoing === false), "B receiving history");
        assert.equal((await b.call("send", { conversationId: bid, text: ba })).ok, true, "B send was not confirmed");
        await eventually(() => a.call("history", { conversationId: aid }), r => r.messages?.some(m => m.text === ba && m.outgoing === false), "A receiving history");
        for (const [p, cid, sent, received] of [[a, aid, ab, ba], [b, bid, ba, ab]]) {
            const history = await p.call("history", { conversationId: cid });
            assert.equal(history.messages?.some(m => m.text === sent && m.outgoing === true), true, "outgoing history missing");
            assert.equal(history.messages?.some(m => m.text === received && m.outgoing === false), true, "receiving history missing");
            await eventually(() => p.call("poll_all", { provider: "all" }), r => r.messages?.simplex?.messages?.some(m => m.text === received && m.conversationId === cid), "real receive polling");
        }
    });

    await t.test("disconnect, native stop, and all owned processes reaped", async () => {
        for (const p of peers) {
            assert.equal((await p.call("disconnect")).ok, true);
            assert.equal((await p.call("status")).connected, false);
        }
        await Promise.all(peers.map(p => p.api.stop(null)));
        await eventually(async () => [...owned].filter(pid => existsSync(`/proc/${pid}`)), remaining => remaining.length === 0, "owned process reaping", 5_000);
        for (const p of peers) await rejected(p.call("status"), "call after stop");
    });
});

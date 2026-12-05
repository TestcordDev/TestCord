/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = "/home/x2b/.hermes/cache/scratch/e2ee-native-lifecycle";
const bundle = (await build({ entryPoints: [join(here, "native.ts")], bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent", plugins: [{ name: "native-lifecycle-fixtures", setup(b) {
    b.onResolve({ filter: /^(electron|child_process|@main\/utils\/constants)$/ }, args => ({ path: args.path, namespace: "fixture" }));
    b.onLoad({ filter: /.*/, namespace: "fixture" }, args => ({ loader: "js", contents: {
        electron: "export const app=fixture.app, dialog=fixture.dialog, safeStorage=fixture.safeStorage;",
        child_process: "export const spawn=(...args)=>fixture.spawn(...args);",
        "@main/utils/constants": "export const DATA_DIR=fixture.root;",
    }[args.path] }));
    b.onResolve({ filter: /^file:\/\// }, args => ({ path: join(dirname(args.importer), args.path.slice(7).split("?")[0]), namespace: "script" }));
    b.onLoad({ filter: /.*/, namespace: "script" }, () => ({ contents: "# test fixture source\n", loader: "text" }));
} }] })).outputFiles[0].text;
function frame(value) {
    const data = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(4); header.writeUInt32BE(data.length);
    return Buffer.concat([header, data]);
}
function fixture() {
    const children = [];
    const f = {
        root, children, app: { once() {} }, dialog: {},
        safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "fixture", encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
        spawn() {
            const proc = new EventEmitter();
            proc.exitCode = null; proc.signalCode = null;
            proc.stdout = new PassThrough();
            proc.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
            proc.kill = () => {
                setTimeout(() => { proc.exitCode = 0; proc.signalCode = "SIGTERM"; proc.emit("exit", 0, "SIGTERM"); }, 80);
                return true;
            };
            children.push(proc);
            setImmediate(() => proc.stdout.write(frame({ ready: true, ownerId: "111111111111111111" })));
            return proc;
        },
    };
    const module = { exports: {} };
    runInNewContext(bundle, { fixture: f, module, exports: module.exports, require: createRequire(import.meta.url), Buffer, process, setTimeout, clearTimeout });
    return { fixture: f, api: module.exports };
}

test("external stop during provider replacement cancels the queued native start", { timeout: 10_000 }, async () => {
    const { fixture: f, api } = fixture();
    const base = { ownerId: "111111111111111111", pythonPath: "/usr/bin/python3", simplexBinary: "/opt/simplex/lib/app/resources/libsimplex.so", cwtchLibrary: "/usr/lib/cwtch/libCwtch.so", torPath: "/usr/bin/tor" };
    assert.equal((await api.start(null, base)).ok, true);
    assert.equal(f.children.length, 1);
    const replacing = api.start(null, { ...base, torPath: "/usr/local/bin/tor" });
    await delay(5);
    const stopping = api.stop(null);
    const [result] = await Promise.all([replacing, stopping]);
    assert.equal(f.children.length, 1, "cancelled start spawned a replacement sidecar");
    assert.equal(typeof result.error, "string");
    await delay(100);
    assert.equal(f.children[0].exitCode, 0);
});

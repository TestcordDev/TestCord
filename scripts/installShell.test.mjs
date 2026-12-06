/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../misc/install.sh", import.meta.url));
const cli = Buffer.from("#!/bin/sh\nprintf 'fixture CLI: %s\\n' \"$*\"\n");
const loader = Buffer.from("fixture native-loader payload, never loaded");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture(t, { os = "Linux", cpu = "x86_64", libc = "glibc", filename = "testaller-linux-x64-cli", mode = "ok" } = {}) {
    const root = mkdtempSync(join(tmpdir(), "testcord-shell-installer-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, "bin");
    const cache = join(root, "cache/testcord/Installer");
    mkdirSync(bin);
    mkdirSync(cache, { recursive: true });
    const fixtureCli = join(root, "cli");
    const fixtureLoader = join(root, "loader");
    const sums = join(root, "SHA256SUMS");
    const trace = join(root, "requests");
    const sudo = join(root, "sudo-called");
    writeFileSync(fixtureCli, cli);
    writeFileSync(fixtureLoader, loader);
    writeFileSync(sums, `${hash(cli)}  ${filename}\n${hash(loader)}  libtestcord_phoenix.so\n`);
    const executable = (name, text) => writeFileSync(join(bin, name), `#!/bin/bash\nset -eu\n${text}\n`, { mode: 0o755 });
    executable("id", "printf '1000\\n'");
    executable("uname", `case \"$1\" in -s) printf '%s\\n' '${os}';; -m) printf '%s\\n' '${cpu}';; esac`);
    executable("ldd", `printf '%s\\n' '${libc}'`);
    executable("sudo", "printf '%s\\n' \"$*\" > \"$FIXTURE_SUDO\"; exec \"$@\"");
    executable("curl", `
url=""; output=""; effective=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        https://*) url=$1; shift;;
        -o) output=$2; shift 2;;
        -w) effective=true; shift 2;;
        --proto|--proto-redir|--connect-timeout|--max-time|--retry|-H|-A) shift 2;;
        *) shift;;
    esac
done
printf '%s\\n' "$url" >> "$FIXTURE_TRACE"
case "$url" in
    */permalink/latest/downloads/SHA256SUMS)
        [[ "$FIXTURE_MODE" != network ]] || exit 22
        cp "$FIXTURE_SUMS" "$output"
        if $effective; then printf 'https://fixture.invalid/raw/frozen-commit/SHA256SUMS'; fi;;
    https://fixture.invalid/raw/frozen-commit/libtestcord_phoenix.so) cp "$FIXTURE_LOADER" "$output";;
    https://fixture.invalid/raw/frozen-commit/testaller-*-cli)
        if [[ "$FIXTURE_MODE" == corrupt ]]; then printf 'corrupt fixture' > "$output";
        elif [[ "$FIXTURE_MODE" == partial ]]; then printf 'partial fixture' > "$output"; exit 18;
        else cp "$FIXTURE_CLI" "$output"; fi;;
    *) printf 'Unexpected URL: %s\\n' "$url" >&2; exit 1;;
esac`);
    const env = {
        ...process.env, HOME: root, XDG_CACHE_HOME: join(root, "cache"), PATH: bin + delimiter + process.env.PATH,
        FIXTURE_CLI: fixtureCli, FIXTURE_LOADER: fixtureLoader, FIXTURE_SUMS: sums,
        FIXTURE_TRACE: trace, FIXTURE_SUDO: sudo, FIXTURE_MODE: mode
    };
    const run = (...args) => spawnSync("bash", [script, ...args], { env, encoding: "utf8", timeout: 15_000 });
    const requests = () => existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n") : [];
    return { root, cache, sums, sudo, env, run, requests };
}

test("old ~/.testcord and cache never bypass release verification; version requires no sudo", t => {
    const f = fixture(t);
    writeFileSync(join(f.root, ".testcord"), "obsolete fixture");
    writeFileSync(join(f.cache, "testaller-linux-x64-cli"), "obsolete fixture");
    for (let i = 0; i < 2; i++) {
        const result = f.run("--installer-version");
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.match(result.stdout, /fixture CLI: --version/);
        assert.equal(existsSync(f.sudo), false);
    }
    assert.deepEqual(readFileSync(join(f.cache, "testaller-linux-x64-cli")), cli);
    assert.deepEqual(readFileSync(join(f.cache, "libtestcord_phoenix.so")), loader);
    assert.equal(f.requests().filter(url => url.endsWith("/downloads/SHA256SUMS")).length, 2);
    assert.equal(f.requests().filter(url => url.endsWith("/testaller-linux-x64-cli")).length, 1);
    assert.deepEqual(readdirSync(f.cache).sort(), ["libtestcord_phoenix.so", "testaller-linux-x64-cli"]);
});

test("normal invocation forwards selectors only to the verified fixture", t => {
    const f = fixture(t);
    const result = f.run("--install", "--location", join(f.root, "Discord fixture"));
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /fixture CLI: --install --location .*Discord fixture/);
    assert.match(readFileSync(f.sudo, "utf8"), /testaller-linux-x64-cli --install --location/);
});

for (const mode of ["network", "corrupt", "partial"]) {
    test(`${mode} failure preserves the previous cache and never launches it`, t => {
        const f = fixture(t, { mode });
        const previous = Buffer.from("previous installer fixture");
        const path = join(f.cache, "testaller-linux-x64-cli");
        writeFileSync(path, previous);
        const result = f.run("--install");
        assert.notEqual(result.status, 0, result.stdout);
        assert.deepEqual(readFileSync(path), previous);
        assert.equal(existsSync(f.sudo), false);
        assert.deepEqual(readdirSync(f.cache), ["testaller-linux-x64-cli"]);
        assert.match(result.stderr, mode === "network" ? /refusing to run an old cache/ : /old cache preserved/);
    });
}

test("missing or duplicate checksums fail closed", t => {
    const f = fixture(t);
    for (const text of ["", `${hash(cli)}  testaller-linux-x64-cli\n`.repeat(2)]) {
        writeFileSync(f.sums, text);
        assert.notEqual(f.run("--install").status, 0);
        assert.equal(existsSync(f.sudo), false);
        assert.ok(!f.requests().some(url => url.endsWith("/testaller-linux-x64-cli")));
    }
});

for (const [os, cpu, libc, filename] of [
    ["Darwin", "arm64", "none", "testaller-macos-arm64-cli"],
    ["Darwin", "x86_64", "none", "testaller-macos-x64-cli"],
    ["Linux", "armv7l", "musl libc", "testaller-linux-musl-armv7-cli"],
    ["Linux", "armv6l", "glibc", "testaller-linux-armv6-cli"],
    ["Linux", "aarch64", "glibc", "testaller-linux-arm64-cli"],
    ["Linux", "ppc64le", "glibc", "testaller-linux-powerpc64le-cli"]
]) {
    test(`fixture platform ${os}/${cpu}/${libc} selects ${filename}`, t => {
        const f = fixture(t, { os, cpu, libc, filename });
        const result = f.run("--installer-version");
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.deepEqual(readFileSync(join(f.cache, filename)), cli);
        assert.ok(!f.requests().some(url => url.endsWith("/libtestcord_phoenix.so")));
    });
}

test("unsupported OS/architecture never invokes downloads or privilege escalation", t => {
    const f = fixture(t, { cpu: "mips" });
    assert.notEqual(f.run("--install").status, 0);
    assert.deepEqual(f.requests(), []);
    assert.equal(existsSync(f.sudo), false);
});

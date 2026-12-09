/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

const source = readFileSync(new URL("../src/testcordplugins/PlatformEmulator/index.tsx", import.meta.url), "utf8");
const settings: Record<string, unknown> = {};
const sandboxModule = { exports: {} as { default: { patches: Patch[]; }; } };
runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
    module: sandboxModule,
    exports: sandboxModule.exports,
    // Build-time define the plugin reads to decide which IDENTIFY values are host-safe.
    IS_WEB: false,
    require(id: string) {
        if (id === "@api/Settings") return {
            definePluginSettings(options: Record<string, { default: unknown; }>) {
                Object.assign(settings, Object.fromEntries(Object.entries(options).map(([name, option]) => [name, option.default])));
                return { store: settings };
            }
        };
        if (id === "@utils/types") return { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} };
        if (id === "@utils/constants") return { TestcordDevs: {} };
        return {};
    }
});
const plugin = sandboxModule.exports.default;

// The condition, destructuring, logger and payload come from factory 868 in
// https://canary.discord.com/assets/web.22e68887aaf9a008.js. The harness supplies their locals.
const fixture = `class Socket {
    _connect(o){if(window._ws=null,null!=o)return true;return false}
    _doIdentify(){let e=input,s=input.clientState,a=input.qos;let{token:l,properties:o={},presence:c}=e;this.token=l,ta.verbose("[IDENTIFY]");let u={token:l,capabilities:1767421,properties:o,presence:c,compress:this.compressionHandler.usesLegacyCompression(),client_state:s,qos_token:a};return u}
    compressionHandler={usesLegacyCompression:()=>false}
}`;

function apply(source: string) {
    for (const { find, replacement } of plugin.patches) {
        const anchor = canonicalizeMatch(find);
        if (typeof anchor === "string" ? !source.includes(anchor) : !anchor.test(source)) continue;
        for (const { match, replace } of [replacement].flat()) {
            assert.ok(typeof match !== "string" && typeof replace === "string");
            const regex = canonicalizeMatch(match);
            assert.equal([...source.matchAll(new RegExp(regex.source, "g"))].length, 1, `replacement count for ${match}`);
            source = source.replace(regex, canonicalizeReplace(replace, "plugin"));
        }
    }
    return source;
}

test("PlatformEmulator overrides presentation without rewriting the rest of IDENTIFY", () => {
    const input = {
        token: "fixture",
        properties: { os: "Linux", browser: "Discord Client", system_locale: "de", installation_id: "fixture-installation", is_fast_connect: false },
        presence: null,
        clientState: { guild_versions: {} },
        qos: {}
    };
    const run = (source: string) => runInNewContext(`${source};new Socket()`, { input, plugin, ta: { verbose() { } }, window: {} }) as {
        _doIdentify(): typeof input & Record<string, unknown>;
        _connect(socket: object): boolean;
    };
    const original = run(fixture);
    const patched = run(apply(fixture));
    assert.equal(original._connect({}), true);
    assert.equal(patched._connect({}), false);
    assert.equal(settings.aggressiveSpoofing, false);
    assert.equal(patched._doIdentify().properties.os, "Windows");

    // Non-desktop picks must not rewrite IDENTIFY: a desktop build claiming to be a mobile
    // client contradicts its own client_version/capabilities and gets the session invalidated.
    settings.plateforme = "mobile";
    const vanilla = original._doIdentify();
    const presented = patched._doIdentify();
    assert.equal(JSON.stringify(presented), JSON.stringify(vanilla));
    assert.equal(presented.properties.os, "Linux");

    settings.plateforme = "macos";
    settings.aggressiveSpoofing = true;
    settings.aggressiveLevel = "high";
    const aggressive = patched._doIdentify();
    assert.equal(aggressive.properties.os, "Mac OS X");
    assert.equal(Reflect.get(aggressive.properties, "os_version"), "14.7.0");
    assert.equal(Object.hasOwn(aggressive.properties, "properties"), false);
    assert.equal(Object.hasOwn(aggressive, "os_version"), false);
    assert.equal(aggressive.properties.installation_id, input.properties.installation_id);
    assert.deepEqual({ ...aggressive, properties: vanilla.properties }, { ...vanilla });
    settings.plateforme = "windows";
    settings.aggressiveSpoofing = false;
    settings.aggressiveLevel = "medium";
});

test("the matcher leaves a lookalike properties/presence object unchanged", () => {
    const unrelated = "function preview(l,o,c){return{token:l,capabilities:1767421,properties:o,presence:c}}";
    assert.equal(apply(unrelated), unrelated);
    assert.ok(apply(`${unrelated};${fixture}`).startsWith(`${unrelated};`));
});

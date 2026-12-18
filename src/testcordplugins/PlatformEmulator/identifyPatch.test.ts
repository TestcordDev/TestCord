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

interface LoadedPlugin {
    plugin: any;
    settingsStore: Record<string, any>;
    fakeWindow: Record<string, any>;
    sentMessages: Array<{ channelId: string; msg: any; }>;
}

function loadPlugin(opts?: {
    plateforme?: string;
    aggressiveSpoofing?: boolean;
    aggressiveLevel?: string;
    userAgent?: string;
    platform?: string;
    isWeb?: boolean;
    initialWs?: any;
}): LoadedPlugin {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const { code } = transformSync(source, {
        loader: "tsx",
        format: "cjs",
        jsx: "transform",
        target: "es2022"
    });

    const settingsStore: Record<string, any> = {
        plateforme: opts?.plateforme ?? "native",
        aggressiveSpoofing: opts?.aggressiveSpoofing ?? false,
        aggressiveLevel: opts?.aggressiveLevel ?? "medium",
    };

    const sentMessages: Array<{ channelId: string; msg: any; }> = [];
    const fakeWindow: Record<string, any> = {};
    if (opts?.initialWs !== undefined) {
        fakeWindow._ws = opts.initialWs;
    }

    const fakeNavigator = {
        userAgent: opts?.userAgent ?? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.2594 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        platform: opts?.platform ?? "Linux x86_64"
    };

    const mod = { exports: {} as any };
    const req = (id: string) => {
        if (id === "@api/Commands/commandHelpers") {
            return { sendBotMessage: (channelId: string, msg: any) => sentMessages.push({ channelId, msg }) };
        }
        if (id === "@api/Settings") {
            return { definePluginSettings: (def: any) => ({ def, store: settingsStore }) };
        }
        if (id === "@components/Notice") {
            return { Notice: { Warning: () => null } };
        }
        if (id === "@utils/constants") {
            return { TestcordDevs: { sirphantom89: {}, x2b: {} } };
        }
        if (id === "@utils/types") {
            return {
                __esModule: true,
                default: (p: any) => p,
                OptionType: { SELECT: 4, BOOLEAN: 3 },
                StartAt: { Init: "Init" }
            };
        }
        if (id === "@webpack") {
            return { findByProps: () => null };
        }
        throw new Error(`Unexpected import in test: ${id}`);
    };

    runInNewContext(code, {
        module: mod,
        exports: mod.exports,
        require: req,
        window: fakeWindow,
        navigator: fakeNavigator,
        IS_WEB: opts?.isWeb ?? false,
        React: { createElement: () => null },
        setTimeout,
        clearTimeout,
        Date,
    });

    return { plugin: mod.exports.default, settingsStore, fakeWindow, sentMessages };
}

function applyReplacements(
    source: string,
    replacements: Array<{ match: RegExp; replace: string; }> | { match: RegExp; replace: string; }
): string {
    const list = Array.isArray(replacements) ? replacements : [replacements];
    return list.reduce(
        (text, { match, replace }) =>
            text.replace(new RegExp(match.source.replaceAll("\\i", String.raw`(?:[A-Za-z_$][\w$]*)`), match.flags), replace),
        source
    );
}

test("defaults to native host platform and disables patches/fast-connect guard when inactive", () => {
    const { plugin, fakeWindow } = loadPlugin();
    assert.equal(plugin.settings.def.plateforme.default, "native");
    assert.equal(plugin.startAt, "Init");

    for (const patch of plugin.patches) {
        assert.equal(patch.predicate(), false, `Patch "${patch.find}" should be skipped when native`);
    }

    plugin.start();
    const descriptor = Object.getOwnPropertyDescriptor(fakeWindow, "_ws");
    assert.equal(descriptor, undefined, "window._ws should not be trapped when spoofing is inactive");
});

test("same-as-host platform without aggressive spoofing stays a no-op", () => {
    const { plugin } = loadPlugin({ plateforme: "linux", platform: "Linux x86_64" });
    for (const patch of plugin.patches) {
        assert.equal(patch.predicate(), false);
    }
});

test("StartAt.Init fast-connect guard neutralizes Canary window._ws synchronously before onopen can fire", () => {
    const { plugin, fakeWindow } = loadPlugin({ plateforme: "windows" });
    plugin.start();

    const events: string[] = [];
    let sendCalled = false;
    const fakeWs = {
        onopen: () => events.push("onopen"),
        onmessage: () => events.push("onmessage"),
        onerror: () => events.push("onerror"),
        onclose: () => events.push("onclose"),
        send: () => { sendCalled = true; },
        close(code: number) { events.push(`close:${code}`); }
    };

    // Simulate Discord's inline <script> assigning window._ws right after new WebSocket()
    fakeWindow._ws = { ws: fakeWs, state: { open: false, identify: false } };

    assert.equal(fakeWindow._ws, null, "window._ws should immediately be cleared to null");
    assert.equal(fakeWs.onopen, null, "onopen must be cleared so [FAST CONNECT] sending identify cannot run");
    assert.equal(fakeWs.onmessage, null);
    assert.deepEqual(events, ["close:1000"]);

    // Even if anything still tried calling ws.send(), it must be neutered to a no-op.
    fakeWs.send();
    assert.equal(sendCalled, false);

    // Property must now be a normal writable property (so onclose / GatewaySocket window._ws=null works).
    const desc = Object.getOwnPropertyDescriptor(fakeWindow, "_ws");
    assert.equal(desc?.writable, true);
    assert.equal(desc?.get, undefined);
});

test("SuperProperties patch synchronizes Desktop OS overrides across getSuperProperties and base64", () => {
    const { plugin } = loadPlugin({ plateforme: "windows" });
    const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
    assert.ok(superPatch);
    assert.equal(superPatch.predicate(), true);

    const fixture = "let a={os:\"Linux\",browser:\"Discord Client\",os_version:\"6.12.0\",distro:\"Arch\",browser_user_agent:\"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.2594 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36\",client_version:\"1.0.2594\",client_build_number:698741,native_build_number:101645},s=\"\";function p(e){return JSON.stringify(e)}function eT(e){s=p(a={...a,...e})}eT({release_channel:\"canary\"});return {a,s};";
    const patched = applyReplacements(fixture, superPatch.replacement);
    const result = new Function("$self", patched)(plugin);

    assert.equal(result.a.os, "Windows");
    assert.equal(result.a.browser, "Discord Client");
    assert.equal(result.a.os_version, "10.0.22631");
    assert.equal(result.a.os_sdk_version, "22631");
    assert.equal(result.a.os_version_is_release, true);
    assert.equal("distro" in result.a, false);
    assert.match(result.a.browser_user_agent, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\).*discord\/1\.0\.2594 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
    assert.equal(result.a.client_version, "1.0.2594");
    assert.equal(result.a.client_build_number, 698741);
    assert.equal(result.a.native_build_number, 101645);
    assert.deepEqual(JSON.parse(result.s), { ...result.a });
});

test("Desktop-to-Linux from Windows strips Windows-only SDK/build_revision keys", () => {
    const { plugin } = loadPlugin({
        plateforme: "linux",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9274 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        platform: "Win32"
    });

    const out = plugin.buildIdentifyProperties({
        os: "Windows",
        browser: "Discord Client",
        os_version: "10.0.26300",
        os_sdk_version: "26300",
        os_build_revision: "9974",
        os_version_is_release: true,
        browser_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9274 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        client_version: "1.0.9274",
        client_build_number: 697750,
        native_build_number: 101645,
    });

    assert.equal(out.os, "Linux");
    assert.equal(out.browser, "Discord Client");
    assert.equal(out.os_version, "6.6.0");
    assert.equal("os_sdk_version" in out, false);
    assert.equal("os_build_revision" in out, false);
    assert.equal("os_version_is_release" in out, false);
    assert.match(out.browser_user_agent, /^Mozilla\/5\.0 \(X11; Linux x86_64\).*discord\/1\.0\.9274 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
});

test("IDENTIFY patch builds clean non-desktop payload without leaking Linux/Electron desktop fields", () => {
    const { plugin } = loadPlugin({ plateforme: "mobile" });
    const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
    const gwPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){");
    assert.equal(superPatch.predicate(), false, "SuperProperties should remain untouched for non-desktop picks");
    assert.equal(gwPatch.predicate(), true);

    const fixture = 'class Socket{_doIdentify(){let{token:l,properties:o,presence:c}=input;logger("[IDENTIFY]");let u={token:l,capabilities:1,properties:o,presence:c};return u}}';
    const code = applyReplacements(fixture, gwPatch.replacement);
    const input = {
        token: "fixture",
        properties: {
            os: "Linux",
            browser: "Discord Client",
            os_version: "6.12.0",
            os_arch: "x64",
            app_arch: "x64",
            browser_user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.2594 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
            browser_version: "44.12.1",
            client_version: "1.0.2594",
            client_build_number: 698741,
            native_build_number: 101645,
            system_locale: "en-US",
            client_launch_id: "launch-1",
            installation_id: "inst-1"
        },
        presence: null
    };

    const actual = new Function("input", "logger", "$self", `${code};return new Socket()._doIdentify();`)(
        input,
        () => {},
        plugin
    );

    assert.equal(actual.properties.os, "iOS");
    assert.equal(actual.properties.browser, "Discord iOS");
    assert.equal(actual.properties.device, "iPhone");
    assert.equal(actual.properties.system_locale, "en-US");
    assert.equal(actual.properties.client_launch_id, "launch-1");
    assert.equal(actual.properties.installation_id, "inst-1");
    for (const forbidden of [
        "browser_user_agent",
        "browser_version",
        "client_version",
        "client_build_number",
        "native_build_number",
        "os_version",
        "os_arch",
        "app_arch",
    ]) {
        assert.equal(forbidden in actual.properties, false, `Non-desktop IDENTIFY must not leak desktop key "${forbidden}"`);
    }
});

test("web platform uses real Chrome browser + strips Electron/discord tokens from UA", () => {
    const { plugin } = loadPlugin({ plateforme: "web" });
    const out = plugin.buildIdentifyProperties({
        os: "Linux",
        os_version: "6.12.0",
        browser: "Discord Client",
        browser_user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.2594 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        browser_version: "44.12.1",
        client_version: "1.0.2594",
        client_build_number: 698741,
        native_build_number: 101645,
        release_channel: "canary",
        system_locale: "en-US"
    });

    assert.equal(out.browser, "Chrome");
    assert.equal(out.browser_version, "152.0.7977.169");
    assert.equal(out.device, "");
    assert.equal(out.os, "Linux");
    assert.equal(out.client_build_number, 698741);
    assert.equal(out.browser_user_agent.includes("discord/"), false);
    assert.equal(out.browser_user_agent.includes("Electron/"), false);
    assert.equal("client_version" in out, false);
    assert.equal("native_build_number" in out, false);
});

test("fallback GatewaySocket fast-connect patch clears window._ws, neutralizes socket, and skips adoption", () => {
    const { plugin } = loadPlugin({ plateforme: "android" });
    const gwPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){");
    const fixture = "class Socket{_connect(){let t;let o=window._ws;if(window._ws=null,null!=o){t=o.ws}return t}_doIdentify(){}}";
    const code = applyReplacements(fixture, gwPatch.replacement);

    const closedCodes: number[] = [];
    const fakeWs = {
        onopen: () => {},
        send: () => { throw new Error("should be neutered"); },
        close(closeCode: number) { closedCodes.push(closeCode); }
    };
    const fakeWindow: { _ws: { ws: typeof fakeWs; } | null; } = { _ws: { ws: fakeWs } };

    const adopted = new Function("window", "$self", `${code};return new Socket()._connect();`)(
        fakeWindow,
        plugin
    );
    assert.equal(adopted, undefined);
    assert.equal(fakeWindow._ws, null);
    assert.equal(fakeWs.onopen, null);
    assert.deepEqual(closedCodes, [1000]);
});

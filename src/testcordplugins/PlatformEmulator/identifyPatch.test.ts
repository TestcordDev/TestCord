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

import {
    applyPlatformProperties,
    applySpoofedRequestHeaders,
    isDiscordTrafficUrl,
} from "./profiles";

interface LoadedPlugin {
    plugin: any;
    settingsStore: Record<string, any>;
    fakeWindow: Record<string, any>;
    sentMessages: Array<{ channelId: string; msg: any; }>;
    toasts: Array<{ message: string; type: any; }>;
    logs: string[];
}

function loadTsModule(relPath: string): any {
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const { code } = transformSync(source, {
        loader: "ts",
        format: "cjs",
        target: "es2022"
    });
    const mod = { exports: {} as any };
    runInNewContext(code, { module: mod, exports: mod.exports, URL, navigator: undefined });
    return mod.exports;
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

    const profilesMod = loadTsModule("./profiles.ts");

    const settingsStore: Record<string, any> = {
        plateforme: opts?.plateforme ?? "native",
        aggressiveSpoofing: opts?.aggressiveSpoofing ?? false,
        aggressiveLevel: opts?.aggressiveLevel ?? "medium",
    };

    const sentMessages: Array<{ channelId: string; msg: any; }> = [];
    const toasts: Array<{ message: string; type: any; }> = [];
    const logs: string[] = [];
    const storage = new Map<string, string>();
    const fakeWindow: Record<string, any> = {
        localStorage: {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
        }
    };
    if (opts?.initialWs !== undefined) {
        fakeWindow._ws = opts.initialWs;
    }

    const fakeNavigator = {
        userAgent: opts?.userAgent ?? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.2594 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        platform: opts?.platform ?? "Linux x86_64"
    };

    const mod = { exports: {} as any };
    const req = (id: string) => {
        if (id === "./profiles") return profilesMod;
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
        if (id === "@utils/Logger") {
            return {
                Logger: class {
                    warn(msg: string) { logs.push(msg); }
                    info(msg: string) { logs.push(msg); }
                }
            };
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
        if (id === "@webpack/common") {
            return {
                showToast: (message: string, type: any) => toasts.push({ message, type }),
                Toasts: { Type: { FAILURE: "FAILURE" } }
            };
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

    return { plugin: mod.exports.default, settingsStore, fakeWindow, sentMessages, toasts, logs };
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

const DESKTOP_BASE = {
    os: "Windows",
    browser: "Discord Client",
    os_version: "10.0.26300",
    os_sdk_version: "26300",
    os_build_revision: "9974",
    os_version_is_release: true,
    os_arch: "x64",
    app_arch: "x64",
    browser_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9274 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
    browser_version: "44.12.1",
    client_version: "1.0.9274",
    client_build_number: 697750,
    native_build_number: 101645,
    release_channel: "stable",
    system_locale: "en-US",
    client_launch_id: "launch-1",
    launch_signature: "sig-1",
    client_heartbeat_session_id: "hb-1",
    client_app_state: "focused",
    has_client_mods: false,
    is_fast_connect: false,
    gateway_connect_reasons: "AppSkeleton",
    installation_id: "inst-1",
};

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

test("same-as-host Windows with aggressiveSpoofing preserves real os_version/os_sdk_version/os_build_revision", () => {
    const out = applyPlatformProperties(DESKTOP_BASE, {
        platform: "windows",
        hostPlatform: "windows",
        aggressiveSpoofing: true,
        aggressiveLevel: "medium",
    });

    assert.equal(out.os, "Windows");
    assert.equal(out.os_version, "10.0.26300");
    assert.equal(out.os_sdk_version, "26300");
    assert.equal(out.os_build_revision, "9974");
    assert.equal(out.device, "");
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

    fakeWindow._ws = { ws: fakeWs, state: { open: false, identify: false } };

    assert.equal(fakeWindow._ws, null, "window._ws should immediately be cleared to null");
    assert.equal(fakeWs.onopen, null, "onopen must be cleared so [FAST CONNECT] sending identify cannot run");
    assert.equal(fakeWs.onmessage, null);
    assert.deepEqual(events, ["close:1000"]);

    fakeWs.send();
    assert.equal(sendCalled, false);

    const desc = Object.getOwnPropertyDescriptor(fakeWindow, "_ws");
    assert.equal(desc?.writable, true);
    assert.equal(desc?.get, undefined);
});

test("SuperProperties patch synchronizes Desktop OS overrides including os_build_revision across getSuperProperties and base64", () => {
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
    assert.equal(result.a.os_build_revision, "4317");
    assert.equal(result.a.os_version_is_release, true);
    assert.equal("distro" in result.a, false);
    assert.match(result.a.browser_user_agent, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\).*discord\/1\.0\.2594 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
    assert.deepEqual(JSON.parse(result.s), { ...result.a });
});

test("SuperProperties patch is enabled for non-desktop platforms so REST X-Super-Properties matches IDENTIFY", () => {
    for (const plateforme of ["web", "android", "mobile", "xbox", "playstation", "vr"]) {
        const { plugin } = loadPlugin({ plateforme });
        const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
        const gwPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){");
        assert.equal(superPatch.predicate(), true, `SuperProperties patch must be enabled for ${plateforme}`);
        assert.equal(gwPatch.predicate(), true, `IDENTIFY patch must be enabled for ${plateforme}`);

        const spOut = plugin.applySuperProperties(DESKTOP_BASE);
        const idOut = plugin.buildIdentifyProperties(DESKTOP_BASE);
        assert.deepEqual(idOut, spOut, `REST SuperProperties and Gateway IDENTIFY must match for ${plateforme}`);

        // Must be idempotent when extendSuperProperties fires again.
        const secondPass = plugin.applySuperProperties(spOut);
        assert.deepEqual(secondPass, spOut, `applySuperProperties must be idempotent for ${plateforme}`);
    }
});

test("Android and iOS profiles use coherent RNA fields and strip desktop-only keys", () => {
    const android = loadPlugin({ plateforme: "android" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(android.os, "Android");
    assert.equal(android.browser, "Discord Android");
    assert.equal(android.os_version, "34");
    assert.equal(android.os_sdk_version, "34");
    assert.equal(android.release_channel, "googleRelease");
    assert.equal(android.design_id, 2);
    assert.equal(android.browser_user_agent, "");
    assert.equal(android.browser_version, "");
    assert.equal(typeof android.device_vendor_id, "string");
    assert.equal("native_build_number" in android, false);
    assert.equal("gateway_connect_reasons" in android, false);
    assert.equal("is_fast_connect" in android, false);
    assert.equal("os_build_revision" in android, false);
    assert.equal("os_arch" in android, false);

    const ios = loadPlugin({ plateforme: "mobile" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(ios.os, "iOS");
    assert.equal(ios.browser, "Discord iOS");
    assert.equal(ios.device, "iPhone17,3");
    assert.equal(ios.os_version, "18.5");
    assert.equal(ios.release_channel, "stable");
    assert.equal(ios.design_id, 1);
    assert.equal(ios.browser_user_agent, "");
    assert.equal(ios.browser_version, "");
    assert.equal(typeof ios.device_vendor_id, "string");
    assert.equal("os_sdk_version" in ios, false);
    assert.equal("native_build_number" in ios, false);
    assert.equal("gateway_connect_reasons" in ios, false);
    assert.equal("is_fast_connect" in ios, false);
});

test("PlayStation, Xbox, and VR profiles use Discord's canonical os/browser values", () => {
    const ps = loadPlugin({ plateforme: "playstation" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(ps.os, "Playstation");
    assert.equal(ps.browser, "Discord Embedded");
    assert.equal(ps.browser_user_agent, "Discord Embedded/0.0.8");
    assert.equal("native_build_number" in ps, false);

    const xbox = loadPlugin({ plateforme: "xbox" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(xbox.os, "Xbox");
    assert.equal(xbox.browser, "Discord Embedded");

    const vr = loadPlugin({ plateforme: "vr" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(vr.os, "Android");
    assert.equal(vr.browser, "Discord VR");
    assert.equal(vr.device, "Meta Quest");
    assert.equal(vr.os_version, "32");
    assert.equal("native_build_number" in vr, false);
});

test("web platform uses Chrome browser + strips Electron/discord tokens and native_build_number", () => {
    const { plugin } = loadPlugin({ plateforme: "web" });
    const out = plugin.buildIdentifyProperties(DESKTOP_BASE);

    assert.equal(out.browser, "Chrome");
    assert.equal(out.browser_version, "152.0.7977.169");
    assert.equal(out.device, "");
    assert.equal(out.os, "Windows");
    assert.equal(out.client_build_number, 697750);
    assert.equal(out.browser_user_agent.includes("discord/"), false);
    assert.equal(out.browser_user_agent.includes("Electron/"), false);
    assert.equal("client_version" in out, false);
    assert.equal("native_build_number" in out, false);
    assert.equal("os_sdk_version" in out, false);
    assert.equal("os_build_revision" in out, false);
});

test("Desktop-to-Linux from Windows strips Windows-only SDK/build_revision keys", () => {
    const { plugin } = loadPlugin({
        plateforme: "linux",
        userAgent: DESKTOP_BASE.browser_user_agent,
        platform: "Win32"
    });

    const out = plugin.buildIdentifyProperties(DESKTOP_BASE);

    assert.equal(out.os, "Linux");
    assert.equal(out.browser, "Discord Client");
    assert.equal(out.os_version, "6.6.0");
    assert.equal("os_sdk_version" in out, false);
    assert.equal("os_build_revision" in out, false);
    assert.equal("os_version_is_release" in out, false);
    assert.match(out.browser_user_agent, /^Mozilla\/5\.0 \(X11; Linux x86_64\).*discord\/1\.0\.9274 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
});

test("boot snapshot prevents mid-session desync when settings change before restart", () => {
    const { plugin, settingsStore } = loadPlugin({ plateforme: "mobile" });
    plugin.start();

    settingsStore.plateforme = "windows";
    const out = plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(out.os, "iOS");
    assert.equal(out.browser, "Discord iOS");
});

test("CONNECTION_CLOSED 4004 warns while spoofing is active and stays silent when native", () => {
    const spoofed = loadPlugin({ plateforme: "mobile" });
    spoofed.plugin.start();
    spoofed.plugin.flux.CONNECTION_CLOSED({ code: 4004, reason: "Authentication failed." });
    assert.equal(spoofed.toasts.length, 1);
    assert.equal(spoofed.logs.length, 1);
    assert.match(spoofed.toasts[0].message, /iOS/);

    const native = loadPlugin({ plateforme: "native" });
    native.plugin.start();
    native.plugin.flux.CONNECTION_CLOSED({ code: 4004, reason: "Authentication failed." });
    assert.equal(native.toasts.length, 0);
    assert.equal(native.logs.length, 0);
});

test("native header synchronization aligns User-Agent and Client Hints across Discord REST and wss://", () => {
    assert.equal(isDiscordTrafficUrl("https://discord.com/api/v9/users/@me"), true);
    assert.equal(isDiscordTrafficUrl("wss://gateway-us-east1-d.discord.gg/?encoding=etf&v=9"), true);
    assert.equal(isDiscordTrafficUrl("https://example.com/api"), false);

    const baseHeaders = {
        "user-agent": DESKTOP_BASE.browser_user_agent,
        "sec-ch-ua": "\"Chromium\";v=\"152\", \"Not_A Brand\";v=\"99\"",
        "sec-ch-ua-platform": "\"Windows\"",
        "sec-ch-ua-mobile": "?0",
        Authorization: "keep-me",
    };

    const linuxHeaders = applySpoofedRequestHeaders(baseHeaders, "linux", "windows");
    assert.match(linuxHeaders["User-Agent"], /^Mozilla\/5\.0 \(X11; Linux x86_64\).*discord\/1\.0\.9274/);
    assert.equal(linuxHeaders["Sec-CH-UA-Platform"], "\"Linux\"");
    assert.equal("user-agent" in linuxHeaders, false);
    assert.equal(linuxHeaders.Authorization, "keep-me");

    const webHeaders = applySpoofedRequestHeaders(baseHeaders, "web", "windows");
    assert.equal(webHeaders["User-Agent"].includes("discord/"), false);
    assert.equal(webHeaders["User-Agent"].includes("Electron/"), false);
    assert.match(webHeaders["Sec-CH-UA"], /Google Chrome/);
    assert.equal(webHeaders["Sec-CH-UA-Platform"], "\"Windows\"");

    const iosHeaders = applySpoofedRequestHeaders(baseHeaders, "mobile", "windows");
    assert.equal(iosHeaders["User-Agent"], "Discord-iOS/332012;RNA");
    assert.equal("sec-ch-ua" in iosHeaders, false);
    assert.equal("sec-ch-ua-platform" in iosHeaders, false);
    assert.equal(iosHeaders.Authorization, "keep-me");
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

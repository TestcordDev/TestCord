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
    shouldSpoofHeadersForUrl,
} from "./profiles";

interface LoadedPlugin {
    plugin: any;
    settingsStore: Record<string, any>;
    fakeWindow: Record<string, any>;
    sentMessages: Array<{ channelId: string; msg: any; }>;
    toasts: Array<{ message: string; type: any; }>;
    logs: string[];
    syncedNativePlatforms: string[];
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
    isDesktop?: boolean;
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
    const syncedNativePlatforms: string[] = [];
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
        userAgent: opts?.userAgent ?? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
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
        IS_DISCORD_DESKTOP: opts?.isDesktop ?? true,
        VencordNative: {
            pluginHelpers: {
                PlatformEmulator: {
                    syncActivePlatform: async (platform: string) => {
                        syncedNativePlatforms.push(platform);
                        return platform;
                    }
                }
            }
        },
        React: { createElement: () => null },
        setTimeout,
        clearTimeout,
        Date,
    });

    return { plugin: mod.exports.default, settingsStore, fakeWindow, sentMessages, toasts, logs, syncedNativePlatforms };
}

function loadNativeModule(opts?: {
    enabled?: boolean;
    plateforme?: string;
    processPlatform?: string;
}) {
    const source = readFileSync(new URL("./native.ts", import.meta.url), "utf8");
    const { code } = transformSync(source, {
        loader: "ts",
        format: "cjs",
        target: "es2022"
    });
    const profilesMod = loadTsModule("./profiles.ts");

    let registeredFilter: any = null;
    let headerListener: ((details: any, callback: (res: any) => void) => void) | null = null;

    const mod = { exports: {} as any };
    const req = (id: string) => {
        if (id === "./profiles") return profilesMod;
        if (id === "@main/settings") {
            return {
                RendererSettings: {
                    store: {
                        plugins: {
                            PlatformEmulator: {
                                enabled: opts?.enabled ?? true,
                                plateforme: opts?.plateforme ?? "native",
                            }
                        }
                    }
                }
            };
        }
        if (id === "electron") {
            return {
                app: {
                    isReady: () => true,
                    whenReady: () => Promise.resolve(),
                },
                session: {
                    defaultSession: {
                        webRequest: {
                            onBeforeSendHeaders(filter: any, listener: any) {
                                registeredFilter = filter;
                                headerListener = listener;
                            }
                        }
                    }
                }
            };
        }
        throw new Error(`Unexpected native import in test: ${id}`);
    };

    runInNewContext(code, {
        module: mod,
        exports: mod.exports,
        require: req,
        process: { platform: opts?.processPlatform ?? "win32" },
    });

    const runBeforeSendHeaders = (url: string, requestHeaders: Record<string, string>) => {
        assert.ok(headerListener, "onBeforeSendHeaders listener should be registered");
        let output: Record<string, string> | undefined;
        headerListener({ url, requestHeaders }, res => {
            output = res.requestHeaders;
        });
        assert.ok(output, "callback should receive requestHeaders");
        return output;
    };

    return {
        exports: mod.exports,
        registeredFilter,
        runBeforeSendHeaders,
    };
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
    const { plugin, fakeWindow, syncedNativePlatforms } = loadPlugin();
    assert.equal(plugin.settings.def.plateforme.default, "native");
    assert.equal(plugin.startAt, "Init");

    for (const patch of plugin.patches) {
        assert.equal(patch.predicate(), false, `Patch "${patch.find}" should be skipped when native`);
    }

    plugin.start();
    const descriptor = Object.getOwnPropertyDescriptor(fakeWindow, "_ws");
    assert.equal(descriptor, undefined, "window._ws should not be trapped when spoofing is inactive");
    assert.deepEqual(syncedNativePlatforms, ["native"]);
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
    const { plugin, fakeWindow, syncedNativePlatforms } = loadPlugin({ plateforme: "windows" });
    plugin.start();

    assert.deepEqual(syncedNativePlatforms, ["windows"]);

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

test("SuperProperties patch synchronizes Desktop OS overrides including os_build_revision and client_version across getSuperProperties and base64", () => {
    const { plugin } = loadPlugin({ plateforme: "windows" });
    const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
    assert.ok(superPatch);
    assert.equal(superPatch.predicate(), true);

    const fixture = "let a={os:\"Linux\",browser:\"Discord Client\",os_version:\"6.12.0\",distro:\"Arch\",browser_user_agent:\"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36\",client_version:\"0.0.85\",client_build_number:698741,native_build_number:101645},s=\"\";function p(e){return JSON.stringify(e)}function eT(e){s=p(a={...a,...e})}eT({release_channel:\"stable\"});return {a,s};";
    const patched = applyReplacements(fixture, superPatch.replacement);
    const result = new Function("$self", patched)(plugin);

    assert.equal(result.a.os, "Windows");
    assert.equal(result.a.browser, "Discord Client");
    assert.equal(result.a.os_version, "10.0.22631");
    assert.equal(result.a.os_sdk_version, "22631");
    assert.equal(result.a.os_build_revision, "4317");
    assert.equal(result.a.os_version_is_release, true);
    assert.equal(result.a.client_version, "1.0.9274");
    assert.equal("distro" in result.a, false);
    assert.match(result.a.browser_user_agent, /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\).*discord\/1\.0\.9274 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
    assert.deepEqual(JSON.parse(result.s), { ...result.a });
});

test("SuperProperties patch is enabled and idempotent for Web/Mobile/VR, but skipped for Xbox and PlayStation Embedded consoles", () => {
    for (const plateforme of ["web", "android", "mobile", "vr"]) {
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

    for (const plateforme of ["xbox", "playstation"]) {
        const { plugin } = loadPlugin({ plateforme });
        const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
        const gwPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){");
        assert.equal(superPatch.predicate(), false, `SuperProperties patch must stay disabled for ${plateforme} so REST remains native Desktop`);
        assert.equal(gwPatch.predicate(), true, `IDENTIFY patch must be enabled for ${plateforme}`);

        const spOut = plugin.applySuperProperties(DESKTOP_BASE);
        assert.equal(spOut, DESKTOP_BASE, `applySuperProperties must be a no-op for ${plateforme}`);
    }
});

test("Android and iOS profiles use real Discord RNA/CFNetwork schemas and strip desktop-only keys", () => {
    const android = loadPlugin({ plateforme: "android" }).plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(android.os, "Android");
    assert.equal(android.browser, "Discord Android");
    assert.equal(android.device, "shiba");
    assert.equal(android.os_version, "34");
    assert.equal(android.client_version, "332.12 - rn");
    assert.equal(android.client_build_number, 4025);
    assert.equal(android.release_channel, "googleRelease");
    assert.equal(android.design_id, 2);
    assert.equal(android.browser_user_agent, "");
    assert.equal(android.browser_version, "");
    assert.equal(typeof android.device_vendor_id, "string");
    assert.match(android.launch_signature, /^\d+000000$/);
    assert.equal("os_sdk_version" in android, false);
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
    assert.equal(ios.client_version, "321.0");
    assert.equal(ios.client_build_number, 96963);
    assert.equal(ios.release_channel, "stable");
    assert.equal(ios.design_id, 2);
    assert.equal(ios.browser_user_agent, "");
    assert.equal(ios.browser_version, "");
    assert.equal(typeof ios.device_vendor_id, "string");
    assert.equal(ios.device_vendor_id, ios.device_vendor_id.toUpperCase());
    assert.match(ios.launch_signature, /^\d+000000$/);
    assert.equal("os_sdk_version" in ios, false);
    assert.equal("native_build_number" in ios, false);
    assert.equal("gateway_connect_reasons" in ios, false);
    assert.equal("is_fast_connect" in ios, false);
});

test("Xbox and PlayStation emit isolated Discord Embedded IDENTIFY payloads with no leaked Desktop session IDs", () => {
    const psPlugin = loadPlugin({ plateforme: "playstation" }).plugin;
    const ps = psPlugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.deepEqual({ ...ps }, {
        os: "Playstation",
        browser: "Discord Embedded",
        device: "PlayStation",
        system_locale: "en-US",
        browser_user_agent: "Discord Embedded/0.0.8",
        browser_version: "0.0.8",
        client_build_number: 4440,
        design_id: 0,
        release_channel: "unknown",
    });
    assert.equal(psPlugin.shouldUseJsonGatewayEncoding(), true);
    assert.equal(psPlugin.shouldAvoidNativeZstd(), true);

    const xboxPlugin = loadPlugin({ plateforme: "xbox" }).plugin;
    const xbox = xboxPlugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.deepEqual({ ...xbox }, {
        os: "Xbox",
        browser: "Discord Embedded",
        device: "Xbox",
        system_locale: "en-US",
        browser_user_agent: "Discord Embedded/0.0.8",
        browser_version: "0.0.8",
        client_build_number: 4440,
        design_id: 0,
        release_channel: "unknown",
    });
    assert.equal(xboxPlugin.shouldUseJsonGatewayEncoding(), true);
    assert.equal(xboxPlugin.shouldAvoidNativeZstd(), true);
});

test("VR profile uses Meta Quest Horizon OS Android/RNA schema and JSON Gateway encoding", () => {
    const vrPlugin = loadPlugin({ plateforme: "vr" }).plugin;
    const vr = vrPlugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(vr.os, "Android");
    assert.equal(vr.browser, "Discord VR");
    assert.equal(vr.device, "Discord VR");
    assert.equal(vr.os_version, "34");
    assert.equal(vr.client_version, "332.12 - rn");
    assert.equal(vr.client_build_number, 4025);
    assert.equal(vr.release_channel, "googleRelease");
    assert.equal(vr.design_id, 2);
    assert.equal(vr.browser_user_agent, "");
    assert.equal(vr.browser_version, "");
    assert.match(vr.launch_signature, /^\d+000000$/);
    assert.equal("native_build_number" in vr, false);
    assert.equal("os_sdk_version" in vr, false);
    assert.equal(vrPlugin.shouldUseJsonGatewayEncoding(), true);
    assert.equal(vrPlugin.shouldAvoidNativeZstd(), false);
});

test("web platform uses Chrome os_version, strips Electron/discord tokens, and forces JSON + zlib-stream Gateway", () => {
    const { plugin } = loadPlugin({ plateforme: "web" });
    const out = plugin.buildIdentifyProperties(DESKTOP_BASE);

    assert.equal(out.browser, "Chrome");
    assert.equal(out.browser_version, "152.0.7977.169");
    assert.equal(out.device, "");
    assert.equal(out.os, "Windows");
    assert.equal(out.os_version, "10");
    assert.equal(out.client_build_number, 697750);
    assert.equal(out.browser_user_agent.includes("discord/"), false);
    assert.equal(out.browser_user_agent.includes("Electron/"), false);
    assert.equal("client_version" in out, false);
    assert.equal("native_build_number" in out, false);
    assert.equal("os_sdk_version" in out, false);
    assert.equal("os_build_revision" in out, false);
    assert.equal(plugin.shouldUseJsonGatewayEncoding(), true);
    assert.equal(plugin.shouldAvoidNativeZstd(), true);

    const macWeb = applyPlatformProperties({ ...DESKTOP_BASE, os: "Mac OS X" }, { platform: "web", hostPlatform: "macos" });
    assert.equal(macWeb.os_version, "10.15.7");
    const linuxWeb = applyPlatformProperties({ ...DESKTOP_BASE, os: "Linux" }, { platform: "web", hostPlatform: "linux" });
    assert.equal(linuxWeb.os_version, "");
});

test("Desktop-to-macOS and Desktop-to-Linux from Windows use real OS versions, client_version, and null native_build_number", () => {
    const macos = loadPlugin({
        plateforme: "macos",
        userAgent: DESKTOP_BASE.browser_user_agent,
        platform: "Win32"
    }).plugin.buildIdentifyProperties(DESKTOP_BASE);

    assert.equal(macos.os, "Mac OS X");
    assert.equal(macos.browser, "Discord Client");
    assert.equal(macos.os_version, "24.2.0");
    assert.equal(macos.os_sdk_version, "24");
    assert.equal(macos.client_version, "0.0.340");
    assert.equal(macos.native_build_number, null);
    assert.equal("os_build_revision" in macos, false);
    assert.equal("os_version_is_release" in macos, false);
    assert.match(macos.browser_user_agent, /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X 10_15_7\).*discord\/0\.0\.340 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);

    const linux = loadPlugin({
        plateforme: "linux",
        userAgent: DESKTOP_BASE.browser_user_agent,
        platform: "Win32"
    }).plugin.buildIdentifyProperties(DESKTOP_BASE);

    assert.equal(linux.os, "Linux");
    assert.equal(linux.browser, "Discord Client");
    assert.equal(linux.os_version, "6.8.0");
    assert.equal(linux.client_version, "0.0.85");
    assert.equal(linux.native_build_number, null);
    assert.equal(linux.distro, "Ubuntu 24.04.2 LTS");
    assert.equal("os_sdk_version" in linux, false);
    assert.equal("os_build_revision" in linux, false);
    assert.equal("os_version_is_release" in linux, false);
    assert.match(linux.browser_user_agent, /^Mozilla\/5\.0 \(X11; Linux x86_64\).*discord\/0\.0\.85 Chrome\/152\.0\.7977\.169 Electron\/44\.12\.1/);
});

test("boot snapshot freezes platform, aggressiveSpoofing, aggressiveLevel, and mobileLaunchSignature until restart", () => {
    const mobile = loadPlugin({ plateforme: "mobile" });
    mobile.plugin.start();

    const firstSp = mobile.plugin.applySuperProperties(DESKTOP_BASE);
    mobile.settingsStore.plateforme = "windows";
    const idAfterChange = mobile.plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(idAfterChange.os, "iOS");
    assert.equal(idAfterChange.browser, "Discord iOS");
    assert.equal(idAfterChange.launch_signature, firstSp.launch_signature);

    const desktop = loadPlugin({
        plateforme: "windows",
        platform: "Win32",
        userAgent: DESKTOP_BASE.browser_user_agent,
        aggressiveSpoofing: true,
        aggressiveLevel: "low",
    });
    desktop.plugin.start();
    desktop.settingsStore.aggressiveSpoofing = false;
    desktop.settingsStore.aggressiveLevel = "high";
    const out = desktop.plugin.buildIdentifyProperties(DESKTOP_BASE);
    assert.equal(out.device, "");
    assert.equal("referrer" in out, false);
});

test("CONNECTION_CLOSED 4004 auto-resets to native, syncs native IPC, and warns while spoofing is active", () => {
    const spoofed = loadPlugin({ plateforme: "mobile" });
    spoofed.plugin.start();
    spoofed.plugin.flux.CONNECTION_CLOSED({ code: 4004, reason: "Authentication failed." });
    assert.equal(spoofed.settingsStore.plateforme, "native");
    assert.deepEqual(spoofed.syncedNativePlatforms, ["mobile", "native"]);
    assert.equal(spoofed.toasts.length, 1);
    assert.equal(spoofed.logs.length, 1);
    assert.match(spoofed.toasts[0].message, /iOS/);
    assert.match(spoofed.toasts[0].message, /Auto-reset to Native/);

    const native = loadPlugin({ plateforme: "native" });
    native.plugin.start();
    native.plugin.flux.CONNECTION_CLOSED({ code: 4004, reason: "Authentication failed." });
    assert.equal(native.toasts.length, 0);
    assert.equal(native.logs.length, 0);
});

test("URL scoping and header rewriting keep Console on wss:// only and Mobile/VR on /api/ + wss:// only", () => {
    assert.equal(isDiscordTrafficUrl("https://discord.com/api/v9/users/@me"), true);
    assert.equal(isDiscordTrafficUrl("wss://gateway-us-east1-d.discord.gg/?encoding=etf&v=9"), true);
    assert.equal(isDiscordTrafficUrl("https://example.com/api"), false);

    // Console: ONLY Gateway wss:// upgrades
    for (const consolePlat of ["xbox", "playstation"] as const) {
        assert.equal(shouldSpoofHeadersForUrl("wss://gateway.discord.gg/?encoding=json&v=9&compress=zlib-stream", consolePlat), true);
        assert.equal(shouldSpoofHeadersForUrl("https://discord.com/api/v9/users/@me", consolePlat), false);
        assert.equal(shouldSpoofHeadersForUrl("https://discord.com/channels/@me", consolePlat), false);
        assert.equal(shouldSpoofHeadersForUrl("https://cdn.discordapp.com/avatars/1/a.png", consolePlat), false);
    }

    // Mobile / VR: Gateway wss:// + /api/ ONLY (never HTML app loads, assets, CDN, or captcha)
    for (const mobilePlat of ["android", "mobile", "vr"] as const) {
        assert.equal(shouldSpoofHeadersForUrl("wss://gateway.discord.gg/?encoding=json&v=9&compress=zstd-stream", mobilePlat), true);
        assert.equal(shouldSpoofHeadersForUrl("https://discord.com/api/v9/users/@me", mobilePlat), true);
        assert.equal(shouldSpoofHeadersForUrl("https://canary.discord.com/api/v9/science", mobilePlat), true);
        assert.equal(shouldSpoofHeadersForUrl("https://discord.com/channels/@me", mobilePlat), false);
        assert.equal(shouldSpoofHeadersForUrl("https://discord.com/assets/1234.js", mobilePlat), false);
        assert.equal(shouldSpoofHeadersForUrl("https://cdn.discordapp.com/avatars/1/a.png", mobilePlat), false);
        assert.equal(shouldSpoofHeadersForUrl("https://hcaptcha.com/checksiteconfig", mobilePlat), false);
    }

    // Desktop / Web: Discord app/API/Gateway hosts (never third-party)
    assert.equal(shouldSpoofHeadersForUrl("https://discord.com/channels/@me", "linux"), true);
    assert.equal(shouldSpoofHeadersForUrl("https://discord.com/api/v9/users/@me", "web"), true);
    assert.equal(shouldSpoofHeadersForUrl("https://example.com/api/v9/users/@me", "web"), false);

    const baseHeaders = {
        "user-agent": DESKTOP_BASE.browser_user_agent,
        "sec-ch-ua": "\"Chromium\";v=\"152\", \"Not_A Brand\";v=\"99\"",
        "sec-ch-ua-platform": "\"Windows\"",
        "sec-ch-ua-mobile": "?0",
        Authorization: "keep-me",
    };

    const linuxHeaders = applySpoofedRequestHeaders(baseHeaders, "linux", "windows");
    assert.match(linuxHeaders["User-Agent"], /^Mozilla\/5\.0 \(X11; Linux x86_64\).*discord\/0\.0\.85/);
    assert.equal(linuxHeaders["Sec-CH-UA-Platform"], "\"Linux\"");
    assert.equal("user-agent" in linuxHeaders, false);
    assert.equal(linuxHeaders.Authorization, "keep-me");

    const webHeaders = applySpoofedRequestHeaders(baseHeaders, "web", "windows");
    assert.equal(webHeaders["User-Agent"].includes("discord/"), false);
    assert.equal(webHeaders["User-Agent"].includes("Electron/"), false);
    assert.match(webHeaders["Sec-CH-UA"], /Google Chrome/);
    assert.equal(webHeaders["Sec-CH-UA-Platform"], "\"Windows\"");

    const iosHeaders = applySpoofedRequestHeaders(baseHeaders, "mobile", "windows");
    assert.equal(iosHeaders["User-Agent"], "Discord/96963 CFNetwork/3826.500.131 Darwin/24.5.0");
    assert.equal("sec-ch-ua" in iosHeaders, false);
    assert.equal("sec-ch-ua-platform" in iosHeaders, false);
    assert.equal(iosHeaders.Authorization, "keep-me");

    const androidHeaders = applySpoofedRequestHeaders(baseHeaders, "android", "windows");
    assert.equal(androidHeaders["User-Agent"], "Discord-Android/332012;RNA");
    assert.equal("sec-ch-ua" in androidHeaders, false);

    const vrHeaders = applySpoofedRequestHeaders(baseHeaders, "vr", "windows");
    assert.equal(vrHeaders["User-Agent"], "Discord-Android/332012;RNA");
    assert.equal("sec-ch-ua" in vrHeaders, false);

    const psHeaders = applySpoofedRequestHeaders(baseHeaders, "playstation", "windows");
    assert.equal(psHeaders["User-Agent"], "Discord Embedded/0.0.8");
    assert.equal("sec-ch-ua" in psHeaders, false);
});

test("native.ts installs hook once and dynamically resyncs activePlatform across renderer soft reloads", () => {
    const nativeMod = loadNativeModule({ enabled: true, plateforme: "native", processPlatform: "win32" });
    assert.deepEqual(JSON.parse(JSON.stringify(nativeMod.registeredFilter)), { urls: ["<all_urls>"] });

    const baseHeaders = {
        "User-Agent": DESKTOP_BASE.browser_user_agent,
        "Sec-CH-UA": "\"Chromium\";v=\"152\"",
        "Sec-CH-UA-Platform": "\"Windows\"",
    };

    // Initially native -> untouched pass-through
    const nativeWs = nativeMod.runBeforeSendHeaders("wss://gateway.discord.gg/?v=9", baseHeaders);
    assert.equal(nativeWs["User-Agent"], DESKTOP_BASE.browser_user_agent);

    // Renderer soft-reloads into PlayStation -> Gateway wss:// spoofed, REST HTTPS untouched
    assert.equal(nativeMod.exports.syncActivePlatform({}, "playstation"), "playstation");
    const psWs = nativeMod.runBeforeSendHeaders("wss://gateway.discord.gg/?encoding=json&v=9", baseHeaders);
    assert.equal(psWs["User-Agent"], "Discord Embedded/0.0.8");
    assert.equal("Sec-CH-UA" in psWs, false);

    const psRest = nativeMod.runBeforeSendHeaders("https://discord.com/api/v9/users/@me", baseHeaders);
    assert.equal(psRest["User-Agent"], DESKTOP_BASE.browser_user_agent);

    // Reset back to native -> untouched again
    assert.equal(nativeMod.exports.syncActivePlatform({}, "native"), "native");
    const resetWs = nativeMod.runBeforeSendHeaders("wss://gateway.discord.gg/?v=9", baseHeaders);
    assert.equal(resetWs["User-Agent"], DESKTOP_BASE.browser_user_agent);
});

test("GatewaySocket patches neutralize fast-connect, force JSON encoding, and disable native zstd when required", () => {
    const { plugin } = loadPlugin({ plateforme: "web" });
    const gwPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){");
    const fixture = [
        "class Zstd{static canUse(){return null!=window.DiscordNative}getAlgorithm(){return\"zstd-stream\"}}",
        "function pickPacker(etf,json,h){let e=void 0!==etf?etf:json;h.default.isDiscordGatewayPlaintextSet()&&(e=json);return e}",
        "class Socket{_connect(){let t;let o=window._ws;if(window._ws=null,null!=o){t=o.ws}return t}_doIdentify(){}}",
    ].join("\n");
    const code = applyReplacements(fixture, gwPatch.replacement);

    const closedCodes: number[] = [];
    const fakeWs = {
        onopen: () => {},
        send: () => { throw new Error("should be neutered"); },
        close(closeCode: number) { closedCodes.push(closeCode); }
    };
    const fakeWindow: Record<string, any> = {
        _ws: { ws: fakeWs },
        DiscordNative: {}
    };

    const result = new Function("window", "$self", `${code};return {adopted:new Socket()._connect(),packer:pickPacker("ETF","JSON",{default:{isDiscordGatewayPlaintextSet:()=>false}}),canUseZstd:Zstd.canUse()};`)(
        fakeWindow,
        plugin
    );

    assert.equal(result.adopted, undefined);
    assert.equal(fakeWindow._ws, null);
    assert.equal(fakeWs.onopen, null);
    assert.deepEqual(closedCodes, [1000]);
    assert.equal(result.packer, "JSON", "Web profile must force JSON gateway packer instead of ETF");
    assert.equal(result.canUseZstd, false, "Web profile must disable native discord_zstd so Gateway uses zlib-stream");

    // Desktop-to-Desktop keeps ETF and native zstd untouched
    const desktopPlugin = loadPlugin({ plateforme: "windows" }).plugin;
    const desktopResult = new Function("window", "$self", `${code};return {packer:pickPacker("ETF","JSON",{default:{isDiscordGatewayPlaintextSet:()=>false}}),canUseZstd:Zstd.canUse()};`)(
        { _ws: null, DiscordNative: {} },
        desktopPlugin
    );
    assert.equal(desktopResult.packer, "ETF");
    assert.equal(desktopResult.canUseZstd, true);
});

test("/verify-platform reports active boot profile separately from pending settings changes", () => {
    const { plugin, settingsStore, sentMessages } = loadPlugin({ plateforme: "playstation" });
    plugin.start();
    const cmd = plugin.commands.find((c: any) => c.name === "verify-platform");
    assert.ok(cmd);

    cmd.execute([], { channel: { id: "chan-1" } });
    assert.match(sentMessages[0].msg.content, /Active spoofed platform: Playstation \(Discord Embedded\)/);
    assert.match(sentMessages[0].msg.content, /Spoofing is live/);

    settingsStore.plateforme = "vr";
    cmd.execute([], { channel: { id: "chan-1" } });
    assert.match(sentMessages[1].msg.content, /Active spoofed platform: Playstation \(Discord Embedded\)/);
    assert.match(sentMessages[1].msg.content, /Pending change to "Android \(Discord VR\)"/);

    const inactive = loadPlugin({ plateforme: "native" });
    inactive.plugin.start();
    inactive.settingsStore.plateforme = "xbox";
    const inactiveCmd = inactive.plugin.commands.find((c: any) => c.name === "verify-platform");
    inactiveCmd.execute([], { channel: { id: "chan-2" } });
    assert.match(inactive.sentMessages[0].msg.content, /currently inactive/);
    assert.match(inactive.sentMessages[0].msg.content, /Pending profile "Xbox \(Discord Embedded\)"/);
});

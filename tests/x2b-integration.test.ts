/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function load(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
    const module = { exports: {} as Record<string, unknown> };
    const code = transformSync(source(path), { loader: path.endsWith("tsx") ? "tsx" : "ts", format: "cjs", target: "es2022" }).code;
    vm.runInNewContext(code, {
        module,
        exports: module.exports,
        require(id: string) {
            assert.ok(id in imports, `Unexpected import: ${id}`);
            return imports[id];
        },
        ...globals
    });
    return module.exports;
}

test("numeric settings validate serialized values and enforce inclusive bounds", () => {
    type Element = { props: { children: Element; onChange(value: string): void; }; };
    const changed: Array<number | bigint> = [];
    const validated: Array<number | bigint> = [];
    const errors: unknown[] = [];
    const api = load("src/components/settings/tabs/plugins/components/NumberSetting.tsx", {
        "@api/PluginManager": { isSettingDisabled: () => false },
        "@utils/types": { OptionType: { NUMBER: "number", BIGINT: "bigint" } },
        "@webpack/common": {
            React: { createElement: (_type: unknown, props: object, children: unknown) => ({ props: { ...props, children } }) },
            TextInput: "input",
            useState: () => [null, (error: unknown) => errors.push(error)]
        },
        "./Common": {
            useSettingState: (value: unknown) => [value, () => {}],
            resolveError: (value: unknown) => value === true ? null : value,
            SettingsSection: "section"
        }
    });
    const NumberSetting = api.NumberSetting as (props: object) => Element;
    for (const type of ["number", "bigint"]) {
        const min = type === "number" ? 1 : 1n;
        const max = type === "number" ? 3 : 3n;
        const element = NumberSetting({
            setting: { type, min, max, isValid: (value: number | bigint) => { validated.push(value); return true; } },
            pluginSettings: {}, definedSettings: {}, id: "value", onChange: (value: number | bigint) => changed.push(value)
        });
        for (const value of ["0", "1", "3", "4"]) element.props.children.props.onChange(value);
        if (type === "number") element.props.children.props.onChange("1.5");
    }
    assert.deepEqual(changed, [1, 3, 1.5, 1n, 3n]);
    assert.deepEqual(validated, changed);
    assert.equal(errors.filter(error => typeof error === "string").length, 4);
});

test("translation updates every mounted surface and cleans up subscribers separately", () => {
    const effects: Array<() => void> = [];
    const updates: unknown[][] = [];
    const api = load("src/plugins/translate/TranslationAccessory.tsx", {
        "@webpack/common": {
            Parser: {},
            useEffect: (effect: () => () => void) => effects.push(effect()),
            useState: () => {
                const values: unknown[] = [];
                updates.push(values);
                return [undefined, (value: unknown) => values.push(value)];
            }
        },
        "./TranslateIcon": {}, "./utils": { cl: () => "" }
    });
    const accessory = api.TranslationAccessory as (props: object) => void;
    const translate = api.handleTranslate as (id: string, value: object) => void;
    accessory({ message: { id: "same" } });
    accessory({ message: { id: "same" } });
    accessory({ message: { id: "other" } });
    const value = { text: "translated" };
    translate("same", value);
    assert.deepEqual(updates.map(values => values.length), [1, 1, 0]);
    effects[0]();
    translate("same", value);
    assert.deepEqual(updates.map(values => values.length), [1, 2, 0]);
    effects[1]();
    translate("same", value);
    assert.equal(updates[1].length, 2);
    effects[2]();
});

test("translation selection is captured when opening the menu", () => {
    const file = source("src/plugins/translate/index.tsx");
    const capture = file.indexOf("const selectedRange = getSelectedRange();");
    const action = file.indexOf("action={async () =>");
    assert.ok(capture > 0 && capture < action);
    assert.ok(file.includes("selectedRange?.toString()"));
});

test("HEVC native rejects invalid IPC buffers without starting subprocesses", async () => {
    const api = load("src/testcordplugins/hevcFallback.desktop/native.ts", {
        child_process: { execFileSync: () => assert.fail("Must validate before spawning"), spawn: () => assert.fail("Unexpected spawn") },
        fs: {}, os: {}, path: {}, "@main/utils/safeFetch": {}
    }, { ArrayBuffer });
    const convert = api.makePlayable as (event: unknown, url: unknown, buffer: unknown) => Promise<{ status: string; }>;
    for (const buffer of [{ byteLength: 5 }, new Uint8Array(4), new ArrayBuffer(0)]) {
        assert.equal((await convert(null, "blob:video", buffer)).status, "error");
    }
    assert.equal((await convert(null, {}, null)).status, "error");
});

test("HEVC uses restricted downloads and never passes renderer URLs to ffmpeg", async () => {
    const downloads: Array<{ url: string; options: { allowedHosts: string[]; }; }> = [];
    const api = load("src/testcordplugins/hevcFallback.desktop/native.ts", {
        child_process: { execFileSync: () => {}, spawn: () => assert.fail("Unsafe download must not reach ffmpeg") },
        fs: { mkdtempSync: () => "owned-temp", rmSync: () => {} },
        os: { tmpdir: () => "temp" }, path: { join: (...parts: string[]) => parts.join("/") },
        "@main/utils/safeFetch": { safeFetch: async (url: string, options: { allowedHosts: string[]; }) => {
            downloads.push({ url, options });
            throw new Error("Sensitive internal detail");
        } }
    }, { ArrayBuffer, AbortController, setTimeout, clearTimeout });
    const convert = api.makePlayable as (event: unknown, url: string, buffer: null) => Promise<{ status: string; message: string; }>;
    const result = await convert(null, "https://localhost/private", null);
    assert.equal(result.status, "error");
    assert.ok(!result.message.includes("Sensitive"));
    assert.deepEqual(Array.from(downloads[0].options.allowedHosts), ["cdn.discordapp.com", "media.discordapp.net"]);
    const file = source("src/testcordplugins/hevcFallback.desktop/native.ts");
    assert.equal(file.includes("input = url"), false);
    assert.ok(file.includes('"-protocol_whitelist", "file"'));
    assert.ok(file.includes('"-fs", String(MAX_OUTPUT_BYTES + 1)'));
    assert.ok(file.includes("64 * 1024"));
});

test("BadgeSpoofer observes streams locally without replaying stream events", async () => {
    const cleared: number[] = [];
    let sample: () => void = () => assert.fail("Accounting timer was not installed");
    let sent = 0;
    let live = true;
    const activeStream = () => live ? {} : null;
    const api = load("src/testcordplugins/BadgeSpoofer/engine.ts", {
        "@api/DataStore": { get: async () => null },
        "@utils/Logger": { Logger: class { info() {} warn() {} error() {} } },
        "@utils/misc": { sleep: async () => {} },
        "@webpack": { findByPropsLazy: () => ({
            getStreamerActiveStreamMetadata: activeStream,
            getAnalyticsToken: () => "fixture",
            getToken: () => "fixture"
        }) },
        "@webpack/common": {
            ApplicationStreamingStore: { getCurrentUserActiveStream: activeStream },
            RestAPI: { get: async () => ({ body: [] }) },
            SelectedChannelStore: { getVoiceChannelId: () => "voice" },
            ChannelStore: { getChannel: () => ({ guild_id: "guild" }) },
            RTCConnectionStore: { getMediaSessionId: () => "session", getRTCConnectionId: () => "rtc" },
            UserStore: { getCurrentUser: () => ({ id: "self" }) }
        }
    }, {
        crypto,
        setInterval: (callback: () => void) => { sample = callback; return 1; },
        clearInterval: (id: number) => cleared.push(id),
        VencordNative: { privacy: { postScienceEvents: async () => { sent++; return { status: 204 }; } } }
    });
    const engine = api.badgeSpooferEngine as {
        init(): Promise<boolean>;
        getStats(): { totalStreamHoursClaimed: number; };
        stopSpoofing(): void;
    };
    await engine.init();
    sample();
    await new Promise(resolve => setImmediate(resolve));
    live = false;
    sample();
    engine.stopSpoofing();
    assert.equal(sent, 0);
    assert.equal(engine.getStats().totalStreamHoursClaimed, 1 / 60);
    assert.deepEqual(cleared, [1]);
});

test("BadgeSpoofer opens the screen-share picker only on request and with one-click sharing off", async () => {
    let voice: string | null = null;
    let pickerAvailable = true;
    let closed = 0;
    let onClick: (() => Promise<void>) | undefined;
    const toasts: string[] = [];
    const pickerOptions: { allowOneClickGoLive: boolean; }[] = [];
    const Button = { Sizes: {}, Colors: {}, Looks: {} };
    const api = load("src/testcordplugins/BadgeSpoofer/components/BadgeSpooferModal.tsx", {
        "@utils/modal": {},
        "@webpack": { findByCode: () => pickerAvailable ? (options: { allowOneClickGoLive: boolean; }) => { pickerOptions.push(options); } : null },
        "@webpack/common": {
            Button, Forms: {}, Toasts: { Type: { MESSAGE: 0 } },
            SelectedChannelStore: { getVoiceChannelId: () => voice },
            showToast: (text: string) => toasts.push(text),
            useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}],
            useRef: () => ({ current: null }),
            useEffect: () => {},
            React: {
                createElement(type: unknown, props: { onClick?: () => Promise<void>; } | null, ...children: unknown[]) {
                    if (type === Button && children.includes("Open Screen Share")) onClick = props?.onClick;
                    return null;
                }
            }
        },
        "../engine": {
            badgeSpooferEngine: {
                getStats: () => ({ totalGamesClaimed: 0, totalHoursClaimed: 0, totalStreamHoursClaimed: 0 }),
                getIsRunning: () => false
            }
        },
        "../hypesquad": {},
        "../settings": { settings: { store: {} } }
    }, { IS_DISCORD_DESKTOP: true });
    const render = api.BadgeSpooferModal as (props: { modalProps: { onClose(): void; }; }) => unknown;
    render({ modalProps: { onClose: () => { closed++; } } });
    assert.ok(onClick, "Screen-share button is missing");
    assert.equal(pickerOptions.length, 0);
    await onClick();
    assert.equal(pickerOptions.length, 0);
    assert.match(toasts[0], /Join a voice call/);
    voice = "voice";
    await onClick();
    assert.equal(pickerOptions.length, 1);
    assert.equal(pickerOptions[0].allowOneClickGoLive, false);
    assert.equal(closed, 0);
    pickerAvailable = false;
    await onClick();
    assert.equal(pickerOptions.length, 1);
    assert.equal(closed, 1);
    assert.match(toasts[1], /Share Your Screen/);
});

test("badge tracking stays opt-in and x2b updater selection is supported end to end", () => {
    const noTrack = source("src/plugins/_core/noTrack.ts");
    assert.match(noTrack, /allowBadgeTracking:\s*\{[^}]*default:\s*false/);
    assert.ok(source("src/main/updater/http.ts").includes('["main", "dev", "dev2", "x2b"]'));
    assert.ok(source("src/api/Settings.ts").includes('"dev2" | "x2b"'));
});

test("fake profile styles follow the plugin lifecycle instead of loading globally", () => {
    const plugin = source("src/testcordplugins/fakeUserProfile/index.tsx");
    assert.ok(plugin.includes('import styles from "./styles.css?managed";'));
    assert.ok(plugin.includes("managedStyle: styles"));
    assert.equal(source("src/testcordplugins/fakeUserProfile/modal.tsx").includes('import "./styles.css";'), false);
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

const source = readFileSync(new URL("../src/testcordplugins/NameStyleChanger/index.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/testcordplugins/NameStyleChanger/style.css", import.meta.url), "utf8");
const compiled = esbuild.transformSync(source, { loader: "tsx", format: "cjs", target: "es2022" }).code;
const overrideKey = "__smynDisplayNameStylesOverride";

interface Styles {
    fontId: number;
    effectId: number;
    colors: number[];
    __smynDisplayNameStylesOverride?: boolean;
}

interface TestUser {
    id: string;
    username: string;
    globalName: string;
    displayNameStyles: Styles;
}

interface Paint {
    "data-ns-paint": boolean;
    style: Record<string, string | number>;
}

interface TestPlugin {
    started: boolean;
    start(): void;
    stop(): void;
    patches: Patch[];
    getSelfNamePaintProps(text: unknown, className?: string): Paint | undefined;
    getTextPaintProps(props: { children?: unknown; className?: string; "data-username-with-effects"?: string; }, style: Record<string, string | number>): Paint | undefined;
    flux: {
        READY(): void;
        CURRENT_USER_UPDATE(): void;
        USER_PROFILE_FETCH_SUCCESS(event: { userProfile: { user: { id: string; }; bio: string; }; }): void;
    };
}

function harness() {
    let currentUser: TestUser = {
        id: "self", username: "username", globalName: "Display Name",
        displayNameStyles: { fontId: 0, effectId: 0, colors: [123] }
    };
    const otherUser: TestUser = {
        id: "other", username: "other", globalName: "Other Name",
        displayNameStyles: { fontId: 0, effectId: 0, colors: [] }
    };
    const store = { font: "medieval", effect: "gradient", customColors: true, color1: 0x0a0809, color2: 0x424949, decodeOtherUsers: true };
    const root = { dataset: {} as Record<string, string>, style: new Map<string, string>() };
    const managedStyle = { name: "NameStyleChanger", source: css, compiled: css, enabled: false };
    const settingsDefinitions: Record<string, { onChange?: (value: unknown) => void; }> = {};
    const sharedNameStyles = new Map<string, { font?: string; effect?: string; colors?: number[]; }>();
    const cosmeticsListeners = new Set<() => void>();
    const userStore = {
        getUser: (id: string) => id === currentUser.id ? currentUser : otherUser,
        getCurrentUser: () => currentUser,
        emitChange() { }
    };
    let fontLoaded = false;
    const link = { remove() { fontLoaded = false; } };
    const module = { exports: {} as Record<string, unknown> };
    vm.runInNewContext(compiled, {
        module,
        exports: module.exports,
        setInterval() { throw new Error("Name styling must not poll"); },
        clearInterval() { throw new Error("Name styling must not need a timer"); },
        document: {
            documentElement: {
                dataset: root.dataset,
                style: {
                    setProperty: (key: string, value: string) => root.style.set(key, value),
                    removeProperty: (key: string) => root.style.delete(key)
                }
            },
            getElementById: () => fontLoaded ? link : null,
            createElement: () => link,
            head: { appendChild() { fontLoaded = true; } }
        },
        require(id: string) {
            if (id === "./style.css?managed") return { __esModule: true, default: managedStyle.name };
            if (id === "@api/Styles") return {
                requireStyle: () => managedStyle,
                compileStyle(style: typeof managedStyle) { style.compiled = style.source; },
                enableStyle() { managedStyle.enabled = true; },
                disableStyle() { managedStyle.enabled = false; }
            };
            if (id === "@api/Settings") return {
                definePluginSettings(definitions: typeof settingsDefinitions) {
                    Object.assign(settingsDefinitions, definitions);
                    return { store, plain: store };
                }
            };
            if (id === "@plugins/showMeYourName") return { __esModule: true, default: {}, DISPLAY_NAME_STYLES_OVERRIDE_KEY: overrideKey };
            if (id === "@plugins/_api/cosmetics/personalCosmetics") return {
                getVisibleSharedNameStyle: (userId: string) => sharedNameStyles.get(userId),
                subscribeCosmetics: (fn: () => void) => {
                    cosmeticsListeners.add(fn);
                    return () => cosmeticsListeners.delete(fn);
                }
            };
            if (id === "@utils/constants") return { TestcordDevs: { x2b: {}, sirphantom89: {} } };
            if (id === "@utils/types") return { __esModule: true, default: (plugin: TestPlugin) => plugin, OptionType: {} };
            if (id === "@webpack") return { findByPropsLazy: () => ({ NEO_CASTEL: 5, GRADIENT: 1, SOLID: 0, DEFAULT: 0 }) };
            if (id === "@webpack/common") return {
                UserStore: userStore,
                GuildMemberStore: { getMember: (_guild: string, id: string) => userStore.getUser(id), emitChange() { } },
                UserProfileStore: { getUserProfile: () => ({ bio: "" }) },
                FluxDispatcher: { dispatch() { } },
                React: {}
            };
            if (id.startsWith("@components/") || id.startsWith("@utils/")) return {};
            throw new Error(`Unexpected module: ${id}`);
        }
    });
    const plugin = module.exports.default as TestPlugin;
    plugin.started = true;
    return {
        plugin,
        store,
        root,
        managedStyle,
        userStore,
        otherUser,
        settingsDefinitions,
        sharedNameStyles,
        emitCosmetics() { for (const fn of cosmeticsListeners) fn(); },
        setCurrentUser(user: TestUser) { currentUser = user; }
    };
}

function applyPatch(source: string, patch: Patch): string {
    for (const replacement of [patch.replacement].flat()) {
        const match = canonicalizeMatch(replacement.match);
        assert.notEqual(typeof match, "string");
        assert.ok(match instanceof RegExp);
        assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
        assert.equal(typeof replacement.replace, "string");
        assert.ok(typeof replacement.replace === "string");
        source = source.replace(match, canonicalizeReplace(replacement.replace, "plugin"));
    }
    return source;
}

test("name styling starts and stops without timers or DOM scans", () => {
    const { plugin, root, managedStyle, userStore } = harness();
    const original = userStore.getCurrentUser().displayNameStyles;
    plugin.start();
    assert.equal(root.dataset.nsEffect, "gradient");
    assert.equal(managedStyle.enabled, true);
    assert.match(managedStyle.compiled, /--ns-user-color-1: #0a0809;/);
    assert.equal(userStore.getCurrentUser().displayNameStyles.fontId, 5);
    assert.equal(userStore.getCurrentUser().displayNameStyles.effectId, 1);
    assert.equal(userStore.getCurrentUser().displayNameStyles[overrideKey], true);
    const styled = userStore.getCurrentUser().displayNameStyles;
    assert.equal(userStore.getCurrentUser().displayNameStyles, styled);
    plugin.stop();
    plugin.started = false;
    assert.equal(userStore.getCurrentUser().displayNameStyles, original);
    assert.equal(root.dataset.nsEffect, undefined);
    assert.equal(root.style.size, 0);
    assert.equal(managedStyle.enabled, false);
    assert.equal(plugin.getSelfNamePaintProps("Display Name"), undefined);
    assert.doesNotMatch(source, /setInterval|querySelector|MutationObserver|paintSelfName/);
});

test("only matching display names are marked, not usernames or ShowMeYourName", () => {
    const { plugin } = harness();
    const paint = plugin.getSelfNamePaintProps(" Display Name ");
    assert.equal(paint?.["data-ns-paint"], true);
    assert.equal(paint?.style["--ns-name-duration"], "1.50s");
    assert.equal(plugin.getSelfNamePaintProps("Display Name suffix")?.["data-ns-paint"], true);
    for (const name of ["username", "Other Name", "Display Name longer suffix", null, {}]) {
        assert.equal(plugin.getSelfNamePaintProps(name), undefined);
    }
    assert.equal(plugin.getSelfNamePaintProps("Display Name", "smyn-native-effect"), undefined);
    assert.equal(plugin.getTextPaintProps({ children: "Display Name", "data-username-with-effects": "Display Name" }, {}), undefined);
});

test("plain Discord text keeps its existing inline styles", () => {
    const { plugin } = harness();
    const style = { color: "var(--text-strong)", fontWeight: 600 };
    const paint = plugin.getTextPaintProps({ children: "Display Name" }, style);
    assert.equal(paint?.["data-ns-paint"], true);
    assert.equal(paint?.style.color, style.color);
    assert.equal(paint?.style.fontWeight, 600);
    assert.equal(Object.keys(style).length, 2);
    assert.equal(plugin.getTextPaintProps({ children: [{ type: "span" }] }, style), undefined);
});

test("color and effect changes update existing marked names through the managed stylesheet", () => {
    const { plugin, store, root, managedStyle, settingsDefinitions } = harness();
    plugin.start();
    const paint = plugin.getSelfNamePaintProps("Display Name");
    assert.ok(paint);
    assert.equal(Object.keys(paint.style).length, 1);
    store.color1 = 0x123456;
    settingsDefinitions.color1.onChange?.(store.color1);
    assert.match(managedStyle.compiled, /--ns-user-color-1: #123456;/);
    assert.match(managedStyle.compiled, /--ns-user-color-2: #424949;/);
    store.customColors = false;
    settingsDefinitions.customColors.onChange?.(false);
    assert.equal(root.style.size, 0);
    assert.match(managedStyle.compiled, /--ns-user-color-1: #ff007f;/);
    assert.match(managedStyle.compiled, /--ns-user-color-2: #00f0ff;/);
    store.effect = "solid";
    settingsDefinitions.effect.onChange?.("solid");
    assert.equal(root.dataset.nsEffect, "solid");
    assert.equal(managedStyle.enabled, false);
    store.effect = "gradient";
    settingsDefinitions.effect.onChange?.("gradient");
    assert.equal(root.dataset.nsEffect, "gradient");
    assert.equal(managedStyle.enabled, true);
    assert.equal((managedStyle.compiled.match(/--ns-user-color-1:/g) ?? []).length, 1);
    assert.match(css, /var\(--ns-user-color-1, #ff007f\)/);
    assert.match(css, /var\(--ns-user-color-2, #00f0ff\)/);
    assert.ok(css.split("\n").filter(line => line.includes("[data-ns-paint]")).every(line => /\[data-ns-effect="(?:gradient|glow|neon)"\]/.test(line)));
    assert.match(css, /animation: ns-name-scroll var\(--ns-name-duration, 1\.5s\) linear infinite/);
});

test("dark name colors survive Discord replacing the root inline styles", () => {
    const { plugin, root, managedStyle } = harness();
    plugin.start();
    const paint = plugin.getSelfNamePaintProps("Display Name");
    assert.ok(paint);
    const stylesheet = managedStyle.compiled;
    root.style.set("font-size", "100%");
    root.style.clear();
    root.style.set("font-size", "110%");
    assert.equal(managedStyle.enabled, true);
    assert.equal(managedStyle.compiled, stylesheet);
    assert.match(stylesheet, /\[data-ns-paint\] \{ --ns-user-color-1: #0a0809; --ns-user-color-2: #424949; \}/);
    assert.doesNotMatch(source, /document\.documentElement\.style/);
});

test("server refreshes and account switches still reapply self styles", () => {
    const { plugin, userStore, setCurrentUser } = harness();
    plugin.start();
    userStore.getCurrentUser().displayNameStyles = { fontId: 0, effectId: 0, colors: [] };
    plugin.flux.READY();
    assert.equal(userStore.getCurrentUser().displayNameStyles.effectId, 1);
    setCurrentUser({ id: "new-self", username: "new-user", globalName: "New Display", displayNameStyles: { fontId: 0, effectId: 0, colors: [] } });
    plugin.flux.CURRENT_USER_UPDATE();
    assert.equal(userStore.getCurrentUser().displayNameStyles.fontId, 5);
    assert.equal(plugin.getSelfNamePaintProps("Display Name"), undefined);
    assert.equal(plugin.getSelfNamePaintProps("New Display")?.["data-ns-paint"], true);
});

test("other users' shared bio styles still decode and restore on stop", () => {
    const { plugin, otherUser, userStore } = harness();
    const original = otherUser.displayNameStyles;
    plugin.start();
    const bio = Array.from("[ns:f=medieval;e=gradient;c=#123456,#abcdef]", ch => String.fromCodePoint(ch.charCodeAt(0) + 0xe0000)).join("");
    plugin.flux.USER_PROFILE_FETCH_SUCCESS({ userProfile: { user: { id: "other" }, bio } });
    const styles = userStore.getUser("other").displayNameStyles;
    assert.equal(styles.fontId, 5);
    assert.equal(styles.effectId, 1);
    assert.deepEqual(Array.from(styles.colors), [0x123456, 0xabcdef]);
    plugin.stop();
    assert.equal(otherUser.displayNameStyles, original);
});

test("other users' shared Testcord Cosmetics API name styles apply without 3y3 bio and clean up on stop", () => {
    const { plugin, otherUser, userStore, sharedNameStyles, emitCosmetics } = harness();
    const original = otherUser.displayNameStyles;
    plugin.start();
    sharedNameStyles.set("other", { font: "medieval", effect: "gradient", colors: [0x8855ff, 0x00ddff] });
    emitCosmetics();
    const styles = userStore.getUser("other").displayNameStyles;
    assert.equal(styles.fontId, 5);
    assert.equal(styles.effectId, 1);
    assert.deepEqual(Array.from(styles.colors), [0x8855ff, 0x00ddff]);
    plugin.stop();
    assert.equal(otherUser.displayNameStyles, original);
});

test("native rendering marks the glyph element using the outer component props", () => {
    const { plugin } = harness();
    const factory = 'function Native(props){let display=props.userName;return jsx(Inner,{"data-username-with-effects":display,className:"native",children:display})}function Inner(props){return props}';
    const patched = applyPatch(factory, plugin.patches[0]);
    const render = vm.runInNewContext(`${patched};Native`, { plugin, jsx: (_type: unknown, props: Paint) => props }) as (props: { userName: string; textClassName?: string; }) => Paint;
    assert.equal(render({ userName: "Display Name" })["data-ns-paint"], true);
    assert.equal(render({ userName: "Display Name", textClassName: "smyn-native-effect" })["data-ns-paint"], undefined);
    assert.equal(render({ userName: "Other Name" })["data-ns-paint"], undefined);
});

test("plain text rendering receives paint props after its normal computed style", () => {
    const { plugin } = harness();
    const factory = 'function Text(props){let computed={color:"currentColor",...props.style};return jsx("div",{...props,style:Object.values(computed).filter(Boolean).length>0?computed:void 0,"data-text-variant":props.variant})}';
    const patched = applyPatch(factory, plugin.patches[1]);
    const render = vm.runInNewContext(`${patched};Text`, { plugin, jsx: (_type: unknown, props: Paint) => props }) as (props: { children: string; style?: { fontWeight: number; }; }) => Paint;
    const painted = render({ children: "Display Name", style: { fontWeight: 600 } });
    assert.equal(painted["data-ns-paint"], true);
    assert.equal(painted.style.fontWeight, 600);
    assert.equal(painted.style.color, "currentColor");
    assert.equal(render({ children: "username" })["data-ns-paint"], undefined);
});

for (const [name, patchIndex] of [["native", 0], ["text", 1]] as const) {
    test(`render patch applies exactly once and parses on the live ${name} module`, { skip: !process.env.NAME_STYLE_CHANGER_MODULE_DIR }, () => {
        const directory = process.env.NAME_STYLE_CHANGER_MODULE_DIR;
        assert.ok(directory);
        const { source } = JSON.parse(readFileSync(`${directory}/ns-${name}-module.json`, "utf8").replace(/^\uFEFF/, "")) as { source: string; };
        const patched = applyPatch(source, harness().plugin.patches[patchIndex]);
        assert.doesNotThrow(() => new vm.Script(`({${patched}})`));
    });
}

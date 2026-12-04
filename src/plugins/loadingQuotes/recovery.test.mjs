/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { transformSync } = require("esbuild");
const here = dirname(fileURLToPath(import.meta.url));
const read = path => readFileSync(resolve(here, path), "utf8");
function load(path, imports = {}) {
    const filename = resolve(here, path);
    const code = transformSync(readFileSync(filename, "utf8"), { loader: filename.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "React.createElement" }).code;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require(id) {
        assert.ok(Object.hasOwn(imports, id), `Unexpected import ${id}`);
        const value = imports[id];
        return value && Object.hasOwn(value, "default") ? { __esModule: true, ...value } : value;
    } }, { filename });
    return module.exports;
}
const messages = JSON.parse(read("messages.json"));
const { localizeJoke } = load("jokes.ts", { "./messages.json": { default: messages } });
const state = { effects: [], cleanups: [] };
const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, ...(children.length ? { children: children[0] } : {}) } }; }
};
const optionType = { STRING: 0, BOOLEAN: 3 };
const common = {
    React,
    i18n: { intl: { currentLocale: "de" } },
    useState: initial => [typeof initial === "function" ? initial() : initial, value => state.effects.push(value)],
    useEffect: effect => { state.cleanups.push(effect()); }
};
const author = { id: 123n };
const plugin = load("index.ts", {
    "@api/Settings": { definePluginSettings(def) {
        const store = Object.fromEntries(Object.entries(def).map(([key, option]) => [key, option.default]));
        return { def, store, use: () => store };
    } },
    "@components/ErrorBoundary": { default: { wrap: component => component } },
    "@utils/constants": { Devs: { Ven: author, KraXen72: author, UlyssesZhan: author } },
    "@utils/lazy": { makeLazy: factory => { let result; return () => result ??= factory(); } },
    "@utils/Logger": { Logger: class { error(...args) { assert.fail(String(args)); } } },
    "@utils/misc": { classes: (...values) => values.filter(Boolean).join(" "), isAnyPluginDev: id => id === "456" },
    "@utils/types": { default: value => value, OptionType: optionType },
    "@webpack/common": common,
    "file://quotes.txt": { default: "# ignored\nPreset one\n\nPreset two\n" },
    "~plugins": { default: { Example: { authors: [author] } } },
    "./jokes": { localizeJoke },
    "./MiddleFinger": { MiddleFinger: load("MiddleFinger.tsx", { "@webpack/common": common }).MiddleFinger },
    "./style.css?managed": { default: "spectrum-style" }
}).default;
const store = plugin.settings.store;
for (const key of ["jokeStrings", "loadingIllustration", "developerVoiceSpectrum"]) assert.equal(store[key], false, `${key} must be opt-in`);
for (const [key, translations] of Object.entries(messages)) {
    for (const locale of Object.keys(translations)) assert.equal(localizeJoke("Original", key, locale, true), translations[locale]);
    assert.equal(localizeJoke("Original", key, "unknown", true), translations["en-US"]);
    assert.equal(localizeJoke("Original", key, "de", false), "Original");
}
assert.equal(Object.keys(common.i18n.intl).join(","), "currentLocale");
assert.equal(plugin.joke("Original", "MODS_EAT_YOU"), "Original");
store.jokeStrings = true;
assert.equal(plugin.joke("Original", "MODS_EAT_YOU"), messages.MODS_EAT_YOU.de);
common.i18n.intl.currentLocale = "fr";
assert.equal(plugin.joke("Original", "MODS_EAT_YOU"), messages.MODS_EAT_YOU.fr);
const originalIntl = common.i18n.intl;
const quotes = ["Discord quote", "Event quote"];
plugin.mutateQuotes(quotes);
assert.deepEqual(quotes, ["Preset one", "Preset two"]);
plugin.mutateQuotes(quotes);
assert.deepEqual(quotes, ["Preset one", "Preset two"], "mutation must be idempotent");
store.enableDiscordPresetQuotes = true;
store.additionalQuotes = "Custom 1|Custom 2";
plugin.mutateQuotes(quotes);
assert.deepEqual(quotes, ["Discord quote", "Event quote", "Preset one", "Preset two", "Custom 1", "Custom 2"]);
const voice = { type: plugin.DeveloperVoiceName, props: { originalComponent: "span", userId: "123", children: "Name", className: "native-name" } };
assert.equal(voice.type(voice.props).props.className, "native-name");
store.developerVoiceSpectrum = true;
assert.equal(voice.type(voice.props).props.className, "native-name vc-loading-quotes-spectrum");
const ordinary = { type: plugin.DeveloperVoiceName, props: { originalComponent: "span", userId: "789", children: "Ordinary" } };
assert.equal(ordinary.type(ordinary.props).props.className, "");
const coreDev = { type: plugin.DeveloperVoiceName, props: { originalComponent: "span", userId: "456", children: "Core developer" } };
assert.equal(coreDev.type(coreDev.props).props.className, "vc-loading-quotes-spectrum");
const NativeIllustration = () => null;
assert.equal(plugin.LoadingIllustration({ originalComponent: NativeIllustration }).type, NativeIllustration);
store.loadingIllustration = true;
const illustrationNode = plugin.LoadingIllustration({ originalComponent: NativeIllustration });
assert.notEqual(illustrationNode.type, NativeIllustration);
assert.equal(illustrationNode.type().type, "svg", "the imported upstream SVG renders");
plugin.stop();
assert.deepEqual(quotes, ["Discord quote", "Event quote"]);
assert.equal(plugin.joke("Original", "MODS_EAT_YOU"), "Original");
assert.equal(voice.type(voice.props).props.className, "native-name");
assert.equal(plugin.LoadingIllustration({ originalComponent: NativeIllustration }).type, NativeIllustration);
assert.ok(state.effects.includes(false), "stop notifies mounted wrappers");
assert.equal(common.i18n.intl, originalIntl, "intl must not be replaced or mutated globally");
plugin.start();
assert.equal(voice.type(voice.props).props.className, "native-name vc-loading-quotes-spectrum");
plugin.stop();
assert.deepEqual(quotes, ["Discord quote", "Event quote"]);
state.cleanups.forEach(cleanup => cleanup?.());

const { canonicalizeMatch } = load("../../utils/patches.ts", { "./intlHash": load("../../utils/intlHash.ts", { "@intrnl/xxhash64": require("@intrnl/xxhash64") }) });
const { runtimeHashMessageKey } = load("../../utils/intlHash.ts", { "@intrnl/xxhash64": require("@intrnl/xxhash64") });
function apply(patch, source, index = 0) {
    const replacement = Array.isArray(patch.replacement) ? patch.replacement[index] : patch.replacement;
    const regex = canonicalizeMatch(replacement.match);
    assert.match(source, regex);
    const output = source.replace(regex, replacement.replace).replaceAll("$self", "plugin");
    assert.notEqual(output, source);
    return output;
}
for (const patch of plugin.patches.slice(1, 6)) {
    const key = patch.find.match(/intl::(\w+)/)[1];
    const hash = runtimeHashMessageKey(key);
    const property = /^[0-9]|[+/]/.test(hash) ? `["${hash}"]` : `.${hash}`;
    const source = `function title(){return a.intl.string(b.t${property})}`;
    const output = apply(patch, source);
    const result = vm.runInNewContext(`(${output})()`, { a: { intl: { string: () => "Original" } }, b: { t: { [hash]: "message" } }, plugin });
    assert.equal(result, "Original", "stopped intl wrapper restores the native result");
    plugin.start();
    const enabledResult = vm.runInNewContext(`(${output})()`, { a: { intl: { string: () => "Original" } }, b: { t: { [hash]: "message" } }, plugin });
    assert.notEqual(enabledResult, "Original", "each scoped intl patch calls the live locale joke");
    plugin.stop();
}
const troubleshooting = apply(plugin.patches[6], 'function help(){return {children:"Need help? Check out our troubleshooting guide."}}');
assert.equal(vm.runInNewContext(`(${troubleshooting})()`, { plugin }).children, "Need help? Check out our troubleshooting guide.");
plugin.start();
assert.equal(vm.runInNewContext(`(${troubleshooting})()`, { plugin }).children, `Need help? Check out our ${messages.TROUBLESHOOTING_GUIDE.fr}.`);
plugin.stop();
const loading = apply(plugin.patches[0], "function render(){return (0,a.jsx)(b.A,{setRef:this.setVideoRef,loop:true})}", 2);
const illustration = vm.runInNewContext(`(${loading}).call({setVideoRef:()=>null})`, { a: { jsx: (type, props) => ({ type, props }) }, b: { A: NativeIllustration }, plugin });
assert.equal(illustration.type, plugin.LoadingIllustration);
assert.equal(illustration.props.originalComponent, NativeIllustration);
const guestHash = runtimeHashMessageKey("GUEST_NAME_SUFFIX");
const suffix = /^[0-9]|[+/]/.test(guestHash) ? `["${guestHash}"]` : `.${guestHash}`;
const voicePatch = apply(plugin.patches[7], `function voice(props){let n="Name";return (0,a.jsxs)("span",{className:"native-name",children:[n,props.guest?a.intl.string(b.t${suffix}):""]})}`);
assert.match(voicePatch, /plugin\.DeveloperVoiceName/);
const voiceNode = vm.runInNewContext(`(${voicePatch})({user:{id:"123"}})`, { plugin, a: { jsxs: (type, props) => ({ type, props }) } });
assert.equal(voiceNode.type, plugin.DeveloperVoiceName);
assert.equal(voiceNode.props.children[0], "Name");
assert.equal(voiceNode.props.originalComponent, "span");
assert.equal(voiceNode.props.userId, "123");
assert.equal(voiceNode.type(voiceNode.props).props.className, "native-name");
const css = read("style.css");
assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation:\s*none/);
assert.equal(plugin.managedStyle, "spectrum-style");
assert.equal(Object.keys(messages).length, 6);
for (const translations of Object.values(messages)) assert.equal(Object.keys(translations).length, 29);
assert.equal(messages.MODS_EAT_YOU.de, "Vorsicht – die Discord-Mods fressen dich bekanntermaßen auf!");
assert.match(read("NOTICE.txt"), /GPL-3\.0-or-later/);
console.log("LoadingQuotes: 6 locale maps, opt-in defaults, scoped intl fallback/stop restore, quote lifecycle, developer-only voice, SVG and 8 real patch contracts passed. Live runtime not tested.");

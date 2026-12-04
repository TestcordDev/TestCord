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
const root = resolve(here, "../../..");
const read = path => readFileSync(resolve(here, path), "utf8");
const optionType = { STRING: 0, NUMBER: 1, BIGINT: 2, BOOLEAN: 3, SELECT: 4, SLIDER: 5, COMPONENT: 6, CUSTOM: 7 };
const hooks = { states: [], effects: [] };
const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } }; }
};
const common = {
    React,
    useState(value) { return [hooks.states.length ? hooks.states.shift() : typeof value === "function" ? value() : value, () => {}]; },
    useEffect(effect) { hooks.effects.push(effect); },
    useReducer: () => [0, () => {}],
    useRef: () => ({ current: null }),
};
const classes = (...values) => values.filter(Boolean).join(" ");
function definePluginSettings(def) {
    const plain = {};
    const store = new Proxy(plain, { get(target, key) {
        return Object.hasOwn(target, key) ? target[key] : def[key]?.default ?? def[key]?.options?.find(option => option.default)?.value;
    } });
    const settings = { def, store, plain, pluginName: "", use: () => store };
    return settings;
}
const types = { default: value => value, OptionType: optionType };
const shared = {
    "@api/Settings": { definePluginSettings, useSettings: () => ({}) },
    "@api/PluginManager": { isSettingHidden: (settings, setting) => typeof setting.hidden === "function" ? setting.hidden.call(settings) : Boolean(setting.hidden) },
    "@components/ErrorBoundary": { default: Object.assign(() => null, { wrap: component => component }) },
    "@utils/types": types,
    "@webpack/common": common,
    "@utils/Logger": { Logger: class { error(...args) { assert.fail(String(args)); } } },
    "@utils/constants": { Devs: { Kyuuhachi: { id: 1n } } }
};
function load(path, imports = {}) {
    const filename = resolve(here, path);
    const module = { exports: {} };
    const code = transformSync(readFileSync(filename, "utf8"), { loader: filename.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsxFactory: "React.createElement" }).code;
    vm.runInNewContext(code, { module, exports: module.exports, require(id) {
        assert.ok(Object.hasOwn(imports, id) || Object.hasOwn(shared, id), `Unexpected import ${id} in ${path}`);
        const value = imports[id] ?? shared[id];
        return value && Object.hasOwn(value, "default") ? { __esModule: true, ...value } : value;
    }, window: {} }, { filename });
    return module.exports;
}
function sourceFunction(path, name, dependencies) {
    const source = readFileSync(resolve(root, path), "utf8");
    const ts = require("typescript");
    const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const declaration = ast.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    assert.ok(declaration, `Missing real ${name} in ${path}`);
    const code = transformSync(`${declaration.getText(ast)}\nresult=${name};`, { loader: "ts" }).code;
    const context = { ...dependencies };
    vm.runInNewContext(code, context);
    return context.result;
}
const registry = load("registry.ts");
const hotkeySettings = load("../../testcordplugins/HotkeyNav/index.tsx", {
    "./style.css": {}, "@api/MemberListDecorators": {}, "@webpack": { findStoreLazy: () => ({}) }
}).settings;
const headerSettings = load("../../testcordplugins/EnrichedHeader/index.tsx", {
    "./style.css": {}, "./api": { HEADER_ZONES: [] }, "./dom": {},
    "./layout": { createHeaderLayoutRegistry: () => ({}) }, "./migration": {}, "./sidebar": {}, "./windowState": {}
}).settings;
const plugins = {
    HotkeyNav: { name: "HotkeyNav", description: "Keyboard-driven navigation", settings: hotkeySettings },
    EnrichedHeader: { name: "EnrichedHeader", description: "Header controls", settings: headerSettings }
};
let notices = 0;
const unlisten = registry.onRegistryChange(() => notices++);
const oldSchema = registry.registerSchema({ plugin: "HotkeyNav", settings: hotkeySettings });
const newSchema = registry.registerSchema({ plugin: "HotkeyNav", settings: hotkeySettings, sections: [{ id: "nav", label: "Navigation", keys: ["keybind_channelNav"] }] });
oldSchema();
assert.equal(registry.getSchemas().length, 1, "stale disposer cannot remove replacement registration");
newSchema();
assert.equal(registry.getSchemas().length, 0);
assert.throws(() => registry.registerSchema({ plugin: "HotkeyNav", settings: hotkeySettings, sections: [{ id: "bad", label: "Bad", keys: ["missing"] }] }));
assert.throws(() => registry.registerKeybind({ plugin: "HotkeyNav", settings: hotkeySettings, key: "missing" }));
assert.ok(notices >= 3);
unlisten();

const core = { customEntries: [] };
const modalCalls = [];
const closed = [];
common.openModal = factory => { modalCalls.push(factory); return `modal-${modalCalls.length}`; };
common.closeModal = id => closed.push(id);
const componentImports = {
    "@components/Button": { Button: () => null }, "@components/FormSwitch": { FormSwitch: () => null },
    "@components/Heading": { Heading: () => null }, "@components/Paragraph": { Paragraph: () => null }
};
const nativeControl = () => null;
const pluginModalCalls = [];
const search = load("search.ts", { "./registry": registry });
const hub = load("Hub.tsx", {
    ...componentImports, "~plugins": { default: plugins }, "./registry": registry, "./search": search,
    "@components/settings/tabs/plugins/components": { OptionComponentMap: Object.fromEntries(Object.values(optionType).map(type => [type, nativeControl])) },
    "@components/settings/tabs/plugins/PluginModal": { openPluginModal: plugin => pluginModalCalls.push(plugin) },
    "@utils/pluginIds": { getPluginId: plugin => plugin.id ?? plugin.name }
});
const betterSettings = load("index.tsx", {
    ...componentImports, "~plugins": { default: plugins }, "./registry": registry, "./Hub": hub,
    "@api/Styles": { enableStyle() {}, disableStyle() {} }, "@plugins/_core/settings": { default: core },
    "@components/Icons": { MainSettingsIcon: () => null }, "@testcordplugins/testcordToolbox/menu": {},
    "@utils/css": { classNameFactory: () => classes }, "@utils/discord": {}, "@webpack": { findCssClassesLazy: () => ({}) },
    "./fullHeightContext.css?managed": { default: "height" }, "./hub.css": {}
});
const plugin = betterSettings.default;
plugin.start();
assert.equal(core.customEntries.length, 1);
assert.equal(core.customEntries[0].Component, hub.SettingsHub, "the registry consumer must be exposed in native Settings customEntries");
assert.deepEqual(Array.from(registry.getSchemas(), schema => schema.plugin).sort(), ["EnrichedHeader", "HotkeyNav"]);
assert.equal(registry.getKeybinds().length, 5);
assert.equal(search.searchSettings(plugins, "hotkeynav channel navigation").filter(result => result.key === "keybind_channelNav").length, 1);
assert.equal(search.searchSettings(plugins, "EnrichedHeader headerEnabled").filter(result => result.key === "headerEnabled").length, 1);
assert.equal(search.searchSettings(plugins, "migratedFromChannelTabsV1").length, 0, "hidden internals must stay hidden");
const customDispose = registry.registerSchema({ plugin: "HotkeyNav", description: "Custom registry label", settings: hotkeySettings, sections: [{ id: "nav", label: "FindThisSection", keys: ["keybind_channelNav"] }] });
assert.equal(search.searchSettings(plugins, "FindThisSection")[0].key, "keybind_channelNav", "UI search actually consumes registered schema sections");
customDispose();

for (const [raw, expected, layer] of [["Alt+CTRL", "ctrl+alt", true], ["control+Backquote", "ctrl+backquote", false], ["meta + Shift + a", "shift+meta+keya", false], ["Ctrl+1", "ctrl+digit1", false]]) assert.equal(registry.parseKeybind(raw, layer), expected);
for (const [raw, layer] of [["", true], ["ctrl++alt", true], ["alt+unknown", false], ["ctrl+ctrl", true], ["alt+1", true], ["ctrl+a+b", false], ["ctrl", false]]) assert.equal(registry.parseKeybind(raw, layer), null);
const definitions = registry.getKeybinds();
const dm = definitions.find(definition => definition.key === "keybind_dmPositionalLayer");
const server = definitions.find(definition => definition.key === "keybind_serverPositionalLayer");
const header = definitions.find(definition => definition.plugin === "EnrichedHeader");
assert.equal(registry.keybindConflicts(dm, "shift+alt")[0], server);
hotkeySettings.store.enabled = false;
assert.equal(registry.keybindConflicts(dm, "shift+alt").length, 0, "disabled plugin bindings do not reserve shortcuts");
hotkeySettings.store.enabled = true;
const before = hotkeySettings.store[dm.key];
assert.match(registry.updateKeybind(dm, "alt+shift"), /Already used/);
assert.equal(hotkeySettings.store[dm.key], before);
assert.equal(registry.updateKeybind(dm, "ctrl+shift"), null);
assert.equal(hotkeySettings.store[dm.key], "ctrl+shift");
const parseModifier = sourceFunction("src/testcordplugins/HotkeyNav/index.tsx", "parseModifier", {});
const matchesLayer = sourceFunction("src/testcordplugins/HotkeyNav/index.tsx", "matchesLayer", { parseModifier });
let jumped = null;
class Element { closest() { return null; } }
const handler = sourceFunction("src/testcordplugins/HotkeyNav/index.tsx", "onLayerKeyDown", {
    Element, settings: hotkeySettings, matchesLayer, handleDmPositionalJump: digit => { jumped = digit; },
    handleServerPositionalJump: () => assert.fail("Wrong layer"), handleNotificationJump: () => assert.fail("Wrong layer"),
    handleChordFirst: () => assert.fail("Wrong layer"), handleChannelCategorySelect: () => assert.fail("Wrong layer")
});
const event = { target: new Element(), ctrlKey: true, altKey: false, shiftKey: true, metaKey: false, code: "Digit3", preventDefault() {}, stopPropagation() {} };
handler(event);
assert.equal(jumped, 3, "saving through the registry must drive the REAL HotkeyNav handler");
jumped = null;
handler({ ...event, target: { closest: () => true } });
assert.equal(jumped, null);
assert.equal(registry.matchesKeybind(event, "shift+ctrl", true), true);
assert.equal(registry.matchesKeybind({ ...event, altKey: true }, "shift+ctrl", true), false);
assert.equal(registry.matchesKeybind({ ...event, code: "Digit0" }, "shift+ctrl", true), false);
const collisionSettings = definePluginSettings({ shortcut: { type: optionType.STRING, default: "ctrl+shift+Digit3" }, enabled: { type: optionType.BOOLEAN, default: true } });
const collision = { plugin: "Fixture", key: "shortcut", label: "Single shortcut", settings: collisionSettings, enabledKey: "enabled" };
const disposeCollision = registry.registerKeybind(collision);
assert.equal(registry.keybindConflicts(dm, "ctrl+shift")[0], collision);
assert.equal(registry.setKeybindEnabled(dm, false), null);
assert.match(registry.setKeybindEnabled(dm, true), /Already used/);
assert.equal(hotkeySettings.store[dm.enabledKey], false);
disposeCollision();
assert.equal(registry.setKeybindEnabled(dm, true), null);
hotkeySettings.store[dm.key] = "not-a-shortcut";
assert.match(registry.setKeybindEnabled(dm, true), /valid shortcut/);
assert.equal(registry.updateKeybind(dm, "ctrl+shift"), null);
assert.match(registry.updateKeybind(header, "alt+Backquote"), /hard-codes/);
assert.equal(headerSettings.store.keybind_cycleSidebar, "ctrl+Backquote", "do not promise a configurable binding that has no native consumer");

function nodes(node, predicate) {
    if (!node || typeof node !== "object") return [];
    const children = Array.isArray(node) ? node : node.props?.children;
    return [...(predicate(node) ? [node] : []), ...[].concat(children ?? []).flatMap(child => nodes(child, predicate))];
}
const settingResult = search.searchSettings(plugins, "HotkeyNav channelTimeout").find(result => result.key === "channelTimeout");
hooks.states = ["HotkeyNav", settingResult, false];
const tree = hub.SettingsHub({});
const nativeSection = nodes(tree, node => node.props?.result === settingResult)[0];
assert.ok(nativeSection, "setting selection must navigate to a real setting view");
hooks.states = [];
const section = nativeSection.type(nativeSection.props);
const nativeNode = nodes(section, node => node.type === nativeControl)[0];
assert.equal(nativeNode.props.setting, hotkeySettings.def.channelTimeout);
assert.equal(nativeNode.props.definedSettings, hotkeySettings);
nativeNode.props.onChange(5000);
assert.equal(hotkeySettings.store.channelTimeout, 5000);
const bindingResult = search.searchSettings(plugins, "HotkeyNav keybind_dmPositionalLayer").find(result => result.key === dm.key);
hooks.states = ["HotkeyNav", bindingResult, false];
const bindingTree = hub.SettingsHub({});
const selectedBinding = nodes(bindingTree, node => node.props?.result === bindingResult)[0];
hooks.states = [];
const bindingRow = selectedBinding.type(selectedBinding.props);
assert.equal(bindingRow.props.definition, dm, "setting navigation must use the conflict-checked editor for registered shortcuts");
hooks.states = ["meta", null];
const row = bindingRow.type(bindingRow.props);
const save = nodes(row, node => node.props?.onClick && node.props.children === "Save keybind")[0];
assert.ok(save);
save.props.onClick();
assert.equal(hotkeySettings.store[dm.key], "meta", "the rendered editor saves to the consumer store");
const resultButton = nodes(tree, node => node.props?.onClick && [].concat(node.props.children ?? []).join("") === "HotkeyNav (all settings)")[0];
assert.ok(resultButton);
resultButton.props.onClick();
assert.equal(pluginModalCalls.at(-1), plugins.HotkeyNav);
betterSettings.openSettingsHub("Header");
assert.equal(modalCalls.length, 1);
assert.equal(modalCalls[0]({ onClose() {}, transitionState: 0 }).props.initialQuery, "Header");
const coreSource = read("../_core/settings.tsx");
assert.match(coreSource, /this\.customEntries\.map\(buildEntry\)/);
plugin.stop();
assert.equal(core.customEntries.length, 0);
assert.equal(registry.getKeybinds().length, 0);
assert.equal(registry.getSchemas().length, 0);
assert.deepEqual(closed, ["modal-1"]);
assert.match(registry.updateKeybind(dm, "alt"), /no longer registered/);
plugin.start();
assert.equal(registry.getKeybinds().length, 5);
plugin.stop();
console.log("BetterSettings: real schema/search/native-control integration, parser validation, layer/single conflicts, enabled conflicts, HotkeyNav real handler consumption, native entry and lifecycle passed. EnrichedHeader configured-key seam remains blocked. Live runtime not tested.");

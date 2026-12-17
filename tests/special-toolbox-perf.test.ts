/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function loadSource(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}, extra = "", names?: string[]) {
    let source = process.env.TESTCORD_PERF_BASELINE
        ? execFileSync("git", ["show", `${process.env.TESTCORD_PERF_BASELINE}:src/${path}`], { encoding: "utf8", cwd: new URL("..", import.meta.url) })
        : readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
    if (names) {
        const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
        source = file.statements.filter(statement => {
            if (ts.isFunctionDeclaration(statement)) return statement.name && names.includes(statement.name.text);
            return ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && names.includes(declaration.name.text));
        }).map(statement => statement.getText(file)).join("\n");
    }
    const { outputText } = ts.transpileModule(source + extra, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } });
    const exports: Record<string, any> = {};
    runInNewContext(outputText, {
        exports,
        require(name: string) {
            assert.ok(name in imports, `Unexpected import ${name}`);
            return imports[name];
        },
        ...globals
    });
    return exports;
}

class FixtureElement {
    dataset: Record<string, string> = {};
    textContent = "";
    media = "";
    disabled = false;
    id = "";
    className = "";
    title = "";
    attributes: { name: string; }[] = [];
    parent: FixtureElement | null = null;
    children: FixtureElement[] = [];

    append(child: FixtureElement) {
        child.remove();
        child.parent = this;
        this.children.push(child);
    }

    before(child: FixtureElement) {
        child.remove();
        if (!this.parent) return;
        child.parent = this.parent;
        this.parent.children.splice(this.parent.children.indexOf(this), 0, child);
    }

    remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
    }
}

class FixtureStyle extends FixtureElement { }
class FixtureLink extends FixtureElement { }

test("FastRender re-compaction retains only original sheets and restores exact order", () => {
    const head = new FixtureElement();
    const originals: FixtureStyle[] = [];
    const addStyle = () => {
        const style = new FixtureStyle();
        style.textContent = `.sheet-${originals.length}{color:red}\n`;
        originals.push(style);
        head.append(style);
    };
    const api = loadSource("testcordplugins/FastRender/index.ts", { "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin } }, {
        document: { head, createElement: () => new FixtureStyle(), addEventListener() { }, removeEventListener() { } },
        HTMLStyleElement: FixtureStyle,
        HTMLLinkElement: FixtureLink,
        setTimeout: () => 1,
        clearTimeout() { }
    }, "\nexports.compact = compact; exports.runs = mergedRuns;");
    api.default.start();
    addStyle();
    addStyle();
    api.compact();
    for (let i = 0; i < 30; i++) {
        addStyle();
        api.compact();
    }
    assert.equal(head.children.length, 1);
    assert.equal(head.children[0].textContent, originals.map(sheet => sheet.textContent).join(""));
    const runs = api.runs instanceof Array ? api.runs : Array.from(api.runs.values());
    assert.equal(runs.length, 1, "Old combined CSS strings must not accumulate after re-compaction");
    api.default.stop();
    assert.deepEqual(head.children, originals);
    api.default.start();
    api.compact();
    api.default.stop();
    assert.deepEqual(head.children, originals);
});

test("PanelLayout stamps and patches audio parents with one subtree query and cleans disconnected parents", () => {
    const parent = {
        isConnected: true,
        attributes: new Map<string, string>(),
        querySelector: () => null,
        hasAttribute(name: string) { return this.attributes.has(name); },
        getAttribute(name: string) { return this.attributes.get(name) ?? null; },
        setAttribute(name: string, value: string) { this.attributes.set(name, value); },
        removeAttribute(name: string) { this.attributes.delete(name); }
    };
    let audioQueries = 0;
    const panelButtons = {
        ...parent,
        parentElement: parent,
        querySelectorAll(selector: string) {
            if (selector === ":scope > audio") { audioQueries++; return [parent]; }
            return [];
        }
    };
    const root = { ...parent, querySelector: (selector: string) => selector.includes(":scope >") ? panelButtons : null };
    const names = ["patchedAudioParents", "getAudioParentAnchor", "patchAudioParentRect", "patchAudioParentRects", "unpatchAudioParentRects", "stampAttr", "updateDomAttributes"];
    const api = loadSource("testcordplugins/PanelLayout/index.tsx", {}, {
        observedPanelsRoot: root,
        S: { panelsContainer: "panels", panelButtons: "buttons", accountWrapper: "account", callControls: "calls", audioParent: "audio", panelButton: "button", chevron: "chevron", callButton: "button" },
        SCOPED_PANEL_BUTTONS_SELECTOR: ":scope > container > buttons",
        STAMPED_ATTRS: [],
        getAllButtons: () => [],
        AUDIO_BUTTON_PAIRS: [],
        Element: class { }
    }, "\nexports.update = updateDomAttributes; exports.cleanup = unpatchAudioParentRects;", names);
    api.update();
    assert.equal(audioQueries, 1, "The observer pass must reuse its audio parent node list");
    assert.equal(typeof Reflect.get(parent, "getBoundingClientRect"), "function");
    assert.equal(parent.attributes.get("data-vc-pl-audio-parent"), "");
    parent.isConnected = false;
    panelButtons.querySelectorAll = () => [];
    api.update();
    assert.equal(Object.hasOwn(parent, "getBoundingClientRect"), false);
    assert.equal(Object.hasOwn(parent, "getClientRects"), false);
    api.cleanup();
});

test("ChromeTabs web removal preserves MRU fallback without nested tab scans", () => {
    const history = [1, 10, 2, 11, 3, 12];
    const items = history.map(id => ({ id, guildId: "@me", channelId: String(id), ...(id > 3 ? { web: { pageId: String(id) } } : {}) }));
    let someCalls = 0;
    class CountingArray extends Array {
        some(...args: Parameters<Array<unknown>["some"]>) {
            someCalls++;
            return super.some(...args);
        }
    }
    const tabs = CountingArray.from(items);
    const api = loadSource("testcordplugins/chromeTabs/util/store.ts", {}, {
        tabs,
        activationHistory: history,
        activeId: 12,
        getActiveTab: () => items.at(-1),
        emit() { },
        activateTab() { assert.fail("Unexpected navigation"); }
    }, "\nexports.snapshot = () => ({ tabs, activationHistory, activeId });", ["removeWebTabs"]);
    api.removeWebTabs(false);
    const snapshot = api.snapshot();
    assert.deepEqual(Array.from(snapshot.tabs, (tab: { id: number; }) => tab.id), [1, 2, 3]);
    assert.deepEqual(Array.from(snapshot.activationHistory), [1, 2, 3]);
    assert.equal(snapshot.activeId, 3);
    assert.equal(someCalls, 1, "Only the initial web-tab eligibility check may scan tabs");
});

test("ChromeTabs render settings keys retain identity and exact subscriptions", () => {
    for (const [path, keys] of [
        ["ChromeTab", { TAB_LABEL_SETTINGS_KEYS: ["useDisplayNames", "showDmStatus"], TAB_SETTINGS_KEYS: ["showUnreadBadges"] }],
        ["ChromeTabsStrip", { STRIP_SETTINGS_KEYS: ["maxTabWidth", "enableKeybinds"] }]
    ] as const) {
        const names = Object.keys(keys);
        const source = readFileSync(new URL(`../src/testcordplugins/chromeTabs/components/${path}.tsx`, import.meta.url), "utf8");
        const api = loadSource(`testcordplugins/chromeTabs/components/${path}.tsx`, {}, {}, `\nexports.keys = () => [${names.join(",")}];`, names);
        names.forEach((name, index) => {
            assert.ok(source.includes(`settings.use(${name})`));
            assert.equal(api.keys()[index], api.keys()[index]);
            assert.deepEqual(Array.from(api.keys()[index]), Reflect.get(keys, name));
        });
    }
});

test("PanelLayout module snapshots sort only at mount or registry notifications and unsubscribe", () => {
    const effects: (() => () => void)[] = [];
    let state: unknown;
    let hasState = false;
    let orderReads = 0;
    const api = loadSource("testcordplugins/PanelLayout/modules/state.ts", {
        "@webpack/common": {
            useState(initial: unknown) {
                if (!hasState) {
                    state = typeof initial === "function" ? initial() : initial;
                    hasState = true;
                }
                return [state, (value: unknown) => { state = typeof value === "function" ? value(state) : value; }];
            },
            useEffect(effect: () => () => void) { effects.push(effect); }
        }
    });
    const a = { id: "a", get order() { orderReads++; return 2; } };
    const b = { id: "b", get order() { orderReads++; return 1; } };
    api.registeredModules.set("a", a);
    api.registeredModules.set("b", b);
    assert.deepEqual(Array.from(api.useModules(), (module: { id: string; }) => module.id), ["b", "a"]);
    const cleanup = effects[0]();
    orderReads = 0;
    const first = api.useModules();
    assert.equal(api.useModules(), first, "Parent rerenders must reuse the module snapshot");
    assert.equal(orderReads, 0, "Parent rerenders must not re-sort the registry");
    api.registeredModules.delete("b");
    api.notifyModulesChanged();
    assert.deepEqual(Array.from(api.useModules(), (module: { id: string; }) => module.id), ["a"]);
    cleanup();
    const stopped = state;
    api.registeredModules.clear();
    api.notifyModulesChanged();
    assert.equal(state, stopped, "Unmount must release the registry listener");
});

test("Toolbox theme checks normalize enabled IDs once and keep toggle behavior", () => {
    const settings = { useQuickCss: true, enabledThemes: ["THEME-ID", "Legacy.CSS"] };
    let scans = 0;
    settings.enabledThemes.some = (...args) => { scans++; return Array.prototype.some.apply(settings.enabledThemes, args); };
    const menu = Object.fromEntries(["MenuCheckboxItem", "MenuItem", "MenuGroup"].map(name => [name, name]));
    const api = loadSource("testcordplugins/testcordToolbox/menu.tsx", {}, {
        Settings: settings,
        Menu: menu,
        React: {
            Fragment: "fragment",
            createElement(type: string, props: object | null, ...children: unknown[]) { return { type, props, children }; }
        },
        themeFileToId: (name: string) => name.replace(".css", ""),
        openSettingsTabModal() { }
    }, "", ["buildThemeMenuEntries"]);
    const tree = api.buildThemeMenuEntries([
        { id: "theme-id", fileName: "modern.css", name: "Modern" },
        { id: "legacy-id", fileName: "legacy.css", name: "Legacy" },
        { id: "disabled", fileName: "disabled.css", name: "Disabled" }
    ]);
    const entries = tree.children.at(-1).children[0];
    assert.deepEqual(Array.from(entries, (entry: { props: { checked: boolean; }; }) => entry.props.checked), [true, true, false]);
    assert.equal(scans, 0, "Theme rows must not scan the enabled theme array");
    entries[1].props.action();
    assert.deepEqual(Array.from(settings.enabledThemes), ["THEME-ID"]);
    entries[2].props.action();
    assert.deepEqual(Array.from(settings.enabledThemes), ["THEME-ID", "Legacy.CSS", "disabled"]);
});

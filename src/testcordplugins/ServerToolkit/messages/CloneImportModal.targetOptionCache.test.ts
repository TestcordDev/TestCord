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

type Element = { type: unknown; props: { children?: unknown; className?: string; value?: string; }; };
type Component = (props: unknown) => Element;

const Button = Object.assign(() => null, {
    Sizes: { SMALL: "small" },
    Colors: { BRAND: "brand", PRIMARY: "primary", RED: "red" },
    Looks: { LINK: "link" },
});

function createRenderer() {
    interface Hook {
        value?: any;
        deps?: readonly unknown[];
        cleanup?: () => void;
    }

    const hooks: Hook[] = [];
    const pending: Array<{ hook: Hook; effect: () => void | (() => void); }> = [];
    let cursor = 0;
    let dirty = false;
    const sameDeps = (a?: readonly unknown[], b?: readonly unknown[]) =>
        !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

    function useState(initial: unknown) {
        const index = cursor++;
        const hook = hooks[index] ??= {};
        if (!("value" in hook)) hook.value = typeof initial === "function" ? initial() : initial;
        const setState = (next: unknown) => {
            const value = typeof next === "function" ? next(hook.value) : next;
            if (!Object.is(value, hook.value)) {
                hook.value = value;
                dirty = true;
            }
        };
        return [hook.value, setState];
    }

    function useMemo(compute: () => unknown, deps: readonly unknown[]) {
        const hook = hooks[cursor++] ??= {};
        if (!sameDeps(hook.deps, deps)) {
            hook.value = compute();
            hook.deps = deps;
        }
        return hook.value;
    }

    function useEffect(effect: () => void | (() => void), deps: readonly unknown[]) {
        const hook = hooks[cursor++] ??= {};
        if (!sameDeps(hook.deps, deps)) {
            hook.deps = deps;
            pending.push({ hook, effect });
        }
    }

    const React = {
        createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element {
            return { type, props: { ...props, children: children.length === 1 ? children[0] : children } };
        },
    };

    function render(component: Component, props: unknown) {
        let tree: Element;
        do {
            dirty = false;
            cursor = 0;
            pending.length = 0;
            tree = component(props);
            for (const { hook, effect } of pending) {
                hook.cleanup?.();
                hook.cleanup = effect() ?? undefined;
            }
        } while (dirty);
        return tree!;
    }

    return {
        React,
        useState,
        useMemo,
        useEffect,
        render,
    };
}

function elements(node: unknown, type: string, out: Element[] = []): Element[] {
    if (Array.isArray(node)) {
        for (const child of node) elements(child, type, out);
    } else if (node && typeof node === "object") {
        const element = node as Element;
        if (element.type === type) out.push(element);
        elements(element.props?.children, type, out);
    }
    return out;
}

function targetOptions(tree: Element) {
    return elements(tree, "select").filter(select => select.props.className === "mc-select")
        .map(select => elements(select.props.children, "option"));
}

function optionSignatures(tree: Element) {
    return targetOptions(tree).map(options => options.map(option => [option.props.value, option.props.children]));
}

function loadModal(file: string, name: string, dependencies: Record<string, unknown>): Component {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
        + `\nexport { ${name} as TestModal };`;
    const module = { exports: {} as Record<string, Component> };
    const { code } = transformSync(source, { loader: "tsx", format: "cjs" });
    runInNewContext(code, {
        module,
        exports: module.exports,
        require(id: string) {
            if (id in dependencies) return dependencies[id];
            throw new Error(`Unexpected import ${id}`);
        },
    });
    return module.exports.TestModal;
}

function baseDependencies(renderer: ReturnType<typeof createRenderer>) {
    const store = { sendMode: "plain", delayMs: 250 };
    return {
        "@components/FormSwitch": { FormSwitch: "FormSwitch" },
        "@utils/modal": { ModalContent: "ModalContent", ModalFooter: "ModalFooter", openModal() {} },
        "@webpack/common": {
            Button,
            Forms: { FormSection: "FormSection", FormText: "FormText" },
            Modal: "Modal",
            React: renderer.React,
            Select: "Select",
            Text: "Text",
            TextInput: "TextInput",
            useEffect: renderer.useEffect,
            useMemo: renderer.useMemo,
            useState: renderer.useState,
        },
        "../settings": {
            getMirrorPairs: () => [],
            setMirrorPair() {},
            settings: { store, use: () => store },
        },
    };
}

test("CloneModal reuses target option trees across live progress notifications", () => {
    const renderer = createRenderer();
    const listeners = new Set<() => void>();
    const runner = {
        running: false,
        liveActive: false,
        log: [] as string[],
        status: {} as Record<string, string>,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        setLive() {},
        stop() {},
        start() {},
    };
    const rows = [
        { id: "source-text-a", name: "a", type: 0, category: "", readable: true, targetId: "target-text", include: true },
        { id: "source-text-b", name: "b", type: 0, category: "", readable: true, targetId: "target-text", include: true },
        { id: "source-voice", name: "voice", type: 2, category: "", readable: true, targetId: "target-voice", include: true },
    ];
    const choices = [
        { id: "target-text", label: "General", type: 0 },
        { id: "target-news", label: "News", type: 5 },
        { id: "target-voice", label: "Voice", type: 2 },
        { id: "target-category", label: "Category", type: 4 },
    ];
    const CloneModal = loadModal("CloneModal.tsx", "CloneModal", {
        ...baseDependencies(renderer),
        "./engine": {
            buildRows: () => rows,
            channelsCompatible: (a: number, b: number) => (a === 5 ? 0 : a) === (b === 5 ? 0 : b),
            guessTarget: () => "target",
            listTargetGuilds: () => [{ id: "target", name: "Target", owned: true }],
            loadSummary: () => new Promise(() => {}),
            nativeAvailable: true,
            resetProgress: async () => {},
            runner,
            targetChoices: () => choices,
            TYPE_LABEL: {},
        },
    });
    const props = { modalProps: { onClose() {} }, guild: { id: "source", name: "Source" } };
    let tree = renderer.render(CloneModal, props);
    const initialOptions = optionSignatures(tree);
    const initialOptionNodes = new Set(targetOptions(tree).flat());
    assert.deepEqual(initialOptions, [
        [["", "- no match -"], ["target-text", "General"], ["target-news", "News"]],
        [["", "- no match -"], ["target-text", "General"], ["target-news", "News"]],
        [["", "- no match -"], ["target-voice", "Voice"]],
    ]);

    runner.status["source-text-a"] = "20 msg";
    runner.log.push("copied 20");
    for (const listener of listeners) listener();
    tree = renderer.render(CloneModal, props);

    assert.deepEqual(optionSignatures(tree), initialOptions, "progress must preserve every target option");
    assert.ok(elements(tree, "span").some(e => e.props.className === "mc-status" && e.props.children === "20 msg"));
    assert.ok(elements(tree, "div").some(e => e.props.className === "mc-log-line" && e.props.children === "copied 20"));
    const rebuiltOptions = targetOptions(tree).flat().filter(option => !initialOptionNodes.has(option)).length;
    assert.equal(rebuiltOptions, 0, "a progress notification must not rebuild target option trees");
});

test("ImportModal reuses target option trees across live progress notifications", () => {
    const renderer = createRenderer();
    const listeners = new Set<() => void>();
    const runner = {
        running: false,
        log: [] as string[],
        status: {} as Record<string, string>,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        stop() {},
        startImport() {},
    };
    const imported = ["import-a", "import-b"].map(key => ({
        key,
        guildId: "export",
        channelName: "general",
        categoryName: "",
        isThread: false,
        format: "json",
        messages: [{}],
        warnings: [],
    }));
    imported.push({
        key: "import-thread",
        guildId: "export",
        channelName: "thread",
        categoryName: "general",
        isThread: true,
        format: "json",
        messages: [{}],
        warnings: [],
    });
    const choices = [
        { id: "target-text", label: "General", type: 0 },
        { id: "target-news", label: "News", type: 5 },
        { id: "target-voice", label: "Voice", type: 2 },
        { id: "target-stage", label: "Stage", type: 13 },
        { id: "target-forum", label: "Forum", type: 15 },
        { id: "target-media", label: "Media", type: 16 },
        { id: "target-category", label: "Category", type: 4 },
    ];
    const ImportModal = loadModal("ImportModal.tsx", "ImportModal", {
        ...baseDependencies(renderer),
        "./engine": {
            guildChans: () => choices.map(c => ({ ...c, name: c.label.toLowerCase(), parentId: null })),
            loadSummary: () => new Promise(() => {}),
            nativeAvailable: true,
            resetImportProgress: async () => {},
            runner,
            targetChoices: () => choices,
        },
        "./importer": {
            clearImported() {},
            FileResolver: class {},
            IMPORT_EXTENSIONS: [".json"],
            listImported: () => imported,
            parseExportFile: async () => {},
            putImported() {},
        },
    });
    const props = { modalProps: { onClose() {} }, guild: { id: "target", name: "Target" } };
    let tree = renderer.render(ImportModal, props);
    const initialOptions = optionSignatures(tree);
    const initialOptionNodes = new Set(targetOptions(tree).flat());
    const channelOptions = [
        ["", "- no match -"], ["target-text", "General"], ["target-news", "News"],
        ["target-voice", "Voice"], ["target-stage", "Stage"],
    ];
    const threadOptions = [
        ["", "- no match -"], ["target-text", "General"], ["target-news", "News"],
        ["target-forum", "Forum"], ["target-media", "Media"],
    ];
    assert.deepEqual(initialOptions, [channelOptions, channelOptions, threadOptions]);

    runner.status["import-a"] = "20 msg";
    runner.log.push("imported 20");
    for (const listener of listeners) listener();
    tree = renderer.render(ImportModal, props);

    assert.deepEqual(optionSignatures(tree), initialOptions, "progress must preserve every target option");
    assert.ok(elements(tree, "span").some(e => e.props.className === "mc-status" && e.props.children === "20 msg"));
    assert.ok(elements(tree, "div").some(e => e.props.className === "mc-log-line" && e.props.children === "imported 20"));
    const rebuiltOptions = targetOptions(tree).flat().filter(option => !initialOptionNodes.has(option)).length;
    assert.equal(rebuiltOptions, 0, "a progress notification must not rebuild target option trees");
});

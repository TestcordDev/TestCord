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

type Option = { value: string; label: string; };
type Element = { type: unknown; props: { children?: unknown; className?: string; options?: Option[]; "aria-label"?: string; entries?: unknown; }; };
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
        useRef: (value: unknown) => useState(() => ({ current: value }))[0],
        useStateFromStores: (_stores: unknown, selector: () => unknown, deps: unknown[]) => useMemo(selector, deps),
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
    return elements(tree, "ToolkitSelect").filter(select => /^(?:Destination for|Parent channel for) /.test(select.props["aria-label"] ?? ""))
        .map(select => select.props.options ?? []);
}

function optionSignatures(tree: Element) {
    return targetOptions(tree).map(options => Array.from(options, option => [option.value, option.label]));
}

function loadModal(file: string, name: string, dependencies: Record<string, unknown>): Component {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
        + `\nexport { ${name} as TestModal };`;
    const module = { exports: {} as Record<string, Component> };
    const { code } = transformSync(source, { loader: "tsx", format: "cjs" });
    runInNewContext(code, {
        module,
        exports: module.exports,
        React: (dependencies["@webpack/common"] as { React: unknown; }).React,
        require(id: string) {
            if (id in dependencies) return dependencies[id];
            throw new Error(`Unexpected import ${id}`);
        },
    });
    return module.exports.TestModal;
}

function baseDependencies(renderer: ReturnType<typeof createRenderer>, runner: { subscribe(fn: () => void): () => void; status: unknown; log: unknown; }) {
    const store = { sendMode: "plain", delayMs: 250, copyThreads: true };
    return {
        "@components/Button": { Button },
        "@components/FormSwitch": { FormSwitch: "FormSwitch" },
        "@components/Icons": { OwnerCrownIcon: "OwnerCrownIcon", InfoIcon: "InfoIcon" },
        "@utils/misc": { sleep() {} },
        "@webpack/common": {
            Checkbox: "Checkbox",
            lodash: {},
            Modal: "Modal",
            openModal() {},
            React: renderer.React,
            useEffect: renderer.useEffect,
            useMemo: renderer.useMemo,
            useRef: renderer.useRef,
            useState: renderer.useState,
            useStateFromStores: renderer.useStateFromStores,
        },
        "../components": { Section: "Section", ToolkitInput: "ToolkitInput", ToolkitSelect: "ToolkitSelect", ProgressLog: "ProgressLog" },
        "./components": {
            SendMode: "SendMode",
            copyProgressLog() {},
            useCopyProgress() {
                const [, tick] = renderer.useState(0) as [number, (update: (value: number) => number) => void];
                renderer.useEffect(() => runner.subscribe(() => tick(n => n + 1)), []);
                return { ready: true, running: true, saved: {}, status: runner.status, log: runner.log };
            },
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
        log: [] as Array<{ text: string; level: string; }>,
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
        ...baseDependencies(renderer, runner),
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
            TYPE_LABEL: { 0: "text", 2: "voice", 5: "announcement" },
        },
    });
    const props = { modalProps: { onClose() {} }, guild: { id: "source", name: "Source" } };
    let tree = renderer.render(CloneModal, props);
    const initialOptions = optionSignatures(tree);
    const initialOptionNodes = new Set(targetOptions(tree).flat());
    assert.deepEqual(initialOptions, [
        [["", "No match"], ["target-text", "General"], ["target-news", "News"]],
        [["", "No match"], ["target-text", "General"], ["target-news", "News"]],
        [["", "No match"], ["target-voice", "Voice"]],
    ]);

    runner.status["source-text-a"] = "20 msg";
    runner.log.push({ text: "copied 20", level: "info" });
    for (const listener of listeners) listener();
    tree = renderer.render(CloneModal, props);

    assert.deepEqual(optionSignatures(tree), initialOptions, "progress must preserve every target option");
    assert.ok(elements(tree, "span").some(e => e.props.className?.includes("vc-st-status") && e.props.children === "20 msg"));
    assert.equal(elements(tree, "ProgressLog").length, 1);
    const rebuiltOptions = targetOptions(tree).flat().filter(option => !initialOptionNodes.has(option)).length;
    assert.equal(rebuiltOptions, 0, "a progress notification must not rebuild target option trees");
});

test("ImportModal reuses target option trees across live progress notifications", () => {
    const renderer = createRenderer();
    const listeners = new Set<() => void>();
    const runner = {
        running: false,
        log: [] as Array<{ text: string; level: string; }>,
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
        ...baseDependencies(renderer, runner),
        "./engine": {
            guildChans: () => choices.map(c => ({ ...c, name: c.label.toLowerCase(), parentId: null })),
            IMPORT_TEXT_TYPES: new Set([0, 2, 5, 13]),
            IMPORT_PARENT_TYPES: new Set([0, 5, 15, 16]),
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
        ["", "No match"], ["target-text", "General"], ["target-news", "News"],
        ["target-voice", "Voice"], ["target-stage", "Stage"],
    ];
    const threadOptions = [
        ["", "No match"], ["target-text", "General"], ["target-news", "News"],
        ["target-forum", "Forum"], ["target-media", "Media"],
    ];
    assert.deepEqual(initialOptions, [channelOptions, channelOptions, threadOptions]);

    runner.status["import-a"] = "20 msg";
    runner.log.push({ text: "imported 20", level: "info" });
    for (const listener of listeners) listener();
    tree = renderer.render(ImportModal, props);

    assert.deepEqual(optionSignatures(tree), initialOptions, "progress must preserve every target option");
    assert.ok(elements(tree, "span").some(e => e.props.className?.includes("vc-st-status") && e.props.children === "20 msg"));
    assert.equal(elements(tree, "ProgressLog").length, 1);
    const rebuiltOptions = targetOptions(tree).flat().filter(option => !initialOptionNodes.has(option)).length;
    assert.equal(rebuiltOptions, 0, "a progress notification must not rebuild target option trees");
});

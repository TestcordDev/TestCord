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

interface ToastEntry {
    text: string;
    variant?: string;
    position?: string;
}

function harness() {
    const entries: ToastEntry[] = [];
    let pops = 0;
    let lookups = 0;
    const factorySource = "currentToastMap:new Map,queuedToastsMap:new Map";
    const context = vm.createContext({
        show: (entry: ToastEntry) => entries.push(entry),
        pop: () => pops++
    });
    const exports: Record<string, unknown> = vm.runInContext(`({
        P0: function(e) {
            const state = {currentToastMap: new Map, queuedToastsMap: new Map};
            const current = state.currentToastMap.get(e.surface);
            if (current?.toast.toastKey === e.toastKey) state.queuedToastsMap.set(e.surface, []);
            show(e);
        },
        VD: function(surface) {
            const state = {currentToastMap: new Map, queuedToastsMap: new Map};
            state.currentToastMap.delete(surface);
            pop();
        },
        WE: function() {}
    })`, context);
    const source = readFileSync(new URL("../src/webpack/common/utils.ts", import.meta.url), "utf8");
    const toastSource = source.slice(source.indexOf("const ToastType ="), source.indexOf("export const UserUtils ="))
        .replace(/^export /gm, "") + "\nglobalThis.api = { Toasts, showToast };";
    const sandbox = {
        logger: { warn: (message: string) => assert.fail(message) },
        filters: {
            byCode: (...code: string[]) => (value: unknown) => typeof value === "function" && code.every(part => String(value).includes(part))
        },
        mapMangledModule(anchor: string, mappers: Record<string, (value: unknown) => boolean>) {
            lookups++;
            assert.ok(factorySource.includes(anchor), `Missing module anchor: ${anchor}`);
            const result: Record<string, unknown> = {};
            for (const [name, filter] of Object.entries(mappers)) result[name] = Object.values(exports).find(filter);
            return result;
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(transformSync(toastSource, { loader: "ts" }).code, sandbox);
    const api = (sandbox as typeof sandbox & { api: {
        Toasts: { show(data: { id?: string; message: string; type?: string; }): void; pop(): void; };
        showToast(message: string | ToastEntry, type?: string, options?: { position?: number; }): void;
    }; }).api;
    return { api, entries, pops: () => pops, lookups: () => lookups };
}

test("resolves the updated mangled toast actions and preserves legacy options", () => {
    const h = harness();
    h.api.showToast("Saved", "success", { position: 1 });
    assert.equal(h.entries.length, 1);
    assert.equal(h.entries[0].text, "Saved");
    assert.equal(h.entries[0].variant, "success");
    assert.equal(h.entries[0].position, "bottom");
    h.api.showToast("Failed", "failure");
    assert.equal(h.entries[1].variant, "critical");
    assert.equal(h.lookups(), 1);
});

test("keeps native toast data and repeated legacy toast IDs working", () => {
    const h = harness();
    const native: ToastEntry = { text: "Native", variant: "default" };
    h.api.showToast(native);
    assert.equal(h.entries[0], native);
    h.api.Toasts.show({ id: "progress", message: "Starting" });
    h.api.Toasts.show({ id: "progress", message: "Finished" });
    assert.equal(h.pops(), 1);
    h.api.Toasts.pop();
    assert.equal(h.pops(), 2);
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { transformSync } from "esbuild";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src/testcordplugins/PanelLayout/index.tsx", import.meta.url), "utf8");
const detection = readFileSync(new URL("../src/testcordplugins/PanelLayout/modules/buttonDetection.ts", import.meta.url), "utf8");
const loadCode = transformSync(
    detection.slice(detection.indexOf("export const TOGGLE_LABELS"), detection.indexOf("const TOGGLE_LABEL_ENTRIES")).replace("export ", "")
    + source.slice(source.indexOf("interface ButtonConfig"), source.indexOf("function getBtnCfg("))
    + "(async () => { await loadConfigs(); return buttonConfigs; })();",
    { loader: "ts" }
).code;

interface Config {
    label: string;
    hidden?: boolean;
    order?: number;
    keybind?: string;
}

type Configs = Record<string, Config>;

async function load(disk: Configs, cache: Configs) {
    const plain = { buttonConfigs: disk };
    const saves: Configs[] = [];
    let diskWrites = 0;
    const configs: Configs = await runInNewContext(loadCode, {
        getPanelLayoutPlainSettings: () => plain,
        SettingsStore: { markAsChanged: () => { diskWrites++; } },
        DataStore: {
            get: async () => cache,
            set: async (key: string, value: Configs) => {
                assert.equal(key, "panel-layout-configs");
                saves.push(value);
            },
        },
    });
    return structuredClone({ configs, disk: plain.buttonConfigs, diskWrites, saves });
}

test("the enabled drawer setting wins over hidden legacy entries from disk and cache", async () => {
    const expected = {
        "Toggle Plugin Panel": { label: "Toggle Plugin Panel", hidden: false, order: 150 },
        "Mute": { label: "Mute", order: 160 },
    };
    const result = await load({
        ...expected,
        "Hide Plugin Panel": { label: "Hide Plugin Panel", hidden: true, order: 0 },
    }, {
        "Show Plugin Panel": { label: "Show Plugin Panel", hidden: true },
        "Toggle Plugin Panel": { label: "Toggle Plugin Panel", hidden: true },
    });
    assert.deepEqual(result, { configs: expected, disk: expected, diskWrites: 1, saves: [expected] });

    const reloaded = await load(result.disk, result.saves[0]);
    assert.deepEqual(reloaded, { configs: expected, disk: expected, diskWrites: 0, saves: [] });
});

test("a legacy-only drawer setting keeps its customizations under the current label", async () => {
    for (const label of ["Show Plugin Panel", "Hide Plugin Panel"]) {
        const legacy = { label, hidden: true, order: 20, keybind: "Ctrl+P" };
        const expected = { "Toggle Plugin Panel": { ...legacy, label: "Toggle Plugin Panel" } };
        const result = await load({}, { [label]: legacy });
        assert.deepEqual(result, { configs: expected, disk: expected, diskWrites: 1, saves: [expected] });
    }
});

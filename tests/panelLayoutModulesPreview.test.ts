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

const detection = readFileSync(new URL("../src/testcordplugins/PanelLayout/modules/buttonDetection.ts", import.meta.url), "utf8");
const preview = readFileSync(new URL("../src/testcordplugins/PanelLayout/modules/marketplace/UserAreaReorderTab.tsx", import.meta.url), "utf8");
const code = transformSync(
    detection.slice(detection.indexOf("export interface BtnItem")).replaceAll("export ", "")
    + preview.slice(preview.indexOf("function getAccountPreviewButtons("), preview.indexOf("function PreviewButtonIcon("))
    + "getAccountPreviewButtons;",
    { loader: "ts" }
).code;

const native = ["Toggle Plugin Panel", "Mute", "Input Options", "Deafen", "Output Options", "User Settings"];
const button = (label: string) => ({
    getAttribute: (name: string) => name === "aria-label" ? label : null,
    querySelector: () => null,
    querySelectorAll: () => [],
});

const audioPair = (primary: string, options: string) => ({ querySelectorAll: () => [button(primary), button(options)] });

function rows(layout: string, configs: Record<string, { order?: number; hidden?: boolean; }> = {}, pluginsCollapsed = false) {
    const getRows = runInNewContext(code, {
        document: { querySelector: (selector: string) => ({
            children: selector.includes("actionButtons_")
                ? [button("Turn On Camera")]
                : [
                    button("Panel Layout"),
                    audioPair("Mute", "Input Options"),
                    audioPair("Deafen", "Output Options"),
                    button("User Settings"),
                    button(pluginsCollapsed ? "Show Plugin Panel" : "Hide Plugin Panel"),
                ],
        }) },
    });
    const { top, bottom } = getRows(layout, configs, { pluginsCollapsed });
    return {
        top: Array.from(top, (button: { id: string; }) => button.id),
        bottom: Array.from(bottom, (button: { id: string; }) => button.id),
    };
}

test("split Modules previews keep the three arrows in the profile row only", () => {
    for (const layout of ["split_row", "split_grid2", "split_grid3", "split_grid4"]) {
        assert.deepEqual(rows(layout), { top: ["Panel Layout"], bottom: native });
        assert.deepEqual(rows(layout, {}, true), { top: [], bottom: native });
    }
});

test("Modules previews respect independent arrow visibility and saved native order", () => {
    assert.deepEqual(rows("split_row", {
        "Input Options": { hidden: true },
        "Output Options": { order: 20 },
        "Deafen": { order: 10 },
        "Mute": { order: 30 },
        "Toggle Plugin Panel": { order: 40 },
    }), {
        top: ["Panel Layout"],
        bottom: ["User Settings", "Deafen", "Output Options", "Mute", "Toggle Plugin Panel"],
    });
    assert.deepEqual(rows("split_row", { "Deafen": { order: 20 }, "Toggle Plugin Panel": { hidden: true } }).bottom,
        ["Mute", "Input Options", "User Settings", "Deafen", "Output Options"]);
});

test("the all-top and hidden layouts do not show a profile button row", () => {
    assert.deepEqual(rows("all_top"), { top: ["Panel Layout", ...native.slice(1)], bottom: [] });
    assert.deepEqual(rows("hidden"), { top: [], bottom: [] });
});

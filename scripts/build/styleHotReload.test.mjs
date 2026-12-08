/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const probe = `
    import { build } from "esbuild";
    import { resolve } from "node:path";
    import { stylePlugin } from "./scripts/build/common.mjs";
    const result = await build({
        stdin: {
            contents: 'import "./style.css"; export { default } from "./style.css?managed";',
            resolveDir: resolve("src/plugins/betterFolders"),
            sourcefile: resolve("src/plugins/betterFolders/index.ts")
        },
        outfile: "css-hot-reload.js",
        bundle: true,
        write: false,
        plugins: [stylePlugin]
    });
    console.log(JSON.stringify(result.outputFiles.map(file => ({ path: file.path, text: file.text }))));
`;

for (const flags of [[], ["--dev"], ["--watch"]]) {
    test(`plain plugin CSS stays hot-reloadable in ${flags[0] ?? "production"}`, () => {
        const files = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", probe, "--", ...flags], { cwd, encoding: "utf8" }));
        const js = files.find(file => file.path.endsWith(".js")).text;
        const css = files.find(file => file.path.endsWith(".css"));
        assert.ok(js.includes("VencordStyles"), "explicit ?managed imports must still register");
        if (flags.length) {
            assert.ok(css?.text.includes(".vc-betterFolders-sidebar"), "old renderers need plugin rules in the hot-reloaded CSS");
            assert.ok(!js.includes("VencordPluginAutoStyles"), "dev CSS must not depend on newly loaded JavaScript");
        } else {
            assert.equal(css, undefined);
            assert.ok(js.includes("VencordPluginAutoStyles"), "production keeps per-plugin style activation");
        }
    });
}

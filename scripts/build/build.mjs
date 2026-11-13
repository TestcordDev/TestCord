#!/usr/bin/node
/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// @ts-check

import { createPackage } from "@electron/asar";
import { readdir, writeFile } from "fs/promises";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

import { getPluginTarget } from "../utils.mjs";
import { BUILD_TIMESTAMP, buildOrWatchAll, commonOpts, commonRendererPlugins, exists, getMonacoEditorCdnUrl, globPlugins, IS_ANTI_CRASH_TEST, IS_COMPANION_TEST, IS_DEV, IS_REPORTER, IS_STANDALONE, IS_UPDATER_DISABLED, isPluginTargetExcluded, resolvePluginName, stringifyValues, VERSION, watch } from "./common.mjs";

const defines = stringifyValues({
    IS_STANDALONE,
    IS_DEV,
    IS_REPORTER,
    IS_COMPANION_TEST,
    IS_UPDATER_DISABLED,
    IS_ANTI_CRASH_TEST,
    IS_WEB: false,
    IS_EXTENSION: false,
    IS_USERSCRIPT: false,
    VERSION,
    BUILD_TIMESTAMP,
    DESKTOP_MONACO_EDITOR_URL: await getMonacoEditorCdnUrl(),
});

if (defines.IS_STANDALONE === "false") {
    // If this is a local build (not standalone), optimize
    // for the specific platform we're on
    defines["process.platform"] = JSON.stringify(process.platform);
}

/**
 * @type {import("esbuild").BuildOptions}
 */
const nodeCommonOpts = {
    ...commonOpts,
    define: defines,
    format: "cjs",
    platform: "node",
    target: ["esnext"],
    external: [
        "electron",
        "original-fs",
        "~pluginNatives",
        ...(commonOpts.external ?? []),
    ],
};

const sourceMapFooter = s =>
    watch ? "" : `//# sourceMappingURL=vencord://${s}.js.map`;
const sourcemap = watch ? "inline" : "external";

/**
 * @type {(kind: "discordDesktop" | "vesktop" | "equibop") => import("esbuild").Plugin}
 */
const globNativesPlugin = kind => ({
    name: "glob-natives-plugin",
    setup: build => {
        const filter = /^~pluginNatives$/;
        build.onResolve({ filter }, args => {
            return {
                namespace: "import-natives",
                path: args.path,
            };
        });

        build.onLoad({ filter, namespace: "import-natives" }, async () => {
            const pluginDirs = [
                "plugins/_api",
                "plugins/_core",
                "plugins",
                "userplugins",
                "equicordplugins",
                "equicordplugins/_api",
                "equicordplugins/_core",
                "testcordplugins",
                "Betterdiscordplugins",
            ];
            const entries = new Map();
            /**
             * @type {string[]}
             */
            const watchFiles = [];
            for (const dir of pluginDirs) {
                const dirPath = join("src", dir);
                if (!(await exists(dirPath))) continue;
                const plugins = (await readdir(dirPath, { withFileTypes: true }))
                    .sort((a, b) => a.name.localeCompare(b.name));
                for (const file of plugins) {
                    const fileName = file.name;
                    if (!fileName || fileName.startsWith("_") || fileName.startsWith(".")) continue;
                    if (!file.isDirectory()) continue;

                    const target = getPluginTarget(fileName);
                    if (isPluginTargetExcluded(target, kind)) continue;

                    const nativePath = join(dirPath, fileName, "native.ts");
                    const indexNativePath = join(
                        dirPath,
                        fileName,
                        "native/index.ts",
                    );

                    watchFiles.push(
                        resolve(nativePath),
                        resolve(indexNativePath),
                    );

                    if (
                        !(await exists(nativePath)) &&
                        !(await exists(indexNativePath))
                    )
                        continue;

                    const pluginName = await resolvePluginName(dirPath, file);
                    if (!pluginName) continue;

                    entries.set(pluginName, `./${dir}/${fileName}/native`);
                }
            }
            let code = "";
            let natives = "\n";
            let i = 0;
            for (const [pluginName, importPath] of entries) {
                const mod = `p${i++}`;
                code += `import * as ${mod} from ${JSON.stringify(importPath)};\n`;
                natives += `${JSON.stringify(pluginName)}:${mod},\n`;
            }
            code += `export default {${natives}};`;
            return {
                contents: code,
                resolveDir: "./src",
                watchDirs: pluginDirs.map(d => resolve("src", d)),
                watchFiles,
            };
        });
    },
});

/** @type {import("esbuild").BuildOptions[]} */
const buildConfigs = [
    // Discord Desktop main & renderer & preload
    {
        ...nodeCommonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/main/index.ts",
            ),
        ],
        outfile: "dist/desktop/patcher.js",
        footer: {
            js:
                "//# sourceURL=file:///VencordPatcher\n" +
                sourceMapFooter("patcher"),
        },
        sourcemap,
        plugins: [
            // @ts-ignore this is never undefined
            ...nodeCommonOpts.plugins,
            globNativesPlugin("discordDesktop"),
        ],
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "true",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "false",
        },
    },
    {
        ...commonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/Vencord.ts",
            ),
        ],
        outfile: "dist/desktop/renderer.js",
        format: "iife",
        target: ["esnext"],
        footer: {
            js:
                "//# sourceURL=file:///VencordRenderer\n" +
                sourceMapFooter("renderer"),
        },
        globalName: "Vencord",
        sourcemap,
        plugins: [globPlugins("discordDesktop"), ...commonRendererPlugins],
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "true",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "false",
        },
    },
    {
        ...nodeCommonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/preload.ts",
            ),
        ],
        outfile: "dist/desktop/preload.js",
        footer: {
            js:
                "//# sourceURL=file:///VencordPreload\n" +
                sourceMapFooter("preload"),
        },
        sourcemap,
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "true",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "false",
        },
    },

    // Vencord Desktop main & renderer & preload
    {
        ...nodeCommonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/main/index.ts",
            ),
        ],
        outfile: "dist/equibop/main.js",
        footer: {
            js:
                "//# sourceURL=file:///VencordDesktopMain\n" +
                sourceMapFooter("main"),
        },
        sourcemap,
        // @ts-ignore this is never undefined
        plugins: [...nodeCommonOpts.plugins, globNativesPlugin("equibop")],
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "false",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "true",
        },
    },
    {
        ...commonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/Vencord.ts",
            ),
        ],
        outfile: "dist/equibop/renderer.js",
        format: "iife",
        target: ["esnext"],
        footer: {
            js:
                "//# sourceURL=file:///VencordDesktopRenderer\n" +
                sourceMapFooter("renderer"),
        },
        globalName: "Vencord",
        sourcemap,
        plugins: [globPlugins("equibop"), ...commonRendererPlugins],
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "false",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "true",
        },
    },
    {
        ...nodeCommonOpts,
        entryPoints: [
            join(
                dirname(fileURLToPath(import.meta.url)),
                "../../src/preload.ts",
            ),
        ],
        outfile: "dist/equibop/preload.js",
        footer: {
            js:
                "//# sourceURL=file:///VencordPreload\n" +
                sourceMapFooter("preload"),
        },
        sourcemap,
        define: {
            ...defines,
            IS_DISCORD_DESKTOP: "false",
            IS_VESKTOP: "false",
            IS_EQUIBOP: "true",
        },
    },
];

await buildOrWatchAll(buildConfigs);

await Promise.all([
    writeFile(
        "dist/desktop/package.json",
        JSON.stringify({
            name: "equicord",
            main: "patcher.js",
        }),
    ),
    writeFile(
        "dist/equibop/package.json",
        JSON.stringify({
            name: "equicord",
            main: "main.js",
        }),
    ),
]);

await Promise.all([
    createPackage("dist/desktop", "dist/desktop.asar"),
    createPackage("dist/equibop", "dist/equibop.asar"),
]);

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
import { copyFile, mkdir, readdir, rm, writeFile } from "fs/promises";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

import { getPluginTarget } from "../utils.mjs";
import {
    BUILD_TIMESTAMP,
    commonOpts,
    exists,
    globPlugins,
    IS_DEV,
    IS_REPORTER,
    IS_COMPANION_TEST,
    IS_STANDALONE,
    IS_UPDATER_DISABLED,
    resolvePluginName,
    VERSION,
    commonRendererPlugins,
    watch,
    buildOrWatchAll,
    stringifyValues,
    IS_ANTI_CRASH_TEST,
    getMonacoEditorCdnUrl,
} from "./common.mjs";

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

const omitSourceMaps = IS_STANDALONE && !IS_DEV;
const sourceMapFooter = (s) =>
    watch || omitSourceMaps ? "" : `//# sourceMappingURL=vencord://${s}.js.map`;
const sourcemap = watch ? "inline" : omitSourceMaps ? false : "external";

/**
 * @type {(kind: "discordDesktop" | "equibop") => import("esbuild").Plugin}
 */
const globNativesPlugin = (kind) => ({
    name: "glob-natives-plugin",
    setup: (build) => {
        const filter = /^~pluginNatives$/;
        build.onResolve({ filter }, (args) => {
            return {
                namespace: "import-natives",
                path: args.path,
            };
        });

        build.onLoad({ filter, namespace: "import-natives" }, async () => {
            const pluginDirs = [
                "plugins",
                "plugins/_api",
                "equicordplugins",
                "testcordplugins",
                "Betterdiscordplugins",
                "userplugins",
            ];
            let code = "";
            let i = 0;
            const entries = new Map();
            /**
             * @type {string[]}
             */
            const watchFiles = [];
            for (const dir of pluginDirs) {
                const isUserPlugin = dir === "userplugins";
                const dirPath = join("src", dir);
                if (!(await exists(dirPath))) continue;
                const plugins = await readdir(dirPath, { withFileTypes: true });
                for (const file of plugins) {
                    if (!file.isDirectory()) continue;
                    const fileName = file.name;
                    if (fileName.startsWith("_") || fileName.startsWith(".")) continue;
                    const target = getPluginTarget(fileName);
                    if (target && !IS_REPORTER) {
                        const excluded =
                            (target === "dev" && !IS_DEV) ||
                            (target === "web" && kind === "discordDesktop") ||
                            (target === "browser") ||
                            (target === "discordDesktop" && kind !== "discordDesktop") ||
                            (target === "vesktop" && kind !== "equibop") ||
                            (target === "equibop" && kind !== "equibop");
                        if (excluded) continue;
                    }

                    const nativeCandidates = isUserPlugin
                        ? ["native.ts", "native/index.ts", "native.js", "native/index.js"]
                        : ["native.ts", "native/index.ts"];
                    const candidatePaths = nativeCandidates.map(c => join(dirPath, fileName, c));

                    watchFiles.push(...candidatePaths.map(p => resolve(p)));

                    let hasNative = false;
                    for (const candidatePath of candidatePaths) {
                        if (await exists(candidatePath)) {
                            hasNative = true;
                            break;
                        }
                    }
                    if (!hasNative) continue;

                    const pluginName = await resolvePluginName(dirPath, file);
                    if (!pluginName) continue;

                    const mod = `p${i}`;
                    code += `import * as ${mod} from "./${dir}/${fileName}/native";\n`;
                    entries.set(pluginName, mod);
                    i++;
                }
            }
            let natives = "\n";
            for (const [pluginName, mod] of entries) {
                natives += `${JSON.stringify(pluginName)}:${mod},\n`;
            }
            code += `export default {${natives}};`;
            return {
                contents: code,
                resolveDir: "./src",
                watchDirs: pluginDirs.map((d) => resolve("src", d)),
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
        plugins: [globPlugins("discordDesktop"), ...commonOpts.plugins],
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
        plugins: [
            // @ts-ignore this is never undefined
            ...nodeCommonOpts.plugins,
            globNativesPlugin("equibop"),
        ],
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

if (omitSourceMaps) {
    await Promise.all(
        ["dist/desktop", "dist/equibop"].map(async (dir) => {
            const entries = await readdir(dir);
            await Promise.all(
                entries
                    .filter((name) => name.endsWith(".map"))
                    .map((name) => rm(join(dir, name), { force: true })),
            );
        }),
    );
}

const desktopStaticAssets = [
    "browser/TestCordLogo.png",
    "browser/TestCordLogo_Legacy.webp",
    "browser/icon.png",
    "browser/Testcord_PluginIcon.png",
    "browser/donate.webp",
    "browser/TestcordArtist.png",
    "browser/Modified_Vencord_PluginIcon.png",
    "browser/Equicord_Testcord_Modified_PluginIcon.png",
    "browser/Vencord_Testcord_Modified_PluginIcon.png",
    "browser/Equicord_Vencord_Testcord_Modified_PluginIcon.png",
];
await Promise.all(
    ["dist/desktop/assets", "dist/equibop/assets"].map(async destDir => {
        await mkdir(destDir, { recursive: true });
        await Promise.all(
            desktopStaticAssets.map(async srcPath => {
                if (await exists(srcPath)) {
                    const name = srcPath.split("/").pop();
                    if (name) await copyFile(srcPath, join(destDir, name));
                }
            })
        );
    })
);

const songLinkAssetDir = "src/equicordplugins/songLink.desktop/assets";
if (await exists(songLinkAssetDir)) {
    const songLinkFiles = (await readdir(songLinkAssetDir)).filter(f => f.endsWith(".png"));
    await Promise.all(
        ["dist/desktop/assets/songlink", "dist/equibop/assets/songlink"].map(async destDir => {
            await mkdir(destDir, { recursive: true });
            await Promise.all(
                songLinkFiles.map(f => copyFile(join(songLinkAssetDir, f), join(destDir, f)))
            );
        })
    );
}

const pinterestToolIcon = "src/testcordplugins/PinterestTool/assets/icon.png";
if (await exists(pinterestToolIcon)) {
    await Promise.all(
        ["dist/desktop/assets/pinterest-tool", "dist/equibop/assets/pinterest-tool"].map(async destDir => {
            await mkdir(destDir, { recursive: true });
            await copyFile(pinterestToolIcon, join(destDir, "icon.png"));
        })
    );
}

const aceAssetDir = "src/testcordplugins/jstextreplace/ace";
if (await exists(aceAssetDir)) {
    const aceFiles = (await readdir(aceAssetDir)).filter(f => f.endsWith(".js"));
    await Promise.all(
        ["dist/desktop/assets/ace", "dist/equibop/assets/ace"].map(async destDir => {
            await mkdir(destDir, { recursive: true });
            await Promise.all(
                aceFiles.map(f => copyFile(join(aceAssetDir, f), join(destDir, f)))
            );
        })
    );
}

const jsqrScriptPath = "node_modules/jsqr/dist/jsQR.js";
if (await exists(jsqrScriptPath)) {
    await Promise.all(
        ["dist/desktop/assets/jsqr", "dist/equibop/assets/jsqr"].map(async destDir => {
            await mkdir(destDir, { recursive: true });
            await copyFile(jsqrScriptPath, join(destDir, "jsQR.js"));
        })
    );
}

const goLiveAssetDir = "src/testcordplugins/GoLiveBypass/assets";
const includeGoLiveLinuxAssets = IS_STANDALONE || process.platform === "linux";
if (includeGoLiveLinuxAssets && (await exists(goLiveAssetDir))) {
    const assetFiles = (await readdir(goLiveAssetDir)).filter(f => f.endsWith(".gz"));
    await Promise.all(
        ["dist/desktop/assets/golive", "dist/equibop/assets/golive"].map(async destDir => {
            await mkdir(destDir, { recursive: true });
            await Promise.all(
                assetFiles.map(f => copyFile(join(goLiveAssetDir, f), join(destDir, f)))
            );
        })
    );
} else {
    await Promise.all(
        ["dist/desktop/assets/golive", "dist/equibop/assets/golive"].map(destDir =>
            rm(destDir, { recursive: true, force: true })
        )
    );
}

await Promise.all([
    createPackage("dist/desktop", "dist/desktop.asar"),
    createPackage("dist/equibop", "dist/equibop.asar"),
]);

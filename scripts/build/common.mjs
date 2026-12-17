/*
 * Equicord, a modification for Discord's desktop app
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

import "../suppressExperimentalWarnings.js";
import "../checkNodeVersion.js";

import { exec, execSync } from "child_process";
import esbuild, { build, context } from "esbuild";
import { constants as FsConstants, readFileSync } from "fs";
import { access, readdir, readFile } from "fs/promises";
import { minify as minifyHtml } from "html-minifier-terser";
import { dirname, join, relative, resolve } from "path";
import ts from "typescript";
import { fileURLToPath } from "url";
import { promisify } from "util";

import { getPluginTarget } from "../utils.mjs";

const PackageJSON = JSON.parse(
    readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), "../../package.json"),
        "utf-8",
    ),
);

export const VERSION = PackageJSON.version;
// https://reproducible-builds.org/docs/source-date-epoch/
export const BUILD_TIMESTAMP =
    Number(process.env.SOURCE_DATE_EPOCH) * 1000 || Date.now();

export const watch = process.argv.includes("--watch");
export const IS_DEV = watch || process.argv.includes("--dev");
export const IS_REPORTER = process.argv.includes("--reporter");
export const IS_ANTI_CRASH_TEST = process.argv.includes("--anti-crash-test");
export const IS_STANDALONE = process.argv.includes("--standalone");
export const IS_COMPANION_TEST =
    IS_REPORTER && process.argv.includes("--companion-test");
if (!IS_COMPANION_TEST && process.argv.includes("--companion-test"))
    console.error(
        "--companion-test must be run with --reporter for any effect",
    );

export const IS_UPDATER_DISABLED = process.argv.includes("--disable-updater");
export const gitHash =
    process.env.TESTCORD_HASH ||
    process.env.EQUICORD_HASH ||
    execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();

function currentGitBranch() {
    try {
        const branch = execSync("git rev-parse --abbrev-ref HEAD", {
            encoding: "utf-8",
        }).trim();
        if (branch !== "HEAD") return branch;
    } catch {
        return "";
    }
    // detached (or unborn) HEAD: a local branch pointing at the built commit names
    // the build; for-each-ref refs/heads avoids git 2.55's "(HEAD detached ...)"
    // pseudo-branch that git branch --points-at lists first
    try {
        const branches = execSync('git for-each-ref refs/heads --points-at HEAD --format="%(refname:short)"', {
            encoding: "utf-8",
        }).trim();
        return branches.split("\n")[0]?.trim() || "";
    } catch {
        return "";
    }
}

export const gitBranch =
    process.env.TESTCORD_BRANCH ||
    process.env.EQUICORD_BRANCH ||
    currentGitBranch() ||
    process.env.CI_COMMIT_BRANCH ||
    process.env.GITHUB_REF_NAME ||
    "dev";

export const banner = {
    js: `
// Vencord ${gitHash}
// Standalone: ${IS_STANDALONE}
// Platform: ${IS_STANDALONE === false ? process.platform : "Universal"}
// Updater Disabled: ${IS_UPDATER_DISABLED}
`.trim(),
};

export async function getMonacoEditorCdnUrl() {
    const manifest = await readFile(resolve(import.meta.dirname, "../../node_modules/@vencord/monaco-editor/package.json"), "utf8");
    /**
     * @type {import("type-fest").PackageJson}
     */
    const { version } = JSON.parse(manifest);

    if (!version) {
        throw new Error("Failed to extract editor version");
    }

    return `https://cdn.jsdelivr.net/npm/@vencord/monaco-editor@${version}/dist/index.html`;
}

/**
 * JSON.stringify all values in an object
 * @type {(obj: Record<string, any>) => Record<string, string>}
 */
export function stringifyValues(obj) {
    for (const key in obj) {
        obj[key] = JSON.stringify(obj[key]);
    }
    return obj;
}

/**
 * @param {import("esbuild").BuildOptions[]} buildConfigs
 */
export async function buildOrWatchAll(buildConfigs) {
    if (watch) {
        await Promise.all(
            buildConfigs.map((cfg) => context(cfg).then((ctx) => ctx.watch())),
        );
    } else {
        await Promise.all(buildConfigs.map((cfg) => build(cfg))).catch(
            (error) => {
                console.error(error.message);
                process.exit(1); // exit immediately to skip the rest of the builds
            },
        );
    }
}

const tsUnwrap = node => {
    while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
    return node;
};
/**
 * @param {string} base
 * @param {import("fs").Dirent} dirent
 */
export async function resolvePluginName(base, dirent) {
    try {
        const fullPath = join(base, dirent.name);
        let filePath = fullPath;
        let content = null;

        if (dirent.isFile()) {
            content = await readFile(fullPath, "utf-8");
        } else {
            for (const file of ["index.ts", "index.tsx", "index.js", "index.jsx"]) {
                try {
                    filePath = join(fullPath, file);
                    content = await readFile(filePath, "utf-8");
                    break;
                } catch {
                    continue;
                }
            }
        }

        if (!content) return null;

        // Parse instead of regexing: `name` is not always the first property
        // (authors/settings/flux can precede it), and nested objects also have
        // `name` keys that a regex cannot distinguish from the plugin's own.
        // Use the real file path for the script kind, not the directory: `.tsx`
        // files parsed as `.ts` lose their AST shape around JSX.
        const scriptKind = filePath.endsWith(".tsx")
            ? ts.ScriptKind.TSX
            : filePath.endsWith(".jsx")
                ? ts.ScriptKind.JSX
                : filePath.endsWith(".js")
                    ? ts.ScriptKind.JS
                    : ts.ScriptKind.TS;
        const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true,
            scriptKind
        );

        let name = null;
        const visit = node => {
            if (name !== null) return;
            if (
                ts.isCallExpression(node) &&
                ts.isIdentifier(node.expression) &&
                node.expression.text === "definePlugin"
            ) {
                const arg = tsUnwrap(node.arguments[0]);
                if (arg && ts.isObjectLiteralExpression(arg)) {
                    for (const prop of arg.properties) {
                        if (!ts.isPropertyAssignment(prop)) continue;
                        const propName = prop.name;
                        const isName =
                            (ts.isIdentifier(propName) && propName.text === "name") ||
                            (ts.isStringLiteral(propName) && propName.text === "name");
                        if (!isName) continue;
                        const init = tsUnwrap(prop.initializer);
                        if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) name = init.text;
                        break;
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sourceFile);
        return name;
    } catch {
        return null;
    }
}

export async function exists(path) {
    return await access(path, FsConstants.F_OK)
        .then(() => true)
        .catch(() => false);
}

// https://github.com/evanw/esbuild/issues/619#issuecomment-751995294
/**
 * @type {import("esbuild").Plugin}
 */
export const makeAllPackagesExternalPlugin = {
    name: "make-all-packages-external",
    setup(build) {
        const filter = /^[^./]|^\.[^./]|^\.\.[^/]/; // Must not start with "/" or "./" or "../"
        build.onResolve({ filter }, (args) => ({
            path: args.path,
            external: true,
        }));
    },
};

/**
 * @type {(kind: "web" | "discordDesktop" | "vesktop" | "equibop") => import("esbuild").Plugin}
 */
export const globPlugins = (kind) => ({
    name: "glob-plugins",
    setup: (build) => {
        const filter = /^~plugins$/;
        build.onResolve({ filter }, (args) => {
            return {
                namespace: "import-plugins",
                path: args.path,
            };
        });

        build.onLoad({ filter, namespace: "import-plugins" }, async () => {
            const pluginDirs = [
                "plugins/_api",
                "plugins/_core",
                "plugins",
                "equicordplugins",
                "equicordplugins/_api",
                "equicordplugins/_core",
                "testcordplugins",
                "Betterdiscordplugins/generated",
                "userplugins",
            ];
            let code = "";
            let pluginsCode = "\n";
            let metaCode = "\n";
            let excludedCode = "\n";
            let i = 0;
            for (const dir of pluginDirs) {
                const userPlugin = dir === "userplugins";

                const fullDir = `./src/${dir}`;
                if (!(await exists(fullDir))) continue;
                const files = await readdir(fullDir, { withFileTypes: true });
                for (const file of files) {
                    const fileName = file.name;
                    if (!fileName) continue;
                    if (fileName.startsWith("_") || fileName.startsWith("."))
                        continue;
                    if (fileName === "index.ts") continue;
                    if (fileName === "index.tsx") continue;
                    if (userPlugin && (fileName === "index.js" || fileName === "index.jsx")) continue;
                    // A loose non-source file next to the plugins (a stray .css, .md, .json)
                    // otherwise got imported as if it were a plugin, which both bundled it
                    // and put a junk entry keyed `undefined` into the plugin registry.
                    const allowedFileRegex = userPlugin ? /\.[jt]sx?$/ : /\.tsx?$/;
                    if (!file.isDirectory() && !allowedFileRegex.test(fileName)) continue;
                    if (file.isDirectory()) {
                        const entryCandidates = userPlugin
                            ? ["index.ts", "index.tsx", "index.js", "index.jsx"]
                            : ["index.ts", "index.tsx"];
                        let hasEntry = false;
                        for (const entry of entryCandidates) {
                            if (await exists(join(fullDir, fileName, entry))) {
                                hasEntry = true;
                                break;
                            }
                        }
                        if (!hasEntry) continue;
                    }

                    const target = getPluginTarget(fileName);

                    if (target && !IS_REPORTER) {
                        const excluded =
                            (target === "dev" && !IS_DEV) ||
                            (target === "web" && kind === "discordDesktop") ||
                            (target === "browser" && kind !== "web") ||
                            (target === "desktop" && kind === "web") ||
                            (target === "discordDesktop" &&
                                kind !== "discordDesktop") ||
                            (target === "vesktop" &&
                                kind !== "vesktop" &&
                                kind !== "equibop") ||
                            (target === "equibop" &&
                                kind !== "equibop" &&
                                kind !== "vesktop");

                        if (excluded) {
                            const name = await resolvePluginName(fullDir, file);
                            excludedCode += `${JSON.stringify(
                                name,
                            )}:${JSON.stringify(target)},\n`;
                            continue;
                        }
                    }

                    const folderName = `src/${dir}/${fileName}`;
                    const mod = `p${i}`;
                    code += `import ${mod} from "./${dir}/${fileName.replace(
                        allowedFileRegex,
                        "",
                    )}";\n`;
                    pluginsCode += `[${mod}.name]:${mod},\n`;
                    // Expose stable id in PluginMeta for tooling and migrations
                    metaCode += `[${mod}.name]:{...${JSON.stringify({
                        folderName,
                        userPlugin,
                    })},id:(${mod}.id??${mod}.name),aliases:(${mod}.aliases??[])},\n`;
                    i++;
                }
            }
            code += `
const rawPlugins = {${pluginsCode}};
const pluginLookup = new Map();
for (const p of Object.values(rawPlugins)) {
    if (p.id) {
        pluginLookup.set(p.id, p);
        pluginLookup.set(p.id.toLowerCase(), p);
    }
    if (p.name) {
        pluginLookup.set(p.name, p);
        pluginLookup.set(p.name.toLowerCase(), p);
    }
    if (Array.isArray(p.aliases)) {
        for (const a of p.aliases) {
            pluginLookup.set(a, p);
            pluginLookup.set(a.toLowerCase(), p);
        }
    }
}
const plugins = new Proxy(rawPlugins, {
    get(target, prop) {
        if (typeof prop !== "string" || prop in target) return target[prop];
        if (prop === "then") return undefined;
        return pluginLookup.get(prop) ?? pluginLookup.get(prop.toLowerCase());
    },
    has(target, prop) {
        if (typeof prop !== "string" || prop in target) return true;
        return pluginLookup.has(prop) || pluginLookup.has(prop.toLowerCase());
    },
    ownKeys(target) {
        return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
    }
});
export default plugins;

const rawMeta = {${metaCode}};
const metaLookup = new Map();
for (const [name, meta] of Object.entries(rawMeta)) {
    metaLookup.set(name, meta);
    metaLookup.set(name.toLowerCase(), meta);
    if (meta.id) {
        metaLookup.set(meta.id, meta);
        metaLookup.set(meta.id.toLowerCase(), meta);
    }
    if (Array.isArray(meta.aliases)) {
        for (const a of meta.aliases) {
            metaLookup.set(a, meta);
            metaLookup.set(a.toLowerCase(), meta);
        }
    }
}
export const PluginMeta = new Proxy(rawMeta, {
    get(target, prop) {
        if (typeof prop !== "string" || prop in target) return target[prop];
        return metaLookup.get(prop) ?? metaLookup.get(prop.toLowerCase());
    },
    has(target, prop) {
        if (typeof prop !== "string" || prop in target) return true;
        return metaLookup.has(prop) || metaLookup.has(prop.toLowerCase());
    },
    ownKeys(target) {
        return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
    }
});
export const ExcludedPlugins = {${excludedCode}};
for (const name of Object.keys(ExcludedPlugins)) {
    if (plugins[name]) delete ExcludedPlugins[name];
}
`;

            return {
                contents: code,
                resolveDir: "./src",
                watchDirs: pluginDirs.map((d) => resolve("src", d)),
            };
        });
    },
});

/**
 * @type {import("esbuild").Plugin}
 */
export const gitHashPlugin = {
    name: "git-hash-plugin",
    setup: (build) => {
        const filter = /^~git-hash$/;
        build.onResolve({ filter }, (args) => ({
            namespace: "git-hash",
            path: args.path,
        }));
        build.onLoad({ filter, namespace: "git-hash" }, () => ({
            contents: `export default "${gitHash}"`,
        }));
    },
};

/**
 * @type {import("esbuild").Plugin}
 */
export const gitBranchPlugin = {
    name: "git-branch-plugin",
    setup: (build) => {
        const filter = /^~git-branch$/;
        build.onResolve({ filter }, (args) => ({
            namespace: "git-branch",
            path: args.path,
        }));
        build.onLoad({ filter, namespace: "git-branch" }, () => ({
            contents: `export default ${JSON.stringify(gitBranch)}`,
        }));
    },
};

/**
 * @type {import("esbuild").Plugin}
 */
export const gitRemotePlugin = {
    name: "git-remote-plugin",
    setup: (build) => {
        const filter = /^~git-remote$/;
        build.onResolve({ filter }, (args) => ({
            namespace: "git-remote",
            path: args.path,
        }));
        build.onLoad({ filter, namespace: "git-remote" }, async () => {
            let remote = process.env.TESTCORD_REMOTE || process.env.EQUICORD_REMOTE;
            if (!remote) {
                try {
                    const res = await promisify(exec)("git remote get-url origin", {
                        encoding: "utf-8",
                    });
                    remote = res.stdout
                        .trim()
                        .replace("https://codeberg.org/", "")
                        .replace("ssh://git@codeberg.org/", "")
                        .replace("git@codeberg.org:", "")
                        .replace("https://github.com/", "")
                        .replace("git@github.com:", "")
                        .replace(/\.git$/, "");
                } catch {
                    remote = "Testcord/TestCord";
                }
            }

            return { contents: `export default "${remote}"` };
        });
    },
};

/**
 * @type {import("esbuild").Plugin}
 */
export const fileUrlPlugin = {
    name: "file-uri-plugin",
    setup: (build) => {
        const filter = /^file:\/\/.+$/;
        build.onResolve({ filter }, (args) => ({
            namespace: "file-uri",
            path: args.path,
            pluginData: {
                uri: args.path,
                path: join(
                    args.resolveDir,
                    args.path.slice("file://".length).split("?")[0],
                ),
            },
        }));
        build.onLoad(
            { filter, namespace: "file-uri" },
            async ({ pluginData: { path, uri } }) => {
                const [pathPart, query] = uri.split("?");
                const searchParams = query
                    ? new URLSearchParams(query)
                    : new URLSearchParams();
                const base64 = searchParams.has("base64");
                const minify = searchParams.has("minify");
                const noTrim = searchParams.get("trim") === "false";

                const encoding = base64 ? "base64" : "utf-8";

                let content;
                if (!minify) {
                    content = await readFile(path, encoding);
                    if (!noTrim) content = content.trimEnd();
                } else {
                    if (path.endsWith(".html")) {
                        content = await minifyHtml(
                            await readFile(path, "utf-8"),
                            {
                                collapseWhitespace: true,
                                removeComments: true,
                                minifyCSS: true,
                                minifyJS: true,
                                removeEmptyAttributes: true,
                                removeRedundantAttributes: true,
                                removeScriptTypeAttributes: true,
                                removeStyleLinkTypeAttributes: true,
                                useShortDoctype: true,
                            },
                        );
                    } else if (/[mc]?[jt]sx?$/.test(path)) {
                        const res = await esbuild.build({
                            entryPoints: [path],
                            write: false,
                            minify: true,
                        });
                        content = res.outputFiles[0].text;
                    } else {
                        throw new Error(
                            `Don't know how to minify file type: ${path}`,
                        );
                    }

                    if (base64)
                        content = Buffer.from(content).toString("base64");
                }

                return { contents: content, loader: "text" };
            },
        );
    },
};

/**
 * @type {(filter: RegExp, message: string) => import("esbuild").Plugin}
 */
export const banImportPlugin = (filter, message) => ({
    name: "ban-imports",
    setup: (build) => {
        build.onResolve({ filter }, () => {
            return { errors: [{ text: message }] };
        });
    },
});

const styleModule = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "module/style.js"),
    "utf-8",
);

const PLUGIN_CSS_DIR_RE = /^(src\/(?:(?:plugins|equicordplugins|testcordplugins|userplugins)\/[^/_][^/]*|Betterdiscordplugins\/generated\/[^/_][^/]*))\//;

/**
 * @type {import("esbuild").Plugin}
 */
export const stylePlugin = {
    name: "style-plugin",
    setup: ({ onResolve, onLoad }) => {
        onResolve(
            { filter: /\.css\?managed$/, namespace: "file" },
            ({ path, resolveDir }) => ({
                path: relative(
                    process.cwd(),
                    join(resolveDir, path.replace("?managed", "")),
                ),
                namespace: "managed-style",
            }),
        );
        onResolve(
            { filter: /\.css$/, namespace: "file" },
            ({ path, resolveDir, importer }) => {
                // Dev clients hot-reload CSS without reloading renderer.js. Keep
                // plain imports in renderer.css so old renderers retain their styles.
                if (IS_DEV || !importer || !path.startsWith(".")) return;
                const relPath = relative(
                    process.cwd(),
                    join(resolveDir, path),
                ).replaceAll("\\", "/");
                const match = PLUGIN_CSS_DIR_RE.exec(relPath);
                if (!match) return;

                const pluginFolder = match[1];
                const importerRel = relative(
                    process.cwd(),
                    importer,
                ).replaceAll("\\", "/");
                if (!importerRel.startsWith(pluginFolder + "/")) return;

                return {
                    path: relPath,
                    namespace: "auto-managed-style",
                    pluginData: { pluginFolder },
                };
            },
        );
        onLoad(
            { filter: /\.css$/, namespace: "managed-style" },
            async ({ path }) => {
                const css = await readFile(path, "utf-8");
                const name = relative(process.cwd(), path).replaceAll(
                    "\\",
                    "/",
                );

                return {
                    loader: "js",
                    watchFiles: [resolve(path)],
                    contents: styleModule
                        .replaceAll("STYLE_SOURCE", JSON.stringify(css))
                        .replaceAll("STYLE_NAME", JSON.stringify(name)),
                };
            },
        );
        onLoad(
            { filter: /\.css$/, namespace: "auto-managed-style" },
            async ({ path, pluginData }) => {
                let css = await readFile(path, "utf-8");
                if (!watch && !IS_REPORTER) {
                    const transformed = await esbuild.transform(css, {
                        loader: "css",
                        minify: true,
                    });
                    css = transformed.code.trim();
                }
                const name = path.replaceAll("\\", "/");
                const { pluginFolder } = pluginData;

                return {
                    loader: "js",
                    watchFiles: [resolve(path)],
                    contents:
                        `const _s=(window.VencordStyles??=new Map());` +
                        `_s.set(${JSON.stringify(name)},{name:${JSON.stringify(name)},source:${JSON.stringify(css)},classNames:{},enabled:false,compiled:""});` +
                        `const _a=(window.VencordPluginAutoStyles??=new Map());` +
                        `let _l=_a.get(${JSON.stringify(pluginFolder)});` +
                        `if(!_l){_l=[];_a.set(${JSON.stringify(pluginFolder)},_l);}` +
                        `_l.push(${JSON.stringify(name)});`,
                };
            },
        );
    },
};

/**
 * @type {import("esbuild").BuildOptions}
 */
export const commonOpts = {
    logLevel: "info",
    bundle: true,
    minify: !watch && !IS_REPORTER,
    drop: (!watch && !IS_REPORTER) ? ["debugger"] : undefined,
    pure: ["console.log", "console.debug", "console.info", "console.trace"],
    sourcemap: watch ? "inline" : "external",
    legalComments: "linked",
    banner,
    loader: {
        ".html": "text",
    },
    plugins: [fileUrlPlugin, gitHashPlugin, gitBranchPlugin, gitRemotePlugin, stylePlugin],
    external: ["~plugins", "~git-hash", "~git-branch", "~git-remote", "/assets/*"],
    inject: [join(dirname(fileURLToPath(import.meta.url)), "inject/react.mjs")],
    jsx: "transform",
    jsxFactory: "VencordCreateElement",
    jsxFragment: "VencordFragment",
};

export const commonRendererPlugins = [
    banImportPlugin(
        /^react$/,
        "Cannot import from react. React and hooks should be imported from @webpack/common",
    ),
    banImportPlugin(
        /^electron(\/.*)?$/,
        "Cannot import electron in browser code. You need to use a native.ts file",
    ),
    banImportPlugin(
        /^ts-pattern$/,
        "Cannot import from ts-pattern. match and P should be imported from @webpack/common",
    ),
    // @ts-expect-error this is never undefined
    ...commonOpts.plugins,
];

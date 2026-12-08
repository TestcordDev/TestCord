/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { StartAt } from "@utils/types";
import * as Webpack from "@webpack";

type Spec = {
    name: string;
    count?: number | null;
    include?: string[];
    exclude?: string[];
    exact?: boolean;
};

type CssModule = Record<string, string>;

import _SPEC from "./spec.json";
const SPEC: Spec[] = _SPEC;

const logger = new Logger("Classify", "#CAA698");

const STYLE = document.createElement("style");
STYLE.id = "_98classify";
let removeModuleListener: (() => void) | undefined;

function isCssModule(module: unknown): module is CssModule {
    if (!module || typeof module !== "object" || Array.isArray(module)) return false;
    const entries = Object.entries(module);
    return entries.length > 0 && entries.every(([key, value]) =>
        typeof value === "string" && value.startsWith(key.replaceAll("/", "-") + "_")
    );
}

export default definePlugin({
    name: "Classify",
    description: "Adds css-friendly class names.",
    authors: [Devs.Kyuuhachi],

    patches: [
        {
            // Let's patch react itself. What's the worst that can happen?
            find: '.DetermineComponentFrameRoot.displayName="DetermineComponentFrameRoot"',
            replacement: {
                match: /(?<=\i\(\i,"class",)\i(?=\);)/,
                replace: "$self.remap($&)",
            },
        },
    ],

    spec: SPEC,
    classes: {} as Record<string, string>,
    modules: [] as CssModule[],

    startAt: StartAt.Init,
    start() {
        removeModuleListener?.();
        removeModuleListener = Webpack.addModuleListener((module, id) => this.register(String(id), module));

        for (const module of Object.values(Webpack.wreq?.c ?? {})) {
            if (module?.exports) this.register("cache", module.exports);
        }
    },

    stop() {
        removeModuleListener?.();
        removeModuleListener = undefined;
        STYLE.remove();
        STYLE.textContent = "";
        this.classes = {};
        this.modules = [];
    },

    register(id: string, module: unknown) {
        if (!isCssModule(module) || this.modules.includes(module)) return;

        this.modules.push(module);

        let prefix = this.spec.find(spec => this.checkSpec(module, spec))?.name;
        if (prefix === undefined) {
            const debugClass = `u${id}`;
            prefix = `u ${debugClass} ${debugClass}`;
            if (document.head && !STYLE.isConnected) document.head.appendChild(STYLE);
            STYLE.textContent += `.${debugClass}.${debugClass}.${debugClass}.${debugClass} {}\n`;
        }
        for (const [k, v] of Object.entries(module)) {
            const v0 = v.split(" ")[0];
            this.classes[v0] = `${v0} ${prefix}__${k}`;
        }
    },

    remap(className: unknown) {
        if (typeof className !== "string" || !className) return className;
        return className.split(/\s+/).map(c => this.classes[c] ?? c).join(" ");
    },

    checkSpec(module: CssModule, spec: Spec) {
        for (const key of spec.include ?? []) {
            if (!Object.hasOwn(module, key)) return false;
        }
        for (const key of spec.exclude ?? []) {
            if (Object.hasOwn(module, key)) return false;
        }
        if (spec.exact && Object.keys(module).length !== (spec.include ?? []).length) return false;
        return true;
    },

    checkConsistency({ verbose = false } = {}) {
        for (const module of this.modules) {
            const matches = this.spec.filter(spec => this.checkSpec(module, spec));
            if (matches.length === 0 && verbose) logger.warn("no match for module", module);
            if (matches.length > 1) logger.warn("multiple matches for module", module, matches);
        }
        for (const spec of this.spec) {
            const matches = this.modules.filter(module => this.checkSpec(module, spec));
            const expected = spec.count === undefined ? 1 : spec.count;
            if (expected !== null) {
                if (matches.length < expected) logger.warn("too few matches for spec", spec, matches);
                if (matches.length > expected) logger.warn("too many matches for spec", spec, matches);
            }
        }
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function createAndAppendStyle(id: string, target: HTMLElement) {
    const style = document.createElement("style");
    style.id = id;
    target.append(style);
    return style;
}

// Preserve Discord's tab, quest and loading indicators only when the entire
// selector can be expressed without :has(). Otherwise use the normal strip path.
export function rewriteDiscordSelector(selector: string): string | null {
    let replacement: string;
    if (/>\s*:not\(\.trailButton_/.test(selector)) {
        replacement = selector.replace(/:has\(\.trailButton_[\w-]+\)/g, "");
    } else if (selector.includes(".withQuestHomeHeroContent_")) {
        replacement = selector
            .replaceAll(":has(:focus-visible) a", " a:focus-visible")
            .replaceAll(":has(:focus-visible) svg", " a:focus-visible svg");
    } else if (selector.trimStart().startsWith(".skeletonCell_")) {
        replacement = selector.replace(/:has\(\[data-expression-loading\]\)\s+img\s*$/, " img[data-expression-loading]");
    } else {
        return null;
    }
    return /:has\(/i.test(replacement) ? null : replacement;
}

export const classNameToSelector = (name: string, prefix = "") => name.split(" ").map(n => `.${prefix}${n}`).join("");

export type ClassNameFactoryArg = string | string[] | Record<string, unknown> | false | null | undefined | 0 | "";

/**
 * @param prefix The prefix to add to each class, defaults to `""`
 * @returns A classname generator function
 * @example
 * const cl = classNameFactory("plugin-");
 *
 * cl("base", ["item", "editable"], { selected: null, disabled: true })
 * // => "plugin-base plugin-item plugin-editable plugin-disabled"
 */
export const classNameFactory = (prefix: string = "") => (...args: ClassNameFactoryArg[]) => {
    const len = args.length;
    if (len === 0) return "";
    if (len === 1) {
        const a = args[0];
        if (!a) return "";
        if (typeof a === "string") return prefix + a;
    } else if (len === 2) {
        const a = args[0];
        const b = args[1];
        if (typeof a === "string" && typeof b === "string") {
            if (!a) return b ? prefix + b : "";
            if (!b || a === b) return prefix + a;
            return `${prefix}${a} ${prefix}${b}`;
        }
    }

    const classNames = new Set<string>();
    for (let i = 0; i < len; i++) {
        const arg = args[i];
        if (!arg) continue;
        if (typeof arg === "string") {
            classNames.add(arg);
        } else if (Array.isArray(arg)) {
            for (let j = 0; j < arg.length; j++) classNames.add(arg[j]);
        } else if (typeof arg === "object") {
            for (const key in arg) {
                if (Object.hasOwn(arg, key) && arg[key]) classNames.add(key);
            }
        }
    }

    if (classNames.size === 0) return "";
    let out = "";
    for (const name of classNames) {
        out = out ? `${out} ${prefix}${name}` : prefix + name;
    }
    return out;
};

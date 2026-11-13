/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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

import { Logger } from "@utils/Logger";
import { LazyComponent, LazyComponentWrapper } from "@utils/react";
import { cache, CallbackFn, FilterFn, filters, find, fluxStores, lazyWebpackSearchHistory, moduleListeners, waitFor } from "@webpack";
import { ComponentType } from "react";

const logger = new Logger("Webpack");

export function waitForComponent<T extends ComponentType<any> = ComponentType<any> & Record<string, any>>(name: string, filter: FilterFn | string | string[], fallbackValue: ComponentType<any> | null = null) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["waitForComponent", Array.isArray(filter) ? filter : [filter], new Error().stack]);

    let myValue: T | null = null;

    const lazyComponent = LazyComponent(() => {
        if (myValue) return myValue;

        const error = new Error(`Vencord could not find the ${name} Component`);
        logger.error(error);

        if (IS_DEV) throw error;

        return fallbackValue!;
    }) as LazyComponentWrapper<T>;

    waitFor(filter, (v: any) => {
        myValue = v;
        Object.assign(lazyComponent, v);
    }, { isIndirect: true });

    return lazyComponent;
}

const storeSubscriptions = new Map<string, Set<(v: any) => void>>();

function dispatchStore(name: string, store: any) {
    fluxStores[name] ??= store;
    const cbs = storeSubscriptions.get(name);
    if (!cbs) return;
    storeSubscriptions.delete(name);
    for (const cb of [...cbs]) {
        try {
            cb(store);
        } catch (err) {
            logger.error("Error in waitForStore callback:\n", err);
        }
    }
}

function matchStoreExport(exp: any) {
    if (exp == null || (typeof exp !== "object" && typeof exp !== "function")) return;
    let name1: unknown;
    let name2: unknown;
    try {
        if (typeof exp.getName === "function") name1 = exp.getName();
        name2 = exp.constructor?.displayName;
    } catch {
        return;
    }
    if (typeof name1 === "string" && name1) dispatchStore(name1, exp);
    if (typeof name2 === "string" && name2 && name2 !== name1) dispatchStore(name2, exp);
}

const onStoreModuleLoaded: CallbackFn = exports => {
    if (storeSubscriptions.size === 0) {
        moduleListeners.delete(onStoreModuleLoaded);
        return;
    }
    matchStoreExport(exports);
    if (typeof exports !== "object" || exports == null) return;
    for (const key in exports) {
        if (storeSubscriptions.size === 0) break;
        let nested: any;
        try {
            nested = exports[key];
        } catch {
            continue;
        }
        if (nested != null) matchStoreExport(nested);
    }
    if (storeSubscriptions.size === 0) {
        moduleListeners.delete(onStoreModuleLoaded);
    }
};

export function waitForStore(name: string | string[], cb: (v: any) => void) {
    const names = Array.isArray(name) ? name : [name];
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["waitForStore", [names[0]], new Error().stack]);
    if (IS_ANTI_CRASH_TEST) return;

    if (cache != null) {
        for (const n of names) {
            const existing = fluxStores[n] ?? find(filters.byStoreName(n), { isIndirect: true });
            if (existing) {
                fluxStores[n] ??= existing;
                cb(existing);
                return;
            }
        }
    }

    const wrappedCb = names.length === 1
        ? cb
        : (v: any) => {
            for (const n of names) {
                const set = storeSubscriptions.get(n);
                if (set) {
                    set.delete(wrappedCb);
                    if (set.size === 0) storeSubscriptions.delete(n);
                }
            }
            cb(v);
        };

    for (const n of names) {
        let set = storeSubscriptions.get(n);
        if (!set) {
            set = new Set();
            storeSubscriptions.set(n, set);
        }
        set.add(wrappedCb);
    }
    moduleListeners.add(onStoreModuleLoaded);
}

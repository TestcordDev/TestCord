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

import { PluginHealth } from "@api/PluginHealth";
import { traceFunction } from "@debug/Tracer";
import { makeLazy, proxyLazy } from "@utils/lazy";
import { LazyComponent } from "@utils/lazyReact";
import { Logger } from "@utils/Logger";
import { canonicalizeMatch, wrapFactorySource } from "@utils/patches";
import { escapeRegExp } from "@utils/text";
import type { FluxStore } from "@vencord/discord-types";
import type { ModuleExports, ModuleFactory, WebpackRequire } from "@vencord/discord-types/webpack";

import type { AnyModuleFactory, AnyWebpackRequire } from "./types";

const logger = new Logger("Webpack");

const fnToString = Function.prototype.toString;

export let _resolveReady: () => void;
/**
 * Fired once a gateway connection to Discord has been established.
 * This indicates that the core webpack modules have been initialised
 */
export const onceReady = new Promise<void>(r => _resolveReady = r);

export let wreq: WebpackRequire;
export let cache: WebpackRequire["c"];

export const fluxStores: Record<string, FluxStore> = {};

let cachedLibdiscoreExports: Record<string, any> | null = null;
let libdiscoreInitAttempted = false;

function initLibdiscoreCache() {
    if (libdiscoreInitAttempted || cache == null) return;
    libdiscoreInitAttempted = true;
    try {
        // Missing libdiscore wasm is not fatal; keep it indirect so it does not
        // spam console errors or PluginHealth on builds without it.
        const getLibdiscore = find(filters.byCode("libdiscoreWasm is not initialized"), { isIndirect: true });
        cachedLibdiscoreExports = getLibdiscore?.();
    } catch {
        cachedLibdiscoreExports = null;
    }
}

export type FilterFn = (mod: any) => boolean;

export type PropsFilter = Array<string>;
export type CodeFilter = Array<string | RegExp>;
export type StoreNameFilter = string;

export const stringMatches = (s: string, filter: CodeFilter) => {
    for (let i = 0; i < filter.length; i++) {
        const f = filter[i];
        if (typeof f === "string") {
            if (!s.includes(f)) return false;
        } else {
            if (f.global) f.lastIndex = 0;
            if (!f.test(s)) return false;
        }
    }
    return true;
};

/**
 * Function.prototype.toString serialises the whole function body, and a byCode filter has
 * to run it against every function export of every loaded module, plus every nested
 * export, to answer a single lookup. Across ~10k modules that is six figures of string
 * builds per find, which is where the ~14ms per lookup went, and why it was worst on a
 * fresh build when nothing had been asked yet.
 *
 * The result only depends on the function object, so memoise it during active lookup
 * bursts (such as boot). Because wreq.c retains module exports for the whole session,
 * an eternal WeakMap pins tens of megabytes of serialised function bodies forever, so
 * drop the cache after 30s of lookup inactivity and allow explicit idle eviction.
 */
const FN_SOURCE_CACHE_IDLE_TTL_MS = 30_000;
let fnSourceCache = new WeakMap<Function, string>();
let fnSourceCacheDirty = false;
let fnSourceCacheLastUse = 0;
let fnSourceCacheEvictTimer: ReturnType<typeof setTimeout> | null = null;

export function clearFnSourceCache() {
    if (fnSourceCacheEvictTimer !== null) {
        clearTimeout(fnSourceCacheEvictTimer);
        fnSourceCacheEvictTimer = null;
    }
    if (fnSourceCacheDirty) {
        fnSourceCache = new WeakMap<Function, string>();
        fnSourceCacheDirty = false;
    }
}

function scheduleFnSourceCacheEviction(delayMs = FN_SOURCE_CACHE_IDLE_TTL_MS) {
    if (fnSourceCacheEvictTimer !== null) return;
    fnSourceCacheEvictTimer = setTimeout(() => {
        fnSourceCacheEvictTimer = null;
        if (!fnSourceCacheDirty) return;
        const remaining = FN_SOURCE_CACHE_IDLE_TTL_MS - (Date.now() - fnSourceCacheLastUse);
        if (remaining > 500) {
            scheduleFnSourceCacheEviction(remaining);
            return;
        }
        fnSourceCache = new WeakMap<Function, string>();
        fnSourceCacheDirty = false;
    }, delayMs);
}

function fnSource(fn: Function) {
    let source = fnSourceCache.get(fn);
    if (source === undefined) {
        source = fnToString.call(fn);
        fnSourceCache.set(fn, source);
        fnSourceCacheDirty = true;
    }
    fnSourceCacheLastUse = Date.now();
    if (fnSourceCacheEvictTimer === null) {
        scheduleFnSourceCacheEviction();
    }
    return source;
}

export function makeClassNameRegex(className: string) {
    return new RegExp(`(?<=^|\\s)${escapeRegExp(className)}(?:_\\S*)?(?=$|\\s)`);
}

const WHITESPACE_RE = /\s/;

function isWhitespaceCharCode(code: number): boolean {
    return code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 0xfeff || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000;
}

/**
 * Zero-allocation equivalent of `makeClassNameRegex(cls).test(val)` for non-empty
 * single-token `cls` without whitespace.
 */
function hasClassToken(val: string, cls: string): boolean {
    const clsLen = cls.length;
    const valLen = val.length;
    if (valLen < clsLen) return false;

    let idx = val.indexOf(cls);
    while (idx !== -1) {
        if (idx === 0 || isWhitespaceCharCode(val.charCodeAt(idx - 1))) {
            const afterIdx = idx + clsLen;
            if (afterIdx === valLen) return true;
            const afterCode = val.charCodeAt(afterIdx);
            if (afterCode === 95 /* '_' */ || isWhitespaceCharCode(afterCode)) return true;
        }
        idx = val.indexOf(cls, idx + 1);
    }
    return false;
}

function objectHasClassToken(m: Record<string, unknown>, cls: string): boolean {
    let direct: unknown;
    try {
        direct = m[cls];
    } catch {
        direct = undefined;
    }
    if (typeof direct === "string" && hasClassToken(direct, cls)) return true;

    for (const k in m) {
        if (!Object.prototype.hasOwnProperty.call(m, k)) continue;
        let v: unknown;
        try {
            v = m[k];
        } catch {
            continue;
        }
        if (typeof v === "string" && hasClassToken(v, cls)) return true;
    }
    return false;
}

export const filters = {
    byProps: (...props: PropsFilter): FilterFn => {
        const filter = m => props.length === 1
            ? m[props[0]] !== void 0
            : props.every(p => m[p] !== void 0);

        filter.$$vencordProps = [...props];
        filter.$$vencordFilter = "byProps";
        return filter;
    },

    byCode: (...code: CodeFilter): FilterFn => {
        const parsedCode = code.map(canonicalizeMatch);
        const filter = m => {
            if (typeof m !== "function") return false;
            return stringMatches(fnSource(m), parsedCode);
        };

        filter.$$vencordProps = [...code];
        filter.$$vencordFilter = "byCode";
        return filter;
    },
    byStoreName: (name: StoreNameFilter): FilterFn => m =>
        m?.getName?.() === name || m?.constructor?.displayName === name,

    componentByCode: (...code: CodeFilter): FilterFn => {
        const byCodeFilter = filters.byCode(...code);
        const filter = m => {
            let inner = m;

            while (inner != null) {
                if (byCodeFilter(inner)) return true;
                else if (!inner.$$typeof) return false;
                else if (inner.type) inner = inner.type; // memos
                else if (inner.render) inner = inner.render; // forwardRefs
                else return false;
            }

            return false;
        };

        filter.$$vencordProps = [...code];
        filter.$$vencordFilter = "componentByCode";
        return filter;
    },

    byClassNames: (...classes: string[]): FilterFn => {
        const canUseFastToken = classes.length > 0 && classes.every(c => c.length > 0 && !WHITESPACE_RE.test(c));
        const regexes: RegExp[] | null = canUseFastToken ? null : classes.map(makeClassNameRegex);

        const filter: FilterFn = (m: any) => {
            if (typeof m !== "object" || m === null) return false;
            if (Array.isArray(m) || m.$$typeof != null || typeof m.getName === "function") return false;

            if (canUseFastToken) {
                for (let i = 0; i < classes.length; i++) {
                    if (!objectHasClassToken(m, classes[i])) return false;
                }
                return true;
            }

            const values = Object.values(m);
            return regexes!.every(cls => values.some(v => typeof v === "string" && cls.test(v)));
        };

        (filter as any).$$vencordProps = [...classes];
        (filter as any).$$vencordFilter = "byClassNames";
        return filter;
    }
};

export type CallbackFn = (module: ModuleExports, id: PropertyKey) => void;
export type FactoryListernFn = (factory: AnyModuleFactory, moduleId: PropertyKey) => void;

export const waitForSubscriptions = new Map<FilterFn, CallbackFn>();
export const waitForStoreSubscriptions = new Map<string, CallbackFn[]>();
export const moduleListeners = new Set<CallbackFn>();
export const factoryListeners = new Set<FactoryListernFn>();

export function addModuleListener(cb: CallbackFn) {
    moduleListeners.add(cb);
    return () => moduleListeners.delete(cb);
}

export function addFactoryListener(cb: FactoryListernFn) {
    factoryListeners.add(cb);
    return () => factoryListeners.delete(cb);
}

let webpackCacheVersion = 0;

const indexedModuleIds = new Set<string>();
const pendingModuleIds: string[] = [];
const topVals: any[] = [];
const topKeys: string[] = [];
const allVals: any[] = [];
const allKeys: string[] = [];
const cssVals: any[] = [];
const cssKeys: string[] = [];
const deferredGetterMods: Array<{ key: string; exp: Record<string, any>; }> = [];
let deferredRetryVersion = -1;
let needsFullCacheSync = false;

let byPropsCacheVersion = -1;
const byPropsCache = new Map<string, any>();

export function _bumpWebpackCacheVersion() {
    webpackCacheVersion++;
}

export function _notifyModuleLoaded(moduleId: PropertyKey) {
    if (typeof moduleId === "string" || typeof moduleId === "number") {
        pendingModuleIds.push(String(moduleId));
    }
}

function indexModuleKey(key: string): boolean {
    if (indexedModuleIds.has(key)) return true;
    const mod = cache[key];
    if (mod == null || mod.loaded === false || mod.exports == null) return false;

    indexedModuleIds.add(key);
    const exp = mod.exports;
    topVals.push(exp);
    topKeys.push(key);
    allVals.push(exp);
    allKeys.push(key);

    if (typeof exp === "object") {
        const isCssCandidate = !Array.isArray(exp) && exp.$$typeof == null && typeof exp.getName !== "function";
        let hasString = false;
        let hadMissing = false;
        for (const nestedKey in exp) {
            let nested: any;
            try {
                nested = exp[nestedKey];
            } catch {
                hadMissing = true;
                continue;
            }
            if (nested) {
                allVals.push(nested);
                allKeys.push(key);
                if (isCssCandidate && !hasString && typeof nested === "string") {
                    hasString = true;
                }
            } else if (nested === undefined) {
                hadMissing = true;
            }
        }
        if (isCssCandidate && hasString) {
            cssVals.push(exp);
            cssKeys.push(key);
        }
        if (hadMissing) {
            deferredGetterMods.push({ key, exp });
            deferredRetryVersion = webpackCacheVersion;
        }
    }

    return true;
}

function syncLoadedIndex() {
    if (cache == null) return;

    if (needsFullCacheSync) {
        needsFullCacheSync = false;
        for (const key in cache) {
            indexModuleKey(key);
        }
    }

    if (pendingModuleIds.length > 0) {
        let writeIdx = 0;
        for (let i = 0; i < pendingModuleIds.length; i++) {
            const key = pendingModuleIds[i];
            if (!indexModuleKey(key)) {
                pendingModuleIds[writeIdx++] = key;
            }
        }
        pendingModuleIds.length = writeIdx;
    }

    if (deferredGetterMods.length > 0 && deferredRetryVersion !== webpackCacheVersion) {
        const toRetry = deferredGetterMods.splice(0);
        for (let i = 0; i < toRetry.length; i++) {
            const { key, exp } = toRetry[i];
            for (const nestedKey in exp) {
                let nested: any;
                try {
                    nested = exp[nestedKey];
                } catch {
                    continue;
                }
                if (nested) {
                    allVals.push(nested);
                    allKeys.push(key);
                }
            }
        }
    }
}

function getWebpackCacheVersion() {
    return webpackCacheVersion > 0 ? webpackCacheVersion : -1;
}

export function _initWebpack(webpackRequire: WebpackRequire) {
    wreq = webpackRequire;
    cache = webpackRequire.c;
    indexedModuleIds.clear();
    pendingModuleIds.length = 0;
    topVals.length = 0;
    topKeys.length = 0;
    allVals.length = 0;
    allKeys.length = 0;
    cssVals.length = 0;
    cssKeys.length = 0;
    deferredGetterMods.length = 0;
    byPropsCache.clear();
    byPropsCacheVersion = -1;
    needsFullCacheSync = true;
    _bumpWebpackCacheVersion();

    Reflect.defineProperty(webpackRequire.c, Symbol.toStringTag, {
        value: "ModuleCache",
        configurable: true,
        writable: true,
        enumerable: false
    });
}

// Credits to Zerebos for implementing this in BD, thus giving the idea for us to implement it too
const TypedArray = Object.getPrototypeOf(Int8Array);

const PROXY_CHECK = "is this a proxy that returns values for any key?";
function shouldIgnoreValue(value: any) {
    if (value == null) return true;
    // Primitives (CSS class strings, numbers, booleans, symbols) cannot be window, document, proxies, or TypedArrays.
    if (typeof value !== "object" && typeof value !== "function") return false;
    if (value === window) return true;
    if (value === document || value === document.documentElement) return true;
    if (value[Symbol.toStringTag] === "DOMTokenList" || value[Symbol.toStringTag] === "IntlMessagesProxy") return true;
    // Discord might export a Proxy that returns non-null values for any property key which would pass all findByProps filters.
    // One example of this is their i18n Proxy. However, that is already covered by the IntlMessagesProxy check above.
    // As a fallback if they ever change the name or add a new Proxy, use a unique string to detect such proxies and ignore them
    if (value[PROXY_CHECK] !== void 0) {
        // their i18n Proxy "caches" by setting each accessed property to the return, so try to delete
        Reflect.deleteProperty(value, PROXY_CHECK);
        return true;
    }
    if (value instanceof TypedArray) return true;

    return false;
}

function makePropertyNonEnumerable(target: Record<PropertyKey, any>, key: PropertyKey) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor == null) return;

    Reflect.defineProperty(target, key, {
        ...descriptor,
        enumerable: false
    });
}

export function _blacklistBadModules(requireCache: NonNullable<AnyWebpackRequire["c"]>, exports: ModuleExports, moduleId: PropertyKey) {
    try {
        if (shouldIgnoreValue(exports)) {
            makePropertyNonEnumerable(requireCache, moduleId);
            return true;
        }
    } catch (err) {
        logger.error(
            "Error while blacklisting module:\n", err,
            "\n\nModule id:", moduleId,
            "\n\nModule exports:", exports,
        );
    }

    if (typeof exports !== "object") {
        return false;
    }

    let hasOnlyBadProperties = true;
    for (const exportKey in exports) {
        try {
            // Some exports might have not been initialized yet due to circular imports, so try catch it.
            try {
                var exportValue = exports[exportKey];
            } catch {
                continue;
            }

            if (shouldIgnoreValue(exportValue)) {
                makePropertyNonEnumerable(exports, exportKey);
            } else {
                hasOnlyBadProperties = false;
            }
        } catch (err) {
            logger.error(
                "Error while blacklistng module:\n", err,
                "\n\nModule id:", moduleId,
                "\n\nExport value:", exportValue,
            );
        }
    }

    return hasOnlyBadProperties;
}

let devToolsOpen = false;
if (IS_DEV && IS_DISCORD_DESKTOP) {
    // At this point in time, DiscordNative has not been exposed yet, so setImmediate is needed
    setTimeout(() => {
        DiscordNative/* just to make sure */?.window.setDevtoolsCallbacks(() => devToolsOpen = true, () => devToolsOpen = false);
    }, 0);
}

export function handleModuleNotFound(method: string, ...filter: unknown[]) {
    const err = new Error(`webpack.${method} found no module`);
    // CSS class and component misses are common on Discord canary — they spam the console
    // and throw in dev, breaking startup. Log as warn and don't throw for those; keep
    // strict throwing for core finds like stores.
    const isSoftMiss = method === "findCssClasses" || method === "findComponent" || method === "findComponentByCode" || method === "findByProps" || method === "findExportedComponent";
    if (isSoftMiss) {
        logger.debug(err.message, "Filter:", filter);
        return;
    }
    logger.error(err, "Filter:", filter);

    if (!IS_REPORTER && !IS_ANTI_CRASH_TEST) {
        PluginHealth.recordWebpackFailure(method, filter, err);
    }

    // Strict behaviour in DevBuilds to fail early and make sure the issue is found
    if (IS_DEV && !devToolsOpen)
        throw err;
}

/**
 * Find the first module that matches the filter
 */
export const find = traceFunction("find", function find(filter: FilterFn, { isIndirect = false, isWaitFor = false, topLevelOnly = false }: { isIndirect?: boolean; isWaitFor?: boolean; topLevelOnly?: boolean; } = {}) {
    if (IS_ANTI_CRASH_TEST) return null;

    if (typeof filter !== "function")
        throw new Error("Invalid filter. Expected a function got " + typeof filter);

    syncLoadedIndex();

    const isByClassNames = (filter as any).$$vencordFilter === "byClassNames";
    const vals = isByClassNames ? cssVals : topLevelOnly ? topVals : allVals;
    const keys = isByClassNames ? cssKeys : topLevelOnly ? topKeys : allKeys;

    for (let i = 0, len = vals.length; i < len; i++) {
        const val = vals[i];
        if (filter(val)) {
            return isWaitFor ? [val, keys[i]] : val;
        }
    }

    if (!isIndirect) {
        handleModuleNotFound("find", filter);
    }

    return isWaitFor ? [null, null] : null;
});

export function findAll(filter: FilterFn, { topLevelOnly = false }: { topLevelOnly?: boolean; } = {}) {
    if (typeof filter !== "function")
        throw new Error("Invalid filter. Expected a function got " + typeof filter);

    syncLoadedIndex();

    const isByClassNames = (filter as any).$$vencordFilter === "byClassNames";
    const vals = isByClassNames ? cssVals : topLevelOnly ? topVals : allVals;
    const ret = [] as any[];

    for (let i = 0, len = vals.length; i < len; i++) {
        const val = vals[i];
        if (filter(val)) ret.push(val);
    }

    return ret;
}

/**
 * Same as {@link find} but in bulk
 * @param filterFns Array of filters. Please note that this array will be modified in place, so if you still
 *                need it afterwards, pass a copy.
 * @returns Array of results in the same order as the passed filters
 */
export const findBulk = traceFunction("findBulk", function findBulk(...filterFns: FilterFn[]) {
    if (IS_ANTI_CRASH_TEST) return [];

    if (!Array.isArray(filterFns))
        throw new Error("Invalid filters. Expected function[] got " + typeof filterFns);

    const { length } = filterFns;

    if (length === 0)
        throw new Error("Expected at least two filters.");

    if (length === 1) {
        if (IS_DEV) {
            throw new Error("bulk called with only one filter. Use find");
        }
        return find(filterFns[0]);
    }

    syncLoadedIndex();

    const filters = filterFns as Array<FilterFn | undefined>;

    let found = 0;
    const results = Array(length);
    let skipKey: string | null = null;

    outer:
    for (let i = 0, len = allVals.length; i < len; i++) {
        const key = allKeys[i];
        if (key === skipKey) continue;

        const val = allVals[i];
        for (let j = 0; j < length; j++) {
            const filter = filters[j];
            // Already done
            if (filter === undefined) continue;

            if (filter(val)) {
                results[j] = val;
                filters[j] = undefined;
                if (++found === length) break outer;
                skipKey = key;
                break;
            }
        }
    }

    if (found !== length) {
        const err = new Error(`Got ${length} filters, but only found ${found} modules!`);
        if (IS_DEV) {
            if (!devToolsOpen)
                // Strict behaviour in DevBuilds to fail early and make sure the issue is found
                throw err;
        } else {
            logger.warn(err);
        }
    }

    return results;
});

/**
 * Find the id of the first module factory that includes all the given code
 * @returns string or null
 */
export const findModuleId = traceFunction("findModuleId", function findModuleId(...code: CodeFilter) {
    code = code.map(canonicalizeMatch);

    for (const id in wreq.m) {
        if (stringMatches(wreq.m[id].toString(), code)) return id;
    }

    const err = new Error("Didn't find module with code(s):\n" + code.join("\n"));
    if (IS_DEV) {
        if (!devToolsOpen)
            // Strict behaviour in DevBuilds to fail early and make sure the issue is found
            throw err;
    } else {
        logger.warn(err);
    }

    return null;
});

/**
 * Find the first module factory that includes all the given code
 * @returns The module factory or null
 */
export function findModuleFactory(...code: CodeFilter) {
    const id = findModuleId(...code);
    if (!id) return null;

    return wreq.m[id];
}

// FIXME: give this a better name
export type TypeWebpackSearchHistory = "find" | "findByProps" | "findByCode" | "findCssClasses" | "findStore" | "findComponent" | "findComponentByCode" | "findExportedComponent" | "waitFor" | "waitForComponent" | "waitForStore" | "proxyLazyWebpack" | "LazyComponentWebpack" | "extractAndLoadChunks" | "mapMangledModule";
export const lazyWebpackSearchHistory = IS_REPORTER
    ? new Proxy([] as Array<[TypeWebpackSearchHistory, any[], string | undefined]>, {
        get(target, prop) {
            if (prop === "push") {
                return function (...args: any[]) {
                    const result = Array.prototype.push.apply(target, args);
                    if (target.length > 1000) target.splice(0, target.length - 1000);
                    return result;
                };
            }
            return Reflect.get(target, prop, target);
        }
    })
    : ([] as Array<[TypeWebpackSearchHistory, any[], string | undefined]>);

/**
 * This is just a wrapper around {@link proxyLazy} to make our reporter test for your webpack finds.
 *
 * Wraps the result of {@link makeLazy} in a Proxy you can consume as if it wasn't lazy.
 * On first property access, the lazy is evaluated
 * @param factory lazy factory
 * @param attempts how many times to try to evaluate the lazy before giving up
 * @returns Proxy
 *
 * Note that the example below exists already as an api, see {@link findByPropsLazy}
 * @example const mod = proxyLazy(() => findByProps("blah")); console.log(mod.blah);
 */
export function proxyLazyWebpack<T = any>(factory: () => T, attempts?: number) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["proxyLazyWebpack", [factory], new Error().stack]);

    return proxyLazy<T>(factory, attempts);
}

/**
 * This is just a wrapper around {@link LazyComponent} to make our reporter test for your webpack finds.
 *
 * A lazy component. The factory method is called on first render.
 * @param factory Function returning a Component
 * @param attempts How many times to try to get the component before giving up
 * @returns Result of factory function
 */
export function LazyComponentWebpack<T extends object = any>(factory: () => any, attempts?: number) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["LazyComponentWebpack", [factory], new Error().stack]);

    return LazyComponent<T>(factory, attempts, getWebpackCacheVersion);
}

/**
 * Find the first module that matches the filter, lazily
 */
export function findLazy(filter: FilterFn, warning: boolean = true) {
    if (IS_REPORTER && warning) lazyWebpackSearchHistory.push(["find", [filter], new Error().stack]);

    return proxyLazy(() => find(filter), 5, false, getWebpackCacheVersion);
}

/**
 * Find the first module that has the specified properties
 */
export function findByProps(...props: PropsFilter) {
    if (byPropsCacheVersion !== webpackCacheVersion) {
        byPropsCache.clear();
        byPropsCacheVersion = webpackCacheVersion;
    }

    const cacheKey = props.length === 1 ? props[0] : props.join("\0");
    let res: any;
    if (byPropsCache.has(cacheKey)) {
        res = byPropsCache.get(cacheKey);
    } else {
        res = find(filters.byProps(...props), { isIndirect: true });
        byPropsCache.set(cacheKey, res);
    }

    if (!res)
        handleModuleNotFound("findByProps", ...props);
    return res;
}

/**
 * Find the first module that has the specified properties, lazily
 */
export function findByPropsLazy(...props: PropsFilter) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findByProps", props, new Error().stack]);

    return proxyLazy(() => findByProps(...props), 5, false, getWebpackCacheVersion);
}

/**
 * Find the first function that includes all the given code
 */
export function findByCode(...code: CodeFilter) {
    const res = find(filters.byCode(...code), { isIndirect: true });
    if (!res)
        handleModuleNotFound("findByCode", ...code);
    return res;
}

/**
 * Find the first function that includes all the given code, lazily
 */
export function findByCodeLazy(...code: CodeFilter) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findByCode", code, new Error().stack]);

    return proxyLazy(() => findByCode(...code), 5, false, getWebpackCacheVersion);
}

/**
 * Find a store by its displayName
 */
export function findStore(name: StoreNameFilter) {
    let res = fluxStores[name] as any;
    if (res == null) {
        const { Flux } = require("./common") as typeof import("./common");
        for (const store of Flux.Store?.getAll?.() ?? []) {
            const storeName = store.getName();

            if (storeName === name) {
                res = store;
            }

            if (fluxStores[storeName] == null) {
                fluxStores[storeName] = store;
            }
        }

        initLibdiscoreCache();
        if (cachedLibdiscoreExports) {
            for (const libdiscoreExportName in cachedLibdiscoreExports) {
                if (!libdiscoreExportName.endsWith("Store")) continue;

                const store = cachedLibdiscoreExports[libdiscoreExportName];
                if (libdiscoreExportName === name) res = store;
                if (fluxStores[libdiscoreExportName] == null)
                    fluxStores[libdiscoreExportName] = store;
            }
        }

        if (res == null) {
            res = find(filters.byStoreName(name), { isIndirect: true });
        }
    }

    if (!res)
        handleModuleNotFound("findStore", name);
    return res;
}

/**
 * Find a store by its displayName, lazily
 */
export function findStoreLazy(name: StoreNameFilter) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findStore", [name], new Error().stack]);

    return proxyLazy(() => findStore(name), 5, false, getWebpackCacheVersion);
}

/**
 * Finds the component which includes all the given code. Checks for plain components, memos and forwardRefs
 */
export function findComponentByCode(...code: CodeFilter) {
    const res = find(filters.componentByCode(...code), { isIndirect: true });
    if (!res)
        handleModuleNotFound("findComponentByCode", ...code);
    return res;
}

/**
 * Finds the first component that matches the filter, lazily.
 */
export function findComponentLazy<T extends object = any>(filter: FilterFn) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findComponent", [filter], new Error().stack]);

    return LazyComponent<T>(() => {
        const res = find(filter, { isIndirect: true });
        if (!res)
            handleModuleNotFound("findComponent", filter);
        return res ?? undefined;
    }, 5, getWebpackCacheVersion);
}

/**
 * Finds the first component that includes all the given code, lazily
 */
export function findComponentByCodeLazy<T extends object = any>(...code: CodeFilter) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findComponentByCode", code, new Error().stack]);

    return LazyComponent<T>(() => {
        const res = find(filters.componentByCode(...code), { isIndirect: true });
        if (!res)
            handleModuleNotFound("findComponentByCode", ...code);
        return res ?? undefined;
    }, 5, getWebpackCacheVersion);
}

/**
 * Finds the first component that is exported by the first prop name, lazily
 */
export function findExportedComponentLazy<T extends object = any>(...props: PropsFilter) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findExportedComponent", props, new Error().stack]);

    return LazyComponent<T>(() => {
        const res = find(filters.byProps(...props), { isIndirect: true });
        if (!res) {
            handleModuleNotFound("findExportedComponent", ...props);
            return (() => null) as any;
        }
        return (res[props[0]] ?? (() => null)) as any;
    }, 5, getWebpackCacheVersion);
}

export function mapMangledCssClasses<S extends string>(mappedModule: object, classes: S[] | ReadonlyArray<S>): Record<S, string> {
    const values = Object.values(mappedModule);
    const mapped = {} as Record<S, string>;

    for (const cls of classes) {
        const re = makeClassNameRegex(cls);
        mapped[cls] = values.find(v => typeof v === "string" && re.test(v)) as string;

        if (!mapped[cls]) // this should never happen unless this is used manually with invalid input
            throw new Error(`mapMangledCssClasses: Invalid input. ${cls} not found in module`);
    }

    return mapped;
}

export function findCssClasses<S extends string>(...classes: S[]): Record<S, string> {
    const res = find(filters.byClassNames(...classes), { isIndirect: true, topLevelOnly: true });

    if (!res) {
        handleModuleNotFound("findCssClasses", ...classes);

        if (IS_REPORTER) return null as any;
        return {} as Record<S, string>;
    }

    return mapMangledCssClasses(res, classes);
}

export function findCssClassesLazy<S extends string>(...classes: S[]) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["findCssClasses", classes, new Error().stack]);

    return proxyLazy(() => findCssClasses(...classes), 5, false, getWebpackCacheVersion);
}

function getAllPropertyNames(object: Record<PropertyKey, any>, includeNonEnumerable: boolean) {
    const names = new Set<PropertyKey>();

    const getKeys = includeNonEnumerable ? Object.getOwnPropertyNames : Object.keys;
    do {
        getKeys(object).forEach(name => name !== "__esModule" && names.add(name));
        object = Object.getPrototypeOf(object);
    } while (object != null);

    return names;
}

/**
 * Finds a mangled module by the provided code "code" (must be unique and can be anywhere in the module)
 * then maps it into an easily usable module via the specified mappers.
 *
 * @param code The code to look for
 * @param mappers Mappers to create the non mangled exports
 * @param includeBlacklistedExports Whether to include blacklisted exports in the search.
 *                                  These exports are dangerous. Accessing properties on them may throw errors
 *                                  or always return values (so a byProps filter will always return true)
 * @returns Unmangled exports as specified in mappers
 *
 * @example mapMangledModule("headerIdIsManaged:", {
 *             openModal: filters.byCode("headerIdIsManaged:"),
 *             closeModal: filters.byCode("key==")
 *          })
 */
export const mapMangledModule = traceFunction("mapMangledModule", function mapMangledModule<S extends string>(code: string | RegExp | CodeFilter, mappers: Record<S, FilterFn>, includeBlacklistedExports = false): Record<S, any> {
    const exports = {} as Record<S, any>;

    // whitelist Modal API to be able to test modals
    if (IS_ANTI_CRASH_TEST && code !== ':"thin")' && code !== ".modalKey?") return exports;

    const id = findModuleId(...Array.isArray(code) ? code : [code]);
    if (id === null)
        return exports;

    const mod = wreq(id as any);
    const keys = getAllPropertyNames(mod, includeBlacklistedExports);
    outer:
    for (const key of keys) {
        const member = mod[key];
        for (const newName in mappers) {
            // if the current mapper matches this module
            if (mappers[newName](member)) {
                exports[newName] = member;
                continue outer;
            }
        }
    }
    return exports;
});

/**
 * lazy mapMangledModule
  * @see {@link mapMangledModule}
 */
export function mapMangledModuleLazy<S extends string>(code: string | RegExp | CodeFilter, mappers: Record<S, FilterFn>, includeBlacklistedExports = false): Record<S, any> {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["mapMangledModule", [code, mappers, includeBlacklistedExports], new Error().stack]);

    return proxyLazy(() => mapMangledModule(code, mappers, includeBlacklistedExports), 5, false, getWebpackCacheVersion);
}

export const DefaultExtractAndLoadChunksRegex = /(?:(?:Promise\.all\(\[)?((?:\i\.e\("?[^)]+?"?\),?)+?)(?:\]\))?|Promise\.resolve\(\))\.then\(\i\.bind\(\i,"?([^)]+?)"?\)\)/;
export const ChunkIdsRegex = /\(["']?([^"')]+?)["']?\)/g;

/**
 * Extract and load chunks using their entry point
 * @param code An array of all the code the module factory containing the lazy chunk loading must include
 * @param matcher A RegExp that returns the chunk ids array as the first capture group and the entry point id as the second. Defaults to a matcher that captures the first lazy chunk loading found in the module factory
 * @returns A promise that resolves with a boolean whether the chunks were loaded
 */
export async function extractAndLoadChunks(code: CodeFilter, matcher = DefaultExtractAndLoadChunksRegex) {
    if (IS_ANTI_CRASH_TEST) return false;

    const module = findModuleFactory(...code);
    if (!module) {
        const err = new Error("extractAndLoadChunks: Couldn't find module factory");
        logger.warn(err, "Code:", code, "Matcher:", matcher);

        // Strict behaviour in DevBuilds to fail early and make sure the issue is found
        if (IS_DEV && !devToolsOpen)
            throw err;

        return false;
    }

    const match = String(module).match(canonicalizeMatch(matcher));
    if (!match) {
        const err = new Error("extractAndLoadChunks: Couldn't find chunk loading in module factory code");
        logger.warn(err, "Code:", code, "Matcher:", matcher);

        // Strict behaviour in DevBuilds to fail early and make sure the issue is found
        if (IS_DEV && !devToolsOpen)
            throw err;

        return false;
    }

    const [, rawChunkIds, entryPointId] = match;

    if (entryPointId == null) {
        const err = new Error("extractAndLoadChunks: Matcher didn't return a capturing group with the chunk ids array or the entry point id");
        logger.warn(err, "Code:", code, "Matcher:", matcher);

        // Strict behaviour in DevBuilds to fail early and make sure the issue is found
        if (IS_DEV && !devToolsOpen)
            throw err;

        return false;
    }

    const numEntryPoint = Number(entryPointId);
    const entryPoint = Number.isNaN(numEntryPoint) ? entryPointId : String(numEntryPoint);

    if (rawChunkIds) {
        const chunkIds = Array.from(rawChunkIds.matchAll(ChunkIdsRegex)).map(m => {
            const numChunkId = Number(m[1]);
            return Number.isNaN(numChunkId) ? m[1] : String(numChunkId);
        });

        await Promise.all(chunkIds.map(id => wreq.e(id)));
    }

    if (wreq.m[entryPoint] == null) {
        const err = new Error("extractAndLoadChunks: Entry point is not loaded in the module factories, perhaps one of the chunks failed to load");
        logger.warn(err, "Code:", code, "Matcher:", matcher);

        // Strict behaviour in DevBuilds to fail early and make sure the issue is found
        if (IS_DEV && !devToolsOpen)
            throw err;

        return false;
    }

    wreq(entryPoint);
    return true;
}

/**
 * This is just a wrapper around {@link extractAndLoadChunks} to make our reporter test for your webpack finds.
 *
 * Extract and load chunks using their entry point
 * @param code An array of all the code the module factory containing the lazy chunk loading must include
 * @param matcher A RegExp that returns the chunk ids array as the first capture group and the entry point id as the second. Defaults to a matcher that captures the first lazy chunk loading found in the module factory
 * @returns A function that returns a promise that resolves with a boolean whether the chunks were loaded, on first call
 */
export function extractAndLoadChunksLazy(code: CodeFilter, matcher = DefaultExtractAndLoadChunksRegex) {
    if (IS_REPORTER) lazyWebpackSearchHistory.push(["extractAndLoadChunks", [code, matcher], new Error().stack]);

    return makeLazy(() => extractAndLoadChunks(code, matcher));
}

/**
 * Wait for a module that matches the provided filter to be registered,
 * then call the callback with the module as the first argument
 */
export function waitFor(filter: string | PropsFilter | FilterFn, callback: CallbackFn, { isIndirect = false }: { isIndirect?: boolean; } = {}) {
    // if react find fails then we are fully cooked
    if (IS_ANTI_CRASH_TEST && filter !== "useState") return;

    if (IS_REPORTER && !isIndirect) lazyWebpackSearchHistory.push(["waitFor", Array.isArray(filter) ? filter : [filter], new Error().stack]);

    if (typeof filter === "string")
        filter = filters.byProps(filter);
    else if (Array.isArray(filter))
        filter = filters.byProps(...filter);
    else if (typeof filter !== "function")
        throw new Error("filter must be a string, string[] or function, got " + typeof filter);

    if (cache != null) {
        const [existing, id] = find(filter, { isIndirect: true, isWaitFor: true });
        if (existing) return void callback(existing, id);
    }

    waitForSubscriptions.set(filter, callback);
}

/**
 * Wait for a Flux store by name using O(1) Map lookup in patchWebpack instead of scanning
 * a closure filter against every export of every webpack module.
 */
export function waitForStoreByName(name: string, callback: CallbackFn) {
    if (IS_ANTI_CRASH_TEST) return;

    if (cache != null) {
        const [existing, id] = find(filters.byStoreName(name), { isIndirect: true, isWaitFor: true });
        if (existing) return void callback(existing, id);
    }

    let list = waitForStoreSubscriptions.get(name);
    if (!list) {
        list = [];
        waitForStoreSubscriptions.set(name, list);
    }
    list.push(callback);
}

/**
 * Search modules by keyword. This searches the factory methods,
 * meaning you can search all sorts of things, displayName, methodName, strings somewhere in the code, etc
 * @param code One or more strings or regexes
 * @returns Mapping of found modules
 */
export function search(...code: CodeFilter) {
    code = code.map(canonicalizeMatch);

    const results = {} as Record<number, Function>;
    const factories = wreq.m;

    for (const id in factories) {
        const factory = factories[id];

        if (stringMatches(factory.toString(), code))
            results[id] = factory;
    }

    return results;
}

/**
 * Extract a specific module by id into its own Source File. This has no effect on
 * the code, it is only useful to be able to look at a specific module without having
 * to view a massive file. extract then returns the extracted module so you can jump to it.
 * As mentioned above, note that this extracted module is not actually used,
 * so putting breakpoints or similar will have no effect.
 * @param moduleId The id of the module to extract
 */
export function extract(moduleId: PropertyKey) {
    const originalFactory = wreq.m[moduleId];
    if (!originalFactory) return null;

    const wrappedCode = wrapFactorySource(String(originalFactory));
    const code = `
// [EXTRACTED] WebpackModule${String(moduleId)}
// WARNING: This module was extracted to be more easily readable.
//          This module is NOT ACTUALLY USED! This means putting breakpoints will have NO EFFECT!!

0,${wrappedCode}
//# sourceURL=file:///ExtractedWebpackModule${String(moduleId)}
`;

    return (0, eval)(code) as ModuleFactory;
}

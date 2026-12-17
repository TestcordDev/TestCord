/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated, Nuckyz, and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { PatchVersioning } from "@api/PatchVersioning";
import { PluginHealth } from "@api/PluginHealth";
import { Settings } from "@api/Settings";
import { reporterData } from "@debug/reporterData";
import { traceFunctionWithResults } from "@debug/Tracer";
import { makeLazy } from "@utils/lazy";
import { localStorage } from "@utils/localStorage";
import { Logger } from "@utils/Logger";
import { interpolateIfDefined } from "@utils/misc";
import { wrapFactorySource } from "@utils/patches";
import { runAfterFirstRender } from "@utils/startup";
import { Patch, PatchReplacement } from "@utils/types";
import { WebpackRequire } from "@vencord/discord-types/webpack";

import { AnyModuleFactory, AnyWebpackRequire, MaybePatchedModuleFactory } from "./types";
import { _blacklistBadModules, _bumpWebpackCacheVersion, _initWebpack, _notifyModuleLoaded, factoryListeners, moduleListeners, waitForStoreSubscriptions, waitForSubscriptions, wreq } from "./webpack";

export const patches = [] as Patch[];

let prefilterEnabled = false;
let prefilterRe: RegExp | null = null;
let literalBuckets = new Map<string, Patch[]>();
let patchOrder = new Map<Patch, number>();
const consumedPatches = new Set<Patch>();
let unindexedPatches: Patch[] = [];
let indexedPatchCount = -1;
let indexedLastPatch: Patch | undefined;
let indexedBuildNumber = -2;
let splicesSinceRebuild = 0;

const PATCH_INDEX_STORAGE_KEY = "Testcord_patchModuleIndex_v1";
let persistentIndexKey = "";
let persistentIndexActive = false;
let persistentIndexLoaded = false;
let persistentInitialPatches: Patch[] = [];
let persistentPatchToIdx = new Map<Patch, number>();
let persistentNoMatch = new Set<string>();
let persistentMatches = new Map<string, number[]>();
let persistentDirty = false;
let persistentSaveScheduled = false;

function hashStrPair(h: [number, number], str: string) {
    let h1 = h[0];
    let h2 = h[1];
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193);
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    }
    h[0] = h1;
    h[1] = h2;
}

function computePatchSetKey(buildNumber: number, list: Patch[]): string {
    const h: [number, number] = [0x811c9dc5 ^ buildNumber, 0x9e3779b9 ^ list.length];
    for (let i = 0; i < list.length; i++) {
        const p = list[i];
        hashStrPair(h, p.plugin);
        hashStrPair(h, typeof p.find === "string" ? `S:${p.find}` : `R:${p.find.source}/${p.find.flags}`);
        hashStrPair(h, `${p.all ? 1 : 0}:${p.group ? 1 : 0}:${p.fromBuild ?? ""}:${p.toBuild ?? ""}`);
        const reps = Array.isArray(p.replacement) ? p.replacement : [p.replacement];
        for (let j = 0; j < reps.length; j++) {
            const r = reps[j];
            hashStrPair(h, typeof r.match === "string" ? `s:${r.match}` : `r:${r.match.source}/${r.match.flags}`);
            hashStrPair(h, typeof r.replace === "string" ? r.replace : String(r.replace));
        }
    }
    return `${buildNumber}:${(h[0] >>> 0).toString(36)}_${(h[1] >>> 0).toString(36)}`;
}

function disablePersistentPatchIndex() {
    persistentIndexActive = false;
    persistentNoMatch.clear();
    persistentMatches.clear();
    persistentDirty = false;
}

let buildPatchesPrunedFor = -2;

function pruneBuildPatches(buildNumber: number) {
    if (buildNumber === -1 || buildPatchesPrunedFor === buildNumber) return;
    buildPatchesPrunedFor = buildNumber;
    for (let i = patches.length - 1; i >= 0; i--) {
        const p = patches[i];
        if ((p.fromBuild != null && buildNumber < p.fromBuild) || (p.toBuild != null && buildNumber > p.toBuild)) {
            patches.splice(i, 1);
        }
    }
}

function initPersistentPatchIndex(buildNumber: number) {
    if (persistentIndexLoaded || buildNumber === -1 || IS_REPORTER || IS_COMPANION_TEST) return;
    persistentIndexLoaded = true;
    pruneBuildPatches(buildNumber);

    persistentInitialPatches = patches.slice();
    persistentPatchToIdx = new Map<Patch, number>();
    for (let i = 0; i < persistentInitialPatches.length; i++) {
        persistentPatchToIdx.set(persistentInitialPatches[i], i);
    }

    persistentIndexKey = computePatchSetKey(buildNumber, persistentInitialPatches);
    persistentNoMatch = new Set<string>();
    persistentMatches = new Map<string, number[]>();

    try {
        const raw = localStorage?.getItem(PATCH_INDEX_STORAGE_KEY);
        if (raw) {
            const nl1 = raw.indexOf("\n");
            if (nl1 !== -1 && raw.slice(0, nl1) === persistentIndexKey) {
                const nl2 = raw.indexOf("\n", nl1 + 1);
                const noMatchLine = nl2 === -1 ? raw.slice(nl1 + 1) : raw.slice(nl1 + 1, nl2);
                const matchLine = nl2 === -1 ? "" : raw.slice(nl2 + 1);

                if (noMatchLine.length > 0) {
                    const parts = noMatchLine.split(",");
                    for (let i = 0; i < parts.length; i++) {
                        if (parts[i].length > 0) persistentNoMatch.add(parts[i]);
                    }
                }
                if (matchLine.length > 0) {
                    const entries = matchLine.split(",");
                    const maxIdx = persistentInitialPatches.length;
                    for (let i = 0; i < entries.length; i++) {
                        const entry = entries[i];
                        const colon = entry.indexOf(":");
                        if (colon <= 0) continue;
                        const id = entry.slice(0, colon);
                        const idxParts = entry.slice(colon + 1).split(".");
                        const idxs: number[] = [];
                        for (let j = 0; j < idxParts.length; j++) {
                            const idx = Number(idxParts[j]);
                            if (Number.isInteger(idx) && idx >= 0 && idx < maxIdx) {
                                idxs.push(idx);
                            }
                        }
                        if (idxs.length > 0) persistentMatches.set(id, idxs);
                    }
                }
            }
        }
    } catch {
        persistentNoMatch.clear();
        persistentMatches.clear();
    }

    persistentIndexActive = true;
}

function flushPersistentPatchIndex() {
    persistentSaveScheduled = false;
    if (!persistentIndexActive || !persistentDirty) return;
    persistentDirty = false;
    try {
        const noMatchLine = [...persistentNoMatch].join(",");
        const matchEntries: string[] = [];
        for (const [id, idxs] of persistentMatches) {
            matchEntries.push(`${id}:${idxs.join(".")}`);
        }
        localStorage?.setItem(
            PATCH_INDEX_STORAGE_KEY,
            `${persistentIndexKey}\n${noMatchLine}\n${matchEntries.join(",")}`
        );
    } catch {
        // Ignore quota / storage errors
    }
}

function schedulePersistentPatchIndexSave() {
    if (!persistentIndexActive || !persistentDirty || persistentSaveScheduled) return;
    persistentSaveScheduled = true;
    runAfterFirstRender(() => {
        setTimeout(flushPersistentPatchIndex, 1500);
    }, { delayMs: 500, fallbackMs: 12_000 });
}

function invalidatePatchPrefilter() {
    indexedPatchCount = -1;
    indexedLastPatch = undefined;
    splicesSinceRebuild = 0;
}

export function removePatchesByPlugin(pluginName: string) {
    let removed = false;
    for (let i = patches.length - 1; i >= 0; i--) {
        if (patches[i].plugin === pluginName) {
            patches.splice(i, 1);
            removed = true;
        }
    }
    if (removed) {
        invalidatePatchPrefilter();
        disablePersistentPatchIndex();
    }
}

export const SYM_ORIGINAL_MODULE_FACTORIES = Symbol("WebpackPatcher.originalModuleFactories");
export const SYM_IS_PROXIED_FACTORY = Symbol("WebpackPatcher.isProxiedFactory");
export const SYM_ORIGINAL_FACTORY = Symbol("WebpackPatcher.originalFactory");
export const SYM_PATCHED_SOURCE = Symbol("WebpackPatcher.patchedSource");
export const SYM_PATCHED_BY = Symbol("WebpackPatcher.patchedBy");
export const allWebpackInstances = new Set<AnyWebpackRequire>();

export const patchTimings = [] as Array<[plugin: string, moduleId: PropertyKey, match: PatchReplacement["match"], totalTime: number]>;

export function clearPatchTimings() {
    patchTimings.length = 0;
}

export const getBuildNumber = makeLazy(() => {
    return Number(window.GLOBAL_ENV?.BUILD_NUMBER ?? -1);
});

export function getFactoryPatchedSource(moduleId: PropertyKey, webpackRequire = wreq as AnyWebpackRequire) {
    return webpackRequire.m[moduleId]?.[SYM_PATCHED_SOURCE];
}

export function getFactoryPatchedBy(moduleId: PropertyKey, webpackRequire = wreq as AnyWebpackRequire) {
    return webpackRequire.m[moduleId]?.[SYM_PATCHED_BY];
}

const logger = new Logger("WebpackPatcher", "#8caaee");

const AT_DIGIT_RE = /at \d+? \(/;
const ASSETS_FILE_RE = /\/assets\/(.+?\.js)/;
const IGNORED_INSTANCE_NAMES = ["sentry", "libdiscore", "fast-connect"];

/** Whether we tried to fallback to the WebpackRequire of the factory, or disabled patches */
let wreqFallbackApplied = false;

const define: typeof Reflect.defineProperty = (target, p, attributes) => {
    if (Object.hasOwn(attributes, "value")) {
        attributes.writable = true;
    }

    attributes.configurable = true;
    attributes.enumerable ??= true;

    return Reflect.defineProperty(target, p, attributes);
};

// wreq.m is the Webpack object containing module factories. It is pre-populated with factories, and is also populated via webpackGlobal.push
// We use this setter to intercept when wreq.m is defined and setup our setters which decide whether we should patch these module factories
// and the Webpack instance where they are being defined.

// Factories can be patched in two ways. Eagerly or lazily.
// If we are patching eagerly, pre-populated factories are patched immediately and new factories are patched when set.
// Else, we only patch them when called.

// Factories are always wrapped in a proxy, which allows us to intercept the call to them, patch if they werent eagerly patched,
// and call them with our wrapper which notifies our listeners.

// wreq.m is also wrapped in a proxy to intercept when new factories are set, patch them eargely, if enabled, and wrap them in the factory proxy.

// If this is the main Webpack, we also set up the internal references to WebpackRequire.
define(Function.prototype, "m", {
    enumerable: false,

    set(this: AnyWebpackRequire, originalModules: AnyWebpackRequire["m"]) {
        define(this, "m", { value: originalModules });

        // Ensure this is likely one of Discord main Webpack instances.
        // We may catch Discord bundled libs, React Devtools or other extensions Webpack instances here.
        const { stack } = new Error();
        if (!stack?.includes("http") || AT_DIGIT_RE.test(stack) || !String(this).includes("exports:{}")) {
            return;
        }

        const fileName = ASSETS_FILE_RE.exec(stack)?.[1];

        // Currently, sentry and libdiscore Webpack instances are not meant to be patched.
        // As an extra measure, take advatange of the fact their files include the names and return early if it's one of them.
        // Later down we also include other measures to avoid patching them.
        const lowerFileName = fileName?.toLowerCase();
        if (lowerFileName != null && IGNORED_INSTANCE_NAMES.some(name => lowerFileName.includes(name))) {
            return;
        }

        // Define a setter for the bundlePath property of WebpackRequire. Only Webpack instances which include chunk loading functionality,
        // like the main Discord Webpack, have this property.
        // So if the setter is called with the Discord bundlePath, this means we should patch this instance and initialize the internal references to WebpackRequire.
        define(this, "p", {
            enumerable: false,

            set(this: AnyWebpackRequire, bundlePath: NonNullable<AnyWebpackRequire["p"]>) {
                define(this, "p", { value: bundlePath });
                clearTimeout(bundlePathTimeout);

                // libdiscore init Webpack instance always returns a constant string for the js filename of a chunk.
                // In that case, avoid patching this instance,
                // as it runs before the main Webpack instance and will make the WebpackRequire fallback not work properly, or init an wrongful main WebpackRequire.
                if (bundlePath !== "/assets/" || /(?:=>|{return)"[^"]+?"[^=]/.exec(String(this.u))) {
                    return;
                }

                if (wreq == null && this.c != null) {
                    logger.info("Main WebpackInstance found" + interpolateIfDefined` in ${fileName}` + ", initializing internal references to WebpackRequire");
                    _initWebpack(this as WebpackRequire);
                }

                patchThisInstance();
            }
        });

        // In the past, the sentry Webpack instance which we also wanted to patch used to rely on chunks being loaded before initing sentry.
        // This Webpack instance did not include actual chunk loading, and only awaited for them to be loaded, which means it did not include the bundlePath property.
        // To keep backwards compability, if this is ever the case again, and keep patching this type of instance, we explicity patch instances which include wreq.O and not wreq.p.
        // Since we cannot check what is the bundlePath of the instance to filter for the Discord bundlePath, we only patch it if wreq.p is not included,
        // which means the instance relies on another instance which does chunk loading, and that makes it very likely to only target Discord Webpack instances like the old sentry.

        // Instead of patching when wreq.O is defined, wait for when wreq.O.j is defined, since that will be one of the last things to happen,
        // which can assure wreq.p could have already been defined before.
        define(this, "O", {
            enumerable: false,

            set(this: AnyWebpackRequire, onChunksLoaded: NonNullable<AnyWebpackRequire["O"]>) {
                define(this, "O", { value: onChunksLoaded });
                clearTimeout(onChunksLoadedTimeout);

                const wreq = this;
                define(onChunksLoaded, "j", {
                    enumerable: false,

                    set(this: NonNullable<AnyWebpackRequire["O"]>, j: NonNullable<AnyWebpackRequire["O"]>["j"]) {
                        define(this, "j", { value: j });

                        if (wreq.p == null) {
                            patchThisInstance();
                        }
                    }
                });
            }
        });

        // If neither of these properties setters were triggered, delete them as they are not needed anymore.
        const bundlePathTimeout = setTimeout(() => Reflect.deleteProperty(this, "p"), 0);
        const onChunksLoadedTimeout = setTimeout(() => Reflect.deleteProperty(this, "O"), 0);

        /**
         * Patch the current Webpack instance assigned to `this` context.
         * This should only be called if this instance was later found to be one we need to patch.
         */
        const patchThisInstance = () => {
            logger.info("Found Webpack module factories" + interpolateIfDefined` in ${fileName}`);
            allWebpackInstances.add(this);

            // Proxy (and maybe patch) pre-populated factories
            for (const moduleId in originalModules) {
                proxyFactoryAndUpdateExisting(originalModules, moduleId, originalModules[moduleId], originalModules, true);
            }

            define(originalModules, Symbol.toStringTag, {
                value: "ModuleFactories",
                enumerable: false
            });

            const proxiedModuleFactories = new Proxy(originalModules, moduleFactoriesHandler);
            /*
            If Webpack ever decides to set module factories using the variable of the modules object directly, instead of wreq.m, switch the proxy to the prototype
            Reflect.setPrototypeOf(originalModules, new Proxy(originalModules, moduleFactoriesHandler));
            */

            define(this, "m", { value: proxiedModuleFactories });

            // Overwrite Webpack's defineExports function to define the export descriptors configurable.
            // This is needed so we can later blacklist specific exports from Webpack search by making them non-enumerable
            this.d = function (exports, getters, values) {
                const defineProps = (definitions: Record<PropertyKey, any> | undefined, kind: "get" | "value") => {
                    for (const key in definitions) {
                        if (Object.hasOwn(definitions, key) && !Object.hasOwn(exports, key)) {
                            Object.defineProperty(exports, key, {
                                enumerable: true,
                                configurable: true,
                                [kind]: definitions[key]
                            });
                        }
                    }
                };

                defineProps(getters, "get");
                defineProps(values, "value");
            };
        };
    }
});

// The proxy for patching eagerly and/or wrapping factories in their proxy.
const moduleFactoriesHandler: ProxyHandler<AnyWebpackRequire["m"]> = {
    /*
    If Webpack ever decides to set module factories using the variable of the modules object directly instead of wreq.m, we need to switch the proxy to the prototype
    and that requires defining additional traps for keeping the object working

    // Proxies on the prototype don't intercept "get" when the property is in the object itself. But in case it isn't we need to return undefined,
    // to avoid Reflect.get having no effect and causing a stack overflow
    get(target, p, receiver) {
        return undefined;
    },
    // Same thing as get
    has(target, p) {
        return false;
    },
    */

    get(target, p, receiver) {
        if (p === SYM_ORIGINAL_MODULE_FACTORIES) {
            return target;
        }

        return Reflect.get(target, p, receiver);
    },

    set: proxyFactoryAndUpdateExisting
};

// The proxy for patching lazily and/or running factories with our wrapper.
const moduleFactoryHandler: ProxyHandler<MaybePatchedModuleFactory> = {
    apply(target, thisArg: unknown, argArray: Parameters<AnyModuleFactory>) {
        // SAFETY: Factories have `name` as their key in the module factories object, and that is always their module id.
        const moduleId: string = target.name;

        // If SYM_ORIGINAL_FACTORY exists in the proxy target, it means the proxy target is already a patched factory.
        // In that case, just run it.
        if (target[SYM_ORIGINAL_FACTORY] != null) {
            return runFactoryWithWrap(target, moduleId, thisArg, argArray);
        }

        // Patch the proxy target, which is the original factory.
        const patchedFactory = patchFactory(moduleId, target);
        return runFactoryWithWrap(patchedFactory, moduleId, thisArg, argArray);
    },

    get(target, p, receiver) {
        if (p === SYM_IS_PROXIED_FACTORY) {
            return true;
        }

        // If the proxy target is a patched factory, SYM_ORIGINAL_FACTORY will have the original factory. Otherwise the target itself will be it.
        const originalFactory: AnyModuleFactory = target[SYM_ORIGINAL_FACTORY] ?? target;

        // Redirect getting these properties from the original factory, including making `toString` return the original factory `toString`
        if (p === "toString" || p === SYM_PATCHED_SOURCE || p === SYM_PATCHED_BY) {
            const v = Reflect.get(originalFactory, p, originalFactory);
            return p === "toString" ? v.bind(originalFactory) : v;
        }

        return Reflect.get(target, p, receiver);
    }
};

function proxyFactoryAndUpdateExisting(moduleFactories: AnyWebpackRequire["m"], moduleId: PropertyKey, newFactory: AnyModuleFactory, receiver: any, ignoreExistingInTarget = false) {
    _bumpWebpackCacheVersion();
    notifyFactoryListeners(moduleId, newFactory);
    const factory = Settings.eagerPatches ? patchFactory(moduleId, newFactory, true) : newFactory;
    if (factory !== newFactory) patchedModuleIds.add(moduleId);
    const proxiedFactory = new Proxy(factory, moduleFactoryHandler);

    return updateExistingFactory(moduleFactories, moduleId, newFactory, proxiedFactory, ignoreExistingInTarget)
        ? true
        : Reflect.set(moduleFactories, moduleId, proxiedFactory, receiver);
}

/**
 * Update a duplicated factory that exists in any of the Webpack instances we track with a new original and proxied factory.
 *
 * @param moduleFactories The module factories where this new original factory is being set
 * @param moduleId The id of the module
 * @param newFactory The new original factory
 * @param newProxiedFactory The new original and proxied factory
 * @param receiver The receiver of the factory
 * @param ignoreExistingInTarget Whether to ignore checking if the factory already exists in the moduleFactories where it is being set
 * @returns Whether the original factory was updated, or false if it doesn't exist in any of the tracked Webpack instances
 */
function updateExistingFactory(moduleFactories: AnyWebpackRequire["m"], moduleId: PropertyKey, newFactory: AnyModuleFactory, newProxiedFactory: AnyModuleFactory, ignoreExistingInTarget: boolean) {
    let existingFactory: AnyModuleFactory | undefined;
    for (const wreq of allWebpackInstances) {
        const instanceModuleFactories = wreq.m[SYM_ORIGINAL_MODULE_FACTORIES] ?? wreq.m;

        if (ignoreExistingInTarget && instanceModuleFactories === moduleFactories) {
            continue;
        }

        if (Object.hasOwn(wreq.m, moduleId)) {
            existingFactory = wreq.m[moduleId]; // Must use wreq.m here instead of instanceModuleFactories to use our proxy in case the module factories are already proxied.
            break;
        }
    }

    if (existingFactory != null) {
        if (persistentIndexActive) {
            const key = String(moduleId);
            persistentNoMatch.delete(key);
            persistentMatches.delete(key);
        }

        // SYM_ORIGINAL_FACTORY means the factory has already been patched. In this case, only update existingFactory original factory to the new one.
        if (existingFactory[SYM_ORIGINAL_FACTORY] != null) {
            existingFactory[SYM_ORIGINAL_FACTORY] = newFactory;

            // Persist patched source and patched by in the new original factory
            if (IS_DEV) {
                newFactory[SYM_PATCHED_SOURCE] = existingFactory[SYM_PATCHED_SOURCE];
                newFactory[SYM_PATCHED_BY] = existingFactory[SYM_PATCHED_BY];
            }
        } else {
            defineInWebpackInstances(moduleId, newProxiedFactory);
        }

        return true;
    }

    return false;
}

/**
 * Define a module factory in all the Webpack instances we track.
 *
 * @param moduleId The id of the module
 * @param factory The factory
 */
function defineInWebpackInstances(moduleId: PropertyKey, factory: AnyModuleFactory) {
    for (const wreq of allWebpackInstances) {
        const factories = wreq.m[SYM_ORIGINAL_MODULE_FACTORIES] ?? wreq.m;
        if (moduleId === "__proto__") {
            define(factories, moduleId, { value: factory });
        } else {
            factories[moduleId] = factory;
        }
    }
}

/**
 * Notify all factory listeners.
 *
 * @param moduleId The id of the module
 * @param factory The original factory to notify for
 */
function notifyFactoryListeners(moduleId: PropertyKey, factory: AnyModuleFactory) {
    if (factoryListeners.size === 0) return;

    for (const factoryListener of factoryListeners) {
        try {
            factoryListener(factory, moduleId);
        } catch (err) {
            logger.error("Error in Webpack factory listener:\n", err, factoryListener);
        }
    }
}

const patchedModuleIds = new Set<PropertyKey>();

/**
 * Run a (possibly) patched module factory with a wrapper which notifies our listeners.
 *
 * @param patchedFactory The (possibly) patched module factory
 * @param moduleId The id of the module being executed
 * @param thisArg The `value` of the call to the factory
 * @param argArray The arguments of the call to the factory
 */
function runFactoryWithWrap(patchedFactory: MaybePatchedModuleFactory, moduleId: PropertyKey, thisArg: unknown, argArray: Parameters<MaybePatchedModuleFactory>) {
    const originalFactory = patchedFactory[SYM_ORIGINAL_FACTORY] ?? patchedFactory;

    if (patchedFactory === patchedFactory[SYM_ORIGINAL_FACTORY]) {
        delete patchedFactory[SYM_ORIGINAL_FACTORY];
    }

    let [module, exports, require] = argArray;

    // Restore the original factory in all the module factories objects, discarding our proxy and allowing it to be garbage collected
    defineInWebpackInstances(moduleId, originalFactory);

    if (wreq == null) {
        if (!wreqFallbackApplied) {
            wreqFallbackApplied = true;

            // Make sure the require argument is actually the WebpackRequire function
            if (typeof require === "function" && require.m != null && require.c != null) {
                const { stack } = new Error();
                const webpackInstanceFileName = ASSETS_FILE_RE.exec(stack ?? "")?.[1];

                logger.warn(
                    "WebpackRequire was not initialized, falling back to WebpackRequire passed to the first called wrapped module factory (" +
                    `id: ${String(moduleId)}` + interpolateIfDefined`, WebpackInstance origin: ${webpackInstanceFileName}` +
                    ")"
                );

                // Could technically be wrong, but it's better than nothing
                _initWebpack(require as WebpackRequire);
            } else if (IS_DEV) {
                logger.error("WebpackRequire was not initialized, running modules without patches instead.");
                return originalFactory.apply(thisArg, argArray);
            }
        } else if (IS_DEV) {
            return originalFactory.apply(thisArg, argArray);
        }
    }

    let factoryReturn: unknown;
    try {
        factoryReturn = patchedFactory.apply(thisArg, argArray);
    } catch (err) {
        // Just re-throw Discord errors
        if (patchedFactory === originalFactory) {
            throw err;
        }

        logger.error("Error in patched module factory:\n", err);
        return originalFactory.apply(thisArg, argArray);
    }

    exports = module.exports;

    if (typeof require === "function" && require.c) {
        if (_blacklistBadModules(require.c, exports, moduleId)) {
            return factoryReturn;
        }
    }

    if (exports == null) {
        return factoryReturn;
    }

    _bumpWebpackCacheVersion();
    _notifyModuleLoaded(moduleId);

    if (moduleListeners.size > 0) {
        for (const callback of moduleListeners) {
            try {
                callback(exports, moduleId);
            } catch (err) {
                logger.error("Error in Webpack module listener:\n", err, callback);
            }

        }
    }

    if (waitForStoreSubscriptions.size === 0 && waitForSubscriptions.size === 0) {
        return factoryReturn;
    }

    // Collect top-level exports and enumerable export values once per loaded module
    // instead of repeating `for..in` and getter evaluation once per waitFor subscription.
    const candidates: any[] = [exports];
    let hasStringExport = false;
    if (typeof exports === "object") {
        for (const exportKey in exports) {
            try {
                // Some exports might have not been initialized yet due to circular imports, so try catch it.
                const exportValue = exports[exportKey];
                if (exportValue != null) {
                    candidates.push(exportValue);
                    if (!hasStringExport && typeof exportValue === "string") {
                        hasStringExport = true;
                    }
                }
            } catch {
                continue;
            }
        }
    }

    if (waitForStoreSubscriptions.size > 0) {
        for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            if (typeof candidate !== "object" && typeof candidate !== "function") {
                continue;
            }

            let storeName: string | undefined;
            try {
                if (typeof candidate.getName === "function") {
                    const name = candidate.getName();
                    if (typeof name === "string") storeName = name;
                }
                if (storeName == null || !waitForStoreSubscriptions.has(storeName)) {
                    const displayName = candidate.constructor?.displayName;
                    if (typeof displayName === "string" && waitForStoreSubscriptions.has(displayName)) {
                        storeName = displayName;
                    }
                }
            } catch {
                continue;
            }

            if (storeName != null) {
                const callbacks = waitForStoreSubscriptions.get(storeName);
                if (callbacks != null) {
                    waitForStoreSubscriptions.delete(storeName);
                    for (const callback of callbacks) {
                        try {
                            callback(candidate, moduleId);
                        } catch (err) {
                            logger.error(
                                "Error while firing callback for Webpack waitForStore subscription:\n", err,
                                "\n\nStore name:", storeName,
                                "\n\nExport value:", candidate,
                                "\n\nCallback:", callback
                            );
                        }
                    }
                    if (waitForStoreSubscriptions.size === 0) {
                        break;
                    }
                }
            }
        }
    }

    if (waitForSubscriptions.size > 0) {
        const isCssExports = hasStringExport && typeof exports === "object" && !Array.isArray(exports) && exports.$$typeof == null && typeof exports.getName !== "function";
        for (const [filter, callback] of waitForSubscriptions) {
            if ((filter as any).$$vencordFilter === "byClassNames") {
                if (!isCssExports) continue;
                try {
                    if (filter(exports)) {
                        waitForSubscriptions.delete(filter);
                        callback(exports, moduleId);
                    }
                } catch (err) {
                    logger.error(
                        "Error while filtering or firing callback for Webpack waitFor subscription:\n", err,
                        "\n\nModule exports:", exports,
                        "\n\nFilter:", filter,
                        "\n\nCallback:", callback
                    );
                }
                continue;
            }

            for (let i = 0; i < candidates.length; i++) {
                const candidate = candidates[i];
                try {
                    if (filter(candidate)) {
                        waitForSubscriptions.delete(filter);
                        callback(candidate, moduleId);
                        break;
                    }
                } catch (err) {
                    logger.error(
                        "Error while filtering or firing callback for Webpack waitFor subscription:\n", err,
                        i === 0 ? "\n\nModule exports:" : "\n\nExport value:", exports,
                        "\n\nFilter:", filter,
                        "\n\nCallback:", callback
                    );
                }
            }
        }
    }

    return factoryReturn;
}

interface AppliedReplacement {
    plugin: string;
    find: string;
    match: string | RegExp;
    replace: string;
}

/** Whether a factory body parses. Only a SyntaxError counts as "does not parse". */
function parsesAsFactory(code: string): boolean {
    try {
        (0, eval)(`${code}\n//# sourceURL=file:///webpackmodule-probe`);
        return true;
    } catch (err) {
        return !(err instanceof SyntaxError);
    }
}

/**
 * Drop the replacements that made a module unparseable, keeping the rest.
 *
 * A module can be patched by a dozen plugins, so reverting all of them because one of
 * them broke is a terrible trade: it silently disables every other plugin on that module.
 * On the member list that took out the DM profile sidebar along with it, because the DM
 * sidebar, the member list and several unrelated plugins all live in the same factory.
 *
 * Replays the applied replacements in order, re-parsing as it goes, and stops at the
 * first one that breaks the syntax. Everything applied before it is known good, so the
 * module is rebuilt from the original code with only the offenders skipped.
 *
 * @returns Recoverable code, or null when no subset could be made to parse.
 */
function dropSyntaxOffenders(
    originalPatchedCode: string,
    applied: AppliedReplacement[] | null
): { code: string; offenders: AppliedReplacement[]; } | null {
    if (!applied?.length) return null;

    const offenders: AppliedReplacement[] = [];
    let good = originalPatchedCode;

    for (const entry of applied) {
        let next: string;
        try {
            next = good.replace(entry.match, entry.replace);
        } catch {
            // The replace itself threw, so it never produced code. Drop it.
            offenders.push(entry);
            continue;
        }
        if (next === good) continue; // no effect, nothing to keep or blame
        if (parsesAsFactory(next)) {
            good = next;
        } else {
            offenders.push(entry);
        }
    }

    return offenders.length > 0 ? { code: good, offenders } : null;
}

const SYM_REGEX_ANCHOR = Symbol("WebpackPatcher.regexAnchor");

/**
 * Extracts the longest sound top-level literal substring from a RegExp `find` pattern so
 * non-matching factories can be rejected by the prefilter before invoking V8's RegExp engine.
 * Returns `""` if the regex is case-insensitive, contains top-level alternation, or lacks a
 * mandatory top-level literal run of at least 3 characters.
 */
function getRegexLiteralAnchor(re: RegExp): string {
    let cached = (re as any)[SYM_REGEX_ANCHOR] as string | undefined;
    if (cached !== undefined) return cached;

    if (re.ignoreCase) {
        (re as any)[SYM_REGEX_ANCHOR] = "";
        return "";
    }

    const src = re.source;
    let depth = 0;
    let inClass = false;
    let best = "";
    let cur = "";

    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === "\\") {
            if (i + 1 >= src.length) {
                if (cur.length > best.length) best = cur;
                cur = "";
                break;
            }
            const next = src[i + 1];
            if (!inClass && depth === 0 && /[.*+?^${}()|[\]\\/]/.test(next)) {
                const after = src[i + 2];
                if (after === "?" || after === "*" || after === "{") {
                    if (cur.length > best.length) best = cur;
                    cur = "";
                } else {
                    cur += next;
                }
            } else {
                if (cur.length > best.length) best = cur;
                cur = "";
            }
            i++;
            continue;
        }
        if (inClass) {
            if (ch === "]") inClass = false;
            continue;
        }
        if (ch === "[") {
            if (cur.length > best.length) best = cur;
            cur = "";
            inClass = true;
            continue;
        }
        if (ch === "(") {
            if (cur.length > best.length) best = cur;
            cur = "";
            depth++;
            continue;
        }
        if (ch === ")") {
            if (cur.length > best.length) best = cur;
            cur = "";
            depth--;
            continue;
        }
        if (ch === "|" && depth === 0) {
            (re as any)[SYM_REGEX_ANCHOR] = "";
            return "";
        }
        if (depth > 0) continue;

        if (/[.*+?^${}()|[\]]/.test(ch)) {
            if (cur.length > best.length) best = cur;
            cur = "";
            continue;
        }
        const next = src[i + 1];
        if (next === "?" || next === "*" || next === "{") {
            if (cur.length > best.length) best = cur;
            cur = "";
            continue;
        }
        cur += ch;
    }

    if (cur.length > best.length) best = cur;
    cached = best.length >= 3 ? best : "";
    (re as any)[SYM_REGEX_ANCHOR] = cached;
    return cached;
}

const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const PREFILTER_REBUILD_SPLICE_THRESHOLD = 48;

function escapeRegexLiteral(str: string): string {
    return str.replace(REGEX_ESCAPE_RE, "\\$&");
}

function rebuildPatchPrefilter(buildNumber: number) {
    pruneBuildPatches(buildNumber);

    const buckets = new Map<string, Patch[]>();
    const order = new Map<Patch, number>();
    const unindexed: Patch[] = [];
    let canPrefilter = true;

    for (let i = 0; i < patches.length; i++) {
        const patch = patches[i];
        order.set(patch, i);
        const { find } = patch;
        if (typeof find === "string") {
            if (find.length === 0) {
                canPrefilter = false;
                break;
            }
            let bucket = buckets.get(find);
            if (!bucket) {
                bucket = [];
                buckets.set(find, bucket);
            }
            bucket.push(patch);
        } else {
            const anchor = getRegexLiteralAnchor(find);
            if (anchor) {
                let bucket = buckets.get(anchor);
                if (!bucket) {
                    bucket = [];
                    buckets.set(anchor, bucket);
                }
                bucket.push(patch);
            } else {
                unindexed.push(patch);
            }
        }
    }

    if (!canPrefilter) {
        prefilterEnabled = false;
        prefilterRe = null;
        literalBuckets = new Map();
        patchOrder = new Map();
        unindexedPatches = [];
    } else if (buckets.size > 0) {
        try {
            // Sort longest-first so when two literals share a start offset, V8 matches the
            // longer literal; attach shorter prefix buckets to longer literals so zero
            // same-offset matches are missed.
            const sortedLiterals = [...buckets.keys()].sort((a, b) => b.length - a.length);
            const byFirstChar = new Map<number, string[]>();
            for (let i = 0; i < sortedLiterals.length; i++) {
                const lit = sortedLiterals[i];
                const code = lit.charCodeAt(0);
                let group = byFirstChar.get(code);
                if (!group) {
                    group = [];
                    byFirstChar.set(code, group);
                }
                group.push(lit);
            }
            for (const group of byFirstChar.values()) {
                for (let i = 0; i < group.length; i++) {
                    const longLit = group[i];
                    let longBucket = buckets.get(longLit)!;
                    let copied = false;
                    for (let j = i + 1; j < group.length; j++) {
                        const shortLit = group[j];
                        if (longLit.startsWith(shortLit)) {
                            const shortBucket = buckets.get(shortLit)!;
                            for (let k = 0; k < shortBucket.length; k++) {
                                const p = shortBucket[k];
                                if (!longBucket.includes(p)) {
                                    if (!copied) {
                                        longBucket = [...longBucket];
                                        buckets.set(longLit, longBucket);
                                        copied = true;
                                    }
                                    longBucket.push(p);
                                }
                            }
                        }
                    }
                }
            }

            prefilterRe = new RegExp(sortedLiterals.map(escapeRegexLiteral).join("|"), "g");
            literalBuckets = buckets;
            patchOrder = order;
            unindexedPatches = unindexed;
            prefilterEnabled = true;
        } catch {
            prefilterEnabled = false;
            prefilterRe = null;
            literalBuckets = new Map();
            patchOrder = new Map();
            unindexedPatches = [];
        }
    } else {
        prefilterRe = null;
        literalBuckets = new Map();
        patchOrder = order;
        unindexedPatches = unindexed;
        prefilterEnabled = true;
    }

    indexedPatchCount = patches.length;
    indexedLastPatch = patches[patches.length - 1];
    indexedBuildNumber = buildNumber;
    splicesSinceRebuild = 0;
}

function ensurePatchPrefilter(buildNumber: number) {
    if (
        indexedPatchCount !== patches.length ||
        indexedLastPatch !== patches[patches.length - 1] ||
        indexedBuildNumber !== buildNumber ||
        splicesSinceRebuild >= PREFILTER_REBUILD_SPLICE_THRESHOLD
    ) {
        rebuildPatchPrefilter(buildNumber);
    }
}

/**
 * Patches a module factory.
 *
 * @param moduleId The id of the module
 * @param originalFactory The original module factory
 * @returns The patched module factory
 */
function patchFactory(moduleId: PropertyKey, originalFactory: AnyModuleFactory, eager = false): MaybePatchedModuleFactory {
    if (patches.length === 0) {
        if (eager) originalFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
        return originalFactory;
    }

    const buildNumber = getBuildNumber();
    if (buildNumber !== -1) {
        initPersistentPatchIndex(buildNumber);
    }

    if (patches.length === 0) {
        if (eager) originalFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
        return originalFactory;
    }

    const usePersistent = persistentIndexActive && allWebpackInstances.size === 1;
    const moduleIdKey = usePersistent ? String(moduleId) : "";

    // Persistent build-keyed fast-reject: skip String(originalFactory) and prefilterRe
    // completely for modules proven to match zero patches in this exact build + patch set.
    if (usePersistent && persistentNoMatch.has(moduleIdKey)) {
        if (eager) originalFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
        return originalFactory;
    }

    let candidatePatches: Patch[] | null = null;
    let fromPersistentCache = false;
    let shouldRecordPersistent = false;
    let hadConsumedPrefilterHit = false;

    const cachedPatchIdxs = usePersistent ? persistentMatches.get(moduleIdKey) : undefined;
    if (cachedPatchIdxs !== undefined) {
        candidatePatches = [];
        for (let i = 0; i < cachedPatchIdxs.length; i++) {
            const p = persistentInitialPatches[cachedPatchIdxs[i]];
            if (p != null && !consumedPatches.has(p)) {
                candidatePatches.push(p);
            }
        }
        if (candidatePatches.length === 0) {
            if (eager) originalFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
            return originalFactory;
        }
        fromPersistentCache = true;
    } else {
        // Only compile/refresh the combined literal RegExp prefilter when an uncached
        // module actually misses the persistent build index.
        ensurePatchPrefilter(buildNumber);
    }

    const originalFactoryCode = String(originalFactory);

    if (fromPersistentCache && candidatePatches !== null) {
        // Verify every cached patch's `find` against the live factory code.
        // If anything drifted, invalidate the persistent cache and fall back to full prefiltering.
        for (let i = 0; i < candidatePatches.length; i++) {
            const { find } = candidatePatches[i];
            let ok: boolean;
            if (typeof find === "string") {
                ok = originalFactoryCode.includes(find);
            } else {
                if (find.global) find.lastIndex = 0;
                ok = find.test(originalFactoryCode);
            }
            if (!ok) {
                disablePersistentPatchIndex();
                return patchFactory(moduleId, originalFactory, eager);
            }
        }
    } else if (prefilterEnabled) {
        shouldRecordPersistent = usePersistent;
        // Single-pass literal dispatch: run the combined global RegExp once to both
        // reject the ~96% of modules matching zero patches and collect only the exact
        // candidate patches for matched modules (avoiding scanning ~600 patches linearly
        // across multi-hundred-KB factories).
        let seenPatches: Set<Patch> | null = null;
        if (prefilterRe !== null) {
            prefilterRe.lastIndex = 0;
            let match = prefilterRe.exec(originalFactoryCode);
            if (match !== null) {
                const seenLiterals = new Set<string>();
                candidatePatches = [];
                seenPatches = new Set<Patch>();
                while (match !== null) {
                    const lit = match[0];
                    if (!seenLiterals.has(lit)) {
                        seenLiterals.add(lit);
                        const bucket = literalBuckets.get(lit);
                        if (bucket) {
                            for (let b = 0; b < bucket.length; b++) {
                                const p = bucket[b];
                                if (consumedPatches.has(p)) {
                                    hadConsumedPrefilterHit = true;
                                } else if (!seenPatches.has(p)) {
                                    seenPatches.add(p);
                                    candidatePatches.push(p);
                                }
                            }
                        }
                    }
                    // Advance by 1 char so any partially overlapping literal starting
                    // inside `lit` is still visited and never missed.
                    prefilterRe.lastIndex = match.index + 1;
                    match = prefilterRe.exec(originalFactoryCode);
                }
            }
        }
        if (unindexedPatches.length > 0) {
            for (let u = 0; u < unindexedPatches.length; u++) {
                const p = unindexedPatches[u];
                if (consumedPatches.has(p)) continue;
                const re = p.find as RegExp;
                if (re.global) re.lastIndex = 0;
                if (re.test(originalFactoryCode)) {
                    if (!candidatePatches) {
                        candidatePatches = [];
                        seenPatches = new Set<Patch>();
                    }
                    if (!seenPatches!.has(p)) {
                        seenPatches!.add(p);
                        candidatePatches.push(p);
                    }
                }
            }
        }
        if (!candidatePatches || candidatePatches.length === 0) {
            if (shouldRecordPersistent && !hadConsumedPrefilterHit) {
                persistentNoMatch.add(moduleIdKey);
                persistentDirty = true;
                schedulePersistentPatchIndexSave();
            }
            if (eager) originalFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
            return originalFactory;
        }
        if (candidatePatches.length > 1) {
            candidatePatches.sort((a, b) => (patchOrder.get(a) ?? 0) - (patchOrder.get(b) ?? 0));
        }
    }

    let originalPatchedCode = "";
    let patchedCode = "";
    let patchedSource = "";
    let patchedFactory = originalFactory;
    let moduleIdStr = "";
    let applied: AppliedReplacement[] | null = null;
    let patchedBy: Set<string> | null = null;
    const matchedPatchIndices: number[] | null = shouldRecordPersistent ? [] : null;

    const shouldCheckBuildNumber = buildNumber !== -1;
    const usingCandidates = candidatePatches !== null;
    const targetPatches = candidatePatches ?? patches;

    for (let i = 0; i < targetPatches.length; i++) {
        const patch = targetPatches[i];

        if (
            !usingCandidates &&
            shouldCheckBuildNumber &&
            ((patch.fromBuild != null && buildNumber < patch.fromBuild) || (patch.toBuild != null && buildNumber > patch.toBuild))
        ) {
            patches.splice(i--, 1);
            indexedPatchCount--;
            indexedLastPatch = patches[patches.length - 1];
            splicesSinceRebuild++;
            continue;
        }

        let moduleMatches: boolean;
        if (fromPersistentCache) {
            moduleMatches = true;
        } else if (typeof patch.find === "string") {
            moduleMatches = usingCandidates ? true : originalFactoryCode.includes(patch.find);
        } else {
            const anchor = usingCandidates ? "" : getRegexLiteralAnchor(patch.find);
            if (anchor && !originalFactoryCode.includes(anchor)) {
                moduleMatches = false;
            } else {
                if (patch.find.global) patch.find.lastIndex = 0;
                moduleMatches = patch.find.test(originalFactoryCode);
            }
        }

        if (!moduleMatches) {
            continue;
        }

        if (matchedPatchIndices !== null) {
            const initIdx = persistentPatchToIdx.get(patch);
            if (initIdx !== undefined) matchedPatchIndices.push(initIdx);
        }

        if (originalPatchedCode === "") {
            originalPatchedCode = wrapFactorySource(originalFactoryCode);
            patchedCode = originalPatchedCode;
            patchedSource = originalPatchedCode;
            moduleIdStr = String(moduleId);
            patchedBy = new Set<string>();
        }

        // Save the result from the previous patch so we can restore it in case a patch group fails.
        const previousPatchedCode = patchedCode;
        const previousPatchedSource = patchedSource;
        const previousPatchedFactory = patchedFactory;
        const previousAppliedLength = applied?.length ?? 0;

        let shouldRestorePrevious = false;
        let markedAsPatched = false;

        const executePatch = IS_DEV || IS_REPORTER ? traceFunctionWithResults(`patch by ${patch.plugin}`, (match: string | RegExp, replace: string) => {
            if (typeof match !== "string" && match.global) {
                match.lastIndex = 0;
            }

            return patchedCode.replace(match, replace);
        }) : null;

        // We change all patch.replacement to array in PluginManager
        for (const replacement of patch.replacement as PatchReplacement[]) {
            if (
                shouldCheckBuildNumber &&
                ((replacement.fromBuild != null && buildNumber < replacement.fromBuild) || (replacement.toBuild != null && buildNumber > replacement.toBuild))
            ) {
                continue;
            }

            let newPatchedCode: string = "";
            try {
                let totalTime = 0;
                if (executePatch) {
                    [newPatchedCode, totalTime] = executePatch(replacement.match, replacement.replace as string);
                } else {
                    const { match } = replacement;
                    const replace = replacement.replace as string;
                    if (typeof match !== "string" && match.global) {
                        match.lastIndex = 0;
                    }
                    newPatchedCode = patchedCode.replace(match, replace);
                }

                if (IS_REPORTER) {
                    patchTimings.push([patch.plugin, moduleId, replacement.match, totalTime]);
                }

                if (newPatchedCode === patchedCode) {
                    if (!(patch.noWarn || replacement.noWarn)) {
                        logger.warn(`Patch by ${patch.plugin} had no effect (Module id is ${String(moduleId)}): ${replacement.match}`);
                        if (IS_DEV) {
                            logger.debug("Function Source:\n", patchedCode);
                        }
                        if (IS_COMPANION_TEST)
                            reporterData.failedPatches.hadNoEffect.push({
                                ...patch,
                                id: moduleId
                            });
                        PluginHealth.recordPatchFailure(patch.plugin, {
                            kind: "noEffect",
                            find: String(patch.find),
                            match: String(replacement.match),
                            moduleId: String(moduleId),
                            sourceContext: getPatchContext(originalFactoryCode, patch.find)
                        });
                    }

                    if (patch.group) {
                        logger.warn(`Undoing patch group ${patch.find} by ${patch.plugin} because replacement ${replacement.match} had no effect`);

                        if (markedAsPatched) {
                            patchedBy!.delete(patch.plugin);
                        }

                        if (IS_COMPANION_TEST)
                            reporterData.failedPatches.undoingPatchGroup.push({
                                ...patch,
                                id: moduleId
                            });
                        PluginHealth.recordPatchFailure(patch.plugin, {
                            kind: "undoingGroup",
                            find: String(patch.find),
                            match: String(replacement.match),
                            moduleId: String(moduleId)
                        });

                        shouldRestorePrevious = true;
                        break;
                    }

                    continue;
                }

                if (!patchedBy!.has(patch.plugin)) {
                    // Conflict detection: if another plugin already patched this
                    // module, log for dev awareness. This doesn't mean the patches are
                    // incompatible — many plugins intentionally patch the same module.
                    if (IS_DEV && patchedBy!.size > 0) {
                        const otherPlugins = [...patchedBy!].filter(p => p !== patch.plugin);
                        if (otherPlugins.length > 0) {
                            logger.info(`Module ${String(moduleId)} (${String(patch.find)}) patched by ${patch.plugin} was also patched by: ${otherPlugins.sort().join(", ")}`);
                        }
                    }

                    patchedBy!.add(patch.plugin);
                    markedAsPatched = true;
                }

                patchedCode = newPatchedCode;
                (applied ??= []).push({
                    plugin: patch.plugin,
                    find: String(patch.find),
                    match: replacement.match,
                    replace: replacement.replace as string
                });
            } catch (err) {
                // ContextMenuAPI uses arguments[0] for injecting React props in a generic way.
                // In some contexts, this isn't valid syntax, e.g. an arrow function inside a class field.
                // There is no reliable way to detect whether it's valid syntax, so we just catch and swallow the error here.
                // It's an expected error and causes no issues.
                const shouldSuppressError = patch.plugin === "ContextMenuAPI" && err instanceof SyntaxError && err.message.includes("arguments");
                if (!shouldSuppressError) {
                    logger.error(`Patch by ${patch.plugin} errored (Module id is ${String(moduleId)}): ${replacement.match}\n`, err);

                    if (IS_COMPANION_TEST)
                        reporterData.failedPatches.erroredPatch.push({
                            ...patch,
                            oldModule: patchedCode,
                            newModule: newPatchedCode,
                            id: moduleId
                        });
                    PluginHealth.recordPatchFailure(patch.plugin, {
                        kind: "errored",
                        find: String(patch.find),
                        match: String(replacement.match),
                        moduleId: String(moduleId),
                        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
                    });

                    if (IS_DEV) {
                        diffErroredPatch(newPatchedCode, patchedCode, patchedCode.match(replacement.match)!);
                    }
                }

                if (patch.group) {
                    logger.warn(`Undoing patch group ${patch.find} by ${patch.plugin} because replacement ${replacement.match} errored`);
                    if (IS_COMPANION_TEST)
                        reporterData.failedPatches.undoingPatchGroup.push({
                            ...patch,
                            id: moduleId
                        });
                    PluginHealth.recordPatchFailure(patch.plugin, {
                        kind: "undoingGroup",
                        find: String(patch.find),
                        match: String(replacement.match),
                        moduleId: String(moduleId)
                    });
                    shouldRestorePrevious = true;
                    break;
                }
            }
        }

        if (shouldRestorePrevious) {
            patchedCode = previousPatchedCode;
            patchedSource = previousPatchedSource;
            patchedFactory = previousPatchedFactory;
            if (applied) {
                applied.length = previousAppliedLength;
            }

            if (markedAsPatched) {
                patchedBy!.delete(patch.plugin);
            }
        }

        if (!patch.all) {
            if (usingCandidates) {
                consumedPatches.add(patch);
                const idx = patches.indexOf(patch);
                if (idx !== -1) {
                    patches.splice(idx, 1);
                    indexedPatchCount--;
                    indexedLastPatch = patches[patches.length - 1];
                    splicesSinceRebuild++;
                }
            } else {
                patches.splice(i--, 1);
                indexedPatchCount--;
                indexedLastPatch = patches[patches.length - 1];
                splicesSinceRebuild++;
            }
        }

        // Patch versioning: if this patch was successfully applied, check
        // whether the underlying Discord code changed since last session.
        if (patchedBy!.has(patch.plugin)) {
            PluginHealth.clearPatchFailures(patch.plugin, failure => failure.kind === "noModule" && failure.find === String(patch.find));
            PatchVersioning.checkAndStore(
                patch.plugin,
                String(patch.find),
                originalFactoryCode,
                shouldCheckBuildNumber ? buildNumber : -1,
                String(moduleId)
            );
        }
    }

    if (matchedPatchIndices !== null) {
        if (matchedPatchIndices.length > 0) {
            persistentMatches.set(moduleIdKey, matchedPatchIndices);
            persistentDirty = true;
            schedulePersistentPatchIndexSave();
        } else if (!hadConsumedPrefilterHit) {
            persistentNoMatch.add(moduleIdKey);
            persistentDirty = true;
            schedulePersistentPatchIndexSave();
        }
    }

    // One eval for the whole module, not one per replacement. Every replacement used to
    // re-serialise and re-eval the entire module, so a module that nine plugins patch was
    // parsed, compiled and *executed* nine times before it was handed to webpack. Nothing
    // inside the loop reads the factory, and a group rollback only ever restores the code,
    // so the factory is derived once here from whatever survived the loop. The `return`
    // fixup is applied to that final code for the same reason it used to be applied to the
    // last replacement: `patchedCode` itself is kept unfixed so later anchors still match
    // the shape the previous replacement produced.
    if (patchedCode !== originalPatchedCode) {
        const fixedCode = patchedCode.replace(/\breturn(false|true|null|undefined)\b/g, "return $1");
        if (IS_DEV) {
            patchedSource = `// Webpack Module ${moduleIdStr} - Patched by ${[...patchedBy!].join(", ")}\n${fixedCode}\n//# sourceURL=file:///WebpackModule${moduleIdStr}`;
        } else {
            patchedSource = `${fixedCode}\n//# sourceURL=file:///WebpackModule${moduleIdStr}`;
        }

        // This has to stay inside the same failure handling the per-replacement eval had.
        // A replacement can produce code that no longer parses - that is exactly what a
        // patch whose `find` matched but whose `match` matched the wrong shape looks like -
        // and while the eval was per replacement that SyntaxError was caught below, logged
        // against the plugin that caused it, and the module still loaded. Hoisting the eval
        // out of the loop put it on the factory path, where a SyntaxError propagates out of
        // `patchFactory`, so the module never loads and every flux handler and component it
        // exports is gone: React unmounts the tree, and the crash handler immediately
        // navigates to @me. The freeze was this throwing, repeatedly, on channel switches.
        //
        // Falling back to the unpatched factory is what a `noModule` looks like to webpack,
        // so the module loads and only the one plugin's effect is missing.
        try {
            patchedFactory = (0, eval)(patchedSource);
        } catch (err) {
            const error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            const recovered = dropSyntaxOffenders(originalPatchedCode, applied);

            for (const offender of recovered?.offenders ?? []) {
                logger.error(
                    `Patch by ${offender.plugin} broke module ${moduleIdStr} and was skipped: `
                    + `${offender.find} / ${offender.match}\n${error}`,
                    IS_DEV ? patchedSource : undefined
                );
                PluginHealth.recordPatchFailure(offender.plugin, {
                    kind: "errored",
                    find: offender.find,
                    match: String(offender.match),
                    moduleId: moduleIdStr,
                    error
                });
            }

            if (!recovered) {
                logger.error(
                    `Patched code for module ${moduleIdStr} did not parse and no subset could be `
                    + `recovered, reverting every patch on it (applied by: ${[...patchedBy!].join(", ") || "unknown"}). `
                    + error,
                    IS_DEV ? patchedSource : undefined
                );
                patchedFactory = originalFactory;
                patchedSource = patchedCode;
            } else {
                patchedSource = IS_DEV
                    ? `// Webpack Module ${moduleIdStr} - Patched by ${[...patchedBy!].join(", ")}, `
                        + `minus ${recovered.offenders.map(o => o.plugin).join(", ")}\n${recovered.code}`
                        + `\n//# sourceURL=file:///WebpackModule${moduleIdStr}`
                    : `${recovered.code}\n//# sourceURL=file:///WebpackModule${moduleIdStr}`;
                patchedFactory = (0, eval)(patchedSource);
            }
        }
    }

    if (patchedFactory !== originalFactory) {
        patchedModuleIds.add(moduleId);
    }

    if (eager || patchedFactory !== originalFactory) {
        patchedFactory[SYM_ORIGINAL_FACTORY] = originalFactory;
    }

    if (IS_DEV && patchedFactory !== originalFactory) {
        originalFactory[SYM_PATCHED_SOURCE] = patchedSource;
        originalFactory[SYM_PATCHED_BY] = patchedBy!;
    }

    return patchedFactory;
}

function diffErroredPatch(code: string, lastCode: string, match: RegExpMatchArray) {
    const changeSize = code.length - lastCode.length;

    const matchIndex = match?.index ?? 0;
    const matchLength = match?.[0]?.length ?? 0;

    // Use 200 surrounding characters of context
    const start = Math.max(0, matchIndex - 200);
    const end = Math.min(lastCode.length, matchIndex + matchLength + 200);
    // (changeSize may be negative)
    const endPatched = end + changeSize;

    const context = lastCode.slice(start, end);
    const patchedContext = code.slice(start, endPatched);

    // Inline require to avoid including it in !IS_DEV builds
    const diff = (require("diff") as typeof import("diff")).diffWordsWithSpace(context, patchedContext);
    let fmt = "%c %s ";
    const elements: string[] = [];
    for (const d of diff) {
        const color = d.removed
            ? "red"
            : d.added
                ? "lime"
                : "grey";
        fmt += "%c%s";
        elements.push("color:" + color, d.value);
    }

    logger.errorCustomFmt(...Logger.makeTitle("white", "Before"), context);
    logger.errorCustomFmt(...Logger.makeTitle("white", "After"), patchedContext);
    const [titleFmt, ...titleElements] = Logger.makeTitle("white", "Diff");
    logger.errorCustomFmt(titleFmt + fmt, ...titleElements, ...elements);
}

function getPatchContext(code: string, find: string | RegExp) {
    let index = typeof find === "string" ? code.indexOf(find) : code.search(find);
    if (index < 0) index = 0;
    return code.slice(Math.max(0, index - 300), Math.min(code.length, index + 700));
}

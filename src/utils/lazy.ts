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

export function makeLazy<T>(factory: () => T, attempts = 5, getVersion?: () => number): () => T {
    let pendingFactory: (() => T) | undefined = factory;
    let tries = 0;
    let cache: T;
    let resolved = false;
    let lastFailedVersion = -1;
    return () => {
        if (!resolved && attempts > tries && pendingFactory) {
            const version = getVersion ? getVersion() : -1;
            if (version !== -1 && version === lastFailedVersion) {
                return cache;
            }
            tries++;
            cache = pendingFactory();
            if (cache !== undefined) {
                resolved = true;
            } else {
                lastFailedVersion = version;
                if (attempts === tries) {
                    resolved = true;
                    console.error("Lazy factory failed:", pendingFactory);
                }
            }
            if (resolved) {
                pendingFactory = undefined;
                getVersion = undefined;
            }
        }
        return cache;
    };
}

// Proxies demand that these properties be unmodified, so proxyLazy
// will always return the function default for them.
const unconfigurable = ["arguments", "caller", "prototype"];

const handler: ProxyHandler<any> = {};

export const SYM_LAZY_GET = Symbol.for("vencord.lazy.get");
export const SYM_LAZY_CACHED = Symbol.for("vencord.lazy.cached");

for (const method of [
    "apply",
    "construct",
    "defineProperty",
    "deleteProperty",
    "getOwnPropertyDescriptor",
    "getPrototypeOf",
    "has",
    "isExtensible",
    "ownKeys",
    "preventExtensions",
    "set",
    "setPrototypeOf"
]) {
    handler[method] = (target: any, ...args: any[]) => {
        // A lazy factory can legitimately fail to resolve (Discord shuffles its
        // modules every update). Callers still apply/set through the proxy, and
        // reflecting into null threw "Function.prototype.apply was called on null"
        // plus "Reflect.set called on non-object", taking the render down. Degrade
        // to a harmless no-op instead.
        const value = target[SYM_LAZY_GET]();
        if (value == null) {
            switch (method) {
                case "getOwnPropertyDescriptor":
                    return undefined;
                case "ownKeys":
                    return [];
                case "getPrototypeOf":
                    return Reflect.getPrototypeOf(target);
                case "isExtensible":
                    return true;
                case "setPrototypeOf":
                    return true;
                case "has":
                    return false;
                case "set":
                case "defineProperty":
                case "deleteProperty":
                case "preventExtensions":
                    // A mutation trap returning falsish makes the Proxy throw
                    // ("'set' on proxy: trap returned falsish"). Acknowledge the
                    // write silently instead of crashing the plugin start/render
                    // that triggered it.
                    return true;
                case "construct":
                    // A construct trap MUST return an object. Returning undefined
                    // throws "'construct' on proxy: trap returned non-object", which
                    // propagates out of new-calls (message class construction) and
                    // resets the gateway socket. An empty object is a safe no-op.
                    return {};
                default:
                    return undefined;
            }
        }
        return Reflect[method](value, ...args);
    };
}

handler.ownKeys = target => {
    const v = target[SYM_LAZY_GET]();
    if (!v) return Reflect.ownKeys(target);
    const keys = Reflect.ownKeys(v);
    for (const key of unconfigurable) {
        if (!keys.includes(key)) keys.push(key);
    }
    return Array.from(new Set(keys));
};

handler.getOwnPropertyDescriptor = (target, p) => {
    if (typeof p === "string" && unconfigurable.includes(p))
        return Reflect.getOwnPropertyDescriptor(target, p);

    const resolved = target[SYM_LAZY_GET]();
    if (resolved == null) return undefined;

    const descriptor = Reflect.getOwnPropertyDescriptor(resolved, p);

    if (descriptor) Object.defineProperty(target, p, descriptor);
    return descriptor;
};

let lazyTickId = 0;
let tickAdvanceScheduled = false;

function scheduleLazyTickAdvance() {
    if (tickAdvanceScheduled) return;
    tickAdvanceScheduled = true;
    setTimeout(() => {
        tickAdvanceScheduled = false;
        lazyTickId++;
    }, 0);
}

/**
 * Wraps the result of {@link makeLazy} in a Proxy you can consume as if it wasn't lazy.
 * On first property access, the lazy is evaluated
 * @param factory lazy factory
 * @param attempts how many times to try to evaluate the lazy before giving up
 * @returns Proxy
 *
 * Note that the example below exists already as an api, see {@link findByPropsLazy}
 * @example const mod = proxyLazy(() => findByProps("blah")); console.log(mod.blah);
 */
export function proxyLazy<T>(factory: () => T, attempts = 5, isChild = false, getVersion?: () => number): T {
    let pendingFactory: (() => T) | undefined = factory;
    const createdTick = isChild ? -1 : lazyTickId;
    if (!isChild)
        scheduleLazyTickAdvance();

    let tries = 0;
    let resolved = false;
    let cached: T | undefined;
    let isResolvedObject = false;
    let lastFailedVersion = -1;
    const proxyDummy = Object.assign(function () { }, {
        [SYM_LAZY_CACHED]: void 0 as T | undefined,
        [SYM_LAZY_GET]() {
            if (!resolved && attempts > tries && pendingFactory) {
                const version = getVersion ? getVersion() : -1;
                if (version !== -1 && version === lastFailedVersion) {
                    return cached;
                }
                tries++;
                cached = pendingFactory();
                proxyDummy[SYM_LAZY_CACHED] = cached;
                if (cached != null) {
                    resolved = true;
                    isResolvedObject = typeof cached === "object" || typeof cached === "function";
                } else {
                    lastFailedVersion = version;
                    if (attempts === tries) {
                        resolved = true;
                        console.error("Lazy factory failed:", pendingFactory);
                    }
                }
                if (resolved) {
                    pendingFactory = undefined;
                    getVersion = undefined;
                }
            }
            return cached;
        }
    });

    return new Proxy(proxyDummy, {
        ...handler,
        get(target, p, receiver) {
            if (p === SYM_LAZY_CACHED || p === SYM_LAZY_GET)
                return Reflect.get(target, p, receiver);

            const isSameTick = !isChild && lazyTickId === createdTick;

            if (!isSameTick) {
                if (isResolvedObject)
                    return Reflect.get(cached as object, p, receiver);
                if (resolved && cached == null)
                    return undefined;
            }

            // if we're still in the same tick, it means the lazy was immediately used.
            // thus, we lazy proxy the get access to make things like destructuring work as expected
            // meow here will also be a lazy
            // `const { meow } = findByPropsLazy("meow");`
            if (isSameTick)
                return proxyLazy(
                    () => {
                        const val = target[SYM_LAZY_GET]();
                        return val != null && (typeof val === "object" || typeof val === "function")
                            ? Reflect.get(val, p, receiver)
                            : undefined;
                    },
                    attempts,
                    true,
                    getVersion
                );
            const lazyTarget = target[SYM_LAZY_GET]();
            if (lazyTarget != null && (typeof lazyTarget === "object" || typeof lazyTarget === "function")) {
                return Reflect.get(lazyTarget, p, receiver);
            }
            if (lazyTarget == null) {
                return undefined;
            }
            throw new Error("proxyLazy called on a primitive value");
        }
    }) as any;
}

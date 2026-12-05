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

import { FluxDispatcher, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "@webpack/common";
import type { ActionDispatch, DependencyList, ReactNode, RefCallback } from "react";

import { checkIntersecting } from "./misc";

export * from "./lazyReact";

export const NoopComponent = () => null;

/** Shallowly compares two objects for equality.
 * Pass this to useStateFromStores as fourth argument if you return a new object each time.
 */
export function areStatesTheSame<T extends object>(prev: T, next: T): boolean {
    if (prev === next) {
        return true;
    }

    const keys = Object.keys(prev) as (keyof T)[];
    if (keys.length !== Object.keys(next).length) {
        return false;
    }

    return keys.every(key => Object.hasOwn(next, key) && Object.is(prev[key], next[key]));
}

/**
 * Shallowly compares ordered arrays and tuples.
 * Pass this to useStateFromStores as fourth argument if you return a new object each time
 */
export function areArraysTheSame(prev: readonly unknown[], next: readonly unknown[]): boolean {
    if (prev === next) {
        return true;
    }

    if (prev.length !== next.length) {
        return false;
    }

    for (let i = 0; i < prev.length; i++) {
        if (!Object.is(prev[i], next[i])) {
            return false;
        }
    }

    return true;
}

/**
 * Check if a React node is a primitive (string, number, bigint, boolean, undefined)
 */
export function isPrimitiveReactNode(node: ReactNode): boolean {
    const t = typeof node;
    return t === "string" || t === "number" || t === "bigint" || t === "boolean" || t === "undefined";
}

/**
 * Shared IntersectionObserver.
 *
 * A browser IntersectionObserver is a native object with its own subscription
 * list; one per element meant N observers for N observed nodes, each firing its
 * own callback on every scroll frame past the viewport. One observer with a
 * callback map does the same work with a single native subscription.
 *
 * `checkIntersecting` is still consulted per element so an element already in
 * view on mount can skip the observer entirely (see useIntersection below).
 */
const sharedObserverCallbacks = new WeakMap<Element, Set<(entry: IntersectionObserverEntry) => void>>();
let sharedObserver: IntersectionObserver | null = null;

function getSharedObserver(): IntersectionObserver {
    return sharedObserver ??= new IntersectionObserver(entries => {
        for (const entry of entries) {
            const callbacks = sharedObserverCallbacks.get(entry.target);
            if (!callbacks) continue;
            for (const cb of callbacks) cb(entry);
        }
    });
}

function observeShared(element: Element, cb: (entry: IntersectionObserverEntry) => void) {
    let callbacks = sharedObserverCallbacks.get(element);
    if (!callbacks) {
        callbacks = new Set();
        sharedObserverCallbacks.set(element, callbacks);
        getSharedObserver().observe(element);
    }
    callbacks.add(cb);

    return () => {
        const set = sharedObserverCallbacks.get(element);
        if (!set) return;
        set.delete(cb);
        if (set.size === 0) sharedObserver?.unobserve(element);
    };
}

/**
 * Check if an element is on screen
 * @param intersectOnly If `true`, will only update the state when the element comes into view
 * @returns [refCallback, isIntersecting]
 */
export const useIntersection = (intersectOnly = false): [
    refCallback: RefCallback<Element>,
    isIntersecting: boolean,
] => {
    const unobserveRef = useRef<(() => void) | null>(null);
    const [isIntersecting, setIntersecting] = useState(false);

    const refCallback = useCallback((element: Element | null) => {
        unobserveRef.current?.();
        unobserveRef.current = null;

        if (!element) return;

        if (checkIntersecting(element)) {
            setIntersecting(true);
            if (intersectOnly) return;
        }

        let done = false;
        const onEntry = (entry: IntersectionObserverEntry) => {
            if (done) return;
            if (entry.isIntersecting && intersectOnly) {
                done = true;
                unobserveRef.current?.();
                unobserveRef.current = null;
                setIntersecting(true);
            } else {
                setIntersecting(entry.isIntersecting);
            }
        };

        unobserveRef.current = observeShared(element, onEntry);
    }, [intersectOnly]);

    useEffect(() => () => {
        unobserveRef.current?.();
        unobserveRef.current = null;
    }, []);

    return [refCallback, isIntersecting];
};

type AwaiterRes<T> = [T, any, boolean];
interface AwaiterOpts<T> {
    fallbackValue: T;
    deps?: unknown[];
    onError?(e: any): void;
    onSuccess?(value: T): void;
}

/**
 * Stable identity so `useAwaiter` called without deps runs its factory once instead of
 * once per render. A literal `[]` default would be a new array every render, which is the
 * render loop this exists to prevent.
 */
const EMPTY_DEPS: unknown[] = [];

/**
 * Await a promise
 * @param factory Factory
 * @param fallbackValue The fallback value that will be used until the promise resolved
 * @returns [value, error, isPending]
 */
export function useAwaiter<T>(factory: () => Promise<T>): AwaiterRes<T | null>;
export function useAwaiter<T>(factory: () => Promise<T>, providedOpts: AwaiterOpts<T>): AwaiterRes<T>;
export function useAwaiter<T>(factory: () => Promise<T>, providedOpts?: AwaiterOpts<T | null>): AwaiterRes<T | null> {
    const fallbackValue = providedOpts?.fallbackValue ?? null;
    // The old code read `opts.deps` off an object rebuilt by Object.assign on every
    // render, so it defaulted to a brand new `[]` each time. Passing a fresh array to
    // useEffect makes React re-run the effect on every render, and this effect calls
    // setState when it settles, which renders again. For a factory that resolves from
    // cache that is an unbounded render loop: the component never yields, so the whole
    // tab locks up. Reading the caller's array directly restores the intended behaviour
    // of running once when no deps are given.
    const deps = providedOpts?.deps ?? EMPTY_DEPS;
    const onError = providedOpts?.onError;
    const onSuccess = providedOpts?.onSuccess;

    const [state, setState] = useState({
        value: fallbackValue as T | null,
        error: null,
        pending: true
    });

    useEffect(() => {
        let isAlive = true;
        setState(s => s.pending ? s : { ...s, pending: true });

        factory()
            .then(value => {
                if (!isAlive) return;
                setState({ value, error: null, pending: false });
                onSuccess?.(value);
            })
            .catch(error => {
                if (!isAlive) return;
                setState({ value: fallbackValue, error, pending: false });
                onError?.(error);
            });

        return () => void (isAlive = false);
    }, deps);

    return [state.value, state.error, state.pending];
}

/**
 * Returns a function that can be used to force rerender react components
 */
export function useForceUpdater(): ActionDispatch<[]>;
export function useForceUpdater(withDep: true): [any, ActionDispatch<[]>];
export function useForceUpdater(withDep?: true) {
    const r = useReducer(x => x + 1, 0);
    return withDep ? r : r[1];
}

interface TimerOpts {
    interval?: number;
    deps?: unknown[];
}

// Timers that only drive on-screen text (relative timestamps, call duration,
// clock widgets) are pure waste while the window is hidden — Chromium throttles
// their callbacks to ~1/min anyway, but it still wakes the renderer once a minute
// for nothing. Suspend on `visibilitychange` and resume on the way back, so a
// backgrounded window is genuinely idle instead of merely throttled.
function useVisibleTimer(callback: () => void, interval: number, deps: DependencyList) {
    const callbackRef = useRef(callback);
    callbackRef.current = callback;

    useEffect(() => {
        let id: ReturnType<typeof setInterval> | null = null;

        const start = () => {
            if (id !== null) return;
            // Fire once up front instead of waiting a full interval. This is what the
            // `setTime(0)` reset in the old useEffect did on a deps change: without it
            // a timer that just restarted (or a window that just came back into view)
            // renders the previous value for up to `interval` ms.
            callbackRef.current();
            id = setInterval(() => callbackRef.current(), interval);
        };
        const stop = () => {
            if (id !== null) {
                clearInterval(id);
                id = null;
            }
        };
        const sync = () => document.visibilityState === "hidden" ? stop() : start();

        sync();
        document.addEventListener("visibilitychange", sync);
        return () => {
            document.removeEventListener("visibilitychange", sync);
            stop();
        };
    }, [interval, ...deps]);
}

export function useTimer({ interval = 1000, deps = [] }: TimerOpts) {
    const [time, setTime] = useState(0);
    // use performance.now() over date.now() as the former is monotonic and not
    // affetted by changes in the system clock (eg: timezone)
    const start = useMemo(() => Math.round(performance.now()), deps);

    // Upstream's switch to performance.now() must be taken together with the `start`
    // above: Date.now() against a performance.now() baseline is ~1.7e12 ms out and
    // renders a garbage timer.
    useVisibleTimer(() => setTime(Math.round(performance.now()) - start), interval, deps);

    return time;
}
interface FixedTimerOpts {
    interval?: number;
    initialTime?: number;
}

export function useFixedTimer({ interval = 1000, initialTime }: FixedTimerOpts) {
    // A Date.now() default would be re-evaluated on every render, so the effect below
    // tore down and rebuilt its interval each time and the reported elapsed time never
    // advanced past the first tick. Captured once instead; an explicit initialTime still
    // resets the timer when it changes, which is how callTimer restarts on a new call.
    const [defaultStart] = useState(() => Date.now());
    const start = initialTime ?? defaultStart;
    const [time, setTime] = useState(Date.now() - start);

    useVisibleTimer(() => setTime(Date.now() - start), interval, [start]);

    return time;
}

export function useCleanupEffect(
    effect: () => void,
    deps?: DependencyList
): void {
    useEffect(() => effect, deps);
}

export function useFluxSubscription(event: string, cb: (...args: any[]) => void) {
    const cbRef = useRef(cb);
    cbRef.current = cb;

    useEffect(() => {
        const handler = (...args: any[]) => cbRef.current(...args);

        FluxDispatcher.subscribe(event, handler);
        return () => FluxDispatcher.unsubscribe(event, handler);
    }, [event]);
}

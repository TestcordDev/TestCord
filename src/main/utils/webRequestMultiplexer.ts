/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, Session, session } from "electron";

/**
 * Electron only keeps one listener per Session/webRequest event: every new
 * registration replaces the previous one. Discord's own desktop core registers
 * an onHeadersReceived listener on development builds (allowDevHosts), silently
 * replacing ours and leaving the stock CSP in place, which breaks themes.
 *
 * This multiplexer intercepts registrations and dispatches to all of them in
 * registration order, feeding each listener the headers as modified by the
 * previous ones.
 */

export type HeadersReceivedListener = (
    details: Electron.OnHeadersReceivedListenerDetails,
    callback: (response: Electron.HeadersReceivedResponse) => void
) => void;

export type BeforeSendHeadersListener = (
    details: Electron.OnBeforeSendHeadersListenerDetails,
    callback: (beforeSendResponse: Electron.BeforeSendResponse) => void
) => void;

interface ListenerEntry<T> {
    matches: (url: string, resourceType: string) => boolean;
    listener: T;
    persistent?: boolean;
}

const patched = new WeakSet<Electron.WebRequest>();
const beforeSendRegistries = new WeakMap<Electron.WebRequest, (entry: ListenerEntry<BeforeSendHeadersListener>) => () => void>();

export function patchWebRequestMultiplexer() {
    // Sessions can only be created once the app is ready, and their first
    // listener usually registers the moment that happens, so deferring the
    // install to whenReady is already too late. Session instances are created
    // lazily on first access, so hook the creation instead: patchSession then
    // runs before the caller that triggered it can register anything.
    app.on("session-created", patchSession);

    try {
        patchSession(session.defaultSession);
    } catch {
        // App is not ready yet, the session-created hook above handles it
    }
}

export function addBeforeSendHeadersListener(
    listener: BeforeSendHeadersListener,
    filter: Electron.WebRequestFilter | null = null,
    targetSession: Session = session.defaultSession
): () => void {
    patchSession(targetSession);
    const register = beforeSendRegistries.get(targetSession.webRequest);
    if (register) {
        return register({ matches: createMatcher(filter), listener, persistent: true });
    }
    if (filter) {
        targetSession.webRequest.onBeforeSendHeaders(filter, listener);
    } else {
        targetSession.webRequest.onBeforeSendHeaders(listener);
    }
    return () => { };
}

function patchSession(ses: Session) {
    const { webRequest } = ses;
    if (patched.has(webRequest)) return;

    patched.add(webRequest);

    // Electron may define the webRequest methods on the instance itself or on its prototype, depending on version/build
    const originalOnHeadersReceived = webRequest.onHeadersReceived ?? Object.getPrototypeOf(webRequest)?.onHeadersReceived;
    if (typeof originalOnHeadersReceived === "function") {
        let listeners: ListenerEntry<HeadersReceivedListener>[] = [];

        const dispatch = (details: Electron.OnHeadersReceivedListenerDetails, callback: (response: Electron.HeadersReceivedResponse) => void) => {
            const snapshot = [...listeners];
            const response: Electron.HeadersReceivedResponse = { cancel: false, responseHeaders: details.responseHeaders };

            const run = (index: number) => {
                for (let i = index; i < snapshot.length; i++) {
                    const entry = snapshot[i];
                    if (!entry.matches(details.url, details.resourceType)) continue;

                    // Electron's response type also allows plain string values, its request details do not
                    details.responseHeaders = response.responseHeaders as Record<string, string[]>;

                    let settled = false;
                    try {
                        entry.listener(details, res => {
                            if (settled) return;
                            settled = true;
                            if (res?.cancel) response.cancel = true;
                            if (res?.responseHeaders) response.responseHeaders = res.responseHeaders;
                            if (res?.statusLine) response.statusLine = res.statusLine;
                            if (response.cancel) {
                                callback(response);
                                return;
                            }
                            run(i + 1);
                        });
                        return;
                    } catch (err) {
                        console.error("[Testcord] webRequest listener threw", err);
                        if (settled) return;
                        continue;
                    }
                }

                callback(response);
            };

            run(0);
        };

        webRequest.onHeadersReceived = function (...args: unknown[]) {
            const hasFilter = args.length > 1;
            const listener = (hasFilter ? args[1] : args[0]) as HeadersReceivedListener | null;

            // Electron erases the whole listener on a null, not just one filter
            if (listener == null) {
                listeners = listeners.filter(e => e.persistent);
            } else {
                const filter = hasFilter ? (args[0] as Electron.WebRequestFilter) : null;
                listeners.push({ matches: createMatcher(filter), listener });
            }

            Reflect.apply(originalOnHeadersReceived, this, [listeners.length ? dispatch : null]);
        };
    } else {
        console.warn("[Testcord] Could not find webRequest.onHeadersReceived to patch");
    }

    const originalOnBeforeSendHeaders = webRequest.onBeforeSendHeaders ?? Object.getPrototypeOf(webRequest)?.onBeforeSendHeaders;
    if (typeof originalOnBeforeSendHeaders === "function") {
        let listeners: ListenerEntry<BeforeSendHeadersListener>[] = [];

        const dispatchBeforeSend = (details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void) => {
            const snapshot = [...listeners];
            const response: Electron.BeforeSendResponse = { cancel: false, requestHeaders: details.requestHeaders };

            const run = (index: number) => {
                for (let i = index; i < snapshot.length; i++) {
                    const entry = snapshot[i];
                    if (!entry.matches(details.url, details.resourceType)) continue;

                    details.requestHeaders = response.requestHeaders as Record<string, string>;

                    let settled = false;
                    try {
                        entry.listener(details, res => {
                            if (settled) return;
                            settled = true;
                            if (res?.cancel) response.cancel = true;
                            if (res?.requestHeaders) response.requestHeaders = res.requestHeaders;
                            if (response.cancel) {
                                callback(response);
                                return;
                            }
                            run(i + 1);
                        });
                        return;
                    } catch (err) {
                        console.error("[Testcord] webRequest.onBeforeSendHeaders listener threw", err);
                        if (settled) return;
                        continue;
                    }
                }

                callback(response);
            };

            run(0);
        };

        const syncUpstream = () => {
            Reflect.apply(originalOnBeforeSendHeaders, webRequest, [listeners.length ? dispatchBeforeSend : null]);
        };

        beforeSendRegistries.set(webRequest, entry => {
            listeners.push(entry);
            syncUpstream();
            return () => {
                listeners = listeners.filter(e => e !== entry);
                syncUpstream();
            };
        });

        webRequest.onBeforeSendHeaders = function (...args: unknown[]) {
            const hasFilter = args.length > 1;
            const listener = (hasFilter ? args[1] : args[0]) as BeforeSendHeadersListener | null;

            if (listener == null) {
                listeners = listeners.filter(e => e.persistent);
            } else {
                const filter = hasFilter ? (args[0] as Electron.WebRequestFilter) : null;
                listeners.push({ matches: createMatcher(filter), listener });
            }

            Reflect.apply(originalOnBeforeSendHeaders, this, [listeners.length ? dispatchBeforeSend : null]);
        };
    }
}

// Mirrors the match pattern syntax Electron/Chromium use for filter urls
function createMatcher(filter: Electron.WebRequestFilter | null) {
    const urls = filter?.urls?.length ? filter.urls : ["<all_urls>"];
    const types = filter?.types?.length ? new Set<string>(filter.types) : null;
    const excludeUrls = filter?.excludeUrls;

    const matchers = urls.map(createUrlMatcher);
    const excluded = excludeUrls?.map(createUrlMatcher);

    return (url: string, resourceType: string) => {
        if (types && !types.has(resourceType)) return false;
        if (!matchers.some(matcher => matcher(url))) return false;

        return !excluded?.some(matcher => matcher(url));
    };
}

function wildcardToRegExp(str: string, starPattern: string) {
    return str.split("*").map(escapeRegExp).join(starPattern);
}

export function createUrlMatcher(pattern: string) {
    if (pattern === "<all_urls>") {
        return (url: string) => /^(https?|wss?|file|ftp):/.test(url) || url.startsWith("urn:");
    }

    const match = /^(\*|https?|wss?|file|ftp|urn):\/\/([^/]*)(\/.*)$/.exec(pattern);
    if (!match) return () => false;

    const [, scheme, host, path] = match;
    const schemeRegex = scheme === "*" ? "https?" : escapeRegExp(scheme);
    const portMatch = /:(\d+|\*)$/.exec(host);
    const hostname = portMatch ? host.slice(0, -portMatch[0].length) : host;
    const port = portMatch?.[1] ?? "*";
    const hostRegex = hostname === "*"
        ? "[^/:]+"
        : hostname.startsWith("*.")
            ? `(?:[^/:]+\\.)*${wildcardToRegExp(hostname.slice(2), "[^/]*")}`
            : wildcardToRegExp(hostname, "[^/]*");
    const portRegex = port === "*" ? "(?::\\d+)?" : `:${port}`;
    const pathRegex = wildcardToRegExp(path, ".*");

    const regex = new RegExp(`^${schemeRegex}://${hostRegex}${portRegex}${pathRegex}$`);
    return (url: string) => regex.test(url);
}

function escapeRegExp(str: string) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

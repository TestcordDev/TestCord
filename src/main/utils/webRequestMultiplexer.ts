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

type HeadersReceivedListener = (
    details: Electron.OnHeadersReceivedListenerDetails,
    callback: (response: Electron.HeadersReceivedResponse) => void
) => void;

type BeforeRequestListener = (
    details: Electron.OnBeforeRequestListenerDetails,
    callback: (response: Electron.CallbackResponse) => void
) => void;

type BeforeSendHeadersListener = (
    details: Electron.OnBeforeSendHeadersListenerDetails,
    callback: (response: Electron.BeforeSendResponse) => void
) => void;

interface ListenerEntry<T> {
    matches: (url: string, resourceType: string) => boolean;
    listener: T;
}

const patched = new WeakSet<Electron.WebRequest>();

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

function patchSession(ses: Session) {
    const { webRequest } = ses;
    if (patched.has(webRequest)) return;

    patched.add(webRequest);

    const headersListeners: ListenerEntry<HeadersReceivedListener>[] = [];
    const beforeRequestListeners: ListenerEntry<BeforeRequestListener>[] = [];
    const beforeSendHeadersListeners: ListenerEntry<BeforeSendHeadersListener>[] = [];

    // Electron may define the webRequest methods on the instance itself or on its prototype, depending on version/build
    const originalOnHeadersReceived = webRequest.onHeadersReceived ?? Object.getPrototypeOf(webRequest)?.onHeadersReceived;
    if (typeof originalOnHeadersReceived === "function") {
        const dispatchHeaders = (details: Electron.OnHeadersReceivedListenerDetails, callback: (response: Electron.HeadersReceivedResponse) => void) => {
            const response: Electron.HeadersReceivedResponse = { cancel: false, responseHeaders: details.responseHeaders };

            const run = (index: number) => {
                // Electron's response type also allows plain string values, its request details do not
                details.responseHeaders = response.responseHeaders as Record<string, string[]>;

                for (let i = index; i < headersListeners.length; i++) {
                    const entry = headersListeners[i];
                    if (!entry.matches(details.url, details.resourceType)) continue;

                    let sync = true;
                    let callbackInvoked = false;
                    try {
                        entry.listener(details, res => {
                            if (callbackInvoked) return;
                            callbackInvoked = true;
                            if (res.cancel) response.cancel = true;
                            if (res.responseHeaders) response.responseHeaders = res.responseHeaders;
                            if (!sync) run(i + 1);
                        });
                    } catch (err) {
                        sync = false;
                        console.error("[Testcord] webRequest onHeadersReceived listener threw", err);
                        continue;
                    }
                    sync = false;

                    if (callbackInvoked) {
                        return run(i + 1);
                    }
                    return;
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
                headersListeners.length = 0;
            } else {
                const filter = hasFilter ? (args[0] as Electron.WebRequestFilter) : null;
                headersListeners.push({ matches: createMatcher(filter), listener });
            }

            if (headersListeners.length)
                Reflect.apply(originalOnHeadersReceived, this, [dispatchHeaders]);
            else
                Reflect.apply(originalOnHeadersReceived, this, [null]);
        };
    } else {
        console.warn("[Testcord] Could not find webRequest.onHeadersReceived to patch");
    }

    const originalOnBeforeRequest = webRequest.onBeforeRequest ?? Object.getPrototypeOf(webRequest)?.onBeforeRequest;
    if (typeof originalOnBeforeRequest === "function") {
        const dispatchBeforeRequest = (details: Electron.OnBeforeRequestListenerDetails, callback: (response: Electron.CallbackResponse) => void) => {
            const response: Electron.CallbackResponse = { cancel: false };

            const run = (index: number) => {
                for (let i = index; i < beforeRequestListeners.length; i++) {
                    const entry = beforeRequestListeners[i];
                    if (!entry.matches(details.url, details.resourceType)) continue;

                    let sync = true;
                    let callbackInvoked = false;
                    try {
                        entry.listener(details, res => {
                            if (callbackInvoked) return;
                            callbackInvoked = true;
                            if (res?.cancel) {
                                response.cancel = true;
                                callback(response);
                                return;
                            }
                            if (res?.redirectURL) {
                                response.redirectURL = res.redirectURL;
                            }
                            if (!sync) run(i + 1);
                        });
                    } catch (err) {
                        sync = false;
                        console.error("[Testcord] webRequest onBeforeRequest listener threw", err);
                        continue;
                    }
                    sync = false;

                    if (callbackInvoked) {
                        if (response.cancel) return;
                        return run(i + 1);
                    }
                    return;
                }

                callback(response);
            };

            run(0);
        };

        webRequest.onBeforeRequest = function (...args: unknown[]) {
            const hasFilter = args.length > 1;
            const listener = (hasFilter ? args[1] : args[0]) as BeforeRequestListener | null;

            if (listener == null) {
                beforeRequestListeners.length = 0;
            } else {
                const filter = hasFilter ? (args[0] as Electron.WebRequestFilter) : null;
                beforeRequestListeners.push({ matches: createMatcher(filter), listener });
            }

            if (beforeRequestListeners.length)
                Reflect.apply(originalOnBeforeRequest, this, [dispatchBeforeRequest]);
            else
                Reflect.apply(originalOnBeforeRequest, this, [null]);
        };
    }

    const originalOnBeforeSendHeaders = webRequest.onBeforeSendHeaders ?? Object.getPrototypeOf(webRequest)?.onBeforeSendHeaders;
    if (typeof originalOnBeforeSendHeaders === "function") {
        const dispatchBeforeSendHeaders = (details: Electron.OnBeforeSendHeadersListenerDetails, callback: (response: Electron.BeforeSendResponse) => void) => {
            const response: Electron.BeforeSendResponse = { cancel: false, requestHeaders: details.requestHeaders };

            const run = (index: number) => {
                details.requestHeaders = (response.requestHeaders ?? details.requestHeaders) as Record<string, string>;

                for (let i = index; i < beforeSendHeadersListeners.length; i++) {
                    const entry = beforeSendHeadersListeners[i];
                    if (!entry.matches(details.url, details.resourceType)) continue;

                    let sync = true;
                    let callbackInvoked = false;
                    try {
                        entry.listener(details, res => {
                            if (callbackInvoked) return;
                            callbackInvoked = true;
                            if (res?.requestHeaders) response.requestHeaders = res.requestHeaders;
                            if (res?.cancel) {
                                response.cancel = true;
                                callback(response);
                                return;
                            }
                            if (!sync) run(i + 1);
                        });
                    } catch (err) {
                        sync = false;
                        console.error("[Testcord] webRequest onBeforeSendHeaders listener threw", err);
                        continue;
                    }
                    sync = false;

                    if (callbackInvoked) {
                        if (response.cancel) return;
                        return run(i + 1);
                    }
                    return;
                }

                callback(response);
            };

            run(0);
        };

        webRequest.onBeforeSendHeaders = function (...args: unknown[]) {
            const hasFilter = args.length > 1;
            const listener = (hasFilter ? args[1] : args[0]) as BeforeSendHeadersListener | null;

            if (listener == null) {
                beforeSendHeadersListeners.length = 0;
            } else {
                const filter = hasFilter ? (args[0] as Electron.WebRequestFilter) : null;
                beforeSendHeadersListeners.push({ matches: createMatcher(filter), listener });
            }

            if (beforeSendHeadersListeners.length)
                Reflect.apply(originalOnBeforeSendHeaders, this, [dispatchBeforeSendHeaders]);
            else
                Reflect.apply(originalOnBeforeSendHeaders, this, [null]);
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

function createUrlMatcher(pattern: string) {
    if (pattern === "<all_urls>") {
        return (url: string) => /^(https?|wss?|file|ftp):/.test(url) || url.startsWith("urn:");
    }

    const match = /^(\*|http|https|file|ftp|urn):\/\/([^/]*)(\/.*)$/.exec(pattern);
    if (!match) return () => false;

    const [, scheme, host, path] = match;
    const schemeRegex = scheme === "*" ? "https?" : scheme === "urn" ? "urn" : `${scheme}s?`;
    const hostRegex = host === "*" ? "[^/]+" : host.startsWith("*.") ? `(?:[^/]+\\.)?${escapeRegExp(host.slice(2))}` : escapeRegExp(host);
    const pathRegex = path === "/*" ? "/.*" : escapeRegExp(path);

    const regex = new RegExp(`^${schemeRegex}://${hostRegex}${pathRegex}`);
    return (url: string) => regex.test(url);
}

function escapeRegExp(str: string) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

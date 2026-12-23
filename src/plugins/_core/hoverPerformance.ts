/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./hoverPerformance.css";

import { RuntimeInteractions } from "@api/RuntimeInterposition";
import { Devs } from "@utils/constants";
import { startMemoryHygiene, stopMemoryHygiene } from "@utils/memoryHygiene";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { React } from "@webpack/common";

interface NameplateCanvasProps {
    staticAsset: string;
    animatedAsset: string;
    animate: boolean;
    loop: boolean;
    className?: string;
    containerClassName?: string;
    style?: React.CSSProperties;
}

const INPUT_QUIET_WINDOW_MS = 320;
let lastUserInputTs = 0;
let lastPointerMoveMarkTs = 0;

function markUserInput() {
    lastUserInputTs = performance.now();
}

function markPointerMove() {
    const now = performance.now();
    if (now - lastPointerMoveMarkTs >= 80) {
        lastPointerMoveMarkTs = now;
        lastUserInputTs = now;
    }
}

function isUserInteracting(): boolean {
    return RuntimeInteractions.isActive() || (lastUserInputTs !== 0 && performance.now() - lastUserInputTs < INPUT_QUIET_WINDOW_MS);
}

const CANVAS_BASE_STYLE: React.CSSProperties = {
    contain: "paint",
    transform: "translateZ(0)",
};

function NameplateCanvasVideo({
    staticAsset,
    animatedAsset,
    animate,
    loop,
    className,
    containerClassName,
    style,
}: NameplateCanvasProps) {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    const shouldPlay = !!(animate || loop);

    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !shouldPlay || !animatedAsset) return;

        let alive = true;
        let drawnFirstFrame = false;
        let sized = false;
        let targetW = 0;
        let targetH = 0;
        let lastMediaTime = -1;
        let vfcHandle = 0;
        let playTimer: ReturnType<typeof setTimeout> | null = null;
        let video: HTMLVideoElement | null = null;

        const onVisibilityChange = () => {
            if (!alive || !video) return;
            if (document.hidden) {
                video.pause();
            } else if (canvas.isConnected) {
                video.play().catch(err => {
                    if (!(err instanceof DOMException && err.name === "AbortError")) {
                        // Ignore autoplay policy or transient detach errors
                    }
                });
            }
        };

        const startPlayback = () => {
            playTimer = null;
            if (!alive || !canvas.isConnected) return;
            if (isUserInteracting()) {
                playTimer = setTimeout(startPlayback, 60);
                return;
            }

            const ctx = canvas.getContext("2d");
            if (!ctx) return;

            const v = document.createElement("video");
            v.muted = true;
            v.playsInline = true;
            v.loop = !!loop;
            v.preload = "auto";
            v.src = animatedAsset;
            video = v;

            const drawFrame = (_now?: DOMHighResTimeStamp, meta?: { mediaTime?: number; }) => {
                if (!alive) return;

                // Never contend with active user interactions or hidden documents once the first frame is drawn
                if (!document.hidden && (!drawnFirstFrame || !isUserInteracting())) {
                    const mediaTime = meta?.mediaTime;
                    if (!drawnFirstFrame || mediaTime === undefined || mediaTime !== lastMediaTime) {
                        const vw = v.videoWidth;
                        const vh = v.videoHeight;
                        if (vw > 0 && vh > 0) {
                            if (!sized) {
                                sized = true;
                                const dpr = Math.min(window.devicePixelRatio || 1, 2);
                                const displayH = canvas.clientHeight || vh;
                                targetH = Math.min(vh, Math.max(1, Math.round(displayH * dpr)));
                                targetW = Math.min(vw, Math.max(1, Math.round(targetH * (vw / vh))));
                            }
                            if (canvas.width !== targetW || canvas.height !== targetH) {
                                canvas.width = targetW;
                                canvas.height = targetH;
                            }
                            if (!drawnFirstFrame) {
                                drawnFirstFrame = true;
                                canvas.style.backgroundImage = "";
                            }
                            if (mediaTime !== undefined) lastMediaTime = mediaTime;
                            ctx.clearRect(0, 0, targetW, targetH);
                            ctx.drawImage(v, 0, 0, targetW, targetH);
                        }
                    }
                }

                if (typeof v.requestVideoFrameCallback === "function") {
                    vfcHandle = v.requestVideoFrameCallback(drawFrame);
                }
            };

            document.addEventListener("visibilitychange", onVisibilityChange);
            if (typeof v.requestVideoFrameCallback === "function") {
                vfcHandle = v.requestVideoFrameCallback(drawFrame);
            }
            if (!document.hidden) {
                v.play().catch(err => {
                    if (!(err instanceof DOMException && err.name === "AbortError")) {
                        // Ignore autoplay policy or transient detach errors
                    }
                });
            }
        };

        // Static poster renders immediately; defer off-DOM video decoder startup past the
        // interaction frame so hover sweeps and channel switches pay zero media-pipeline cost.
        playTimer = setTimeout(startPlayback, 220);

        return () => {
            alive = false;
            if (playTimer !== null) {
                clearTimeout(playTimer);
                playTimer = null;
            }
            if (!video) return;
            const v = video;
            video = null;
            document.removeEventListener("visibilitychange", onVisibilityChange);
            if (vfcHandle && typeof v.cancelVideoFrameCallback === "function") {
                v.cancelVideoFrameCallback(vfcHandle);
            }
            v.pause();
            // Defer synchronous media pipeline teardown (v.load()) off the React unmount commit
            // so channel switches never stall waiting on Chromium's decoder reset.
            const releaseMedia = () => {
                v.removeAttribute("src");
                v.load();
            };
            if (typeof requestIdleCallback === "function") {
                requestIdleCallback(releaseMedia, { timeout: 300 });
            } else {
                setTimeout(releaseMedia, 0);
            }
        };
    }, [animatedAsset, shouldPlay, loop]);

    const canvasStyle = React.useMemo<React.CSSProperties>(
        () => staticAsset
            ? {
                ...CANVAS_BASE_STYLE,
                backgroundImage: `url(${staticAsset})`,
                backgroundSize: "contain",
                backgroundRepeat: "no-repeat",
                backgroundPosition: "center",
            }
            : CANVAS_BASE_STYLE,
        [staticAsset]
    );

    if (!shouldPlay) {
        return React.createElement(
            "div",
            { className: containerClassName, style },
            staticAsset
                ? React.createElement("img", {
                    src: staticAsset,
                    alt: "",
                    className,
                })
                : null
        );
    }

    return React.createElement(
        "div",
        { className: containerClassName, style },
        React.createElement("canvas", {
            ref: canvasRef,
            className,
            style: canvasStyle,
        })
    );
}

const RELATIVE_URL_RE = /url\(\s*(["']?)(?!data:|https?:|\/|#)([^"')]+)\1\s*\)/g;
const CHARSET_RE = /^\s*@charset\s+[^;]+;\s*/i;
const SOURCE_MAP_RE = /\/\*#\s*sourceMappingURL=[^*]*\*\//g;
const UNSAFE_AT_RULE_RE = /@(?:import|layer)\b/i;
const HAS_PSEUDO_TEXT_RE = /:has\(/i;
const GROUPING_AT_RULE_RE = /^(?:\s|\/\*[\s\S]*?\*\/)*@(?:media|supports|container|document|scope|layer|starting-style)\b/i;
const ANY_AT_RULE_RE = /^(?:\s|\/\*[\s\S]*?\*\/)*@/;
const CSS_FETCH_CONCURRENCY = 8;

export function stripHasRulesFromCssText(css: string): string {
    if (!HAS_PSEUDO_TEXT_RE.test(css)) return css;

    const len = css.length;
    const out: string[] = [];
    let stmtStart = 0;
    let i = 0;
    let parenDepth = 0;

    while (i < len) {
        const ch = css.charCodeAt(i);
        // Comment /* ... */
        if (ch === 47 /* / */ && i + 1 < len && css.charCodeAt(i + 1) === 42 /* * */) {
            const end = css.indexOf("*/", i + 2);
            i = end === -1 ? len : end + 2;
            continue;
        }
        // Quoted string '...' or "..."
        if (ch === 34 /* " */ || ch === 39 /* ' */) {
            const quote = ch;
            i++;
            while (i < len) {
                const c = css.charCodeAt(i);
                if (c === 92 /* \ */) { i += 2; continue; }
                if (c === quote) { i++; break; }
                i++;
            }
            continue;
        }
        if (ch === 40 /* ( */) { parenDepth++; i++; continue; }
        if (ch === 41 /* ) */) { if (parenDepth > 0) parenDepth--; i++; continue; }

        if (ch === 59 /* ; */ && parenDepth === 0) {
            out.push(css.slice(stmtStart, i + 1));
            i++;
            stmtStart = i;
            continue;
        }

        if (ch === 123 /* { */ && parenDepth === 0) {
            const prelude = css.slice(stmtStart, i);
            const bodyStart = i + 1;
            let depth = 1;
            let j = bodyStart;
            while (j < len && depth > 0) {
                const c = css.charCodeAt(j);
                if (c === 47 /* / */ && j + 1 < len && css.charCodeAt(j + 1) === 42 /* * */) {
                    const end = css.indexOf("*/", j + 2);
                    j = end === -1 ? len : end + 2;
                    continue;
                }
                if (c === 34 /* " */ || c === 39 /* ' */) {
                    const quote = c;
                    j++;
                    while (j < len) {
                        const sc = css.charCodeAt(j);
                        if (sc === 92 /* \ */) { j += 2; continue; }
                        if (sc === quote) { j++; break; }
                        j++;
                    }
                    continue;
                }
                if (c === 123 /* { */) depth++;
                else if (c === 125 /* } */) depth--;
                j++;
            }
            const bodyEnd = depth === 0 ? j - 1 : len;
            const body = css.slice(bodyStart, bodyEnd);

            if (GROUPING_AT_RULE_RE.test(prelude)) {
                if (HAS_PSEUDO_TEXT_RE.test(body)) {
                    out.push(prelude, "{", stripHasRulesFromCssText(body), "}");
                } else {
                    out.push(css.slice(stmtStart, j));
                }
            } else if (ANY_AT_RULE_RE.test(prelude)) {
                out.push(css.slice(stmtStart, j));
            } else if (HAS_PSEUDO_TEXT_RE.test(prelude)) {
                // Preserve window-dragging app-region rules (same contract as FixDiscordCss)
                if (body.includes("app-region")) {
                    out.push(css.slice(stmtStart, j));
                }
            } else if (HAS_PSEUDO_TEXT_RE.test(body) && body.includes("{")) {
                out.push(prelude, "{", stripHasRulesFromCssText(body), "}");
            } else {
                out.push(css.slice(stmtStart, j));
            }

            i = j;
            stmtStart = j;
            continue;
        }

        i++;
    }

    if (stmtStart < len) {
        out.push(css.slice(stmtStart));
    }
    return out.join("");
}

export function normalizeRawLinkCss(rawCss: string, linkHref: string): string | null {
    if (!rawCss) return null;
    // Skip sheets containing @import or @layer to preserve exact cascade semantics
    if (UNSAFE_AT_RULE_RE.test(rawCss)) return null;

    let text = rawCss;
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    if (CHARSET_RE.test(text)) text = text.replace(CHARSET_RE, "");
    if (text.includes("sourceMappingURL=")) text = text.replace(SOURCE_MAP_RE, "");
    if (text.includes("url(")) {
        text = text.replace(RELATIVE_URL_RE, (_m, q, rel) => {
            try {
                return `url(${q}${new URL(rel, linkHref).href}${q})`;
            } catch {
                return _m;
            }
        });
    }
    text = stripHasRulesFromCssText(text);
    return text.trim().length > 0 ? text : null;
}

function isEligibleStylesheetLink(link: HTMLLinkElement): boolean {
    if (!link.isConnected || link.rel !== "stylesheet" || link.disabled || link.dataset.vcMerged === "1" || link.dataset.vcConsolidateSkip === "1") return false;
    if (link.hasAttribute("data-rspack-loading")) return false;
    if (link.media && link.media !== "all" && link.media !== "screen") return false;
    if (!link.href || !link.href.startsWith(location.origin)) return false;
    if (!link.sheet) return false;
    return true;
}

const nativeFetch: typeof fetch | null = typeof window !== "undefined" && typeof window.fetch === "function"
    ? window.fetch.bind(window)
    : null;

async function fetchRawLinkCss(link: HTMLLinkElement): Promise<string | null> {
    if (!isEligibleStylesheetLink(link)) return null;
    try {
        // Read the already-loaded same-origin stylesheet verbatim from Chromium's HTTP cache.
        // Avoids Chromium's CSSRule.cssText serialization bug where shorthand properties
        // containing var(...) followed by a longhand override (e.g. Discord's gradient display
        // name `background: linear-gradient(..., var(--...)); background-clip: text;`) serialize
        // their un-overridden pending-substitution longhands as empty declarations
        // (`background-image: ;`), wiping out the gradient and leaving transparent text invisible.
        const resp = await (nativeFetch ?? fetch)(link.href, { cache: "force-cache", credentials: "same-origin" });
        if (!resp.ok) return null;
        return normalizeRawLinkCss(await resp.text(), link.href);
    } catch {
        return null;
    }
}

interface DetachedLinkMeta {
    href: string;
    media: string;
    crossOrigin: string | null;
    integrity: string;
}

let primaryMergedStyle: HTMLStyleElement | null = null;
let lazyMergedStyle: HTMLStyleElement | null = null;
let headObserver: MutationObserver | null = null;
let mergeTimers: ReturnType<typeof setTimeout>[] = [];
let lazyTimer: ReturnType<typeof setTimeout> | null = null;
let consolidationGen = 0;
let primarySweepInFlight = false;
let lazyFlushInFlight = false;
const pendingLinks = new Set<HTMLLinkElement>();
const inFlightLinks = new Set<HTMLLinkElement>();
const mergedHrefs = new Set<string>();
const detachedLinks: DetachedLinkMeta[] = [];

function resolveAndDetachDuplicateLink(link: HTMLLinkElement) {
    link.disabled = true;
    link.dataset.vcMerged = "1";
    // When Rspack/Webpack appends a duplicate <link> for a boot CSS chunk whose
    // original <link> was already consolidated and detached, resolve its load handler
    // before removing the element so wreq.e(chunkId) completes immediately instead of
    // hanging until Rspack's 120s ChunkLoadError timeout.
    if (link.isConnected && (link.hasAttribute("data-rspack-loading") || typeof link.onload === "function")) {
        try {
            link.dispatchEvent(new Event("load"));
        } catch {
            // Ignore errors from synthetic load notification while detaching duplicate link
        }
    }
    link.remove();
}

function detachMergedLink(link: HTMLLinkElement) {
    const { href } = link;
    if (href && !mergedHrefs.has(href)) {
        mergedHrefs.add(href);
        detachedLinks.push({
            href,
            media: link.media,
            crossOrigin: link.getAttribute("crossorigin"),
            integrity: link.integrity,
        });
    }
    resolveAndDetachDuplicateLink(link);
}

async function fetchLinksCssOrdered(
    links: HTMLLinkElement[],
    gen: number
): Promise<Array<{ link: HTMLLinkElement; css: string; }>> {
    const eligible: HTMLLinkElement[] = [];
    for (let i = 0; i < links.length; i++) {
        const link = links[i];
        if (inFlightLinks.has(link)) continue;
        if (
            link.isConnected &&
            link.rel === "stylesheet" &&
            !link.disabled &&
            link.dataset.vcMerged !== "1" &&
            link.dataset.vcConsolidateSkip !== "1" &&
            link.href &&
            mergedHrefs.has(link.href)
        ) {
            resolveAndDetachDuplicateLink(link);
            continue;
        }
        if (isEligibleStylesheetLink(link)) {
            inFlightLinks.add(link);
            eligible.push(link);
        }
    }
    if (eligible.length === 0) return [];

    const results = new Array<string | null>(eligible.length).fill(null);
    let cursor = 0;
    const workerCount = Math.min(CSS_FETCH_CONCURRENCY, eligible.length);
    const workers = Array.from({ length: workerCount }, async () => {
        while (gen === consolidationGen) {
            const idx = cursor++;
            if (idx >= eligible.length) return;
            const link = eligible[idx];
            try {
                results[idx] = await fetchRawLinkCss(link);
            } finally {
                inFlightLinks.delete(link);
            }
        }
    });

    try {
        await Promise.all(workers);
    } finally {
        for (let i = 0; i < eligible.length; i++) {
            inFlightLinks.delete(eligible[i]);
        }
    }

    if (gen !== consolidationGen) return [];

    const ready: Array<{ link: HTMLLinkElement; css: string; }> = [];
    for (let i = 0; i < eligible.length; i++) {
        const link = eligible[i];
        const css = results[i];
        if (css !== null && isEligibleStylesheetLink(link)) {
            ready.push({ link, css });
        } else if (css === null && link.isConnected && link.dataset.vcMerged !== "1") {
            link.dataset.vcConsolidateSkip = "1";
            window.dispatchEvent(new CustomEvent("vc-css-link-skipped", { detail: link }));
        }
    }
    return ready;
}

function findLastDiscordStylesheetLink(head: HTMLHeadElement): HTMLLinkElement | null {
    const { origin } = location;
    const links = head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');
    for (let i = links.length - 1; i >= 0; i--) {
        const link = links[i];
        if (!link.disabled && link.dataset.vcMerged !== "1" && link.href && link.href.startsWith(origin)) {
            return link;
        }
    }
    return null;
}

function compareNodesInDocumentOrder(a: Node, b: Node): number {
    if (a === b) return 0;
    if (typeof a.compareDocumentPosition === "function") {
        const pos = a.compareDocumentPosition(b);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    }
    return 0;
}

function getDiscordStylesheetNodes(head: HTMLHeadElement): Element[] {
    const { origin } = location;
    const nodes = head.querySelectorAll('link[rel="stylesheet"], style');
    const out: Element[] = [];
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node === primaryMergedStyle || node === lazyMergedStyle) {
            out.push(node);
        } else if (node.tagName === "LINK") {
            const link = node as HTMLLinkElement;
            if (!link.disabled && link.dataset.vcMerged !== "1" && link.href && link.href.startsWith(origin)) {
                out.push(link);
            }
        }
    }
    return out;
}

function findLargestContiguousRun(
    discordNodes: Element[],
    readyMap: Map<HTMLLinkElement, string>
): Array<{ link: HTMLLinkElement; css: string; }> {
    let best: Array<{ link: HTMLLinkElement; css: string; }> = [];
    let current: Array<{ link: HTMLLinkElement; css: string; }> = [];

    for (let i = 0; i < discordNodes.length; i++) {
        const node = discordNodes[i];
        const css = node.tagName === "LINK" ? readyMap.get(node as HTMLLinkElement) : undefined;
        if (css !== undefined) {
            current.push({ link: node as HTMLLinkElement, css });
        } else {
            if (current.length > best.length) best = current;
            current = [];
        }
    }
    if (current.length > best.length) best = current;
    return best;
}

function mergeContiguousIntoContainer(
    head: HTMLHeadElement,
    container: HTMLStyleElement | null,
    readyMap: Map<HTMLLinkElement, string>
): number {
    if (!container || !container.isConnected || readyMap.size === 0) return 0;

    const discordNodes = getDiscordStylesheetNodes(head);
    const idx = discordNodes.indexOf(container);
    if (idx === -1) return 0;

    const before: Array<{ link: HTMLLinkElement; css: string; }> = [];
    for (let i = idx - 1; i >= 0; i--) {
        const node = discordNodes[i];
        if (node.tagName !== "LINK") break;
        const css = readyMap.get(node as HTMLLinkElement);
        if (css === undefined) break;
        before.push({ link: node as HTMLLinkElement, css });
    }
    before.reverse();

    const after: Array<{ link: HTMLLinkElement; css: string; }> = [];
    for (let i = idx + 1; i < discordNodes.length; i++) {
        const node = discordNodes[i];
        if (node.tagName !== "LINK") break;
        const css = readyMap.get(node as HTMLLinkElement);
        if (css === undefined) break;
        after.push({ link: node as HTMLLinkElement, css });
    }

    if (before.length === 0 && after.length === 0) return 0;

    const parts: string[] = [];
    for (let i = 0; i < before.length; i++) parts.push(before[i].css);
    if (container.textContent) parts.push(container.textContent);
    for (let i = 0; i < after.length; i++) parts.push(after[i].css);

    container.dataset.vcHasStripped = "1";
    container.textContent = parts.join("\n");

    for (let i = 0; i < before.length; i++) {
        readyMap.delete(before[i].link);
        detachMergedLink(before[i].link);
    }
    for (let i = 0; i < after.length; i++) {
        readyMap.delete(after[i].link);
        detachMergedLink(after[i].link);
    }
    return before.length + after.length;
}

function ensureMergedContainers(primaryAnchor?: HTMLLinkElement | null): boolean {
    const { head } = document;
    if (!head) return false;
    if (!primaryMergedStyle || !primaryMergedStyle.isConnected) {
        primaryMergedStyle = document.createElement("style");
        primaryMergedStyle.id = "vc-merged-discord-css";
        primaryMergedStyle.dataset.vcHasStripped = "1";
        const anchor = primaryAnchor && primaryAnchor.isConnected
            ? primaryAnchor
            : head.querySelector('link[rel="stylesheet"]');
        if (anchor) head.insertBefore(primaryMergedStyle, anchor);
        else head.prepend(primaryMergedStyle);
    }
    // Always place lazyMergedStyle AFTER any remaining/skipped Discord <link> elements so
    // lazy CSS chunks preserve stock cascade order and never lose specificity ties to boot CSS
    // (e.g. .inviteRowStatusIcon_COIWNl overridden by .icon_HigqCD in 908907.css).
    const lastDiscordLink = findLastDiscordStylesheetLink(head);
    const lazyAnchor: ChildNode = lastDiscordLink ?? primaryMergedStyle;
    if (!lazyMergedStyle || !lazyMergedStyle.isConnected) {
        lazyMergedStyle = document.createElement("style");
        lazyMergedStyle.id = "vc-merged-discord-css-lazy";
        lazyMergedStyle.dataset.vcHasStripped = "1";
        lazyAnchor.after(lazyMergedStyle);
    } else if (
        !lazyMergedStyle.textContent &&
        lastDiscordLink &&
        typeof lazyMergedStyle.compareDocumentPosition === "function" &&
        (lazyMergedStyle.compareDocumentPosition(lastDiscordLink) & Node.DOCUMENT_POSITION_FOLLOWING)
    ) {
        lastDiscordLink.after(lazyMergedStyle);
    }
    return true;
}

function mergeReadyLinksPreservingOrder(
    head: HTMLHeadElement,
    ready: Array<{ link: HTMLLinkElement; css: string; }>,
    preferLazy: boolean
): boolean {
    const readyMap = new Map<HTMLLinkElement, string>();
    for (let i = 0; i < ready.length; i++) {
        readyMap.set(ready[i].link, ready[i].css);
    }

    if (!primaryMergedStyle || !primaryMergedStyle.isConnected) {
        const bestRun = findLargestContiguousRun(getDiscordStylesheetNodes(head), readyMap);
        if (bestRun.length === 0 || !ensureMergedContainers(bestRun[0].link)) return false;

        primaryMergedStyle!.dataset.vcHasStripped = "1";
        primaryMergedStyle!.textContent = bestRun.map(r => r.css).join("\n");
        for (let i = 0; i < bestRun.length; i++) {
            readyMap.delete(bestRun[i].link);
            detachMergedLink(bestRun[i].link);
        }
        if (readyMap.size > 0) {
            mergeContiguousIntoContainer(head, lazyMergedStyle, readyMap);
        }
        return true;
    }

    if (!ensureMergedContainers()) return false;

    if (preferLazy) {
        mergeContiguousIntoContainer(head, lazyMergedStyle, readyMap);
        if (readyMap.size > 0) {
            mergeContiguousIntoContainer(head, primaryMergedStyle, readyMap);
        }
    } else {
        mergeContiguousIntoContainer(head, primaryMergedStyle, readyMap);
        if (readyMap.size > 0) {
            mergeContiguousIntoContainer(head, lazyMergedStyle, readyMap);
        }
    }
    return true;
}

async function consolidatePrimaryLinks(minLinks = 30) {
    if (primarySweepInFlight) return;
    const { head } = document;
    if (!head) return;
    const links = Array.from(head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]:not([data-vc-merged="1"]):not([data-vc-consolidate-skip="1"])'));
    if (links.length < minLinks) return;

    const gen = consolidationGen;
    primarySweepInFlight = true;
    try {
        const ready = await fetchLinksCssOrdered(links, gen);
        if (gen !== consolidationGen || ready.length === 0) return;

        mergeReadyLinksPreservingOrder(head, ready, false);
        ensureHeadObserver();
    } finally {
        primarySweepInFlight = false;
    }
}

function ensureHeadObserver() {
    if (headObserver || !document.head) return;
    headObserver = new MutationObserver(mutations => {
        for (let i = 0; i < mutations.length; i++) {
            const added = mutations[i].addedNodes;
            for (let j = 0; j < added.length; j++) {
                const node = added[j];
                if (node.nodeType === 1 && (node as Element).tagName === "LINK") {
                    scheduleLazyLink(node as HTMLLinkElement);
                }
            }
        }
    });
    headObserver.observe(document.head, { childList: true });
}

async function flushLazyLinks() {
    lazyTimer = null;
    if (lazyFlushInFlight || pendingLinks.size === 0) return;

    const { head } = document;
    if (!head) return;

    const gen = consolidationGen;
    const batch = Array.from(pendingLinks);
    pendingLinks.clear();
    if (batch.length > 1) {
        batch.sort(compareNodesInDocumentOrder);
    }

    lazyFlushInFlight = true;
    try {
        const ready = await fetchLinksCssOrdered(batch, gen);
        if (gen !== consolidationGen || ready.length === 0) return;

        mergeReadyLinksPreservingOrder(head, ready, true);
    } finally {
        lazyFlushInFlight = false;
        if (gen === consolidationGen && pendingLinks.size > 0 && lazyTimer === null) {
            lazyTimer = setTimeout(() => { void flushLazyLinks(); }, 500);
        }
    }
}

function scheduleLazyLink(link: HTMLLinkElement) {
    if (link.rel !== "stylesheet" || link.disabled || link.dataset.vcMerged === "1" || link.dataset.vcConsolidateSkip === "1") return;
    if (link.media && link.media !== "all" && link.media !== "screen") return;
    if (!link.href || !link.href.startsWith(location.origin)) return;

    if (mergedHrefs.has(link.href)) {
        resolveAndDetachDuplicateLink(link);
        return;
    }

    const enqueue = () => {
        if (!link.isConnected || link.dataset.vcMerged === "1" || link.dataset.vcConsolidateSkip === "1") return;
        if (mergedHrefs.has(link.href)) {
            resolveAndDetachDuplicateLink(link);
            return;
        }
        pendingLinks.add(link);
        if (lazyTimer === null) {
            lazyTimer = setTimeout(() => { void flushLazyLinks(); }, 500);
        }
    };

    if (link.sheet && !link.hasAttribute("data-rspack-loading")) {
        enqueue();
    } else {
        link.addEventListener("load", enqueue, { once: true });
    }
}

function startStylesheetConsolidation() {
    const gen = consolidationGen;
    if (document.documentElement) {
        document.documentElement.dataset.vcCssConsolidator = "1";
    }

    const scheduleIdle = (fn: () => void, timeout = 2000) => {
        if (typeof requestIdleCallback === "function") {
            requestIdleCallback(() => {
                if (gen === consolidationGen) fn();
            }, { timeout });
        } else {
            fn();
        }
    };

    const launchConsolidation = () => {
        if (gen !== consolidationGen) return;

        // Pass 1: consolidate initial Webpack CSS chunks once Discord finishes First Render
        scheduleIdle(() => { void consolidatePrimaryLinks(30); }, 2000);

        // Pass 2: fold late-arriving boot chunks and observe future lazy CSS links
        mergeTimers.push(setTimeout(() => {
            if (gen !== consolidationGen) return;
            ensureHeadObserver();
            scheduleIdle(() => {
                void consolidatePrimaryLinks(primaryMergedStyle ? 1 : 20).then(() => {
                    if (gen !== consolidationGen || !document.head) return;
                    const remaining = document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]:not([data-vc-merged="1"]):not([data-vc-consolidate-skip="1"])');
                    for (let i = 0; i < remaining.length; i++) {
                        scheduleLazyLink(remaining[i]);
                    }
                    window.dispatchEvent(new Event("vc-css-consolidation-done"));
                });
            }, 2000);
        }, 3500));
    };

    // Wait until Discord actually records app_first_render_after_ready_payload inside
    // trackTTI()'s requestIdleCallback (window.__TTI_COMPLETED flips true beforehand),
    // then yield briefly before merging ~800 CSS links so consolidation never starves TTI.
    cancelConsolidationWait?.();
    cancelConsolidationWait = runAfterFirstRender(() => {
        cancelConsolidationWait = null;
        if (gen === consolidationGen) launchConsolidation();
    }, { delayMs: 250, fallbackMs: 12_000 });
}

let cancelConsolidationWait: (() => void) | null = null;

function stopStylesheetConsolidation() {
    consolidationGen++;
    if (document.documentElement) {
        delete document.documentElement.dataset.vcCssConsolidator;
    }
    cancelConsolidationWait?.();
    cancelConsolidationWait = null;
    for (const t of mergeTimers) clearTimeout(t);
    mergeTimers = [];
    if (lazyTimer !== null) {
        clearTimeout(lazyTimer);
        lazyTimer = null;
    }
    headObserver?.disconnect();
    headObserver = null;
    pendingLinks.clear();
    inFlightLinks.clear();
    primarySweepInFlight = false;
    lazyFlushInFlight = false;

    const mergedLinks = document.querySelectorAll<HTMLLinkElement>('link[data-vc-merged="1"]');
    for (let i = 0; i < mergedLinks.length; i++) {
        mergedLinks[i].disabled = false;
        delete mergedLinks[i].dataset.vcMerged;
    }
    if (document.head && detachedLinks.length > 0) {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < detachedLinks.length; i++) {
            const meta = detachedLinks[i];
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = meta.href;
            if (meta.media) link.media = meta.media;
            if (meta.crossOrigin !== null) link.setAttribute("crossorigin", meta.crossOrigin);
            if (meta.integrity) link.integrity = meta.integrity;
            frag.appendChild(link);
        }
        document.head.appendChild(frag);
    }
    detachedLinks.length = 0;
    mergedHrefs.clear();
    popoutStyleStates = new WeakMap<Window, PopoutStyleState>();
    primaryMergedStyle?.remove();
    primaryMergedStyle = null;
    lazyMergedStyle?.remove();
    lazyMergedStyle = null;
}

interface PopoutStyleState {
    hasMergedStyles: boolean;
    seenHrefs: Set<string>;
}

let popoutStyleStates = new WeakMap<Window, PopoutStyleState>();

function normalizeStylesheetHref(href: string): string {
    if (!href) return href;
    if (href.startsWith("http://") || href.startsWith("https://")) return href;
    try {
        return new URL(href, location.href).href;
    } catch {
        return href;
    }
}

function getPopoutStyleState(popoutWin: Window): PopoutStyleState {
    let state = popoutStyleStates.get(popoutWin);
    if (!state) {
        state = { hasMergedStyles: false, seenHrefs: new Set() };
        popoutStyleStates.set(popoutWin, state);
    }
    return state;
}

function injectPopoutStyles(
    popoutWin: Window,
    addLink: (win: Window, href: string, integrity: string) => void
) {
    const doc = popoutWin?.document;
    const head = doc?.head;
    if (!doc || !head) return;

    const state = getPopoutStyleState(popoutWin);
    const nodes = document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
        'link[rel="stylesheet"], style#vc-merged-discord-css, style#vc-merged-discord-css-lazy'
    );

    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node.tagName === "STYLE") {
            const css = node.textContent;
            if (!css) continue;
            let target = doc.getElementById(node.id) as HTMLStyleElement | null;
            if (!target) {
                target = doc.createElement("style");
                target.id = node.id;
                head.appendChild(target);
            }
            target.dataset.vcHasStripped = "1";
            target.textContent = css;
            state.hasMergedStyles = true;
        } else {
            const link = node as HTMLLinkElement;
            if (link.disabled || link.dataset.vcMerged === "1" || !link.href) continue;
            addLink(popoutWin, link.href, link.integrity);
        }
    }
}

function shouldSkipPopoutStylesheet(popoutWin: Window, href: string): boolean {
    if (!popoutWin || !href) return false;
    const state = popoutStyleStates.get(popoutWin);
    if (!state) return false;
    const normalized = normalizeStylesheetHref(href);
    if (state.seenHrefs.has(normalized)) return true;
    if (state.hasMergedStyles && mergedHrefs.has(normalized)) return true;
    state.seenHrefs.add(normalized);
    return false;
}

let cachedUseSyncExternalStore: typeof React.useSyncExternalStore | null = null;
function useSyncExternalStoreFast<T>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T): T {
    return (cachedUseSyncExternalStore ??= React.useSyncExternalStore)(subscribe, getSnapshot);
}

export interface ProfileEffectLayerConfig {
    start?: number;
    duration?: number;
    loop?: boolean;
    loopDelay?: number;
}

const PROFILE_EFFECT_TRANSITION_EPSILON_MS = 2;

export function computeNextProfileEffectDelay(
    time: number,
    layers: readonly ProfileEffectLayerConfig[] | null | undefined,
    isPersistent: boolean,
    maxLoops: number | undefined,
    loopEnd: number,
    hasPlayedThrough: boolean,
): number {
    if (!layers || layers.length === 0) return Infinity;

    let next = Infinity;

    if (isPersistent && !hasPlayedThrough && maxLoops != null && Number.isFinite(loopEnd) && time < loopEnd) {
        next = Math.min(next, loopEnd - time + PROFILE_EFFECT_TRANSITION_EPSILON_MS);
    }

    for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        const start = layer.start ?? 0;
        const duration = layer.duration ?? 0;

        if (time < start) {
            next = Math.min(next, start - time + PROFILE_EFFECT_TRANSITION_EPSILON_MS);
            continue;
        }

        if (!layer.loop) {
            const end = start + duration;
            if (time <= end) {
                next = Math.min(next, end - time + PROFILE_EFFECT_TRANSITION_EPSILON_MS);
            }
            continue;
        }

        const loopDelay = layer.loopDelay ?? 0;
        if (loopDelay > 0 && duration >= 0) {
            const period = duration + loopDelay;
            if (period > 0) {
                const elapsed = time - start;
                const loopIndex = Math.floor(elapsed / period);
                const inPeriod = elapsed - loopIndex * period;
                if (inPeriod <= duration) {
                    next = Math.min(next, duration - inPeriod + PROFILE_EFFECT_TRANSITION_EPSILON_MS);
                } else {
                    next = Math.min(next, period - inPeriod + PROFILE_EFFECT_TRANSITION_EPSILON_MS);
                }
            }
        }
    }

    return next;
}

function useProfileEffectClock(
    time: number,
    setTime: React.Dispatch<React.SetStateAction<number>>,
    layers: readonly ProfileEffectLayerConfig[],
    isPersistent: boolean,
    maxLoops: number | undefined,
    loopEnd: number,
    hasPlayedThrough: boolean,
) {
    const tickingRef = React.useRef(true);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const [resetToken, setResetToken] = React.useState(0);

    const clearTimer = React.useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    const stop = React.useCallback(() => {
        tickingRef.current = false;
        clearTimer();
    }, [clearTimer]);

    const reset = React.useCallback(() => {
        tickingRef.current = true;
        clearTimer();
        setResetToken(n => n + 1);
    }, [clearTimer]);

    React.useEffect(() => {
        clearTimer();
        if (!tickingRef.current) return;

        const delay = computeNextProfileEffectDelay(time, layers, isPersistent, maxLoops, loopEnd, hasPlayedThrough);
        if (!Number.isFinite(delay)) return;

        let remainingMs = Math.max(16, Math.ceil(delay));
        let startedAt = 0;

        const schedule = () => {
            clearTimer();
            if (!tickingRef.current || document.hidden) return;
            startedAt = performance.now();
            timerRef.current = setTimeout(() => {
                timerRef.current = null;
                if (!tickingRef.current) return;
                const step = Math.max(remainingMs, performance.now() - startedAt);
                setTime(prev => prev + Math.max(delay, step));
            }, remainingMs);
        };

        const onVisibilityChange = () => {
            if (document.hidden) {
                if (timerRef.current !== null) {
                    remainingMs = Math.max(16, Math.ceil(remainingMs - (performance.now() - startedAt)));
                    clearTimer();
                }
            } else {
                schedule();
            }
        };

        schedule();
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            document.removeEventListener("visibilitychange", onVisibilityChange);
            clearTimer();
        };
    }, [time, setTime, layers, isPersistent, maxLoops, loopEnd, hasPlayedThrough, resetToken, clearTimer]);

    return { stop, reset, ticking: tickingRef };
}

interface ChannelListAnchor {
    id: string;
    section: number;
    offsetTop: number;
    items: readonly { anchorId?: string; section: number; offsetTop: number; }[];
}

function useChannelListScrollAnchor(scrollerRef: React.RefObject<HTMLDivElement | null>, anchor: ChannelListAnchor | null) {
    React.useLayoutEffect(() => {
        const scroller = scrollerRef.current;
        if (!anchor || !scroller?.scrollTop) return;

        const item = anchor.items.find(item => item.section === anchor.section && item.anchorId === anchor.id)
            ?? anchor.items.find(item => item.anchorId === anchor.id);
        if (item && item.offsetTop !== anchor.offsetTop) {
            scroller.scrollTop += item.offsetTop - anchor.offsetTop;
        }
    }, [anchor?.items]);
}

export default definePlugin({
    id: "HoverPerformance",
    name: "HoverPerformance",
    description: "Eliminates unnecessary React re-renders and layout work during hover interactions across messages, DMs, member list, and tooltips.",
    authors: [Devs.Ven],
    required: true,
    NameplateCanvasVideo,
    _useSyncExternalStore: useSyncExternalStoreFast,
    _useProfileEffectClock: useProfileEffectClock,
    _injectPopoutStyles: injectPopoutStyles,
    _shouldSkipPopoutStylesheet: shouldSkipPopoutStylesheet,
    useChannelListScrollAnchor,

    start() {
        startStylesheetConsolidation();
        startMemoryHygiene({
            getLastUserInputTs: () => lastUserInputTs,
            isUserInteracting,
        });
        window.addEventListener("pointerdown", markUserInput, { capture: true, passive: true });
        window.addEventListener("pointermove", markPointerMove, { capture: true, passive: true });
        window.addEventListener("keydown", markUserInput, { capture: true, passive: true });
        window.addEventListener("wheel", markUserInput, { capture: true, passive: true });
    },

    stop() {
        stopMemoryHygiene();
        window.removeEventListener("pointerdown", markUserInput, { capture: true });
        window.removeEventListener("pointermove", markPointerMove, { capture: true });
        window.removeEventListener("keydown", markUserInput, { capture: true });
        window.removeEventListener("wheel", markUserInput, { capture: true });
        stopStylesheetConsolidation();
    },

    patches: [
        {
            find: 'parentComponent:"UserProfileModalV2"',
            group: true,
            replacement: [
                {
                    match: /className:\i\(\)\((?=\i\.\i,\{\[\i\.\i\]:\i\?\.private===!0\}\),.{0,110}?parentComponent:"UserProfileModalV2")/,
                    replace: '$&"vc-hover-performance-profile-modal",',
                },
                {
                    match: /"UserProfileModalV2Tabs"\}\),\(0,\i\.jsx\)\(\i\.\i,\{(?=orientation:"horizontal")/,
                    replace: '$&"data-vc-hover-performance-profile-tabs":"",',
                },
            ],
        },

        // Message outer (n$):
        // 1. Gate animated-emoji context (tr.x) to messages whose content can contain animated emoji
        // 2. Gate MessageAccessories isInteracting to messages with stickers (only consumer of isInteracting)
        // 3. Stop passing dead isFocused={O||G} prop into React.memo MessagePopover so popover never re-renders on hover
        {
            find: "Message must not be a thread starter message",
            replacement: [
                {
                    match: /((\i)=\i\|\|\i\|\|\i&&\i,(\i)=\2\|\|\i,)(?=\i=\(0,\i\.bG\)\(\[\i\.A\],\(\)=>(\i)\.hasFlag\(\i\.pr7\.HAS_THREAD\))/,
                    replace: '$1_vcEmo=!!($4.content&&($4.content.includes("<a:")||$4.content.includes(".gif")||$4.content.includes("animated=true")))?$3:$2,_vcStk=($4.stickerItems?.length>0||$4.stickers?.length>0)?$3:$2,',
                },
                {
                    match: /((\i)=\(0,\i\.jsx\)\(\i\.x,\{value:)\i(,children:\2\}\);)/,
                    replace: "$1_vcEmo$3",
                },
                {
                    match: /(childrenAccessories:\(0,\i\.\i\)\(\{channelMessageProps:\i,hasSpoilerEmbeds:\i,hasBailedAst:\i,handleContextMenu:\i,isInteracting:)\i(,isAutomodBlockedMessage:)/,
                    replace: "$1_vcStk$2",
                },
                {
                    match: /(setPopout:\i,messagePopouts:\i,isFocused:)\i\|\|\i(,messageWindow:)/,
                    replace: "$1!1$2",
                },
            ],
        },

        // useMessageHover:
        // 1. Deduplicate ANIMATE_CHAT_AVATAR dispatches with a ref and skip isHovered toggles on plain messages
        //    after first hover mounts the popover
        // 2. Coalesce rapid cursor sweeps across messages (28ms when leaving another message within 80ms) while
        //    keeping isolated single hovers synchronous on Frame 1
        {
            find: /\.dispatchKeyed\(\i\.\i\.ANIMATE_CHAT_AVATAR,/,
            replacement: {
                match: /function (\i)\((\i)\)\{let\{groupId:(\i),message:(\i),defaultValue:(\i)\}=\2,(\i)=\4\.author\.id,(\i)=`\$\{\3\}:\$\{\6\}`,(\i)=(\i)\.useRef\(\5\),\[(\i),(\i)\]=\9\.useState\(\5\);\8\.current=\10\|\|\8\.current;let (\i)=\9\.useCallback\(\(\)=>\{\(0,\i\.\i\)\(\),\10\|\|\((\i\.\i\.dispatchKeyed\(\i\.\i\.ANIMATE_CHAT_AVATAR,\7),!0\),\11\(!0\)\)\},\[\10,\7\]\),(\i)=\9\.useCallback\(\(\)=>\{\13,!1\),\11\(!1\)\},\[\7\]\);return\{hasHovered:\8\.current,isHovered:\10,handleMouseEnter:\12,handleMouseLeave:\14\}\}/,
                replace: 'let _vcLML=0;function $1($2){let{groupId:$3,message:$4,defaultValue:$5}=$2,$6=$4.author.id,$7=`${$3}:${$6}`,$8=$9.useRef($5),[$10,$11]=$9.useState($5),[,_vcTick]=$9.useState(0),_vcHov=$9.useRef(!1),_vcNeed=$9.useRef(!1),_vcT=$9.useRef(0);_vcNeed.current=$4.stickerItems?.length>0||$4.stickers?.length>0||!!($4.content&&($4.content.includes("<a:")||$4.content.includes(".gif")||$4.content.includes("animated=true")));$9.useEffect(()=>()=>clearTimeout(_vcT.current),[]);$8.current=$10||$8.current;let $12=$9.useCallback(()=>{let _vcRun=()=>{if(!_vcHov.current){_vcHov.current=!0;$13,!0)}if(_vcNeed.current){$10||$11(!0)}else if(!$8.current){$8.current=!0;_vcTick(1)}};if(_vcLML>0&&performance.now()-_vcLML<=80){if(!_vcT.current)_vcT.current=setTimeout(()=>{_vcT.current=0;_vcRun()},28)}else{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}_vcRun()}},[$10,$7]),$14=$9.useCallback(()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}_vcLML=performance.now();if(_vcHov.current){_vcHov.current=!1;$13,!1)}$10&&$11(!1)},[$10,$7]);return{hasHovered:$8.current,isHovered:$10,handleMouseEnter:$12,handleMouseLeave:$14}}',
            },
        },

        // BaseMessage: skip animate context setState on hover when message has no gradient role,
        // display name styles, system message, reply, or executed command consuming BaseMessage's animate context,
        // and debounce decorative hover animations by 32ms while forwarding onMouseEnter/Leave immediately.
        {
            find: 'location:"BaseMessage"',
            replacement: {
                match: /(childrenExecutedCommand:(\i),childrenHeader:(\i),childrenSystemMessage:\i,childrenButtons:\i,childrenMessageContent:\i,childrenAccessories:\i,messageRef:\i,focusProps:\i=\{offset:\{left:4,right:4\}\},hasThread:\i,isSystemMessage:(\i),hasReply:(\i),author:(\i),onMouseEnter:(\i),onMouseLeave:(\i),\.\.\.\i\}=\i,\i=\(0,\i\.bG\)\(\[\i\.A\],\(\)=>\6\?\.guildId==null\|\|\6\?\.colorRoleId==null\?null:\i\.A\.getRole\(\6\.guildId,\6\.colorRoleId\)\),(\i)=\(0,\i\.\i\)\(\6\?\.guildId,\i\)&&\(0,\i\.\i\)\(\6\),\[(\i),(\i)\]=(\i)\.useState\(!1\),)(\i)=\12\.useCallback\((\i)=>\{\11\(!0\),\7\?\.\(\14\)\},\[\7\]\),(\i)=\12\.useCallback\((\i)=>\{\11\(!1\),\8\?\.\(\16\)\},\[\8\]\),(\i=\(0,\i\.\i\)\(\{location:"BaseMessage"\}\)),/,
                replace: "$1_vcNR=$12.useRef(!1),_vcDR=$12.useRef(!1),_vcT=$12.useRef(0),_vcCl=$12.useEffect(()=>()=>clearTimeout(_vcT.current),[]),$13=$12.useCallback($14=>{if(_vcNR.current&&!_vcDR.current&&!_vcT.current)_vcT.current=setTimeout(()=>{_vcT.current=0;_vcDR.current=!0;$11(!0)},32);$7?.($14)},[$7]),$15=$12.useCallback($16=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}if(_vcDR.current){_vcDR.current=!1;$11(!1)}$8?.($16)},[$8]),$17,_vcSet=(_vcDR.current=$10||_vcDR.current,_vcNR.current=$4||$5||null!=$2||(null!=$3&&($9||$6?.displayNameStyles!=null||$6?.colorStrings?.secondaryColor!=null))),",
            },
        },

        // MessageHeader:
        // 1. Extract the inline avatar IIFE into a memoized child component so ANIMATE_CHAT_AVATAR state updates
        //    only re-render the avatar <img> instead of the entire MessageHeader, username, timestamps, and decorations
        // 2. Only subscribe to ANIMATE_CHAT_AVATAR when the author actually has an animated avatar, decoration, or override
        {
            find: "GuildRoleConnectionEligibilityStore",
            replacement: [
                {
                    match: /(let \i=(\i)\.memo\(function\(\i\)\{let\{message:\i,repliedMessage:\i,compact:\i=!1,renderPopout:\i,showTimestampOnHover:\i,roleIcon:\i,subscribeToGroupId:\i,hideTimestamp:\i,hideGuildTag:\i,className:\i,channel:\i,preview:\i\}=\i,.{0,420}?,\i=)function\((\i)\)\{(let\{props:\i,guildId:\i,handleRenderPopout:\i,showCommunicationDisabledStyles:\i=!1,className:\i\}=\3,.{0,1700}?return null!=\i&&null!=\i\?\(0,(\i)\.jsx\)\(.{0,520}?\):\(0,\5\.jsx\)\(.{0,220}?className:\i\}\)\}\))\}\((\{props:\i,guildId:\i\.guildId,handleRenderPopout:\i,showCommunicationDisabledStyles:\i\})\)/,
                    replace: "let _vcAv;$1(0,$5.jsx)(_vcAv??=(_vcAv=$2.memo(function($3){$4;return null})),$6)",
                },
                {
                    match: /(\{avatarSrc:(\i),avatarDecorationSrc:(\i),isAnimating:\i,eventHandlers:\i\}=\(0,\i\.A\)\(\{userId:(\i)\.author\.id,guildId:\i,size:\i,animateOnHover:null!=(\i)\?!\i:!\i,avatarDecorationOverride:(\i)\.avatarDecorationOverride,avatarOverride:\6\.avatarOverride\}\),.{0,700}?if\()(\i)\.useEffect\(\(\)=>\{if\(null!=\5\)return (\i\._)\.subscribeKeyed\((\i\.zOV\.ANIMATE_CHAT_AVATAR),`\$\{\5\}:\$\{\4\.author\.id\}`,(\i)\),(\(\)=>\{\8\.unsubscribeKeyed\(\9,`\$\{\5\}:\$\{\4\.author\.id\}`,\10\)\})\},\[\4\.author\.id,\5\]\)/,
                    replace: '$1$7.useEffect(()=>{let _vcCan=null!=$3||null!=$6.avatarDecorationOverride||null!=$6.avatarOverride||!!$4.author.avatar?.startsWith("a_")||!!$6.author?.guildMemberAvatar?.startsWith("a_")||("string"==typeof $2&&($2.includes("/a_")||$2.includes(".gif")||$2.includes("animated=true")));if(null!=$5&&_vcCan)return $8.subscribeKeyed($9,`${$5}:${$4.author.id}`,$10),$11},[$4.author.id,$5,$3,$2,$6.avatarDecorationOverride,$6.avatarOverride,$4.author.avatar,$6.author?.guildMemberAvatar])',
                },
            ],
        },

        // DM item (PrivateChannel): skip hovered setState on plain DMs, keep muted/ignored/blocked un-dimming
        // immediate (0ms), and debounce decorative-only Nitro animations (nameplate/DNS/avatar/deco/emoji) by 32ms
        {
            find: "PrivateChannel.renderAvatar:",
            replacement: [
                {
                    match: /(\{channel:\i,selected:(\i)=!1,user:(\i),activities:(\i),applicationStream:\i,voiceChannel:\i,isTyping:\i,status:\i,isMobile:\i,isVR:\i,nameplate:(\i),ref:\i,"aria-posinset":\i,"aria-setsize":\i\}=\i,\[(\i),\i\]=(\i)\.useState\(!1\),.{0,220}?\{avatarSrc:(\i),avatarDecorationSrc:(\i),eventHandlers:\i\}=\(0,\i\.A\)\(\{userId:\3\?\.id,size:\i\._3\.SIZE_32,animateOnHover:!\(\2\|\|\6\|\|\i\|\|\i\)\}\),)/,
                    replace: '$1_vcHov=$6,_vcSel=$2,_vcT=$7.useRef(0),_vcSt=$7.useRef(!1),_vcCl=$7.useEffect(()=>()=>clearTimeout(_vcT.current),[]),_vcNH=null!=$5||$3?.displayNameStyles!=null||(!$2&&(null!=$9||!!$3?.avatar?.startsWith("a_")||("string"==typeof $8&&($8.includes("/a_")||$8.includes(".gif")||$8.includes("animated=true")))))||!!$4?.some(_a=>_a?.emoji?.animated),',
                },
                {
                    match: /(\i=\((\i\|\|\i\|\|\i)\)&&!\(\i\|\|\i\),)/,
                    replace: "$1_vcImm=!_vcSel&&($2),",
                },
                {
                    match: /function (\i)\(\)\{(\i)\(!0\)\}function (\i)\(\)\{\2\(!1\)\}/,
                    replace: "function $1(){if(_vcImm){if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}_vcSt.current=!0;$2(!0)}else if(_vcNH&&!_vcHov&&!_vcSt.current&&!_vcT.current){_vcT.current=setTimeout(()=>{_vcT.current=0;_vcSt.current=!0;$2(!0)},32)}}function $3(){if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}if(_vcHov||_vcSt.current){_vcSt.current=!1;$2(!1)}}",
                },
            ],
        },

        // MemberListItem: skip hovered setState on plain members and debounce decorative-only Nitro animations
        // (nameplate, gradient role, displayNameStyles, animated avatar/decoration, animated emoji) by 32ms
        {
            find: '"QuestMembersListPopout"',
            replacement: [
                {
                    match: /(\{selected:(\i)=!1,colorString:\i,colorStrings:\i,colorRoleName:\i,isOwner:\i,ownerTooltipText:\i,lostPermissionTooltipText:\i,isTyping:\i=!1,nick:\i,user:(\i),currentUser:\i,activities:(\i),applicationStream:\i,status:\i,shouldAnimateStatus:\i=!1,isMobile:\i,isVR:\i,premiumSince:\i,channel:\i,guildId:(\i),className:\i,nameplate:(\i),hideClanTag:\i=!1,hideSubtext:(\i)=!1,.{0,260}?}=\i,)/,
                    replace: "$1_vcSel=$2,_vcUsr=$3,_vcAct=$4,_vcGid=$5,_vcNp=$6,_vcHS=$7,",
                },
                {
                    match: /(\[(\i),(\i)\]=(\i)\.useState\(!1\),.{0,300}?\{avatarDecorationSrc:(\i),avatarSrc:(\i),eventHandlers:\i\}=\(0,\i\.A\)\(\{userId:\i,size:\i\._3\.SIZE_32,animateOnHover:!\(\i\|\|\2\),guildId:\i\}\),\{onFocus:\i,\.\.\.\i\}=\i\?\?\{\},(\i)=\(0,\i\.\i\)\(\i,\i,\i\?\?null\),.{0,350}?)(\i)=\4\.useCallback\(\(\)=>\{\3\(!0\)\},\[\]\),(\i)=\4\.useCallback\(\(\)=>\{\3\(!1\)\},\[\]\),/,
                    replace: '$1_vcNR=$4.useRef(!1),_vcHR=$4.useRef(!1),_vcT=$4.useRef(0),_vcCl=$4.useEffect(()=>()=>clearTimeout(_vcT.current),[]),_vcSet=(_vcHR.current=$2||_vcHR.current,_vcNR.current=null!=_vcNp||null!=$7?.secondaryColor||(null==_vcGid&&_vcUsr?.displayNameStyles!=null)||(!_vcSel&&(null!=$5||!!_vcUsr?.avatar?.startsWith("a_")||("string"==typeof $6&&($6.includes("/a_")||$6.includes(".gif")||$6.includes("animated=true")))))||(!_vcHS&&!!_vcAct?.some(_a=>_a?.emoji?.animated))),$8=$4.useCallback(()=>{if(_vcNR.current&&!_vcHR.current&&!_vcT.current)_vcT.current=setTimeout(()=>{_vcT.current=0;_vcHR.current=!0;$3(!0)},32)},[]),$9=$4.useCallback(()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}if(_vcHR.current){_vcHR.current=!1;$3(!1)}},[]),',
                },
            ],
        },

        // Nameplate video:
        // 1. Render static <img> instead of a paused <video> when neither animate nor loop is active
        //    (visually identical to <video poster={staticImageUrl} preload="none">, eliminates 70+ GPU
        //    compositor layers and Overlap cascades on every PaintArtifactCompositor::Update)
        // 2. Render active nameplate animations onto a <canvas> via an off-DOM <video> + rVFC so Chromium's
        //    VideoConferenceMatcher never locks the window to 12.7fps (78.8ms) when 2+ nameplates play
        {
            find: /preload:"none",ref:\i,playsInline:!0/,
            replacement: [
                {
                    match: /(let\{nameplate:\i,className:\i,style:\i,animate:(\i),loop:(\i)\}=\i,\{staticImageUrl:\i,animatedImageUrl:\i,videoUrl:(\i)\}=\(0,\i\.\i\)\(\i\);if\(null==\i\)return null;if\(null!=)\4(\)return)/,
                    replace: "$1$4&&($2||$3)$5",
                },
                {
                    match: /function (\i)\((\i)\)\{let\{staticAsset:\i,animatedAsset:\i,animate:\i,loop:\i,className:\i,style:\i\}=\2,\i=\i\.useRef\(null\);return \i\.useEffect\(\(\)=>\{null!=\i\.current&&\(\i\|\|\i\?\i\.current\.play\(\)\?\.catch\(\i=>\{if\(!\(\i instanceof DOMException&&"AbortError"===\i\.name\)\)throw \i\}\):\i\.current\.pause\(\)\)\},\[\i,\i\]\),\(0,(\i)\.jsx\)\("div",\{className:(\i\.\i),style:\i,children:\(0,\3\.jsx\)\(\i\.\i,\{src:\i,poster:\i,preload:"none",ref:\i,playsInline:!0,loop:\i,controls:!1,className:\i,tabIndex:-1\}\)\}\)\}/,
                    replace: "function $1($2){return(0,$3.jsx)($self.NameplateCanvasVideo,{...$2,containerClassName:$4})}",
                },
            ],
        },

        // useAvatar: skip hover setState on static avatars and debounce animated avatar hover by 32ms
        {
            find: /showPending:\i=!1,animateOnHover:\i=!1,avatarOverride:\i\}/,
            replacement: {
                match: /(\{user:(\i),guildId:\i,size:\i,showPending:(\i)=!1,animateOnHover:\i=!1,avatarOverride:(\i)\}=\i,\{onMouseEnter:(\i),onMouseLeave:(\i),shouldAnimate:\i\}=\(0,\i\.A\)\(\i\),\{pendingAvatar:(\i)\}=\(0,\i\.A\)\(\{guildId:.{0,260}?,(\i)=\(0,\i\.bG\)\(\[\i\.Ay\],\(\)=>null!=\i&&null!=\2\?\i\.Ay\.getMember\(\i,\2\.id\):null\);)(return\{avatarSrc:(\i)\.useMemo\(.{0,120}?\),isAvatarAnimating:\i,eventHandlers:)\{onMouseEnter:\5,onMouseLeave:\6\}/,
                replace: '$1let _vcCan=$10.useRef(!1),_vcHov=$10.useRef(!1),_vcT=$10.useRef(0);_vcCan.current=!!$2?.avatar?.startsWith("a_")||!!$8?.avatar?.startsWith("a_")||null!=$4||($3&&null!=$7);$10.useEffect(()=>()=>clearTimeout(_vcT.current),[]);let _vcEn=$10.useCallback(()=>{if(_vcCan.current&&!_vcHov.current&&!_vcT.current)_vcT.current=setTimeout(()=>{_vcT.current=0;_vcHov.current=!0;$5()},32)},[$5]),_vcLv=$10.useCallback(()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}if(_vcHov.current){_vcHov.current=!1;$6()}},[$6]);$9{onMouseEnter:_vcEn,onMouseLeave:_vcLv}',
            },
        },

        // useAvatarDecoration: skip hover setState without a decoration and debounce decoration hover by 32ms
        {
            find: /avatarDecorationOverride:\i,onlyAnimateOnHoverOrFocus:\i=!1\}/,
            replacement: {
                match: /return(\{avatarPlaceholderSrc:\i,avatarDecorationSrc:(\i),isAvatarDecorationAnimating:\i,eventHandlers:)\{onMouseEnter:(\i)\.useCallback\(\(\)=>(\i)\(!0\),\[\]\),onMouseLeave:\3\.useCallback\(\(\)=>\4\(!1\),\[\]\)\}/,
                replace: "let _vcHD=$3.useRef(!1),_vcHV=$3.useRef(!1),_vcT=$3.useRef(0);_vcHD.current=null!=$2;$3.useEffect(()=>()=>clearTimeout(_vcT.current),[]);return$1{onMouseEnter:$3.useCallback(()=>{if(_vcHD.current&&!_vcHV.current&&!_vcT.current)_vcT.current=setTimeout(()=>{_vcT.current=0;_vcHV.current=!0;$4(!0)},32)},[]),onMouseLeave:$3.useCallback(()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}if(_vcHV.current){_vcHV.current=!1;$4(!1)}},[])}",
            },
        },

        // GuildPill: expose marker classes so non-animated guild/folder pills animate via pure CSS :hover
        // and use 2D translateX instead of translateZ(0) to avoid 68+ GPU compositor layers in the sidebar
        {
            find: /selected:\i=!1,hovered:\i=!1,unread:\i=!1,disabled:\i=!1,className:\i,overlay:\i=!1,size:\i="medium"/,
            replacement: {
                match: /(\{selected:(\i)=!1,hovered:\i=!1,unread:\i=!1,disabled:(\i)=!1,className:\i,overlay:\i=!1,size:(\i)="medium"\}=\i;.{0,160}?\[\i\.\i\]:"small"===\4)(\}\),"aria-hidden":!0,children:\(0,\i\.jsx\)\("span",\{className:\i\(\)\(\i\.\i,\{\[\i\.\i\]:(\i),\[\i\.\i\]:\i,\[\i\.\i\]:\2)(\}\)\}\)\})/,
                replace: '$1,"vc-pill-sm":"small"===$4$5,"vc-pill-2d":!0,"vc-pill-vis":$6,"vc-pill-item":!$2&&!$3$7',
            },
        },

        // GuildItem & GuildTooltip:
        // 1. Skip GuildItem hover setState when guild has no animated a_ icon (pill & icon hover are pure CSS)
        // 2. Bypass GuildTooltip's redundant shouldRenderRichContent useState (saves 2 commits per hover; closed tooltips already return null)
        // 3. O(1) gate on GuildTooltip's voice/stage/stream/activity/mute block so quiet guilds skip 10 Flux subscriptions & 4 affinity sorts
        {
            find: '"GuildTooltip"',
            replacement: [
                {
                    match: /(\{guildNode:\i,setRef:\i,onDragStart:\i,onDragEnd:\i,route:\i,guild:(\i),animatable:(\i),selected:\i=!1,unread:\i=!1,.{0,1100}?\[(\i),(\i)\]=\i\.useState\(!1\),\i=!(\i)&&\4,.{0,1500}?)function (\i)\(\)\{\6\|\|\5\(!0\)\}function (\i)\(\)\{\6\|\|\5\(!1\)\}/,
                    replace: '$1function $7(){!$6&&$3&&$2?.icon?.startsWith("a_")&&$5(!0)}function $8(){$4&&$5(!1)}',
                },
                {
                    match: /(\(0,\i\.jsx\)\(\i\.A,\{overlay:!0,hovered:!(\i)&&\i,selected:!\2&&\i,unread:!\2&&\i)(\}\),\(0,\i\.jsx\)\(\i,\{guild:\i,disabled:(\i),isDragging:\2,)/,
                    replace: '$1,className:!$2&&!$4?"vc-pill-hover":void 0$3',
                },
                {
                    match: /function (\i)\((\i)\)\{let\{guild:(\i),disabled:(\i)=!1,children:(\i)\}=\2,\{shouldRenderRichContent:(\i),handleTooltipShow:(\i),handleTooltipHide:(\i)\}=\i\("GuildTooltip"\),(\i)=(\i)\.useMemo\(\(\)=>\4\?null:(\(0,\i\.jsx\)\(\i\.E,\{variant:"body-md\/semibold",color:"text-default",className:\i\.\i,children:)\6\?(\(0,\i\.jsx\)\(\i,\{guild:\3\}\)):\3\.name\}\),\[\4,\3,\6\]\);return(\(0,\i\.jsx\)\(\i\.m,\{__unsupportedReactNodeAsText:\9),onTooltipShow:\7,onTooltipHide:\8,(hideOnClick:!0,spacing:12,position:"right",asContainer:!0,children:\5\}\)\})/,
                    replace: "function $1($2){let{guild:$3,disabled:$4=!1,children:$5}=$2,$9=$10.useMemo(()=>$4?null:$11$12}),[$4,$3]);return$13,$14",
                },
                {
                    match: /function (\i)\((\i)\)(\{let .{0,100}?\{guild:(\i)\}=\2,\i=\4\.id,.{0,150}?\(0,(\i)\.yK\)\(\[\i\.A,\i\.A,(\i\.Ay)\],.{0,350}?\(0,\5\.bG\)\(\[(\i\.Ay)\],\(\)=>\7\.getVoiceStates\(.{0,750}?\(0,\5\.yK\)\(\[(\i\.A),\6\],.{0,260}?\(0,\5\.yK\)\(\[(\i\.Ay),\i\.A\],.{0,2200}?return\(0,(\i)\.jsxs\)\(\10\.Fragment,.{0,220}?\]\}\)\})/,
                    replace: "function _vcIyIn($2)$3function $1($2){let _vcL=$2.guild.id,_vcH=(0,$5.bG)([$6,$7,$8,$9],()=>{if($6.isMuted(_vcL))return!0;let _vs=$7.getVoiceStates(_vcL);for(let _k in _vs)return!0;if($9.getEmbeddedActivitiesForGuild(_vcL).length>0)return!0;let _st=$8.getAllApplicationStreams();for(let _i=0;_i<_st.length;_i++)if(_st[_i].guildId===_vcL)return!0;return!1},[_vcL]);return _vcH?(0,$10.jsx)(_vcIyIn,$2):null}",
                },
            ],
        },

        // FolderItem: use pure CSS pill hover and skip hover setState when collapsed folder has no animated mini guild icons
        {
            find: "guild-folder-media-badge",
            replacement: [
                {
                    match: /(\(0,\i\.jsx\)\(\i\.A,\{overlay:!0,disabled:(\i)\|\|(\i)&&null==(\i),hovered:\i,selected:\i,unread:\i)(\}\),\(0,\i\.jsx\)\(\i\.A,\{text:\i,disabled:(\i),)/,
                    replace: '$1,className:!$2&&!$6&&!($3&&null==$4)?"vc-pill-hover":void 0$5',
                },
                {
                    match: /(\{folderNode:(\i),expanded:(\i),sorting:(\i),.{0,380}?\[(\i),(\i)\]=(\i)\.useState\(!1\),)(\i)=\7\.useCallback\(\(\)=>\{\4\|\|\6\(!0\),(\i)\?\.\(!0\)\},\[\4,\9\]\),(\i)=\7\.useCallback\(\(\)=>\{\4\|\|\6\(!1\),\9\?\.\(!1\)\},\[\4,\9\]\),/,
                    replace: '$1_vcH=$7.useRef(!1),$8=$7.useCallback(()=>{if(!$4&&!$3&&$2.children.slice(0,4).some(_c=>Vencord.Webpack.Common.GuildStore?.getGuild(_c.id)?.icon?.startsWith("a_"))){_vcH.current=!0;$6(!0)}},[$4,$3,$2]),$10=$7.useCallback(()=>{if(_vcH.current){_vcH.current=!1;$6(!1)}},[]),',
                },
            ],
        },

        // VoiceChannel: skip hovered setState unless connected or showing a voice channel subtitle
        {
            find: "handleVoiceStatusClick=",
            replacement: {
                match: /handleMouseEnter=\(\)=>\{this\.setState\(\{hovered:!0\}\)\};handleMouseLeave=\(\)=>\{this\.setState\(\{hovered:!1\}\)\};/,
                replace: "handleMouseEnter=()=>{(this.props.connected||null!=this.props.subtitle)&&this.setState({hovered:!0})};handleMouseLeave=()=>{this.state.hovered&&this.setState({hovered:!1})};",
            },
        },

        // LiveAnnouncer (react-aria / Discord a11y): appendChild instead of prepend on document.body/dialog roots
        // Prepending at index 0 of document.body invalidates sibling/first-child selectors across all 10,000+ DOM nodes
        // (~145ms UpdateLayoutTree on open AND ~145ms on close of settings, quick switcher, inbox, modals)
        {
            find: "this.parentNode.prepend(this.node)",
            replacement: [
                {
                    match: /move\((\i)=null\)\{this\.node&&\(this\.parentNode=null!=\1\?\1:document\.body,this\.parentNode\.prepend\(this\.node\)\)\}/,
                    replace: "move($1=null){if(this.node){let _vcP=null!=$1?$1:document.body;if(this.node.parentNode!==_vcP){this.parentNode=_vcP;_vcP.appendChild(this.node)}}}",
                },
                {
                    match: /this\.parentNode\.prepend\(this\.node\)/,
                    replace: "this.parentNode.appendChild(this.node)",
                },
            ],
        },
        {
            find: "document.body.prepend(this.node)",
            replacement: {
                match: /document\.body\.prepend\(this\.node\)/,
                replace: "document.body.appendChild(this.node)",
            },
        },

        // NowPlayingStore: eliminate O(N^2) and per-batch object-spread cloning on PRESENCE_UPDATES /
        // CONNECTION_OPEN_SUPPLEMENTAL / PRESENCES_REPLACE via lazy clone-on-read on store getters
        // (saves 22ms+ CPU per presence storm & eliminates MajorGC stalls while keeping exact reference semantics)
        {
            find: 'displayName="NowPlayingStore"',
            replacement: [
                {
                    match: /let (\i)=!1,(\i)=\{\},(\i)=\{\};function (\i)\(\i\)\{let \i=!1;return \i\.forEach\(\i=>\{\i=!1!==(\i)\(\i\)\|\|\i\}\),\i\}function (\i)\(\i\)\{let \i=\3\[\i\];if\(null==\i\)return!1;let \i=\i\.gameId;return null!=\2\[\i\]&&\(\2=\{\.\.\.\2\},delete \2\[\i\]\[\i\],0===Object\.values\(\2\[\i\]\)\.length&&delete \2\[\i\]\),\3=\{\.\.\.\3\},delete \3\[\i\],!0\}function \5\(\i\)\{let\{user:\i,activities:\i\}=\i;if\(null==\i\)return!1;let \i=\i\.filter\(\i=>\i\.type!==(\i\.\$\.CUSTOM_STATUS)&&!(\(0,\i\.\$_\))\(\i\)\);if\(0===\i\.length\)return \6\(\i\.id\);let \i=!1;return \i\.forEach\(\i=>\{\(function\(\i,\i\)\{let \i=(\(0,\i\.\i\))\(\i\);if\(null==\i\)return \6\(\i\.id\);let \i=\3\[\i\.id\];null!=\i&&\i\.gameId!==\i&&\6\(\i\.id\);let \i=\i\.timestamps\?\.start\?\?Date\.now\(\),\i=\{userId:\i\.id,activity:\i,startedPlaying:\i\};return \2=\{\.\.\.\2,\[\i\]:\{\.\.\.\2\[\i\],\[\i\.userId\]:\i\}\},\3=\{\.\.\.\3,\[\i\.userId\]:\{gameId:\i,startedPlaying:\i\.startedPlaying\}\},!0\}\)\(\i,\i\)&&\(\i=!0\)\}\),\i\}/,
                    replace: "let $1=!1,$2={},$3={},_vcDG=!1,_vcDE=!1,_vcDK=new Set;function _vcEmp(_o){for(let _k in _o)return!1;return!0}function $4(_arr){let _ch=!1;for(let _i=0;_i<_arr.length;_i++){if(!1!==$5(_arr[_i]))_ch=!0}return _ch}function $6(_uid){let _u=$3[_uid];if(null==_u)return!1;let _g=_u.gameId;if(null!=$2[_g]){delete $2[_g][_uid];if(_vcEmp($2[_g])){delete $2[_g];_vcDK.delete(_g)}else{_vcDK.add(_g)}_vcDG=!0}delete $3[_uid];_vcDE=!0;return!0}function $5(_p){let{user:_usr,activities:_acts}=_p;if(null==_usr)return!1;let _ch=!1,_has=!1;if(null!=_acts&&_acts.length>0){for(let _i=0;_i<_acts.length;_i++){let _a=_acts[_i];if(_a.type===$7||$8(_a))continue;_has=!0;let _g=$9(_a);if(null==_g){if($6(_usr.id))_ch=!0;continue}let _pr=$3[_usr.id];if(null!=_pr&&_pr.gameId!==_g)$6(_usr.id);let _st=_a.timestamps?.start??Date.now(),_en={userId:_usr.id,activity:_a,startedPlaying:_st};if(null==$2[_g])$2[_g]={};$2[_g][_usr.id]=_en;$3[_usr.id]={gameId:_g,startedPlaying:_st};_vcDG=!0;_vcDE=!0;_vcDK.add(_g);_ch=!0}}return _has?_ch:$6(_usr.id)}",
                },
                {
                    match: /get games\(\)\{return (\i)\}get usersPlaying\(\)\{return (\i)\}get gameIds\(\)\{return Object\.keys\(\1\)\}getNowPlaying\((\i)\)\{return \1\[\3\]\}/,
                    replace: "get games(){if(_vcDG){$1={...$1};_vcDG=!1}return $1}get usersPlaying(){return $2}get gameIds(){return Object.keys($1)}getNowPlaying($3){if(_vcDK.has($3)){if(null!=$1[$3])$1[$3]={...$1[$3]};_vcDK.delete($3)}return $1[$3]}",
                },
                {
                    match: /PRESENCE_UPDATES:function\((\i)\)\{let\{updates:(\i)\}=\1;return \2\.map\(\i=>\i\(\i\)\)\.some\(\i=>\i\)\},PRESENCES_REPLACE:function\((\i)\)\{let\{presences:(\i)\}=\3;return (\i)\(\4\)\}/,
                    replace: "PRESENCE_UPDATES:function($1){let{updates:$2}=$1;return $5($2)},PRESENCES_REPLACE:function($3){let{presences:$4}=$3;return $5($4)}",
                },
            ],
        },

        // ApplicationStreamingStore: maintain a lazy O(1) channelId -> Stream[] index and cached
        // permission-filtered stream list invalidated on VOICE_STATE_UPDATES / PermissionStore /
        // CONNECTION_OPEN / OVERLAY_INITIALIZE (eliminates O(150+) full-guild scans + canBasicChannel
        // checks on every channel/popout/guild render)
        {
            find: 'displayName="ApplicationStreamingStore"',
            replacement: [
                {
                    match: /function (\i)\(\)\{(\i=new Map,(\i)=\{\},\i=\{\},\i=\{\},\i=new Map)\}/,
                    replace: "let _vcAll=null,_vcByCh=null;function _vcInv(){_vcAll=null;_vcByCh=null}function _vcBuild(_k){if(null!=_vcAll)return;let _a=[],_m=new Map;for(let _u in $3){let _g=$3[_u];for(let _gid in _g){let _s=_g[_gid];if(null!=_s&&_k(_s.streamType,_s.channelId)){_a.push(_s);let _c=_m.get(_s.channelId);if(null==_c)_m.set(_s.channelId,[_s]);else _c.push(_s)}}}_vcAll=_a;_vcByCh=_m}function $1(){$2;_vcInv()}",
                },
                {
                    match: /initialize\((\i)\)\{this\.syncWith\(\[(\i\.A)\],\(\)=>!0\)/,
                    replace: "initialize($1){this.syncWith([$2],()=>(_vcInv(),!0))",
                },
                {
                    match: /getAllApplicationStreams\(\)\{return(\(0,\i\.A\)\(\i\.Ay\))\?\i\(\)\.filter\(\i=>null!=\i&&(\i)\(\i\.streamType,\i\.channelId\)\):\[\]\}getAllApplicationStreamsForChannel\((\i)\)\{return\1\?\i\(\)\.filter\(\i=>null!=\i&&\i\.channelId===\3&&\2\(\i\.streamType,\i\.channelId\)\):\[\]\}/,
                    replace: "getAllApplicationStreams(){return $1?(_vcBuild($2),_vcAll.slice()):[]}getAllApplicationStreamsForChannel($3){if(!$1)return[];_vcBuild($2);let _c=_vcByCh.get($3);return null!=_c?_c.slice():[]}",
                },
                {
                    match: /(OVERLAY_INITIALIZE:function\(\i\)\{let\{applicationStreamState:\i\}=\i;\i=\i\.streamsByUserAndGuild,\i=new Map\(\i\.activeStreams\),\i=\i\.rtcStreams,\i=\i\.streamerActiveStreamMetadatas,\i=new Map)(\})/,
                    replace: "$1,_vcInv()$2",
                },
                {
                    match: /(VOICE_STATE_UPDATES:function\(\i\)\{let\{voiceStates:(\i)\}=\i;return )(\2\.reduce\(.{0,700}?,!1\))(\},STREAM_WATCH:)/,
                    replace: "$1($3&&(_vcInv(),!0))$4",
                },
            ],
        },

        // topOffsetsBySurface (335144): Guard Zustand setState against identical offset values
        // to avoid redundant subscriber notifications. (Discord removed the redundant synchronous
        // getBoundingClientRect() call before ResizeObserver.observe() upstream.)
        {
            find: "topOffsetsBySurface:new Map",
            replacement: {
                match: /function (\i)\((\i),(\i),(\i)\)\{(\i)\.setState\((\i)=>\{let (\i)=new Map\(\6\.topOffsetsBySurface\.get\(\2\)\);null==\4\?\7\.delete\(\3\):\7\.set\(\3,\4\);let (\i)=new Map\(\6\.topOffsetsBySurface\);return \8\.set\(\2,\7\),\{topOffsetsBySurface:\8\}\}\)\}/,
                replace: "function $1($2,$3,$4){$5.setState($6=>{let _vcP=$6.topOffsetsBySurface.get($2);if(null==$4){if(null==_vcP||!_vcP.has($3))return $6}else if(null!=_vcP&&_vcP.get($3)===$4)return $6;let $7=new Map(_vcP);null==$4?$7.delete($3):$7.set($3,$4);let $8=new Map($6.topOffsetsBySurface);return $8.set($2,$7),{topOffsetsBySurface:$8}})}",
            },
        },

        // useResizeObserver (535185): ResizeObserver.observe(el) (via 238040.wB) already delivers an
        // initial ResizeObserverEntry after Chromium's single layout pass before paint. Calling t(l(n))
        // synchronously inside useLayoutEffect (fireOnMount) forced getBoundingClientRect + getComputedStyle
        // (~12.6ms forced synchronous layout on video/media embeds during every DM/channel switch).
        {
            find: /fireOnMount:\i=!1,fireOnDepsChange:\i=!1/,
            replacement: {
                match: /(\(0,\i\.u5\)\(\(\)=>\{let (\i)=\i\.current;\i&&\i&&null!=\2&&)\(\i\(\i\(\2\)\),(setImmediate\(\(\)=>\{\i\.current=!0\}\))\)\}\)/,
                replace: "$1$3})",
            },
        },

        // useStateFromStores (164636):
        // Called thousands of times per channel/DM/guild switch across Discord and all plugins.
        // 1. Update ref fields synchronously in render instead of scheduling an extra no-deps useInsertionEffect
        //    on every mount & re-render (eliminates ~50% of all Flux hook effects app-wide)
        // 2. Replace useState(null)+c({}) with zero-allocation useReducer(_vcInc, 0)
        // 3. Fast-path single-store subscriptions (90%+ of calls) directly via addReactChangeListener without
        //    allocating StoreListener (a.r), forEach callbacks, or redundant changeSentinel checks
        {
            find: "Consumers of `useStateFromStores`",
            replacement: {
                match: /function (\i)\((\i),(\i),(\i)\)\{let (\i)=arguments\.length>3&&void 0!==arguments\[3\]\?arguments\[3\]:(\i),(\i)=\(0,(\i)\.useRef\)\(null\);null==\7\.current&&\(\7\.current=\{stores:\2,areStatesEqual:\5,getStateFromStores:\3,prevDeps:void 0,state:void 0\}\);let (\i)=\7\.current,(\i)=\9\.state;if\(null==\4\|\|!\(0,(\i)\.v\)\(\4,\9\.prevDeps\)\)\{let \i;\i=\3\(\),null!=\10&&\5\(\10,\i\)\|\|\(\10=\i\)\}\(0,\8\.useInsertionEffect\)\(\(\)=>\{\9\.getStateFromStores=\3,\9\.prevDeps=\4,\9\.state=\10\}\);let\[,(\i)\]=\(0,\8\.useState\)\(null\);return\(0,\8\.useInsertionEffect\)\(\(\)=>\{let \i=new (\i)\.r\(\2,function\(\)\{let \i;\i=\9\.getStateFromStores\(\),\5\(\9\.state,\i\)\|\|\(\9\.state=\i,\12\(\{\}\)\)\}\);return \i\.attach\("useStateFromStores"\),\(\)=>\i\.detach\(\)\},\[\]\),\10\}/,
                replace: 'function _vcInc(n){return n+1}function _vcEqA(a,b){if(a===b)return!0;if(null==b||a.length!==b.length)return!1;for(let k=0;k<a.length;k++)if(a[k]!==b[k])return!1;return!0}function $1($2,$3,$4){let $5=arguments.length>3&&void 0!==arguments[3]?arguments[3]:$6,$7=(0,$8.useRef)(null),[,$12]=(0,$8.useReducer)(_vcInc,0),$9=$7.current;if(null===$9){$9={stores:$2,areStatesEqual:$5,getStateFromStores:$3,prevDeps:$4,state:$3(),c:$12};$7.current=$9}else{$9.getStateFromStores=$3;if(null==$4||!_vcEqA($4,$9.prevDeps)){let _v=$3();null!=$9.state&&$5($9.state,_v)||($9.state=_v);$9.prevDeps=$4}}return(0,$8.useInsertionEffect)(()=>{let _st=$9.stores,_len=_st.length;if(1===_len){let _s0=_st[0];if(null==_s0)throw Error("useStateFromStores tried to load a non-existent store. Either it isn\'t defined or there is a circular dependency. Loaded 0 stores before error.");let _cb=()=>{let _v=$9.getStateFromStores();$9.areStatesEqual($9.state,_v)||($9.state=_v,$9.c())};return _s0.addReactChangeListener(_cb),()=>_s0.removeReactChangeListener(_cb)}let _t=new $13.r(_st,function(){let _v=$9.getStateFromStores();$9.areStatesEqual($9.state,_v)||($9.state=_v,$9.c())});return _t.attach("useStateFromStores"),()=>_t.detach()},[]),$9.state}',
            },
        },

        // shallowEqual helpers (52133): replace Object.keys() allocations and Array.every() closures
        // with zero-allocation loops (hot path in useStateFromStoresObject / useStateFromStoresArray)
        {
            find: "shouldWarnLargeObjects",
            replacement: {
                match: /A:function\((\i),(\i),(\i)\)\{let\{shouldWarnLargeObjects:\i,logCallback:\i\}=arguments\.length>3&&void 0!==arguments\[3\]\?arguments\[3\]:\i;if\(\1===\2\)return!0;if\(void 0===\1\|\|void 0===\2\)return \1===\2;let \i=Object\.keys\(\1\),\i=Object\.keys\(\2\);if\(\i\.length!==\i\.length\)return!1;for\(let \i=0;\i<\i\.length;\i\+\+\)\{let \i=\i\[\i\];if\(\1\[\i\]!==\2\[\i\]&&\(null==\3\|\|!\3\.includes\(\i\)\)\)return!1\}return!0\},v:function\((\i),(\i)\)\{let\{logCallback:\i,shouldWarnLargeObjects:\i\}=arguments\.length>2&&void 0!==arguments\[2\]\?arguments\[2\]:\i;return null!=\5&&\4\.length===\5\.length&&\4\.every\(\(\i,\i\)=>\5\[\i\]===\i\)\}/,
                replace: "A:function($1,$2,$3){if($1===$2)return!0;if(null==$1||null==$2)return $1===$2;let _c1=0,_c2=0;for(let _k in $1){if(Object.prototype.hasOwnProperty.call($1,_k)){_c1++;if(!Object.prototype.hasOwnProperty.call($2,_k))return!1;if($1[_k]!==$2[_k]&&(null==$3||!$3.includes(_k)))return!1}}for(let _k in $2){if(Object.prototype.hasOwnProperty.call($2,_k))_c2++}return _c1===_c2},v:function($4,$5){if($4===$5)return!0;if(null==$5||$4.length!==$5.length)return!1;for(let _k=0;_k<$4.length;_k++)if($4[_k]!==$5[_k])return!1;return!0}",
            },
        },

        // useToken (602853 + 756790):
        // Collapse 2 AccessibilityStore subscriptions + 2 identical experiment useConfig subscriptions into
        // 1 useStateFromStores + 1 useConfig, and WeakMap-memoize token.resolve() results per theme/saturation/density.
        {
            find: '"2025-04-desktop-refresh-fast-follows"',
            replacement: {
                match: /(k5:function\((\i)\)\{return (\i)\.useConfig\(\{location:\2\}\)\.darkerGuildListBackground\},)/,
                replace: "_vcCfg:function($2){return $3.useConfig({location:$2})},$1",
            },
        },
        {
            find: "Unknown theme ",
            replacement: {
                match: /(\i)\.d\((\i),\{\},\{(\i):function\((\i),(\i)\)\{let\{theme:(\i),density:(\i)\}=\(0,(\i)\.wR\)\(\),(\i)=\(0,(\i)\.bG\)\(\[(\i)\.Ay\],\(\)=>\11\.Ay\.saturation\),(\i)=\(0,\10\.bG\)\(\[\11\.Ay\],\(\)=>\11\.Ay\.isHighContrastModeEnabled\),(\i)=\(0,(\i)\.qK\)\("useToken"\),(\i)=\(0,\14\.k5\)\("useToken"\),(\i)=\(0,\14\.lV\)\("useToken"\),(\i)=\[\];\13&&\17\.push\("refresh-fast-follow-avatars"\),\15&&\17\.push\("refresh-fast-follow-guild-bg"\),\16&&\17\.push\("refresh-fast-follow-distinct-borders"\);let (\i)=\5\?\?\6;return\(0,(\i)\.Q\)\(\18\)\|\|(\i)\.has\(\18\)\|\|\(\20\.add\(\18\),(\i)\.warn\(`Unknown theme \$\{JSON\.stringify\(\18\)\}, using the default dark theme`\)\),\4\.resolve\(\{theme:\18,saturation:\9,enabledExperiments:\17,density:\7,highContrastModeEnabled:\12\}\)\}\}\)/,
                replace: 'let _vcTC=new WeakMap;$1.d($2,{},{$3:function($4,$5){let{theme:$6,density:$7}=(0,$8.wR)(),[$9,$12]=(0,$10.yK)([$11.Ay],()=>[$11.Ay.saturation,$11.Ay.isHighContrastModeEnabled]),$13=(0,$14.qK)("useToken"),_vcC=$14._vcCfg?$14._vcCfg("useToken"):null,$15=_vcC?_vcC.darkerGuildListBackground:(0,$14.k5)("useToken"),$16=_vcC?_vcC.distinctBorders:(0,$14.lV)("useToken"),$18=$5??$6,_vcM=_vcTC.get($4),_vcK=`${$18}|${$9}|${$7}|${$12?1:0}|${$13?1:0}|${$15?1:0}|${$16?1:0}`;if(null!=_vcM){let _vcH=_vcM.get(_vcK);if(void 0!==_vcH)return _vcH}else{_vcM=new Map;_vcTC.set($4,_vcM)}let $17=[];$13&&$17.push("refresh-fast-follow-avatars"),$15&&$17.push("refresh-fast-follow-guild-bg"),$16&&$17.push("refresh-fast-follow-distinct-borders");(0,$19.Q)($18)||$20.has($18)||($20.add($18),$21.warn(`Unknown theme ${JSON.stringify($18)}, using the default dark theme`));let _vcR=$4.resolve({theme:$18,saturation:$9,enabledExperiments:$17,density:$7,highContrastModeEnabled:$12});return _vcM.size>=64&&_vcM.clear(),_vcM.set(_vcK,_vcR),_vcR}})',
            },
        },

        // UserNameWithEffects (16371 + 73392):
        // Consolidate 6 redundant AccessibilityStore subscriptions into 2 (plus useToken's 1) and cache
        // chroma-js contrast adjustment & HSL derivation results in bounded module-level Maps.
        {
            find: 'location:"useDisplayNameStylesFont"',
            replacement: {
                match: /(a:function\((\i)\)\{let\{displayNameStyles:(\i),compensateForSafari:(\i)=!0\}=\2;if\(!\(0,\i\.W\)\(\{location:"useDisplayNameStylesFont"\}\)\|\|null==\3\)return"";let (\i)=(\i)\(\3\.fontId\);return""===\5\.className\?"":(\i)\(\)\((\i)\.(\i),\5\.className,\{\[\8\.(\i)\]:\4&&\(0,(\i)\.(\i)\)\(\)\}\)\},)/,
                replace: '_vcCls:function($3,$4=!0){if(null==$3)return"";let $5=$6($3.fontId);return""===$5.className?"":$7()($8.$9,$5.className,{[$8.$10]:$4&&(0,$11.$12)()})},$1',
            },
        },
        {
            find: "--custom-display-name-styles-prism-cycle",
            replacement: [
                {
                    match: /(let (\i)=\[\i\.x\.CHERRY_BOMB,\i\.x\.CHICLE\],(\i)=(\i)\.memo\(function\((\i)\)\{let\{userName:(\i),displayNameStyles:(\i),effectDisplayType:(\i)=(\i)\.G\.STATIC,inProfile:(\i)=!1,textClassName:(\i),loop:(\i)=!1,shouldWrap:(\i)=!1,boldFontOpacity:(\i)=1,shouldUnderlineOnHover:(\i)=!1,appendedInlineContent:(\i),textVariant:(\i)\}=\5,)(\i)=\(0,(\i)\.a\)\(\{displayNameStyles:\7\}\),\{useReducedMotion:(\i)\}=\(0,(\i)\.cf\)\(\[(\i)\.Ay\],\(\)=>\(\{useReducedMotion:\22\.Ay\.useReducedMotion\}\)\),(\i)=\(0,(\i)\.W\)\(\{location:"UserNameWithEffects"\}\),(\i)=\(0,(\i)\.r\)\((\i)\.A\.colors\.BACKGROUND_BASE_LOW\)\.hex\(\),(\i)=\7\?\.effectId\?\?(\i)\.z\.SOLID,(\i)=\(0,(\i)\.O\)\(\6\),(\i)=\(0,(\i)\.CR\)\(\30,\28===\29\.z\.TOON\?(\i)\.Zg:void 0\),(\i)=function\((\i)\)\{let\{displayNameStyles:(\i),backgroundColor:(\i)\}=\36,(\i)=\(0,\21\.bG\)\(\[\22\.Ay\],\(\)=>\22\.Ay\.desaturateUserColors\?\22\.Ay\.saturation:1\),(\i)=\37\?\.effectId\?\?\29\.z\.SOLID,(\i)=\(0,(\i)\._\)\(\40\);return \4\.useMemo\(\(\)=>null==\37\?\[\]:\37\.colors\.filter\((\i)\.fF\)\.map\((\i)=>\(0,(\i)\.lZ\)\(\{foreground:(\i)\(\)\(\44\),background:\40===\29\.z\.TOON\?\46\(\)\("#333"\):\46\(\)\(\38\),ratio:\41\.minContrastRatio,saturationFactor:\39\}\)\.hex\(\)\),\[\37,\40,\41\.minContrastRatio,\39,\38\]\)\}\(\{displayNameStyles:\23\?\7:null,backgroundColor:\25\}\);/,
                    replace: 'let _vcCC=new Map,_vcHC=new Map;function _vcAdj(_c,_bg,_rat,_sat,_y,_O){let _k=`${_c}|${_bg}|${_rat}|${_sat}`,_h=_vcCC.get(_k);if(void 0!==_h)return _h;let _v=(0,_y.lZ)({foreground:_O()(_c),background:_O()(_bg),ratio:_rat,saturationFactor:_sat}).hex();return _vcCC.size>=512&&_vcCC.clear(),_vcCC.set(_k,_v),_v}$1$23=(0,$24.W)({location:"UserNameWithEffects"}),$18=$19._vcCls?($23?$19._vcCls($7):""):(0,$19.a)({displayNameStyles:$7}),[$20,_vcDS]=(0,$21.yK)([$22.Ay],()=>[$22.Ay.useReducedMotion,$22.Ay.desaturateUserColors?$22.Ay.saturation:1]),$25=(0,$26.r)($27.A.colors.BACKGROUND_BASE_LOW).hex(),$28=$7?.effectId??$29.z.SOLID,$30=(0,$31.O)($6),$32=(0,$33.CR)($30,$28===$29.z.TOON?$34.Zg:void 0),$35=$4.useMemo(()=>{if(!$23||null==$7)return[];let _rat=$28===$29.z.GRADIENT||$28===$29.z.GLOW||$28===$29.z.PRISM?2.5:3,_bg=$28===$29.z.TOON?"#333":$25;return $7.colors.filter($43.fF).map(_c=>_vcAdj(_c,_bg,_rat,_vcDS,$45,$46))},[$23,$7,$28,$25,_vcDS]);',
                },
                {
                    match: /function\((\i)\)\{let\{main:(\i),light1:(\i),light2:(\i),dark1:(\i),dark2:(\i),toonStroke:(\i),neonStroke:(\i)\}=\(0,(\i)\.\$0\)\(\1\);return\{\[(\i)\]:\2,"--custom-display-name-styles-light-1-color":\3,"--custom-display-name-styles-light-2-color":\4,"--custom-display-name-styles-dark-1-color":\5,"--custom-display-name-styles-dark-2-color":\6,"--custom-display-name-styles-toon-stroke-color":\7,"--custom-display-name-styles-neon-stroke-color":\8\}\}\((\i)\[0\]\)/,
                    replace: '((_c)=>{let _h=_vcHC.get(_c);if(void 0!==_h)return _h;let{main:$2,light1:$3,light2:$4,dark1:$5,dark2:$6,toonStroke:$7,neonStroke:$8}=(0,$9.$0)(_c),_v={[$10]:$2,"--custom-display-name-styles-light-1-color":$3,"--custom-display-name-styles-light-2-color":$4,"--custom-display-name-styles-dark-1-color":$5,"--custom-display-name-styles-dark-2-color":$6,"--custom-display-name-styles-toon-stroke-color":$7,"--custom-display-name-styles-neon-stroke-color":$8};return _vcHC.size>=512&&_vcHC.clear(),_vcHC.set(_c,_v),_v})($11[0])',
                },
            ],
        },

        // UserSettingsProto setting factories (646769):
        // Every call to *.useSetting() across Discord (10+ per message in MessageAccessories alone, plus channels,
        // popouts, and inbox) allocated fresh [store] arrays and registered separate Flux subscriptions (2 per
        // selectively synced Mt setting!). Replace with a single shared listener per store, epoch-memoized
        // per-setting snapshots, and React.useSyncExternalStore (8 hooks -> 1 hook on Mt, 4 -> 1 on c$, 0 allocs).
        {
            find: 'SELECTIVELY_SYNCED_USER_SETTINGS_UPDATE",changes:{[',
            replacement: [
                {
                    match: /(var \i=\i\(\d+\),\i=\i\(\d+\),(\i)=\i\(\d+\),\i=\i\(\d+\),(\i)=\i\(\d+\),\i=\i\(\d+\);)(?=function \i\(\i,\i\)\{)/,
                    replace: "$1let _vcVL=0,_vcVA=0,_vcVLA=0,_vcInL=!1,_vcInA=!1,_vcSL=new Set,_vcSA=new Set,_vcSLA=new Set;function _vcEL(){if(!_vcInL){_vcInL=!0;_vcVL++;_vcVLA++;$3.A.addReactChangeListener(()=>{_vcVL++;_vcVLA++;_vcSL.forEach(_f=>_f());_vcSLA.forEach(_f=>_f())})}}function _vcEA(){if(!_vcInA){_vcInA=!0;_vcVA++;_vcVLA++;$2.A.addReactChangeListener(()=>{_vcVA++;_vcVLA++;_vcSA.forEach(_f=>_f());_vcSLA.forEach(_f=>_f())})}}function _vcSubL(_cb){_vcEL();_vcSL.add(_cb);return()=>_vcSL.delete(_cb)}function _vcSubA(_cb){_vcEA();_vcSA.add(_cb);return()=>_vcSA.delete(_cb)}function _vcSubLA(_cb){_vcEL();_vcEA();_vcSLA.add(_cb);return()=>_vcSLA.delete(_cb)}",
                },
                {
                    match: /let (\i)=\(\)=>\{let \i=(\i\.A)\.getState\(\)\[(\i)\];return \i\?\.settings\[(\i)\]\?\?(\i)\.getSetting\(\)\};return\{getSetting:\1,useSetting:\(\)=>\{let \i=\5\.useSetting\(\);return\(0,\i\.bG\)\(\[\2\],\(\)=>\{let \i=\2\.getState\(\)\[\3\];return \i\?\.settings\[\4\]\}\)\?\?\i\},/,
                    replace: "let $1=()=>{let _i=$2.getState()[$3];return _i?.settings[$4]??$5.getSetting()},_vcV,_vcVer=-1,_vcC=$5._vcL,_vcSnap=_vcC?()=>{_vcInL||_vcEL();_vcInA||_vcEA();if(_vcVer!==_vcVLA){let _nv=$1();if(_vcVer===-1||!_vcC(_vcV,_nv))_vcV=_nv;_vcVer=_vcVLA}return _vcV}:null,_vcGA=_vcC?null:()=>{_vcInA||_vcEA();if(_vcVer!==_vcVA){let _nv=$2.getState()[$3]?.settings[$4];if(_vcVer===-1||_vcV!==_nv)_vcV=_nv;_vcVer=_vcVA}return _vcV};return{getSetting:$1,useSetting:_vcC?()=>$self._useSyncExternalStore(_vcSubLA,_vcSnap):()=>{let _r=$5.useSetting();return $self._useSyncExternalStore(_vcSubA,_vcGA)??_r},_vcSubLA:_vcC?_vcSubLA:void 0,",
                },
                {
                    match: /(\i=\(\)=>\i\(\i\.A\.settings\[\i\]\?\.\[\i\]\))(;return\{getSetting:(\i),updateSetting:.+?,)useSetting:\(\)=>\(0,\i\.bG\)\(\[\i\.A\],\3,void 0,(\i)\)\}/,
                    replace: "$1,_vcV,_vcVer=-1,_vcSnap=()=>{_vcInL||_vcEL();if(_vcVer!==_vcVL){let _nv=$3();if(_vcVer===-1||!$4(_vcV,_nv))_vcV=_nv;_vcVer=_vcVL}return _vcV}$2useSetting:()=>$self._useSyncExternalStore(_vcSubL,_vcSnap),_vcL:$4}",
                },
            ],
        },

        // MessageAccessories (661479):
        // Collapse 8 separate Flux store hooks (AuthenticationStore, canChatInGuild, LurkingStore, GuildMemberStore x3,
        // UserStore x2, PermissionStore x2) into 1 useStateFromStoresArray returning [userId, bitmask] (skipping guild
        // stores on DMs), reuse canManageMessages for spoiler visibility (aO.A), and batch the 4 selectively-synced
        // media/reaction settings (X6, hD, rs, jW) into 1 useSyncExternalStore bitmask.
        {
            find: "disableReactionReads:!!",
            replacement: [
                {
                    match: /(function \i\((\i)\)\{let \i,\{channel:(\i),message:\i,renderSuppressEmbeds:\i,isMessageSnapshot:\i,hideInviteEmbedBanner:\i,hideActivityInvite:\i\}=\2,)(\i)=\(0,(\i)\.bG\)\(\[(\i\.default)\],\(\)=>\6\.getId\(\)\),(\i)=(\i)\.X6\.useSetting\(\),(\i)=\8\.hD\.useSetting\(\),(\i)=\8\.rs\.useSetting\(\)&&!\(0,(\i\.A)\)\(\2\.message\),(\i)=\8\.jW\.useSetting\(\)&&!1!==\2\.renderReactions,(\i)=\8\.kt\.useSetting\(\),(\i)=\(0,\5\.bG\)\(\[(\i\.A)\],\(\)=>null==\3\.guild_id\|\|\15\.canChatInGuild\(\3\.guild_id\),\[\3\]\),(\i)=\(0,\5\.bG\)\(\[(\i\.A)\],\(\)=>null!=\3\.guild_id&&\17\.isLurking\(\3\.guild_id\),\[\3\]\),(\i)=\(0,\5\.bG\)\(\[(\i\.Ay),(\i\.default)\],\(\)=>\{let \i=\20\.getCurrentUser\(\);return\(null!=\3\.guild_id&&null!=\i\?\19\.getMember\(\3\.guild_id,\i\.id\)\?\.isPending:null\)\?\?!1\}\),\{canAddNewReactions:(\i),canManageMessages:(\i)\}=\(0,\5\.cf\)\(\[(\i\.A)\],\(\)=>\(\{canAddNewReactions:\14&&\23\.can\((\i\.xBc\.ADD_REACTIONS),\3\),canManageMessages:\23\.can\((\i\.xBc\.MANAGE_MESSAGES),\3\)\}\),\[\14,\3\]\),(\i)=\(0,(\i)\.ix\)\(\3\.guild_id\),\[,(\i)\]=\(0,(\i)\.c\)\(\3\.guild_id\),/,
                    replace: "let _vcMAS;function _vcMAG(_it){return(_it.X6.getSetting()?1:0)|(_it.hD.getSetting()?2:0)|(_it.rs.getSetting()?4:0)|(_it.jW.getSetting()?8:0)}$1_vcS=(0,$5.yK)(null==$3.guild_id?[$6,$23]:[$6,$15,$17,$19,$20,$23],()=>{let _g=$3.guild_id,_id=$6.getId(),_x=null==_g||$15.canChatInGuild(_g),_f=null!=_g&&$17.isLurking(_g),_I=!1,_C=!1,_D=!1;if(null!=_g){let _me=$20.getCurrentUser();if(null!=_me){_I=$19.getMember(_g,_me.id)?.isPending??!1;_D=$29.U0(_me.id,_g)[1]}_C=$27.TR($19.getSelfMember(_g))}let _E=_x&&$23.can($24,$3),_v=$23.can($25,$3);return[_id,(_x?1:0)|(_f?2:0)|(_I?4:0)|(_E?8:0)|(_v?16:0)|(_C?32:0)|(_D?64:0)]},[$3]),$4=_vcS[0],_vcM=_vcS[1],$14=!!(_vcM&1),$16=!!(_vcM&2),$18=!!(_vcM&4),$21=!!(_vcM&8),$22=!!(_vcM&16),$26=!!(_vcM&32),$28=!!(_vcM&64),_vcIT=$8,_vcV=$22,_vcSB=$8.X6._vcSubLA,_vcU=_vcSB?$self._useSyncExternalStore(_vcSB,_vcMAS??=(()=>_vcMAG($8))):((($8.X6.useSetting()?1:0)|($8.hD.useSetting()?2:0)|($8.rs.useSetting()?4:0)|($8.jW.useSetting()?8:0))),$7=!!(_vcU&1),$9=!!(_vcU&2),$10=!!(_vcU&4)&&!(0,$11)($2.message),$12=!!(_vcU&8)&&!1!==$2.renderReactions,$13=$8.kt.useSetting(),",
                },
                {
                    match: /(,)(\i)=\(0,(\i)\.z\)\(\i\)(,\i=\(0,\i\._f\)\()/,
                    replace: "$1$2=!(0,$3.A)(_vcIT.gs.useSetting(),_vcV)$4",
                },
            ],
        },

        // ImageUtils dominant-color extractor (515718):
        // 1. Reuse a single offscreen software canvas with { willReadFrequently: true } to eliminate
        //    Chromium's synchronous ~7ms GPU->CPU readback stall on getImageData()
        // 2. Defer MMCQ quantization in i.onload past the active paint frame (rAF -> setTimeout(0)) so
        //    dominant-color extraction never blocks DM channel switches or user profile popout opens
        {
            find: "Input data is not a valid image.",
            replacement: [
                {
                    match: /function (\i)\((\i),(\i),(\i)\)\{let (\i)=document\.createElement\("canvas"\),(\i)=\5\.getContext\("2d"\);if\(null==\6\)return (\i);let (\i)=\5\.width=0===\2\.width\?128:\2\.width,(\i)=\5\.height=0===\2\.height\?128:\2\.height;\6\.drawImage\(\2,0,0,\8,\9\);/,
                    replace: 'let _vcC,_vcX;function $1($2,$3,$4){let $5=_vcC??=(_vcC=document.createElement("canvas")),$6=_vcX??=(_vcX=$5.getContext("2d",{willReadFrequently:!0}));if(null==$6)return $7;let $8=0===$2.width?128:$2.width,$9=0===$2.height?128:$2.height;if($5.width!==$8)$5.width=$8;if($5.height!==$9)$5.height=$9;$6.clearRect(0,0,$8,$9);$6.drawImage($2,0,0,$8,$9);',
                },
                {
                    match: /(\i)\.onload=\(\)=>\{(\i)\((\i)\(\1,5,10\)\),\1\.onerror=\1\.onload=null,\1=null\}/,
                    replace: "$1.onload=()=>{let _img=$1;$1.onerror=$1.onload=null;$1=null;let _run=()=>{try{$2($3(_img,5,10))}finally{_img=null}};requestAnimationFrame(()=>setTimeout(_run,0))}",
                },
            ],
        },

        // OverflowTooltip (3026):
        // Calling e.offsetWidth >= e.scrollWidth synchronously in onMouseEnter forces a full style+layout flush
        // on every single hovered member, channel, and DM row during cursor sweeps — even though the tooltip
        // has a 500ms delay. Defer the overflow measurement by 80ms (cancelled on mouseleave/unmount) and reduce
        // the downstream tooltip delay by 80ms so genuine hovers still open at the exact same 500ms.
        {
            find: "offsetHeight+1>=",
            replacement: {
                match: /((\i)=(\i)\.useRef\(null\),\i=\i\?\?\("string"==typeof \i&&\i\),)(\i)=\{\};return null!=(\i)&&\5>1&&\(\4=\{lineClamp:\5,WebkitLineClamp:\5\}\),(\(0,\i\.jsx\)\(\i\.ST,\{\.\.\.\i,position:\i\?\?"top",delay:)(\i\?\?500)(,text:\i,"aria-label":\i,children:\i=>\{let\{onMouseEnter:(\i),onMouseLeave:(\i)\}=\i;return\(0,\i\.jsx\)\("div",\{className:\i\(\)\(\i,\{\[\i\.\i\]:1===\5,\[\i\.\i\]:\5>1\}\),ref:\2,"aria-hidden":\i\["aria-hidden"\],)onMouseEnter:\(\)=>\{let\{current:(\i)\}=\2;null==\11\|\|\5>1&&\11\.offsetHeight\+1>=\11\.scrollHeight\|\|1===\5&&\11\.offsetWidth>=\11\.scrollWidth\|\|\9\?\.\(\)\},onMouseLeave:\10,/,
                replace: "$1_vcT=$3.useRef(0),_vcCl=$3.useEffect(()=>()=>clearTimeout(_vcT.current),[]),$4=null!=$5&&$5>1?{lineClamp:$5,WebkitLineClamp:$5}:void 0;return$6Math.max(0,($7)-80)$8onMouseEnter:()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}_vcT.current=setTimeout(()=>{_vcT.current=0;let $11=$2.current;null==$11||!$11.isConnected||!$11.matches(\":hover\")||$5>1&&$11.offsetHeight+1>=$11.scrollHeight||1===$5&&$11.offsetWidth>=$11.scrollWidth||$9?.()},80)},onMouseLeave:()=>{if(_vcT.current){clearTimeout(_vcT.current);_vcT.current=0}$10?.()},",
            },
        },

        // useSaturatedColor (749401) & useStatusFillColor (935154):
        // Called on every avatar status dot, member row, DM item, message, profile popout, and platform indicator.
        // 1. Replace per-component useStateFromStores([AccessibilityStore]) + useMemo + chroma() HSL round-trip
        //    with a single shared AccessibilityStore listener via useSyncExternalStore and bounded color cache
        // 2. Memoize the 5 constant status rawColor.resolve({saturation:1}).hex() strings per status key
        {
            find: /"currentColor"===\i\|\|\i\.startsWith\("var\("\)/,
            replacement: [
                {
                    match: /(var \i=\i\(\d+\),\i=\i\(\d+\),(\i)=\i\.n\(\i\),\i=\i\(\d+\),\i=\i\(\d+\),(\i)=\i\(\d+\);)/,
                    replace: "$1let _vcSS=new Set,_vcSA=!1,_vcSC=new Map;function _vcSub(_cb){if(!_vcSA){_vcSA=!0;$3.Ay.addReactChangeListener(()=>_vcSS.forEach(_f=>_f()))}_vcSS.add(_cb);return()=>_vcSS.delete(_cb)}function _vcGet(){return $3.Ay.saturation}",
                },
                {
                    match: /(\i):function\((\i)\)\{let (\i)=\(0,\i\.bG\)\(\[\i\.Ay\],\(\)=>\i\.Ay\.saturation\);return \i\.useMemo\(\(\)=>\{if\(null==\2\)return null;if\("currentColor"===\2\|\|\2\.startsWith\("var\("\)\)return \2;let (\i)=(\i)\(\)\(\2\);return \4\.set\("hsl\.s",\4\.get\("hsl\.s"\)\*\3\)\.hex\(\)\},\[\2,\3\]\)\}/,
                    replace: '$1:function($2){let $3=$self._useSyncExternalStore(_vcSub,_vcGet);if(null==$2)return null;if("currentColor"===$2||$2.startsWith("var("))return $2;let _k=`${$2}|${$3}`,_h=_vcSC.get(_k);if(void 0!==_h)return _h;let $4=$5()($2),_r=$4.set("hsl.s",$4.get("hsl.s")*$3).hex();return _vcSC.size>=256&&_vcSC.clear(),_vcSC.set(_k,_r),_r}',
                },
            ],
        },
        {
            find: ".resolve({saturation:1}).hex();",
            replacement: {
                match: /function (\i)\((\i),(\i)\)\{let (\i)=(\(function\(\i\)\{switch\(\i\)\{case \i\.clD\.ONLINE:return \i\.A\.unsafe_rawColors\.GREEN_NEW_38;.+?NEUTRAL_34\}\}\)\(\2\)\.resolve\(\{saturation:1\}\)\.hex\(\));return(\(0,\i\.a\)\(\3\?\?\4\)\?\?void 0)\}/,
                replace: "let _vcStC=Object.create(null);function $1($2,$3){let $4=null!=$3?$3:(_vcStC[$2]??=(_vcStC[$2]=$5));return$6}",
            },
        },

        {
            find: "listComputer:",
            group: true,
            replacement: [
                {
                    match: /scrollOffset:(\i\.offsetTop)-\i/,
                    replace: "offsetTop:$1"
                },
                {
                    match: /(\{\.\.\.(\i),listComputer:\i,forceUpdateOnChunkChange:\i,anchor:)(\i)(?=,isSidebarVisible:)/,
                    replace: "$1$3&&{...$3,items:$2.items}"
                },
                {
                    match: /!function\(\i\)\{let\{scrollerRef:\i,anchor:\i,getScrollerState:\i,listComputer:\i,getAnchorId:\i,totalHeight:\i\}=\i;.{0,470}?\},\[\i\]\)\}\(\{scrollerRef:(\i),anchor:(\i),getScrollerState:\i,listComputer:\i,getAnchorId:\i,totalHeight:\i\}\)/,
                    replace: "$self.useChannelListScrollAnchor($1,$2)"
                }
            ]
        },

        // Chat ScrollManager (730276):
        // Discord's handleScroll freezes automaticAnchor.offsetFromTop (keepOldOffset = true) during active
        // scrolling until 35ms after stopping, and fixAnchorScrollPosition clears automaticAnchor to null
        // when scrollCounter >= 5. When offscreen content-visibility: auto backlog messages (or lazy embeds)
        // expand above the viewport while scrolling up, ResizeObserver fires handleResize and restores the
        // stale pre-scroll offsetFromTop, yanking the user back down by every wheel tick.
        // 1. Refresh automaticAnchor.offsetFromTop on every user scroll (and re-anchor if it leaves viewport)
        //    without touching betterBackreading's match anchors
        // 2. Preserve simultaneous user scroll deltas & unpinning in Branch 1 and handleResize
        // 3. Keep automaticAnchor populated in fixAnchorScrollPosition so back-to-back resizes stay anchored
        // 4. Toggle vc-chat-scrolled-up on <ol data-list-id="chat-messages"> once the user scrolls up past
        //    320px from bottom (or grabs the scrollbar / views jumped history), lifting content-visibility
        //    once while offscreen so history pagination, fast scrolling, and scrollbar dragging have zero
        //    pop-in or ResizeObserver storms, then re-enabling content-visibility: auto once pinned at bottom
        {
            find: "updateAutomaticAnchor(",
            replacement: [
                {
                    match: /handleScroll=(\i)=>\{if\(!this\.isInitialized\(\)\)return;let (\i)=this\.getScrollerState\(\),(\i)=this\.isScrolledToBottom\(\2\);(if\(\3!==this\.isAtBottom&&\(.+?\),\2\.offsetHeight!==this\.offsetHeightCache\|\|\2\.scrollHeight!==this\.scrollHeightCache\))this\.scrollCounter=0,clearTimeout\(this\.anchorTimeout\),this\.isPinned\(\)\|\|\(null==this\.automaticAnchor\?this\.setAutomaticAnchor\(this\.findAnchor\(\)\):this\.updateAutomaticAnchor\(\2\.scrollTop,!0\)\),clearTimeout\(this\.anchorTimeout\),this\.fixScrollPosition\(\2\.offsetHeight,\2\.scrollHeight\),this\.scrollTopCache=\2\.scrollTop;/,
                    replace: '_vcSyncCv(_on,_ns){let _b=!!_on,_sc=this.ref.current?.getScrollerNode(),_ol=this._vcOl;if(!_ol||!_ol.isConnected){_ol=this._vcOl=_sc?.querySelector(\'ol[data-list-id="chat-messages"]\')??null;this._vcSU=_ol?_ol.classList.contains("vc-chat-scrolled-up"):null}if(_b===this._vcSU||!_ol)return!1;this._vcSU=_b;if(!_sc||_ns){_ol.classList.toggle("vc-chat-scrolled-up",_b);return!1}if(this.isPinned()){_ol.classList.toggle("vc-chat-scrolled-up",_b);_sc.scrollTop=_sc.scrollHeight;let _st=this.getScrollerState();this.scrollTopCache=_st.scrollTop;this.scrollHeightCache=_st.scrollHeight;return!0}let _a=this.automaticAnchor??this.findAnchor(),_el=_a?this.getElementFromMessageId(_a.id):null,_bt=_el?_el.getBoundingClientRect().top:0;_ol.classList.toggle("vc-chat-scrolled-up",_b);if(_el&&_el.isConnected){let _d=_el.getBoundingClientRect().top-_bt;if(0!==_d)_sc.scrollTop+=_d}let _st=this.getScrollerState();this.scrollTopCache=_st.scrollTop;this.scrollHeightCache=_st.scrollHeight;this.setAutomaticAnchor(this.findAnchor());return!0}handleScroll=$1=>{if(!this.isInitialized())return;let $2=this.getScrollerState(),$3=this.isScrolledToBottom($2);$4{this.scrollCounter=0;clearTimeout(this.anchorTimeout);let _vcU=null!=$1&&this.scrollTopCache>=0&&$2.scrollTop!==this.scrollTopCache&&!($2.scrollTop<this.scrollTopCache&&$2.scrollTop>=$2.scrollHeight-$2.offsetHeight-2);if(_vcU&&this.pinned&&!$3&&$2.scrollTop<this.scrollTopCache)this.pinned=!1;if(!this.isPinned()){if(null==this.automaticAnchor)this.setAutomaticAnchor(this.findAnchor());else{if(_vcU)this.automaticAnchor.offsetFromTop-=$2.scrollTop-this.scrollTopCache;this.updateAutomaticAnchor($2.scrollTop,!0)}}this.fixScrollPosition($2.offsetHeight,$2.scrollHeight);$2=this.getScrollerState();this.scrollTopCache=$2.scrollTop;(this.isPinned()?this._vcSyncCv(!1):(this.props.messages.hasMoreAfter||$2.scrollHeight-$2.scrollTop-$2.offsetHeight>320)&&this._vcSyncCv(!0))&&($2=this.getScrollerState())}',
                },
                {
                    match: /(this\.scrollTopCache=(\i)\.scrollTop,)(clearTimeout\(this\.anchorTimeout\),this\.anchorTimeout=setTimeout\()/,
                    replace: "$1!this.pinned&&null!=this.automaticAnchor&&((_vcO=>_vcO>$2.offsetHeight||_vcO+this.automaticAnchor.offsetHeight<0?this.setAutomaticAnchor(this.findAnchor()):this.automaticAnchor.offsetFromTop=_vcO)(this.automaticAnchor.offsetTop-$2.scrollTop)),(this.isPinned()?this._vcSyncCv(!1):(this.props.messages.hasMoreAfter||$2.scrollHeight-$2.scrollTop-$2.offsetHeight>320)&&this._vcSyncCv(!0))&&($2=this.getScrollerState()),$3",
                },
                {
                    match: /this\.isActivelyScrolling\(\)\?this\.setAutomaticAnchor\(null\):this\.setAutomaticAnchor\(this\.findAnchor\(\)\)/,
                    replace: "this.setAutomaticAnchor(this.findAnchor())",
                },
                {
                    match: /handleResize=\((\i),(\i)\)=>\{let\{offsetHeightCache:(\i),scrollHeightCache:(\i)\}=this;"container"===\2\?\3=\1\.contentRect\.height:"content"===\2&&\(\4=\1\.contentRect\.height\),this\.isHeightChange\(\3,\4\)&&this\.fixScrollPosition\(\3,\4\)\};/,
                    replace: 'handleResize=($1,$2)=>{let{offsetHeightCache:$3,scrollHeightCache:$4}=this;"container"===$2?$3=$1.contentRect.height:"content"===$2&&($4=$1.contentRect.height);if(this.isHeightChange($3,$4)){if(!this.isJumping()&&this.scrollTopCache>=0){let _vcS=this.getScrollerState();if(_vcS.scrollTop!==this.scrollTopCache&&!(_vcS.scrollTop<this.scrollTopCache&&_vcS.scrollTop>=_vcS.scrollHeight-_vcS.offsetHeight-2)){if(this.pinned&&!this.isScrolledToBottom(_vcS)&&_vcS.scrollTop<this.scrollTopCache)this.pinned=!1;if(!this.isPinned()&&null!=this.automaticAnchor)this.automaticAnchor.offsetFromTop-=_vcS.scrollTop-this.scrollTopCache;this.scrollTopCache=_vcS.scrollTop}}this.fixScrollPosition($3,$4);this.scrollTopCache=this.getScrollerState().scrollTop}};',
                },
                {
                    match: /handleMouseDown=(\i)=>\{([^}]*?\1\.target===\1\.currentTarget&&\(this\.dragging=!0)\)\};/,
                    replace: "handleMouseDown=$1=>{$2,this._vcSyncCv(!0))};",
                },
                {
                    match: /(mergePropsAndUpdate_\((\i)\)\{let (\i)=this\.props\.messages,\i=this\.props\.focusId;this\.props=\{\.\.\.\2\};)/,
                    replace: "$1$3.channelId!==$2.messages.channelId?this._vcSyncCv(!!$2.messages.hasMoreAfter,!0):this.isPinned()?this._vcSyncCv(!1):$2.messages.hasMoreAfter&&this._vcSyncCv(!0);",
                },
            ],
        },

        // PopoutWindowStore (293432):
        // HoverPerformance consolidates and detaches Discord's ~550-800 same-origin <link rel="stylesheet">
        // elements into #vc-merged-discord-css and #vc-merged-discord-css-lazy in the main window.
        // Stock PopoutWindowStore copies only document.querySelectorAll('link[rel="stylesheet"]') into newly
        // opened popouts (including Out-of-Process Overlay V3, DISCORD_OutOfProcessOverlay), starving them of
        // all boot CSS and design tokens. Sync consolidated <style> elements and remaining <link>s in exact
        // DOM cascade order before React mounts, and skip duplicate POPOUT_WINDOW_ADD_STYLESHEET pushes for
        // chunks already covered by the merged sheets.
        {
            find: 'displayName="PopoutWindowStore"',
            replacement: [
                {
                    match: /function (\i)\((\i),(\i),(\i)\)\{(?=let \i=\2\.document,\i=new URL\(\3\)\.origin)/,
                    replace: "function $1($2,$3,$4){if($self._shouldSkipPopoutStylesheet($2,$3))return;",
                },
                {
                    match: /for\(let (\i) of document\.querySelectorAll\(['"]link\[rel=['"]stylesheet['"]\]['"]\)\)(\i)\((\i),\1\.href,\1\.integrity\);/,
                    replace: "$self._injectPopoutStyles($3,$2);",
                },
            ],
        },

        // GIF picker tiles (884037):
        // GIF tile `constructor` initializes `loaded: false` and waits for async `Image.onload` even when the GIF
        // is already in Blink's memory cache, flashing a solid purple/blue placeholder for 1 frame on remount.
        // Promote cached hits (`complete && naturalWidth > 0`) synchronously to `loaded: true`.
        {
            find: '"GIFPickerContextMenu"',
            replacement: {
                match: /(this\.state=\{color:null==\i\?\i\(\)\.sample\(\i\):\i,loaded:!1\},\i\(\i\)\|\|\(this\._image=\i\.getElement\(\),this\._image\.onload=\(\)=>this\.setState\(\{loaded:!0\}\),this\._image\.src=\i\(\i\.src\))(\))/,
                replace: "$1,this._image.complete&&this._image.naturalWidth>0&&(this._image.onload=null,this.state.loaded=!0)$2",
            },
        },

        // ProfileEffects (971217):
        // Stock `useClock` spins `requestAnimationFrame` on every display VSync (60-165+ FPS) and triggers
        // React `setTime` re-renders 24 times/sec forever — even during multi-second `loopDelay` gaps and
        // after persistent looping layers reach steady state where Blink animates the <img> natively.
        // Replace with an event-driven transition timer that wakes only at layer start/end/loopDelay boundaries.
        {
            find: "useClock - If you set a dropped frames threshold",
            replacement: {
                match: /(let\{bannerAdjustment:\i=0,maxLoops:(\i),resetOnHover:\i=!1,isHovering:\i=!1,useOpacityOnHover:\i=!0,autoPlay:\i=!0,restartMethod:\i,profileEffect:(\i),delayIntro:\i=!0,restartKey:\i,layerData:\i\}=\i,\i=\i\.useRef\(null\),(\i)=\i\.useMemo\(\(\)=>\3\.effects\.sort\(\(\i,\i\)=>\(\i\.zIndex\?\?0\)-\(\i\.zIndex\?\?0\)\),\[\3\]\),\{accessibilityLabel:\i\}=\3,\{firstLoop:\i,loopEnd:(\i)\}=\i\.useMemo\(\(\)=>\{.{0,180}?\},\[\4\]\),\i=\i\?500:\.1,\[(\i),(\i)\]=\i\.useState\(-\i\),)(\{stop:\i,reset:\i,ticking:\i\})=\i\(\i\.useCallback\(\i=>\{\7\(\i=>\i\+\i\)\},\[\]\)\),(\i=\i\.useRef\(\i\);\i\.useEffect\(\(\)=>\{\i\.current=\i\}\),\i\.useEffect\(\(\)=>\{\7\(-\i\.current\)\},\[\3\]\);let\[(\i),\i\]=\i\.useState\(!1\);)(?=return \i\.useEffect\(\(\)=>\{.{0,260}?\3\.animationType===(\i\.\i)\.ANIMATION_TYPE_PERSISTENT)/,
                replace: "$1$9let $8=$self._useProfileEffectClock($6,$7,$4,$3.animationType===$11.ANIMATION_TYPE_PERSISTENT,$2,$5,$10);",
            },
        },
    ],
});

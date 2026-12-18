/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type Mode = "all" | "modifier" | "sites";
export type ViewMode = "glance" | "sidebar";
export type DefaultView = ViewMode | "tab";
export type Gesture = "click" | "modified" | "middle" | "none";
export type UrlKind = "web" | "discord" | "refused";
export interface Classified { kind: UrlKind; href?: string; host?: string; }
export interface SiteRules { open: string[]; never: string[]; }

export const MODES: readonly Mode[] = ["all", "modifier", "sites"];
export const VIEW_MODES: readonly ViewMode[] = ["glance", "sidebar"];
export const DEFAULT_VIEWS: readonly DefaultView[] = ["glance", "sidebar", "tab"];

export function resolveDefaultView(value: unknown, chromeTabAvailable: boolean): DefaultView {
    if (value === "tab") return chromeTabAvailable ? "tab" : "glance";
    return VIEW_MODES.includes(value as ViewMode) ? value as ViewMode : "glance";
}
export const MODE_OPTIONS = [
    { label: "Every link", value: "all", default: true },
    { label: "Only Ctrl/⌘-click or middle-click", value: "modifier" },
    { label: "Only listed sites", value: "sites" },
] as const;
export const DISCORD_HOSTS = [
    "discord.com", "discordapp.com", "discord.gg", "discord.gift", "discord.new", "discord.co",
    "discordapp.net", "discord.media", "discord.dev", "dis.gd"
] as const;
const MAX_URL = 8192;

/** A host covers its subdomains, not lookalikes such as notexample.com. */
export function hostMatches(host: string, rule: string): boolean {
    host = host.toLowerCase().replace(/\.$/, "");
    rule = rule.toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
    return !!rule && (host === rule || host.endsWith(`.${rule}`));
}

export function isDiscordHost(host: string): boolean {
    return DISCORD_HOSTS.some(rule => hostMatches(host, rule));
}

/** Only absolute http(s) URLs are embeddable. Other schemes are refused. */
export function classifyUrl(raw: unknown): Classified {
    if (typeof raw !== "string" || !raw || raw.length > MAX_URL) return { kind: "refused" };
    let url: URL;
    try { url = new URL(raw); } catch { return { kind: "refused" }; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "refused" };
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || url.username || url.password) return { kind: "refused" };
    const discord = isDiscordHost(host);
    if (!discord && DISCORD_HOSTS.some(rule => host.includes(rule))) return { kind: "refused" };
    url.hostname = host;
    return { kind: discord ? "discord" : "web", href: url.href, host };
}

/** Allows blob: URLs created by non-Discord web origins (and opaque-origin sandboxed iframes). */
export function isAllowedWebBlobUrl(raw: unknown, allowOpaque = false): boolean {
    if (typeof raw !== "string" || raw.length > MAX_URL || !/^blob:/i.test(raw)) return false;
    const inner = raw.slice(5);
    if (allowOpaque && /^null\/[^\s]+$/i.test(inner)) return true;
    return classifyUrl(inner).kind === "web";
}

/**
 * Subframes legitimately use about:blank, about:srcdoc, blob:, data:, and javascript: URLs
 * (for example Cloudflare challenges, Turnstile/reCAPTCHA, and sandboxed embeds).
 * Still blocks Discord origins, file:, chrome:, and external OS protocol handlers.
 */
export function isAllowedSubframeUrl(raw: unknown): boolean {
    if (typeof raw !== "string" || !raw) return false;
    if (/^data:/i.test(raw)) return raw.length <= 262_144;
    if (raw.length > MAX_URL) return false;
    if (classifyUrl(raw).kind === "web") return true;
    if (/^about:(?:blank|srcdoc)(?:[?#].*)?$/i.test(raw)) return true;
    if (/^javascript:/i.test(raw)) return true;
    return isAllowedWebBlobUrl(raw, true);
}

/** OAuth, login and QR-login flows need the user's address bar. */
export function discordLinkTarget(href: string): "discord" | "browser" {
    try {
        const { pathname } = new URL(href);
        return /^\/(?:api\/(?:v\d+\/)?)?(?:oauth2|ra|login|register)(?:\/|$)/i.test(pathname) ? "browser" : "discord";
    } catch { return "browser"; }
}

export function ruleHost(line: string): string | null {
    const text = line.trim().toLowerCase().replace(/^\*\./, "");
    if (!text || /\s/.test(text)) return null;
    try {
        const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `http://${text}`).hostname.replace(/\.$/, "");
        return host.includes(".") || host === "localhost" ? host : null;
    } catch { return null; }
}

/** Comma/newline separated hosts; ! marks browser-only and # begins a comment. */
export function parseSiteRules(text: unknown): SiteRules {
    const rules: SiteRules = { open: [], never: [] };
    if (typeof text !== "string") return rules;
    for (const raw of text.split(/[\n,]/)) {
        const line = raw.replace(/#.*$/, "").trim();
        const never = line.startsWith("!");
        const host = ruleHost(never ? line.slice(1) : line);
        const list = never ? rules.never : rules.open;
        if (host && !list.includes(host)) list.push(host);
    }
    return rules;
}

export function opensInPanel(url: unknown, options: { mode: Mode; rules: SiteRules; gesture: Gesture; }): boolean {
    const link = classifyUrl(url);
    if (link.kind !== "web" || !link.host || options.rules.never.some(rule => hostMatches(link.host!, rule))) return false;
    const modified = options.gesture === "modified" || options.gesture === "middle";
    if (options.mode === "modifier") return modified;
    const listed = options.mode === "all" || options.rules.open.some(rule => hostMatches(link.host!, rule));
    return modified ? !listed : listed;
}

export function displayHost(url: unknown): string {
    return classifyUrl(url).host?.replace(/^www\./, "") ?? "";
}

export const MIN_WIDTH = 340;
export const DEFAULT_WIDTH = 520;
export const MIN_CHAT = 360;
export function clampWidth(width: unknown, available: number): number {
    const wanted = typeof width === "number" && Number.isFinite(width) ? width : DEFAULT_WIDTH;
    const max = Math.max(MIN_WIDTH, Math.floor(available) - MIN_CHAT);
    return Math.round(Math.min(max, Math.max(MIN_WIDTH, wanted)));
}

export interface Rect { x: number; y: number; width: number; height: number; }
export interface PanelBounds extends Rect { viewportWidth: number; }
export function sameRect(a: Rect | null | undefined, b: Rect | null | undefined): boolean {
    return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
export function intersects(a: Rect, b: Rect): boolean {
    return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
        && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
export function samplePoints(rect: Rect, cols = 5, rows = 5, inset = 6): Array<[number, number]> {
    const points: Array<[number, number]> = [];
    const w = rect.width - inset * 2, h = rect.height - inset * 2;
    if (w <= 0 || h <= 0) return points;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        points.push([
            rect.x + inset + (cols > 1 ? w * c / (cols - 1) : w / 2),
            rect.y + inset + (rows > 1 ? h * r / (rows - 1) : h / 2)
        ]);
    }
    return points;
}
export function viewScale(raw: unknown, content: { width: number; height: number; }, fallbackScale = 1): number {
    const viewport = raw && typeof raw === "object" ? Number((raw as Record<string, unknown>).viewportWidth) : NaN;
    let scale = viewport > 0 && Number.isFinite(viewport) ? content.width / viewport : fallbackScale;
    if (!Number.isFinite(scale) || scale <= 0) scale = 1;
    return Math.min(5, Math.max(0.2, scale));
}
export function toViewBounds(raw: unknown, content: { width: number; height: number; }, fallbackScale = 1): Rect | null {
    if (!raw || typeof raw !== "object") return null;
    const b = raw as Record<string, unknown>;
    const [x, y, width, height] = [b.x, b.y, b.width, b.height].map(Number);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
    const scale = viewScale(raw, content, fallbackScale);
    const left = Math.max(0, Math.round(x * scale));
    const top = Math.max(0, Math.round(y * scale));
    const right = Math.min(content.width, Math.round((x + width) * scale));
    const bottom = Math.min(content.height, Math.round((y + height) * scale));
    return right - left < 1 || bottom - top < 1 ? null : { x: left, y: top, width: right - left, height: bottom - top };
}

export const GESTURE_MS = 5000;
export const HANDOFF_GAP_MS = 500;
export class HandoffGate {
    private gestureAt = -Infinity;
    private lastHandoff = -Infinity;
    constructor(private readonly now: () => number = Date.now) { }
    gesture() { this.gestureAt = this.now(); }
    clearGesture() { this.gestureAt = -Infinity; }
    take(visible: boolean): boolean {
        const now = this.now();
        if (!visible || now - this.gestureAt > GESTURE_MS || now - this.lastHandoff < HANDOFF_GAP_MS) return false;
        this.gestureAt = -Infinity;
        this.lastHandoff = now;
        return true;
    }
}

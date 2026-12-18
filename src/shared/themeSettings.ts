/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ThemeVariableScope = "root" | "body" | "both";
export type ThemeVariableKind = "boolean" | "select" | "color" | "text";

export interface ThemeVariableOption {
    value: string;
    label: string;
    description?: string;
}

export interface ThemeVariableSetting {
    name: string;
    label: string;
    description?: string;
    section: string;
    kind: ThemeVariableKind;
    defaultValue: string;
    trueValue?: string;
    falseValue?: string;
    options?: ThemeVariableOption[];
    scope: ThemeVariableScope;
}

export interface ThemeAttributeSetting {
    attribute: string;
    label: string;
    description?: string;
    /** True when the theme matches `:not([data-x="val"])`, meaning the feature is ON by default and setting the attribute turns it OFF. */
    negated: boolean;
    values: string[];
    triggerValue: string;
}

export interface ThemeImportSetting {
    url: string;
    label: string;
    raw: string;
}

export interface ParsedThemeSettings {
    variables: ThemeVariableSetting[];
    attributes: ThemeAttributeSetting[];
    imports: ThemeImportSetting[];
}

export interface ThemeSettingOverrides {
    variables?: Record<string, string>;
    variableScopes?: Record<string, ThemeVariableScope>;
    attributes?: Record<string, string | null>;
    disabledImports?: string[];
}

interface PropertyRuleInfo {
    name: string;
    syntax?: string;
    initialValue?: string;
    inherits?: boolean;
}

interface RawImportSpan {
    start: number;
    end: number;
    url: string;
    raw: string;
}

const BOOLEAN_PAIRS: readonly [string, string][] = [
    ["off", "on"],
    ["false", "true"],
    ["0", "1"],
    ["none", "block"],
    ["none", "flex"],
    ["hide", "show"],
    ["disabled", "enabled"],
    ["no", "yes"],
];

const IGNORED_HTML_DATA_ATTRS = new Set([
    "data-rh",
    "data-popout-root",
    "data-app-focused",
    "data-client-themes",
    "data-mana-component",
    "data-list-id",
    "data-testid",
    "data-dnd-name",
    "data-jump-section",
]);

const IGNORED_HTML_DATA_PREFIXES = [
    "data-slate-",
    "data-accessibility-",
    "data-mana-",
];

const ACRONYMS = new Set(["url", "svg", "css", "ui", "rgb", "hsl", "fps", "id", "dm", "dms", "vc", "gif", "png", "px", "hd"]);

const SAFE_VAR_NAME_RE = /^--[a-zA-Z0-9_-]+$/;
const SAFE_DATA_ATTR_RE = /^data-[a-z0-9-]+$/i;
const KEYWORD_TOKEN_RE = /^[a-zA-Z0-9_-]{1,32}$/;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_COLOR_RE = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[^()]+\s*\)$/i;

export function formatCssIdentifier(raw: string): string {
    const cleaned = raw
        .replace(/^--+/, "")
        .replace(/^data-(?:[a-z]{1,4}-)?/i, match => {
            // Only strip short 2-3 char theme prefixes like "data-mc-" when there are multiple words remaining
            const rest = raw.slice(match.length);
            return rest.includes("-") ? "" : raw.replace(/^data-/i, "");
        });

    return cleaned
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map(word => {
            const lower = word.toLowerCase();
            if (ACRONYMS.has(lower)) return lower.toUpperCase();
            if (lower === "bg") return "Background";
            return word.charAt(0).toUpperCase() + word.slice(1);
        })
        .join(" ");
}

export function formatImportLabel(url: string): string {
    try {
        const parsed = new URL(url);
        const segments = parsed.pathname.split("/").filter(Boolean);
        const last = segments[segments.length - 1] ?? parsed.hostname;
        const base = decodeURIComponent(last)
            .replace(/\.theme\.css$/i, "")
            .replace(/\.css$/i, "");
        if (!base) return parsed.hostname;
        return base
            .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
            .split(/[-_\s.]+/)
            .filter(Boolean)
            .map(word => {
                const lower = word.toLowerCase();
                if (ACRONYMS.has(lower)) return lower.toUpperCase();
                return word.charAt(0).toUpperCase() + word.slice(1);
            })
            .join(" ");
    } catch {
        return url;
    }
}

export function isCssColorLiteral(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    return HEX_COLOR_RE.test(trimmed) || FUNC_COLOR_RE.test(trimmed);
}

function clampByte(n: number): number {
    return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
    const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
    const hue = ((h % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(1, s / 100));
    const light = Math.max(0, Math.min(1, l / 100));

    const c = (1 - Math.abs(2 * light - 1)) * sat;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = light - c / 2;

    let r = 0, g = 0, b = 0;
    if (hue < 60) [r, g, b] = [c, x, 0];
    else if (hue < 120) [r, g, b] = [x, c, 0];
    else if (hue < 180) [r, g, b] = [0, c, x];
    else if (hue < 240) [r, g, b] = [0, x, c];
    else if (hue < 300) [r, g, b] = [x, 0, c];
    else[r, g, b] = [c, 0, x];

    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function linearToSrgbByte(c: number): number {
    const clamped = Math.max(0, Math.min(1, c));
    const srgb = clamped <= 0.0031308
        ? 12.92 * clamped
        : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
    return clampByte(srgb * 255);
}

function oklchToRgb(l: number, c: number, hDeg: number): [number, number, number] {
    const hRad = (hDeg * Math.PI) / 180;
    const a = c * Math.cos(hRad);
    const b = c * Math.sin(hRad);

    const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = l - 0.0894841775 * a - 1.2914855480 * b;

    const l3 = l_ * l_ * l_;
    const m3 = m_ * m_ * m_;
    const s3 = s_ * s_ * s_;

    const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3;

    return [linearToSrgbByte(rLin), linearToSrgbByte(gLin), linearToSrgbByte(bLin)];
}

function parseAngleDegrees(token: string): number | null {
    const trimmed = token.trim().toLowerCase();
    if (trimmed === "none") return 0;
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/.exec(trimmed);
    if (!m) return null;
    const val = Number(m[1]);
    if (!Number.isFinite(val)) return null;
    switch (m[2]) {
        case "rad": return (val * 180) / Math.PI;
        case "grad": return val * 0.9;
        case "turn": return val * 360;
        default: return val;
    }
}

function parseAlpha(token: string): number | null {
    const trimmed = token.trim();
    if (trimmed.endsWith("%")) {
        const num = Number(trimmed.slice(0, -1));
        return Number.isFinite(num) ? Math.max(0, Math.min(1, num / 100)) : null;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : null;
}

export function cssColorToHex(value: string): string | null {
    const trimmed = value.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
        const hex = trimmed.slice(1);
        if (hex.length === 3 || hex.length === 4) {
            return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`.toLowerCase();
        }
        return `#${hex.slice(0, 6)}`.toLowerCase();
    }

    const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/i.exec(trimmed);
    if (rgbMatch) {
        const [colorPart] = rgbMatch[1].split("/");
        const parts = colorPart.trim().split(/[\s,]+/).filter(Boolean);
        if (parts.length < 3) return null;
        const parseChannel = (p: string) => {
            if (p.endsWith("%")) return (Number(p.slice(0, -1)) / 100) * 255;
            return Number(p);
        };
        const r = parseChannel(parts[0]);
        const g = parseChannel(parts[1]);
        const b = parseChannel(parts[2]);
        if (![r, g, b].every(Number.isFinite)) return null;
        return rgbToHex(r, g, b);
    }

    const hslMatch = /^hsla?\(\s*([^)]+)\s*\)$/i.exec(trimmed);
    if (hslMatch) {
        const [colorPart] = hslMatch[1].split("/");
        const parts = colorPart.trim().split(/[\s,]+/).filter(Boolean);
        if (parts.length < 3) return null;
        const h = parseAngleDegrees(parts[0]);
        const s = Number(parts[1].replace("%", ""));
        const l = Number(parts[2].replace("%", ""));
        if (h === null || !Number.isFinite(s) || !Number.isFinite(l)) return null;
        const [r, g, b] = hslToRgb(h, s, l);
        return rgbToHex(r, g, b);
    }

    const oklchMatch = /^oklch\(\s*([^)]+)\s*\)$/i.exec(trimmed);
    if (oklchMatch) {
        const [colorPart] = oklchMatch[1].split("/");
        const parts = colorPart.trim().split(/\s+/).filter(Boolean);
        if (parts.length < 3) return null;
        const lRaw = parts[0].endsWith("%") ? Number(parts[0].slice(0, -1)) / 100 : Number(parts[0]);
        const cRaw = parts[1].endsWith("%") ? (Number(parts[1].slice(0, -1)) / 100) * 0.4 : Number(parts[1]);
        const hRaw = parseAngleDegrees(parts[2]);
        if (!Number.isFinite(lRaw) || !Number.isFinite(cRaw) || hRaw === null) return null;
        const [r, g, b] = oklchToRgb(lRaw, cRaw, hRaw);
        return rgbToHex(r, g, b);
    }

    return null;
}

export function extractColorAlpha(value: string): number | null {
    const trimmed = value.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
        const hex = trimmed.slice(1);
        if (hex.length === 4) {
            return parseInt(hex[3] + hex[3], 16) / 255;
        }
        if (hex.length === 8) {
            return parseInt(hex.slice(6, 8), 16) / 255;
        }
        return null;
    }

    const funcMatch = /^(?:rgba?|hsla?|oklch|oklab|hwb)\(\s*([^)]+)\s*\)$/i.exec(trimmed);
    if (!funcMatch) return null;

    const body = funcMatch[1];
    if (body.includes("/")) {
        const alphaStr = body.split("/")[1];
        return alphaStr ? parseAlpha(alphaStr) : null;
    }

    const parts = body.split(",").map(s => s.trim()).filter(Boolean);
    if (parts.length === 4) {
        return parseAlpha(parts[3]);
    }
    return null;
}

export function applyHexPreservingAlpha(hex: string, currentValue: string): string {
    const normalized = cssColorToHex(hex);
    if (!normalized) return hex;

    const alpha = extractColorAlpha(currentValue);
    if (alpha !== null && alpha < 0.995) {
        const r = parseInt(normalized.slice(1, 3), 16);
        const g = parseInt(normalized.slice(3, 5), 16);
        const b = parseInt(normalized.slice(5, 7), 16);
        const roundedAlpha = Math.round(alpha * 100) / 100;
        return `rgba(${r}, ${g}, ${b}, ${roundedAlpha})`;
    }
    return normalized;
}

function matchBooleanPair(values: string[]): { falseValue: string; trueValue: string; } | null {
    if (values.length !== 2) return null;
    const [a, b] = values.map(v => v.toLowerCase());
    for (const [f, t] of BOOLEAN_PAIRS) {
        if (a === f && b === t) return { falseValue: values[0], trueValue: values[1] };
        if (a === t && b === f) return { falseValue: values[1], trueValue: values[0] };
    }
    return null;
}

function parseSyntaxOptions(syntax: string): string[] | null {
    const unquoted = syntax.trim().replace(/^['"]|['"]$/g, "").trim();
    if (!unquoted.includes("|")) return null;
    const parts = unquoted.split("|").map(part => part.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    if (!parts.every(part => KEYWORD_TOKEN_RE.test(part))) return null;
    return Array.from(new Set(parts));
}

function parseCommentOptions(comment: string, defaultValue: string): ThemeVariableOption[] | null {
    const trimmed = comment.trim();
    if (!trimmed || /https?:\/\//i.test(trimmed)) return null;

    // Pattern 1: "off: disable animations, on: enable animations"
    const segments = trimmed.split(/\s*(?:,|\||;)\s*/).filter(Boolean);
    if (segments.length >= 2) {
        const parsed: ThemeVariableOption[] = [];
        const seen = new Set<string>();
        let allValid = true;

        for (const seg of segments) {
            const colonIdx = seg.indexOf(":");
            if (colonIdx <= 0) {
                allValid = false;
                break;
            }
            const rawKey = seg.slice(0, colonIdx).trim().replace(/^['"`]|['"`]$/g, "");
            const desc = seg.slice(colonIdx + 1).trim();
            if (!KEYWORD_TOKEN_RE.test(rawKey) || !desc || seen.has(rawKey.toLowerCase())) {
                allValid = false;
                break;
            }
            seen.add(rawKey.toLowerCase());
            parsed.push({
                value: rawKey,
                label: formatCssIdentifier(rawKey),
                description: desc,
            });
        }

        if (allValid && parsed.length >= 2) {
            const defLower = defaultValue.trim().toLowerCase();
            if (!defLower || parsed.some(o => o.value.toLowerCase() === defLower)) {
                return parsed;
            }
        }
    }

    // Pattern 2: "off | on" or "off / on"
    if (trimmed.includes("|")) {
        const tokens = trimmed.split("|").map(t => t.trim().replace(/^['"`]|['"`]$/g, "")).filter(Boolean);
        if (tokens.length >= 2 && tokens.every(t => KEYWORD_TOKEN_RE.test(t))) {
            const defLower = defaultValue.trim().toLowerCase();
            if (!defLower || tokens.some(t => t.toLowerCase() === defLower)) {
                return Array.from(new Set(tokens)).map(v => ({
                    value: v,
                    label: formatCssIdentifier(v),
                }));
            }
        }
    }

    return null;
}

function formatSectionTitle(commentText: string): string | null {
    const cleaned = commentText
        .replace(/^[\s/*=#~-]+|[\s/*=#~:-]+$/g, "")
        .replace(/\s+/g, " ")
        .trim();

    if (!cleaned || cleaned.length > 52) return null;
    if (/https?:\/\//i.test(cleaned)) return null;
    if (cleaned.includes(":") || cleaned.includes(";")) return null;
    if (/@(?:name|author|description|version|source|website|invite|donate|patreon)/i.test(cleaned)) return null;

    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function stripCssComments(input: string): string {
    return input.replace(/\/\*[\s\S]*?\*\//g, "");
}

function classifySelectorScope(selectorText: string): ThemeVariableScope | null {
    const cleaned = stripCssComments(selectorText).trim();
    if (!cleaned || cleaned.startsWith("@")) return null;

    const selectors = cleaned.split(",").map(s => s.trim()).filter(Boolean);
    if (!selectors.length) return null;

    let hasRoot = false;
    let hasBody = false;

    for (const sel of selectors) {
        // Reject descendant / child / sibling combinators (e.g. ".theme-dark .card", "body > div")
        const unwrapped = sel
            .replace(/:where\(([^()]+)\)/gi, "$1")
            .replace(/:is\(([^()]+)\)/gi, "$1")
            .trim();

        if (/[\s>+~]/.test(unwrapped)) continue;

        const lower = unwrapped.toLowerCase();
        if (lower === "body" || /^body(?:\.[a-z0-9_-]+|:[a-z0-9_-]+(?:\([^)]*\))?)+$/i.test(lower)) {
            hasBody = true;
            continue;
        }
        if (
            lower === ":root"
            || lower === "html"
            || /^(?::root|html)(?:\.[a-z0-9_-]+|:[a-z0-9_-]+(?:\([^)]*\))?)+$/i.test(lower)
            || /^\.(?:theme-dark|theme-light|theme-darker|theme-midnight|visual-refresh)(?:\.[a-z0-9_-]+|:[a-z0-9_-]+(?:\([^)]*\))?)*$/i.test(lower)
        ) {
            hasRoot = true;
        }
    }

    if (hasRoot && hasBody) return "both";
    if (hasBody) return "body";
    if (hasRoot) return "root";
    return null;
}

function mergeScopes(a: ThemeVariableScope, b: ThemeVariableScope): ThemeVariableScope {
    if (a === b) return a;
    return "both";
}

function extractImportUrl(statement: string): string | null {
    const match = /^@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')/i.exec(statement.trim());
    if (!match) return null;
    return (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "").trim() || null;
}

function scanTopLevelImports(css: string): RawImportSpan[] {
    const results: RawImportSpan[] = [];
    const len = css.length;
    let i = 0;
    let depth = 0;

    while (i < len) {
        const ch = css[i];
        const next = css[i + 1];

        // Comment
        if (ch === "/" && next === "*") {
            const end = css.indexOf("*/", i + 2);
            i = end === -1 ? len : end + 2;
            continue;
        }

        // String
        if (ch === "\"" || ch === "'") {
            const quote = ch;
            i++;
            while (i < len) {
                if (css[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (css[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }

        if (ch === "{") {
            depth++;
            i++;
            continue;
        }
        if (ch === "}") {
            depth = Math.max(0, depth - 1);
            i++;
            continue;
        }

        if (depth === 0 && ch === "@" && css.slice(i, i + 7).toLowerCase() === "@import" && /\s/.test(css[i + 7] ?? "")) {
            const start = i;
            i += 7;
            while (i < len) {
                const c = css[i];
                if (c === "/" && css[i + 1] === "*") {
                    const end = css.indexOf("*/", i + 2);
                    i = end === -1 ? len : end + 2;
                    continue;
                }
                if (c === "\"" || c === "'") {
                    const q = c;
                    i++;
                    while (i < len) {
                        if (css[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (css[i] === q) {
                            i++;
                            break;
                        }
                        i++;
                    }
                    continue;
                }
                if (c === ";") {
                    i++;
                    break;
                }
                if (c === "\n" && i + 1 < len && css[i + 1] === "@") {
                    break;
                }
                i++;
            }

            const raw = css.slice(start, i);
            const url = extractImportUrl(raw);
            if (url) {
                results.push({ start, end: i, url, raw: raw.trim() });
            }
            continue;
        }

        i++;
    }

    return results;
}

function parsePropertyBlock(name: string, blockContent: string): PropertyRuleInfo {
    const info: PropertyRuleInfo = { name };
    const clean = stripCssComments(blockContent);

    const syntaxMatch = /syntax\s*:\s*([^;]+?)(?:;|$)/i.exec(clean);
    if (syntaxMatch) info.syntax = syntaxMatch[1].trim();

    const initialMatch = /initial-value\s*:\s*([^;]+?)(?:;|$)/i.exec(clean);
    if (initialMatch) info.initialValue = initialMatch[1].trim();

    const inheritsMatch = /inherits\s*:\s*(true|false)/i.exec(clean);
    if (inheritsMatch) info.inherits = inheritsMatch[1].toLowerCase() === "true";

    return info;
}

interface ParsedBlockDecl {
    name: string;
    value: string;
    section: string;
    inlineComment?: string;
}

function parseVariableBlockDeclarations(blockContent: string, initialSection: string): ParsedBlockDecl[] {
    const decls: ParsedBlockDecl[] = [];
    const len = blockContent.length;
    let i = 0;
    let currentSection = initialSection;

    while (i < len) {
        // Skip whitespace
        while (i < len && /\s/.test(blockContent[i])) i++;
        if (i >= len) break;

        // Standalone comment -> potential section header
        if (blockContent[i] === "/" && blockContent[i + 1] === "*") {
            const end = blockContent.indexOf("*/", i + 2);
            const commentEnd = end === -1 ? len : end + 2;
            const inner = blockContent.slice(i + 2, end === -1 ? len : end);
            const section = formatSectionTitle(inner);
            if (section) currentSection = section;
            i = commentEnd;
            continue;
        }

        // Custom property declaration: --foo: value;
        if (blockContent[i] === "-" && blockContent[i + 1] === "-") {
            const nameStart = i;
            while (i < len && /[a-zA-Z0-9_-]/.test(blockContent[i])) i++;
            const name = blockContent.slice(nameStart, i);

            while (i < len && /\s/.test(blockContent[i])) i++;
            if (blockContent[i] !== ":") {
                // Skip to next semicolon/newline
                while (i < len && blockContent[i] !== ";" && blockContent[i] !== "\n") i++;
                if (blockContent[i] === ";") i++;
                continue;
            }
            i++; // skip ':'

            const valueStart = i;
            let parenDepth = 0;
            while (i < len) {
                const c = blockContent[i];
                if (c === "/" && blockContent[i + 1] === "*") {
                    const end = blockContent.indexOf("*/", i + 2);
                    i = end === -1 ? len : end + 2;
                    continue;
                }
                if (c === "\"" || c === "'") {
                    const q = c;
                    i++;
                    while (i < len) {
                        if (blockContent[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (blockContent[i] === q) {
                            i++;
                            break;
                        }
                        i++;
                    }
                    continue;
                }
                if (c === "(") parenDepth++;
                else if (c === ")") parenDepth = Math.max(0, parenDepth - 1);
                else if (c === ";" && parenDepth === 0) break;
                i++;
            }

            const rawValue = blockContent.slice(valueStart, i);
            if (blockContent[i] === ";") i++;

            // Look for trailing inline comment on the same line after ';'
            let inlineComment: string | undefined;
            const lineRestStart = i;
            while (i < len && blockContent[i] !== "\n") {
                if (blockContent[i] === "/" && blockContent[i + 1] === "*") {
                    const end = blockContent.indexOf("*/", i + 2);
                    const inner = blockContent.slice(i + 2, end === -1 ? len : end).trim();
                    if (inner) inlineComment = inner;
                    i = end === -1 ? len : end + 2;
                    break;
                }
                if (!/[ \t\r]/.test(blockContent[i])) {
                    i = lineRestStart;
                    break;
                }
                i++;
            }

            // Fallback: comment inside rawValue
            if (!inlineComment) {
                const insideComment = /\/\*([\s\S]*?)\*\//.exec(rawValue);
                if (insideComment?.[1]?.trim()) {
                    inlineComment = insideComment[1].trim();
                }
            }

            const cleanedValue = stripCssComments(rawValue)
                .replace(/\s*!important\s*$/i, "")
                .trim();

            if (SAFE_VAR_NAME_RE.test(name) && cleanedValue) {
                decls.push({
                    name,
                    value: cleanedValue,
                    section: currentSection,
                    inlineComment,
                });
            }
            continue;
        }

        // Skip non-custom-property declaration or nested block
        let nestedDepth = 0;
        while (i < len) {
            const c = blockContent[i];
            if (c === "/" && blockContent[i + 1] === "*") {
                const end = blockContent.indexOf("*/", i + 2);
                i = end === -1 ? len : end + 2;
                continue;
            }
            if (c === "\"" || c === "'") {
                const q = c;
                i++;
                while (i < len) {
                    if (blockContent[i] === "\\") {
                        i += 2;
                        continue;
                    }
                    if (blockContent[i] === q) {
                        i++;
                        break;
                    }
                    i++;
                }
                continue;
            }
            if (c === "{") {
                nestedDepth++;
            } else if (c === "}") {
                if (nestedDepth > 0) nestedDepth--;
                if (nestedDepth === 0) {
                    i++;
                    break;
                }
            } else if (c === ";" && nestedDepth === 0) {
                i++;
                break;
            }
            i++;
        }
    }

    return decls;
}

function parseHtmlDataAttributes(css: string): ThemeAttributeSetting[] {
    const clean = stripCssComments(css);
    const attrMap = new Map<string, { negated: boolean; positive: boolean; values: Set<string>; }>();

    const re = /(?:html|:root)\s*(?:(?::not\(\s*\[\s*(data-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]\s*\))|(?:\[\s*(data-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\s*\]))/gi;
    let match: RegExpExecArray | null;

    while ((match = re.exec(clean)) !== null) {
        const isNegated = Boolean(match[1]);
        const attr = (match[1] ?? match[5] ?? "").toLowerCase();
        if (!attr || !SAFE_DATA_ATTR_RE.test(attr)) continue;
        if (IGNORED_HTML_DATA_ATTRS.has(attr)) continue;
        if (IGNORED_HTML_DATA_PREFIXES.some(prefix => attr.startsWith(prefix))) continue;

        const rawVal = isNegated
            ? (match[2] ?? match[3] ?? match[4] ?? "")
            : (match[6] ?? match[7] ?? match[8] ?? "");
        const val = rawVal.trim();

        let entry = attrMap.get(attr);
        if (!entry) {
            entry = { negated: false, positive: false, values: new Set() };
            attrMap.set(attr, entry);
        }
        if (isNegated) entry.negated = true;
        else entry.positive = true;
        if (val) entry.values.add(val);
    }

    const results: ThemeAttributeSetting[] = [];
    for (const [attribute, info] of attrMap) {
        const values = Array.from(info.values);
        const negated = info.negated && !info.positive;
        const triggerValue = values[0] ?? (negated ? "off" : "true");

        const description = negated
            ? `Enabled by default · sets html[${attribute}="${triggerValue}"] when turned off`
            : values.length > 1
                ? `Sets html[${attribute}]`
                : `Sets html[${attribute}="${triggerValue}"] when turned on`;

        results.push({
            attribute,
            label: formatCssIdentifier(attribute),
            description,
            negated,
            values,
            triggerValue,
        });
    }

    return results;
}

export function parseThemeSettings(css: string): ParsedThemeSettings {
    const source = css.replace(/^\uFEFF/, "");
    const importSpans = scanTopLevelImports(source);
    const imports: ThemeImportSetting[] = [];
    const seenImportUrls = new Set<string>();

    for (const span of importSpans) {
        if (seenImportUrls.has(span.url)) continue;
        seenImportUrls.add(span.url);
        imports.push({
            url: span.url,
            label: formatImportLabel(span.url),
            raw: span.raw,
        });
    }

    const propertyMap = new Map<string, PropertyRuleInfo>();
    const variableMap = new Map<string, ThemeVariableSetting>();

    // Scan top-level blocks (depth 0 -> depth 1)
    const len = source.length;
    let i = 0;
    let preludeStart = 0;
    let lastTopLevelSection = "General";

    while (i < len) {
        const ch = source[i];
        const next = source[i + 1];

        if (ch === "/" && next === "*") {
            const end = source.indexOf("*/", i + 2);
            const inner = source.slice(i + 2, end === -1 ? len : end);
            const maybeSection = formatSectionTitle(inner);
            if (maybeSection) lastTopLevelSection = maybeSection;
            i = end === -1 ? len : end + 2;
            continue;
        }

        if (ch === "\"" || ch === "'") {
            const q = ch;
            i++;
            while (i < len) {
                if (source[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (source[i] === q) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }

        if (ch === ";") {
            preludeStart = i + 1;
            i++;
            continue;
        }

        if (ch === "{") {
            const prelude = source.slice(preludeStart, i).trim();
            const blockStart = i + 1;
            let depth = 1;
            i++;

            while (i < len && depth > 0) {
                const c = source[i];
                if (c === "/" && source[i + 1] === "*") {
                    const end = source.indexOf("*/", i + 2);
                    i = end === -1 ? len : end + 2;
                    continue;
                }
                if (c === "\"" || c === "'") {
                    const q = c;
                    i++;
                    while (i < len) {
                        if (source[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (source[i] === q) {
                            i++;
                            break;
                        }
                        i++;
                    }
                    continue;
                }
                if (c === "{") depth++;
                else if (c === "}") depth--;
                i++;
            }

            const blockContent = source.slice(blockStart, Math.max(blockStart, i - 1));
            preludeStart = i;

            const cleanPrelude = stripCssComments(prelude).trim();

            // Check @property --foo
            const propMatch = /^@property\s+(--[a-zA-Z0-9_-]+)$/i.exec(cleanPrelude);
            if (propMatch) {
                const info = parsePropertyBlock(propMatch[1], blockContent);
                propertyMap.set(info.name, info);
                continue;
            }

            // Check top-level :root / body / html / .theme-dark / .theme-light blocks
            const scope = classifySelectorScope(cleanPrelude);
            if (!scope) continue;

            const decls = parseVariableBlockDeclarations(blockContent, lastTopLevelSection);
            for (const decl of decls) {
                const existing = variableMap.get(decl.name);
                const commentOpts = decl.inlineComment
                    ? parseCommentOptions(decl.inlineComment, decl.value)
                    : null;

                let kind: ThemeVariableKind = isCssColorLiteral(decl.value) ? "color" : "text";
                let trueValue: string | undefined;
                let falseValue: string | undefined;
                let options: ThemeVariableOption[] | undefined;

                if (commentOpts) {
                    const boolPair = matchBooleanPair(commentOpts.map(o => o.value));
                    if (boolPair) {
                        kind = "boolean";
                        falseValue = boolPair.falseValue;
                        trueValue = boolPair.trueValue;
                        options = commentOpts;
                    } else {
                        kind = "select";
                        options = commentOpts;
                    }
                }

                if (existing) {
                    // Cascade: later top-level declaration overrides defaultValue
                    existing.defaultValue = decl.value;
                    existing.scope = mergeScopes(existing.scope, scope);
                    if (decl.inlineComment) {
                        existing.description = decl.inlineComment;
                    }
                    if (existing.section === "General" && decl.section !== "General") {
                        existing.section = decl.section;
                    }
                    // Upgrade control kind if newly discovered options/color are richer
                    if (kind === "boolean" || kind === "select") {
                        existing.kind = kind;
                        existing.trueValue = trueValue;
                        existing.falseValue = falseValue;
                        existing.options = options;
                    } else if (existing.kind === "text" && kind === "color") {
                        existing.kind = "color";
                    }
                } else {
                    variableMap.set(decl.name, {
                        name: decl.name,
                        label: formatCssIdentifier(decl.name),
                        description: decl.inlineComment,
                        section: decl.section,
                        kind,
                        defaultValue: decl.value,
                        trueValue,
                        falseValue,
                        options,
                        scope,
                    });
                }
            }
            continue;
        }

        i++;
    }

    // Enrich / add variables declared via @property
    for (const [name, prop] of propertyMap) {
        const syntaxOpts = prop.syntax ? parseSyntaxOptions(prop.syntax) : null;
        const boolPair = syntaxOpts ? matchBooleanPair(syntaxOpts) : null;
        const isColorSyntax = prop.syntax?.replace(/^['"]|['"]$/g, "").trim().toLowerCase() === "<color>";

        const existing = variableMap.get(name);
        if (existing) {
            if (boolPair) {
                existing.kind = "boolean";
                existing.falseValue = boolPair.falseValue;
                existing.trueValue = boolPair.trueValue;
                if (!existing.options) {
                    existing.options = syntaxOpts!.map(v => ({
                        value: v,
                        label: formatCssIdentifier(v),
                    }));
                }
            } else if (syntaxOpts) {
                existing.kind = "select";
                const existingDescMap = new Map(existing.options?.map(o => [o.value.toLowerCase(), o.description]));
                existing.options = syntaxOpts.map(v => ({
                    value: v,
                    label: formatCssIdentifier(v),
                    description: existingDescMap.get(v.toLowerCase()),
                }));
            } else if (isColorSyntax) {
                existing.kind = "color";
            }
        } else if (boolPair || syntaxOpts || isColorSyntax) {
            const defaultValue = prop.initialValue ?? syntaxOpts?.[0] ?? "";
            variableMap.set(name, {
                name,
                label: formatCssIdentifier(name),
                section: "Features",
                kind: boolPair ? "boolean" : syntaxOpts ? "select" : "color",
                defaultValue,
                falseValue: boolPair?.falseValue,
                trueValue: boolPair?.trueValue,
                options: syntaxOpts?.map(v => ({
                    value: v,
                    label: formatCssIdentifier(v),
                })),
                scope: prop.inherits === false ? "both" : "root",
            });
        }
    }

    const attributes = parseHtmlDataAttributes(source);

    return {
        variables: Array.from(variableMap.values()),
        attributes,
        imports,
    };
}

function sanitizeCssValue(value: string): string {
    // Strip unquoted semicolons/braces so a value can never break out of a CSS declaration
    let out = "";
    let quote: string | null = null;
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (quote) {
            out += ch;
            if (ch === "\\" && i + 1 < value.length) {
                out += value[++i];
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === "\"" || ch === "'") {
            quote = ch;
            out += ch;
            continue;
        }
        if (ch === ";" || ch === "{" || ch === "}") continue;
        out += ch;
    }
    return out.replace(/\s*!important\s*$/i, "").trim();
}

export function buildThemeOverrideCss(
    overrides: ThemeSettingOverrides | undefined,
    fallbackScopes?: Record<string, ThemeVariableScope>
): string {
    if (!overrides?.variables) return "";

    const rootLines: string[] = [];
    const bodyLines: string[] = [];
    const bothLines: string[] = [];

    for (const [name, rawValue] of Object.entries(overrides.variables)) {
        if (!SAFE_VAR_NAME_RE.test(name)) continue;
        const value = sanitizeCssValue(rawValue);
        if (!value) continue;

        const scope = overrides.variableScopes?.[name] ?? fallbackScopes?.[name] ?? "both";
        const line = `    ${name}: ${value} !important;`;
        if (scope === "root") rootLines.push(line);
        else if (scope === "body") bodyLines.push(line);
        else bothLines.push(line);
    }

    const blocks: string[] = [];
    if (rootLines.length) {
        blocks.push(`:root, html.theme-dark, html.theme-light {\n${rootLines.join("\n")}\n}`);
    }
    if (bodyLines.length) {
        blocks.push(`body {\n${bodyLines.join("\n")}\n}`);
    }
    if (bothLines.length) {
        blocks.push(`:root, html.theme-dark, html.theme-light, body {\n${bothLines.join("\n")}\n}`);
    }

    return blocks.join("\n\n");
}

export function stripDisabledThemeImports(css: string, disabledImports?: string[]): string {
    if (!disabledImports?.length) return css;

    const disabledSet = new Set(disabledImports.map(u => u.trim()).filter(Boolean));
    if (!disabledSet.size) return css;

    const spans = scanTopLevelImports(css);
    if (!spans.length) return css;

    let out = "";
    let cursor = 0;
    for (const span of spans) {
        if (!disabledSet.has(span.url.trim())) continue;
        out += css.slice(cursor, span.start);
        cursor = span.end;
    }
    out += css.slice(cursor);
    return out;
}

export function countThemeOverrides(overrides?: ThemeSettingOverrides): number {
    if (!overrides) return 0;
    const varCount = Object.keys(overrides.variables ?? {}).length;
    const attrCount = Object.keys(overrides.attributes ?? {}).length;
    const importCount = overrides.disabledImports?.length ?? 0;
    return varCount + attrCount + importCount;
}

export function cleanThemeOverrides(overrides: ThemeSettingOverrides): ThemeSettingOverrides | undefined {
    const variables = overrides.variables && Object.keys(overrides.variables).length
        ? { ...overrides.variables }
        : undefined;

    let variableScopes: Record<string, ThemeVariableScope> | undefined;
    if (variables && overrides.variableScopes) {
        const filtered: Record<string, ThemeVariableScope> = {};
        for (const key of Object.keys(variables)) {
            if (overrides.variableScopes[key]) {
                filtered[key] = overrides.variableScopes[key];
            }
        }
        if (Object.keys(filtered).length) variableScopes = filtered;
    }

    const attributes = overrides.attributes && Object.keys(overrides.attributes).length
        ? { ...overrides.attributes }
        : undefined;

    const disabledImports = overrides.disabledImports?.length
        ? Array.from(new Set(overrides.disabledImports))
        : undefined;

    if (!variables && !attributes && !disabledImports) return undefined;

    return {
        ...(variables ? { variables } : {}),
        ...(variableScopes ? { variableScopes } : {}),
        ...(attributes ? { attributes } : {}),
        ...(disabledImports ? { disabledImports } : {}),
    };
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { EN_DICT, EN_HEAVY } from "./dataEn";
import { RU_DICT } from "./dataRu";
import { RU_GEN } from "./dataRuGen";
import { RU_MORE } from "./dataRuMore";
import { COMMON_EMOTES, Lang, Pool, StyleId, StylePack,STYLES } from "./dataStyles";
import { MorphCtx,ruHeuristic } from "./ruMorph";

export type { Lang, StyleId };

export interface UwuOptions {
    lang: "auto" | Lang;
    style: StyleId | "mix";
    intensity: 1 | 2 | 3;
    emotes: boolean;
    actions: boolean;
    stutter: boolean;
    prefixes: boolean;
    tails: boolean;
    elongate: boolean;
    /** "!" -> "!!", "?" -> "??" */
    punctuation: boolean;
    lowercase: boolean;
    /** Words that are never modified (usernames, proper nouns) */
    keep?: string[];
    rng?: () => number;
}

export const DEFAULT_OPTS: UwuOptions = {
    lang: "auto", style: "uwu", intensity: 2,
    emotes: true, actions: true, stutter: true, prefixes: true, tails: true,
    elongate: true, punctuation: true, lowercase: false
};

// Priority: generated case forms < manual dictionary < extra words/phrases
const DICT: Record<string, string[]> = { ...RU_GEN, ...RU_DICT, ...RU_MORE, ...EN_DICT };

/** Total number of keys (words and phrases) in the dictionary */
export const dictSize = () => Object.keys(DICT).length;

// Protected tokens: code blocks, links, mentions, custom emojis, :shortcodes:
const PROTECT_RE = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s<>]+|<a?:\w+:\d+>|<(?:@[!&]?|#)\d+>|<\/[\w -]+:\d+>|<t:-?\d+(?::[tTdDfFR])?>|@(?:everyone|here)\b|@[A-Za-z0-9_.]{2,32}|(?<![\w&])#[A-Za-z0-9_-]{2,}|:[A-Za-z0-9_]{2,}:/g;
const WORD_RE = /\p{L}+(?:['’-]\p{L}+)*/gu;
const PH_OPEN = "\uE000";
const PH_CLOSE = "\uE001";
const PH_RE = /\uE000(\d+)\uE001/g;
const ONLY_PH_RE = /^(?:\uE000\d+\uE001|\s)+$/;

const P = {
    1: { dict: 0.5, chars: 0.35, stutter: 0.05, emote: 0.25, action: 0.06, prefix: 0.08, tail: 0.2, elong: 0.15, punct: 0 },
    2: { dict: 0.85, chars: 0.85, stutter: 0.12, emote: 0.5, action: 0.15, prefix: 0.2, tail: 0.45, elong: 0.3, punct: 0.25 },
    3: { dict: 1, chars: 1, stutter: 0.22, emote: 0.85, action: 0.4, prefix: 0.45, tail: 0.75, elong: 0.55, punct: 0.5 }
} as const;

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const pick = <T,>(arr: T[], rng: () => number): T => arr[Math.floor(rng() * arr.length)];

const normKey = (s: string) =>
    s.toLowerCase().replace(/ё/g, "е").replace(/’/g, "'").replace(/\s+/g, " ").trim();

function matchCase(src: string, out: string): string {
    if (!out) return out;
    if (src.length > 1 && src === src.toUpperCase() && src !== src.toLowerCase()) return out.toUpperCase();
    const f = src[0];
    if (f !== f.toLowerCase()) return out[0].toUpperCase() + out.slice(1);
    return out;
}

// ---- multi-word phrases -> single combined regex ----
let phraseRe: RegExp | null | undefined;
function getPhraseRe(): RegExp | null {
    if (phraseRe !== undefined) return phraseRe;
    const keys = Object.keys(DICT).filter(k => /\s/.test(k)).sort((a, b) => b.length - a.length);
    if (!keys.length) return (phraseRe = null);
    const src = keys.map(k =>
        k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            .replace(/[её]/g, "[её]")
            .replace(/'/g, "['’]")
            .replace(/\s+/g, "\\s+")
    ).join("|");
    return (phraseRe = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`, "giu"));
}

// ---- decoration pools ----
const poolCache = new Map<string, Pool>();
function poolFor(style: StylePack, lang: Lang): Pool {
    const key = style.id + lang;
    let p = poolCache.get(key);
    if (!p) {
        const src = style[lang];
        p = { ...src, emotes: [...src.emotes, ...(style.commonEmotes ? COMMON_EMOTES : [])] };
        if (!p.emotes.length) p.emotes = COMMON_EMOTES;
        poolCache.set(key, p);
    }
    return p;
}

// ---- fallback rules for out-of-dictionary words ----
function enRules(word: string, p: number, lvl: number, rng: () => number): string {
    let w = word;
    w = w.replace(/ove/gi, m => rng() < p ? matchCase(m, "uv") : m);
    if (lvl >= 3) w = w.replace(/th/gi, (m, off: number) => rng() < 0.6 ? matchCase(m, off === 0 ? "d" : "f") : m);
    w = w.replace(/n([aeiou])/gi, (m, v: string) =>
        rng() < p ? m[0] + (m === m.toUpperCase() ? "Y" : "y") + v : m);
    w = w.replace(/[rl]/gi, m => rng() < p ? (m === m.toUpperCase() ? "W" : "w") : m);
    return w;
}

function ruBaby(word: string, rng: () => number): string {
    // Two modes: r->l softening and sibilant lisp
    if (rng() < 0.5) {
        return word.replace(/р/g, "л").replace(/Р/g, "Л");
    }
    return word
        .replace(/ш/g, "с").replace(/Ш/g, "С")
        .replace(/ж/g, "з").replace(/Ж/g, "З")
        .replace(/ч/g, "ц").replace(/Ч/g, "Ц")
        .replace(/щ/g, "ся").replace(/Щ/g, "Ся");
}

interface Ctx {
    morph: MorphCtx;
    keep: Set<string>;
    rng: () => number;
    p: { dict: number; chars: number; stutter: number };
    lvl: number;
    stutters: number;
    allowStutter: boolean;
}

function stutterize(w: string, ctx: Ctx): string {
    if (!ctx.allowStutter || ctx.stutters >= 6 || w.length < 3) return w;
    if (/[-']/.test(w) || /(.)\1\1/.test(w) || ctx.rng() >= ctx.p.stutter) return w;
    ctx.stutters++;
    const c = w[0];
    const rest = w[0] === w[0].toUpperCase() && w.slice(1) === w.slice(1).toLowerCase()
        ? w[0].toLowerCase() + w.slice(1) : w;
    const lc = c.toLowerCase();
    const first = c; // preserve original case of first letter
    return ctx.lvl >= 3 && ctx.rng() < 0.3
        ? `${first}-${lc}-${rest}`
        : `${first}-${rest}`;
}

function transformPart(w: string, ctx: Ctx, allowStutter: boolean): string {
    const isRu = /[а-яё]/i.test(w);
    const isEn = /[a-z]/i.test(w);
    if (!isRu && !isEn) return w;
    const key = normKey(w);
    if (ctx.keep.has(key)) return w;
    const variants = DICT[key];
    if (variants && !(EN_HEAVY.has(key) && ctx.lvl < 3) && ctx.rng() < ctx.p.dict) {
        const out = matchCase(w, pick(variants, ctx.rng));
        return allowStutter ? stutterize(out, ctx) : out;
    }
    // Keep all-caps acronyms untouched
    if (w.length > 1 && w === w.toUpperCase()) return w;
    let out = w;
    if (isEn && w.length > 1) out = enRules(w, ctx.p.chars, ctx.lvl, ctx.rng);
    else if (isRu) {
        const h = ruHeuristic(w, ctx.morph);
        if (h) out = matchCase(w, h);
        else if (ctx.lvl >= 3 && ctx.p.chars >= 1 && w.length >= 4 && ctx.rng() < 0.4) out = ruBaby(w, ctx.rng);
    }
    return allowStutter ? stutterize(out, ctx) : out;
}

function transformToken(w: string, ctx: Ctx): string {
    const key = normKey(w);
    if (ctx.keep.has(key)) return w;
    if (DICT[key] || !w.includes("-")) return transformPart(w, ctx, true);
    // Compound word: transform hyphenated parts individually
    return w.split("-").map(part => part ? transformPart(part, ctx, false) : part).join("-");
}

export function uwuify(input: string, o: Partial<UwuOptions> = {}): string {
    const opts: UwuOptions = { ...DEFAULT_OPTS, ...o };
    const rng = opts.rng ?? Math.random;
    const lvl = opts.intensity;
    const style: StylePack = opts.style === "mix"
        ? pick(Object.values(STYLES), rng)
        : STYLES[opts.style] ?? STYLES.uwu;
    const base = P[lvl] ?? P[2];
    const m = style.mult;
    const p = {
        dict: clamp(base.dict * m.dict),
        chars: style.fullChars ? 1 : base.chars,
        stutter: clamp(base.stutter * m.stutter),
        emote: clamp(base.emote * m.emote),
        action: clamp(base.action * m.action),
        prefix: clamp(base.prefix * m.prefix),
        tail: clamp(base.tail * m.tail),
        elong: base.elong,
        punct: base.punct
    };
    const effLvl = style.fullChars ? 3 : lvl;

    const stash: string[] = [];
    const put = (s: string) => `${PH_OPEN}${stash.push(s) - 1}${PH_CLOSE}`;

    let text = input.replace(PROTECT_RE, s => put(s));
    if (opts.lowercase) text = text.toLowerCase();

    const plain = text.replace(PH_RE, " ");
    const cyr = (plain.match(/[а-яё]/gi) ?? []).length;
    const lat = (plain.match(/[a-z]/gi) ?? []).length;
    if (cyr + lat === 0) return input;
    const lang: Lang = opts.lang === "auto" ? (cyr > lat ? "ru" : "en") : opts.lang;

    // 1) Phrases
    const pre = getPhraseRe();
    if (pre) {
        text = text.replace(pre, s => {
            const v = DICT[normKey(s)];
            if (!v || rng() >= p.dict) return s;
            return put(matchCase(s, pick(v, rng)));
        });
    }

    // 2) Words
    const ctx: Ctx = {
        rng, p, lvl: effLvl, stutters: 0, allowStutter: opts.stutter,
        keep: new Set((opts.keep ?? []).map(normKey)),
        morph: { rng, lvl: effLvl, suffixes: style.ruSuffixes, cute: style.ruCute, used: 0 }
    };
    if (!opts.stutter) ctx.p = { ...p, stutter: 0 };
    text = text.replace(WORD_RE, w => transformToken(w, ctx));

    // 3) Stretch trailing vowels at sentence boundaries
    if (opts.elongate && p.elong > 0) {
        text = text.replace(/(\p{L}{2,})(?=(?:[.!?…]+(?=\s|$)|[.!?…]*$))/gmu, w => {
            if (rng() >= p.elong) return w;
            const last = w[w.length - 1];
            const ok = /[а-яё]/i.test(last) ? /[аеёиоуыэюя]/i : /[aiouy]/i;
            if (!ok.test(last)) return w;
            if (w[w.length - 2].toLowerCase() === last.toLowerCase()) return w;
            return w + last.repeat(1 + Math.floor(rng() * 3));
        });
    }

    // 4) Sentence/line-ending decorations
    const pool = poolFor(style, lang);
    let decos = 0;
    const MAX_DECOS = 4;
    const makeDeco = (isEnd: boolean): string => {
        if (decos >= MAX_DECOS) return "";
        const boost = isEnd ? 1.35 : 0.6;
        const parts: string[] = [];
        if (opts.tails && rng() < p.tail * boost) parts.push(pick(pool.tails, rng));
        if (opts.emotes && rng() < p.emote * boost) parts.push(pick(pool.emotes, rng));
        if (!parts.length) return "";
        decos++;
        return parts.join(" ");
    };

    const endsWithCode = (s: string) => {
        const mt = /\uE000(\d+)\uE001\s*$/.exec(s);
        return !!mt && stash[+mt[1]].startsWith("```");
    };

    const lines = text.split("\n").map(line => {
        const trimmed = line.trim();
        if (!trimmed || ONLY_PH_RE.test(trimmed)) return line;
        if (/^(?:>|#|-#)\s/.test(trimmed)) { /* quotes and headings are allowed too, handled gently */ }
        let endedWithRun = false;
        const bodyLen = line.trimEnd().length;
        let out = line.replace(/([.!?…]+)(?=\s|$)/g, (run: string, _g: string, offset: number) => {
            const atEnd = offset + run.length >= bodyLen;
            if (atEnd) endedWithRun = true;
            let r = run;
            if (opts.punctuation && lvl >= 2 && rng() < p.punct) {
                if (run === "!") r = "!".repeat(2 + Math.floor(rng() * 2));
                else if (run === "?") r = "??";
            }
            const dec = makeDeco(atEnd);
            if (!dec) return r;
            return r === "." ? " " + dec : r + " " + dec;
        });
        if (!endedWithRun && !endsWithCode(out)) {
            const dec = makeDeco(true);
            if (dec) out = out.replace(/\s+$/, "") + " " + dec;
        }
        return out;
    });
    text = lines.join("\n");

    // 5) Prefix and *action*
    if (opts.prefixes && rng() < p.prefix && !/^\s*(?:>|#|-#|\uE000\d+\uE001\s*$)/.test(text)
        && !(/^\uE000(\d+)\uE001/.test(text) && stash[+(/^\uE000(\d+)\uE001/.exec(text)![1])].startsWith("```"))) {
        text = pick(pool.prefixes, rng) + " " + text;
    }
    if (opts.actions && rng() < p.action) {
        const a = pick(pool.actions, rng);
        text = (rng() < 0.5 || endsWithCode(text)) ? `${a} ${text}` : `${text} ${a}`;
    }

    return text.replace(PH_RE, (_, i) => stash[+i]);
}

// Deterministic PRNG so uwu-ified webhook names stay consistent
function mulberry32(a: number) {
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Gentle name uwuification: letters only, no decorations, deterministic per name */
export function uwuName(name: string): string {
    let h = 2166136261;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    return uwuify(name, {
        intensity: 2, style: "uwu", emotes: false, actions: false, stutter: false,
        prefixes: false, tails: false, elongate: false, punctuation: false, lowercase: false,
        rng: mulberry32(h)
    });
}

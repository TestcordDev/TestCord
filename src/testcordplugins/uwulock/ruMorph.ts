/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Lightweight Russian morphology for out-of-dictionary words.
 * Rules are intentionally conservative so words stay easy to recognize:
 *   adjectives: diminutive suffixes
 *   adverbs:    diminutive suffixes
 *   verbs:      playful suffixes, past-tense softening, and style suffixes
 */
import { L } from "./dataUtil";

export interface MorphCtx {
    rng: () => number;
    lvl: number;
    /** Playful style suffixes; empty = do not append */
    suffixes: string[];
    /** Style cuteness multiplier */
    cute: number;
    used: number;
}

const SCALE = {
    adj: [0.3, 0.6, 0.85],
    verb: [0.12, 0.25, 0.45],
    imper: [0.3, 0.55, 0.8],
    past: [0.3, 0.55, 0.8],
    soften: [0, 0.4, 0.6]
};
const MAX_SUFFIXES = 5;

// Pronouns and function words with endings resembling adjectives or verbs
const STOP = new Set(L(
    "этого|этому|этой|этих|этим|этими|этом|того|тому|той|тех|теми|тем|том|всего|всему|всей|всех|всем|всеми|своего|своему|своей|своих|своим|своими|своём|своем|" +
    "твоего|твоему|твоей|твоих|твоим|твоими|твоём|моего|моему|моей|моих|моим|моими|моём|нашего|нашему|нашей|наших|нашим|нашими|нашем|" +
    "вашего|вашему|вашей|ваших|вашим|вашими|вашем|чьего|чьему|чьей|чьих|кого|кому|чего|чему|нашу|вашу|свою|твою|мою|" +
    "быть|есть|будет|будут|будем|будешь|будете|буду|должен|должна|должно|должны|можешь|может|могут|можем|хочет|хочешь|хотят|хотим|хотите|" +
    "иначе|вместе|потому|тогда|всегда|никогда|иногда|вообще|вдруг|сейчас|сегодня|завтра|вчера|поэтому|потом|снова|опять|тоже|также|чтобы|будто|" +
    "между|через|после|перед|около|кроме|вокруг|против|внутри|снаружи|рядом|мимо|среди|внизу|наверху|назад|вперёд|вперед|обратно"
));
const STOP_RE = new RegExp(
    "^(?:котор|кажд|друг|люб|некотор|неко|как(?:ой|ая|ое|ого|ому|ую|ие|их|им|ими|ом)$|" +
    "так(?:ой|ая|ое|ого|ому|ую|ие|их|им|ими|ом)$|сам(?:ый|ая|ое|ого|ому|ую|ые|ых|им|ими|ом|ой)$|" +
    "перв|втор|трет|четв[её]рт|пят(?:ый|ая|ое|ого|ому|ые|ых)$|шест(?:ой|ая|ое|ого|ые)$|седьм|восьм|девят|десят|" +
    "ин(?:ой|ая|ое|ого|ому|ые|ых)$)"
);

const pick = <T,>(a: T[], rng: () => number) => a[Math.floor(rng() * a.length)];

function adjective(lw: string, ctx: MorphCtx): string | null | false {
    const m = /^(.{3,}?)(ый|ий|ая|яя|ое|ые|ого|ому|ых|ыми)$/.exec(lw);
    if (!m) return false; // not an adjective
    const [, stem, end] = m;
    if (end === "ий" && !/[нкгхжчшщ]$/.test(stem)) return false;
    if (/(?:ск|цк|тск)$/.test(stem) || stem.length < 3) return null;
    if (/(?:ейш|айш)$/.test(stem)) return null; // superlative degree
    if (ctx.rng() >= Math.min(1, SCALE.adj[ctx.lvl - 1] * ctx.cute)) return null;
    const map: Record<string, string> = {
        "ый": "енький", "ий": "енький", "ая": "енькая", "яя": "енькая", "ое": "енькое", "ые": "енькие",
        "ого": "енького", "ому": "енькому", "ых": "еньких", "ыми": "енькими"
    };
    return stem + map[end];
}

function adverb(lw: string, ctx: MorphCtx): string | null | false {
    if (lw.length < 6 || !/(?:ьно|тно|дно|мно|зно|жно|вно|лно|рно|нно|иво|чно)$/.test(lw)) return false;
    if (ctx.rng() >= Math.min(1, SCALE.adj[ctx.lvl - 1] * ctx.cute)) return null;
    return lw.slice(0, -1) + "енько";
}

function suffix(ctx: MorphCtx): string | null {
    if (!ctx.suffixes.length || ctx.used >= MAX_SUFFIXES) return null;
    ctx.used++;
    return pick(ctx.suffixes, ctx.rng);
}

function verb(lw: string, ctx: MorphCtx): string | null {
    const i = ctx.lvl - 1;
    const roll = (p: number) => ctx.rng() < Math.min(1, p * ctx.cute);

    // Imperative singular
    if (/(?:[аяу]й)$/.test(lw) && lw.length >= 5) {
        return roll(SCALE.imper[i]) ? lw + "ки" : null;
    }
    if (/(?:[аяу]йте)$/.test(lw) && lw.length >= 6) {
        if (!roll(SCALE.imper[i])) return null;
        const s = suffix(ctx);
        return s ? lw + s : null;
    }
    // Masculine past tense softening
    if (/(?:ал|ил|ел|ул|ыл|ял)$/.test(lw) && lw.length >= 5) {
        return roll(SCALE.soften[i]) ? lw + "ь" : null;
    }
    // 1st person singular present/future
    if (/(?:[аяеоэ]ю|[лр]ю|[жшчщ]у)$/.test(lw) && lw.length >= 5) {
        return roll(SCALE.verb[i] * 1.5) ? lw + "шки" : null;
    }
    // Other verb forms: infinitive, 2nd/3rd person, feminine/neuter/plural past
    const other =
        (/(?:ть|ться|чь)$/.test(lw) && !/сть$/.test(lw) && lw.length >= 5) ||
        /(?:ешь|ёшь|ишь)(?:ся)?$/.test(lw) && lw.length >= 6 ||
        /(?:ает|яет|ует|юет|еет|оет|ают|яют|уют|ёт|ит|ут|ют|ят)(?:ся)?$/.test(lw) && lw.length >= 6 ||
        /(?:[аиеуыя]л(?:а|о|и))(?:сь)?$/.test(lw) && lw.length >= 6;
    if (!other || !roll(SCALE.verb[i])) return null;
    const s = suffix(ctx);
    return s ? lw + s : null;
}

/** Returns the transformed lowercase word, or null if it should remain unchanged. */
export function ruHeuristic(word: string, ctx: MorphCtx): string | null {
    const lw = word.toLowerCase();
    if (lw.length < 5) return null;
    if (STOP.has(lw.replace(/ё/g, "е")) || STOP_RE.test(lw)) return null;

    const a = adjective(lw, ctx);
    if (a !== false) return a;
    const adv = adverb(lw, ctx);
    if (adv !== false) return adv;
    return verb(lw, ctx);
}

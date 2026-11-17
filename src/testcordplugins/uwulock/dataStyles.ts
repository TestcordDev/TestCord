/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { L } from "./dataUtil";

export type Lang = "en" | "ru";
export type StyleId = "uwu" | "neko" | "kawaii" | "tsundere" | "maid" | "baby" | "shy";

export interface Pool {
    /** Prepended to the start of a message (includes trailing space) */
    prefixes: string[];
    /** Appended to the end of a sentence */
    tails: string[];
    /** *roleplay actions* */
    actions: string[];
    /** Style-specific emoticons (merged with COMMON_EMOTES when commonEmotes is true) */
    emotes: string[];
}

export interface StylePack {
    id: StyleId;
    label: string;
    desc: string;
    commonEmotes: boolean;
    /** Always apply character substitutions at full strength (baby talk) */
    fullChars: boolean;
    mult: { dict: number; emote: number; action: number; prefix: number; tail: number; stutter: number };
    /** Diminutive suffixes for out-of-dictionary Russian words */
    ruSuffixes: string[];
    /** Multiplier for Russian diminutive/softening heuristics */
    ruCute: number;
    en: Pool;
    ru: Pool;
}

export const COMMON_EMOTES = L(
    "uwu|owo|UwU|OwO|>w<|^w^|(・ω・)|(｡♥‿♥｡)|(◕‿◕✿)|(✿◠‿◠)|(*^ω^)|(≧◡≦)|(◍•ᴗ•◍)|(´,,•ω•,,)♡|(ﾉ´ヮ`)ﾉ*:･ﾟ✧|" +
    "ヽ(>∀<☆)ノ|(=^･ω･^=)|(=^-ω-^=)|ฅ^•ﻌ•^ฅ|ʕ•ᴥ•ʔ|(๑˃ᴗ˂)ﻭ|( ˘ ³˘)♥|(´｡• ᵕ •｡`)|(ᵔᴥᵔ)|(◡ ω ◡)|(*≧ω≦*)|" +
    "٩(◕‿◕｡)۶|(｡>﹏<｡)|(っ˘ω˘ς )|(๑>ᴗ<๑)|(⸝⸝ᵕᴗᵕ⸝⸝)|(´• ω •`)♡|(≧ヮ≦)|(╯✧▽✧)╯|(⁄ ⁄>⁄ ▽ ⁄<⁄ ⁄)|(｡•́︿•̀｡)|" +
    "♡|~♡|♡♡|✨|🥺|👉👈|🥺👉👈|😳|🐾|🌸|💕|💖|💗|💞|🎀|🍓|🍡|☁️|🌈|🐱|🐰|🦊|🧸|:3|:3c|x3|xD|^_^|^-^|=w=|UwU~|rawr x3"
);

export const STYLES: Record<StyleId, StylePack> = {
    uwu: {
        id: "uwu", label: "Classic UwU", desc: "Cute and playful, a little bit of everything",
        commonEmotes: true, fullChars: false,
        mult: { dict: 1, emote: 1, action: 1, prefix: 1, tail: 1, stutter: 1 },
        ruSuffixes: ["-ня", "-ня", "-ня", "-уву", "-ня~"], ruCute: 1,
        en: {
            prefixes: L("Hewwo~ |Ehehe~ |Ohhh~ |Nya~ |Awww~ |A-ano... |Mhm~ |Hmm~ |Ooh~ |Yay~ |Ehe~ |Uwaa~ "),
            tails: L("nya~|nyaa~|uwu|owo|~|rawr x3|desu~|nyan~|nya?|hehe~|mew~|purr~|pwease~|teehee~|uwu~|owo?|:3|>w<"),
            actions: L("*nuzzles*|*wags tail*|*blushes*|*snuggles*|*hugs*|*purrs*|*tilts head*|*giggles*|*pounces*|*boops your nose*|*pats head*|*cuddles*|*waves paw*|*twirls*|*sparkles*|*smiles shyly*|*pokes you*|*hides behind blanket*|*sips tea*|*nom nom*|*headpats*|*waggles ears*|*bounces happily*|*kicks feet*|*peeks*"),
            emotes: []
        },
        ru: {
            prefixes: L("Эхехе~ |Оооо~ |Ня~ |Аууу~ |А-ано... |Мхм~ |Хмм~ |Уиии~ |Ой~ |Ура~ |Ууу~ |Кьяя~ "),
            tails: L("ня~|няя~|уву|ово|~|мяу~|дэсу~|мур~|няяя~|хихи~|мурр~|пожаааалуйста~|кавай~|ня?|мяу?|:3|>w<"),
            actions: L("*мурлыкает*|*виляет хвостиком*|*краснеет*|*обнимает*|*тыкается носиком*|*тыкает пальчиком*|*гладит по головке*|*хихикает*|*прыгает от радости*|*кутается в одеялко*|*кладёт лапку*|*чмокает в щёчку*|*мяукает*|*наклоняет головку*|*шевелит ушками*|*пинает ножками*|*выглядывает из-за угла*|*трётся о ножку*|*тыкается в бочок*|*подпрыгивает*|*звенит колокольчиком*|*довольно щурится*|*тянет лапки*|*сворачивается калачиком*|*пьёт чаёк*"),
            emotes: []
        }
    },
    neko: {
        id: "neko", label: "Neko (Catgirl)", desc: "Lots of nya, meows, and purring",
        commonEmotes: true, fullChars: false,
        mult: { dict: 1, emote: 0.9, action: 1.3, prefix: 0.8, tail: 1.5, stutter: 0.6 },
        ruSuffixes: ["-ня", "-мяу", "-мяу", "-мур"], ruCute: 1,
        en: {
            prefixes: L("Nya~ |Meow~ |Mew mew~ |Nyaa~ |Purrr~ |Nyan nyan~ "),
            tails: L("nya~|nyaa~|nyaaa~|meow~|mew~|purrr~|nya nya~|nyan~|nyaw~|mrrp~|mrow?|nya!|nyahaha~"),
            actions: L("*purrs*|*licks paw*|*rubs against your leg*|*curls up in a ball*|*flicks tail*|*kneads blanket*|*meows softly*|*tilts head*|*wiggles butt before pouncing*|*perks up ears*|*stretches lazily*|*naps in a sunbeam*|*headbutts you*|*chases laser dot*|*bap bap bap*"),
            emotes: L("(=^･ω･^=)|(=^-ω-^=)|ฅ^•ﻌ•^ฅ|=^.^=|(^・ω・^)|ฅ(＾・ω・＾ฅ)|(ΦωΦ)|🐱|🐾|😺|😸|😻")
        },
        ru: {
            prefixes: L("Мяу~ |Ня~ |Мур-мяу~ |Нявк~ |Мурр~ |Мяу-мяу~ "),
            tails: L("ня~|няя~|мяу~|мурр~|мур-мур~|ня-ня~|нявк~|мрррр~|мяу?|ня!|няхаха~|мяууу~"),
            actions: L("*мурлыкает*|*вылизывает лапку*|*трётся о ножку*|*сворачивается клубочком*|*помахивает хвостиком*|*топчет лапками одеялко*|*тихо мяукает*|*наклоняет головку*|*виляет попкой перед прыжком*|*навострил ушки*|*лениво потягивается*|*дремлет на солнышке*|*бодает лбом*|*гоняется за лазерной точкой*|*тыдыщ лапкой*"),
            emotes: L("(=^･ω･^=)|(=^-ω-^=)|ฅ^•ﻌ•^ฅ|=^.^=|(^・ω・^)|ฅ(＾・ω・＾ฅ)|(ΦωΦ)|🐱|🐾|😺|😸|😻")
        }
    },
    kawaii: {
        id: "kawaii", label: "Kawaii (Anime)", desc: "Sparkles, kyaa~, sugoi~, and senpai~",
        commonEmotes: true, fullChars: false,
        mult: { dict: 1, emote: 1.3, action: 0.8, prefix: 1.3, tail: 1, stutter: 0.8 },
        ruSuffixes: ["-ня", "-кавай", "-ня"], ruCute: 1.2,
        en: {
            prefixes: L("Kyaa~ |Sugoi~ |Ara ara~ |Ehh~? |Waa~ |Yatta~ |Nyaa~ |Ohayo~ |Ne ne~ "),
            tails: L("kawaii desu~|sugoi~|senpai~|desu~|nya~|yatta~|ganbatte~|kyaa~|ne~|~✨|desu ne~|(*≧ω≦)|uwu~"),
            actions: L("*sparkles*|*eyes sparkle*|*claps happily*|*makes peace sign*|*twirls around*|*blushes bright red*|*throws confetti*|*bounces excitedly*|*clasps hands together*|*does a cute pose*|*heart eyes*"),
            emotes: L("✧･ﾟ: *✧･ﾟ:*|(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧|(★ω★)|(☆▽☆)|☆彡|✿|❀|⭐|💫|🌟|🎀|(≧∇≦)/|(*´∀`*)")
        },
        ru: {
            prefixes: L("Кьяя~ |Сугоой~ |Ара-ара~ |Ээх~? |Вааа~ |Ятта~ |Охайо~ |Не-не~ |Няя~ "),
            tails: L("кавайно~|суго-ой~|сенпай~|дэсу~|ня~|ятта~|ганбатте~|кьяя~|не~|~✨|дэсу не~|уву~"),
            actions: L("*сверкает*|*глазки блестят*|*радостно хлопает*|*показывает викторию*|*кружится*|*краснеет до ушей*|*рассыпает конфетти*|*подпрыгивает от восторга*|*складывает ладошки*|*делает милую позу*|*глаза-сердечки*"),
            emotes: L("✧･ﾟ: *✧･ﾟ:*|(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧|(★ω★)|(☆▽☆)|☆彡|✿|❀|⭐|💫|🌟|🎀|(≧∇≦)/|(*´∀`*)")
        }
    },
    tsundere: {
        id: "tsundere", label: "Tsundere", desc: "\"B-baka!\", \"It's not like I care...\"",
        commonEmotes: false, fullChars: false,
        mult: { dict: 0.45, emote: 0.8, action: 1.4, prefix: 1.8, tail: 1.5, stutter: 1.8 },
        ruSuffixes: [], ruCute: 0.3,
        en: {
            prefixes: L("B-baka! |I-it's not like I wanted to say this, but |H-hmph! |W-whatever! |T-tch... |D-don't get the wrong idea, but |I-idiot... "),
            tails: L("...b-baka!|...not that I care!|hmph!|d-dummy!|...i-idiot.|...n-not that I'm happy or anything!|...d-don't misunderstand!|tch."),
            actions: L("*looks away*|*crosses arms*|*blushes furiously*|*turns away*|*puffs cheeks*|*pouts*|*fidgets with hair*|*stomps foot*"),
            emotes: L("( ˘⌓˘ )|(¬_¬)|(｀へ´)|(>_<)|(///_///)|😤|💢|😳|(๑•́ ₃ •̀๑)|(`ε´)|(・`ω´・)")
        },
        ru: {
            prefixes: L("Д-дурак! |Это не то чтобы я хотел сказать, но |Х-хмпф! |Т-тц... |Н-ну и ладно! |Н-не пойми неправильно, но |Д-дурачок... "),
            tails: L("...д-дурак!|...н-не то чтобы мне было важно!|хмпф!|б-бака!|...д-дурачок.|...н-не то чтобы я рад или что-то такое!|...н-не подумай ничего такого!|тц."),
            actions: L("*отворачивается*|*скрещивает руки*|*краснеет до ушей*|*надувает щёки*|*бурчит*|*дуется*|*теребит волосы*|*топает ножкой*"),
            emotes: L("( ˘⌓˘ )|(¬_¬)|(｀へ´)|(>_<)|(///_///)|😤|💢|😳|(๑•́ ₃ •̀๑)|(`ε´)|(・`ω´・)")
        }
    },
    maid: {
        id: "maid", label: "Maid", desc: "\"Master~\", curtsies, and tea",
        commonEmotes: true, fullChars: false,
        mult: { dict: 0.85, emote: 1, action: 1.3, prefix: 1.4, tail: 1.3, stutter: 0.7 },
        ruSuffixes: ["-ня", "-дэсу"], ruCute: 0.8,
        en: {
            prefixes: L("Goshujin-sama~ |Yes, mastew~ |Okaewi~ |Ahem~ |As you wish, mastew~ "),
            tails: L("goshujin-sama~|nya~|desu~|at youw sewvice~|mastew~|♡|pwease enjoy~|yes, mastew~"),
            actions: L("*curtsies*|*bows politely*|*serves tea*|*smooths apron*|*dusts the shelves*|*folds hands neatly*|*carries a tray*|*adjusts headband*"),
            emotes: L("(｡•̀ᴗ-)✧|( •̀ ω •́ )✧|(๑•̀ㅂ•́)و✧|🍵|☕|🧁|🎀")
        },
        ru: {
            prefixes: L("Господин~ |Да, господин~ |Окаэри~ |Кхм~ |Как пожелаете, господин~ "),
            tails: L("господин~|ня~|дэсу~|к вашим услугам~|гошуджин-сама~|♡|угощайтесь~|да, господин~"),
            actions: L("*делает книксен*|*вежливо кланяется*|*подаёт чаёк*|*поправляет фартучек*|*вытирает пыль с полок*|*аккуратно складывает ручки*|*несёт поднос*|*поправляет заколку*"),
            emotes: L("(｡•̀ᴗ-)✧|( •̀ ω •́ )✧|(๑•̀ㅂ•́)و✧|🍵|☕|🧁|🎀")
        }
    },
    baby: {
        id: "baby", label: "Baby Talk", desc: "Full letter replacement, goo-goo, and babbling",
        commonEmotes: true, fullChars: true,
        mult: { dict: 1, emote: 1, action: 1.2, prefix: 1, tail: 1.3, stutter: 0.8 },
        ruSuffixes: ["-ня", "-ки", "-ня"], ruCute: 1.2,
        en: {
            prefixes: L("Goo goo~ |Aww~ |Hehe~ |Bubu~ |Wawa~ "),
            tails: L("bubu~|goo goo~|da da~|hehe~|uwu|baba~|wawa~|nyaa~|mama~"),
            actions: L("*sucks thumb*|*waves tiny hands*|*giggles*|*kicks little feet*|*claps tiny hands*|*hugs plushie*|*crawls over*|*blows spit bubbles*"),
            emotes: L("🍼|🧸|👶|(｡･ω･｡)|(◕ᴗ◕✿)")
        },
        ru: {
            prefixes: L("Агу~ |Ааа~ |Хихи~ |Бубу~ |Гули-гули~ "),
            tails: L("бубу~|агу~|агуши~|гули-гули~|хихи~|баба~|ляля~|ня~|мама~"),
            actions: L("*сосёт пальчик*|*машет ручками*|*агукает*|*топает ножками*|*хлопает в ладошки*|*обнимает мишку*|*ползёт навстречу*|*пускает пузыри*"),
            emotes: L("🍼|🧸|👶|(｡･ω･｡)|(◕ᴗ◕✿)")
        }
    },
    shy: {
        id: "shy", label: "Shy", desc: "Stuttering, ellipses, and \"u-um...\"",
        commonEmotes: false, fullChars: false,
        mult: { dict: 0.8, emote: 0.9, action: 1.5, prefix: 1.8, tail: 1.5, stutter: 2.2 },
        ruSuffixes: ["-ня"], ruCute: 0.7,
        en: {
            prefixes: L("U-um... |A-ano... |E-eto... |S-sorry but... |M-maybe... |I-it's just... "),
            tails: L("...i-if that's okay...|...s-sowwy...|...u-um...|...i-is that okay?|...m-mmm...|...p-pwease don't wook...|...a-ano..."),
            actions: L("*hides face*|*fidgets*|*pokes fingers together*|*blushes*|*looks down*|*hides behind sleeves*|*peeks through fingers*|*shrinks a little*"),
            emotes: L("(⁄ ⁄•⁄ω⁄•⁄ ⁄)|(｡>﹏<｡)|(⸝⸝ᵕᴗᵕ⸝⸝)|(//ω//)|(*/ω＼*)|😳|🥺|👉👈|( ´•̥×•̥` )")
        },
        ru: {
            prefixes: L("Э-это... |А-ано... |П-прости но... |Н-ну... |М-может... |П-просто... "),
            tails: L("...е-если можно...|...п-простите...|...э-это...|...э-это нормально?|...м-ммм...|...п-пожалуйста не смотрите...|...а-ано..."),
            actions: L("*прячет лицо*|*теребит рукав*|*тыкает пальчики друг в друга*|*краснеет*|*смотрит в пол*|*прячется за рукавами*|*подглядывает сквозь пальцы*|*сжимается*"),
            emotes: L("(⁄ ⁄•⁄ω⁄•⁄ ⁄)|(｡>﹏<｡)|(⸝⸝ᵕᴗᵕ⸝⸝)|(//ω//)|(*/ω＼*)|😳|🥺|👉👈|( ´•̥×•̥` )")
        }
    }
};

export const STYLE_IDS = Object.keys(STYLES) as StyleId[];

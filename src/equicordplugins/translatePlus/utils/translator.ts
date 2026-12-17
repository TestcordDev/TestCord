/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordRequestCoordinator } from "@api/index";
import { settings } from "@equicordplugins/translatePlus/settings";

import type { Translation } from "../misc/types";

const TOKI_PONA_DICTIONARY = /\b(?:leko|weka|pan|lete|linja|lipu|suli|nimi|akesi|misikeke|selo|ike|sijelo|sona|lili|pimeja|ante|jo|loje|telo|walo|kijetesantakalu|kasi|waso|wile|utala|lukin|sina|lape|ma|pilin|jasima|la|olin|pipi|meso|lawa|pi|pakala|oko|tan|ken|jaki|unpa|esun|seme|sitelen|len|kule|soko|open|ala|tenpo|lon|sinpin|pini|kokosila|mama|musi|monsi|mewika|taso|ona|mun|kiwen|tomo|mute|mi|nena|palisa|meli|laso|wawa|ale|kipisi|kulupu|ilo|lupa|nanpa|en|mu|jelo|kili|tonsi|moku|ni|kama|pu|poki|monsuta|sin|lasina|poka|soweli|sewi|elena|epiku|moli|pona|lanpan|alasa|anu|kute|uta|luka|suno|sama|awen|namako|suwi|noka|seli|mije|sike|jan|pali|tawa|inli|nasa|mani|wan|insa|nijon|nasin|kalama|ijo|toki|anpa|kala|kepeken|ko|kon|pana|tu|supa|kin|usawi|yupekosi)\b/g;
const SITELEN_DICTIONARY = /(?:󱤀|󱤁|󱤂|󱤃|󱤄|󱤅|󱤆|󱤇|󱤈|󱤉|󱤊|󱤋|󱤌|󱤍|󱤎|󱤏|󱤐|󱤑|󱤒|󱤓|󱤔|󱤕|󱤖|󱤗|󱤘|󱤙|󱤚|󱤛|󱤜|󱤝|󱤞|󱤟|󱤠|󱤡|󱤢|󱤣|󱤤|󱤥|󱤦|󱤧|󱤨|󱤩|󱤪|󱤫|󱤬|󱤭|󱤮|󱤯|󱤰|󱤱|󱤲|󱤳|󱤴|󱤵|󱤶|󱤷|󱤸|󱤹|󱤺|󱤻|󱤼|󱤽|󱤾|󱤿|󱥀|󱥁|󱥂|󱥃|󱥄|󱥅|󱥆|󱥇|󱥈|󱥉|󱥊|󱥋|󱥌|󱥍|󱥎|󱥏|󱥐|󱥑|󱥒|󱥓|󱥔|󱥕|󱥖|󱥗|󱥘|󱥙|󱥚|󱥛|󱥜|󱥝|󱥞|󱥟|󱥠|󱥡|󱥢|󱥣|󱥤|󱥥|󱥦|󱥧|󱥨|󱥩|󱥪|󱥫|󱥬|󱥭|󱥮|󱥯|󱥰|󱥱|󱥲|󱥳|󱥴|󱥵|󱥶|󱥷|󱦠|󱦡|󱦢|󱦣|󱥸|󱥹|󱥺|󱥻|󱥼|󱥽|󱥾|󱥿|󱦀|󱦁|󱦂|󱦃|󱦄|󱦅|󱦆|󱦇|󱦈|󱦐|󱦑|󱦒|󱦓|󱦔|󱦕|󱦖|󱦗|󱦘|󱦙|󱦚|󱦛|󱦜|󱦝)/;
const SHAVIAN_REGEX = /[\u{10450}-\u{1047F}]+/u;
const PUNCTUATION_MAP: Record<string, string> = {
    '"': "\"",
    "«": "\"",
    "»": "\"",
    ",": ",",
    "!": "!",
    "?": "?",
    ".": ".",
    "(": "(",
    ")": ")",
    "/": "/",
    ";": ";",
    ":": ":"
};

function isTokiPona(text: string) {
    return (text.match(TOKI_PONA_DICTIONARY) || []).length >= text.split(/\s+/).length * 0.5;
}

function isSitelen(text: string) {
    return SITELEN_DICTIONARY.test(text);
}

function isShavian(text: string) {
    return SHAVIAN_REGEX.test(text);
}

const SHAVIAN_DICT_URL = "https://raw.githubusercontent.com/ForkPrince/TranslatePlus/322199d5fdb1a9506591c9f4a2826338b5d67e38/shavian.json";
const SITELEN_DICT_URL = "https://raw.githubusercontent.com/ForkPrince/TranslatePlus/5ca152b134ea11433971f21b2ef8d556d4306717/sitelen-pona.json";
// Pinned to a commit hash, so the contents never change. Cache for a day; with
// the TestcordHelper network optimizations off this is a plain passthrough fetch.
const DICT_TTL_MS = 86_400_000;

async function translateShavian(message: string) {
    const dictionary = await TestcordRequestCoordinator.request({
        key: `translatePlus:dict:${SHAVIAN_DICT_URL}`,
        ttlMs: DICT_TTL_MS,
        run: () => fetch(SHAVIAN_DICT_URL).then(r => r.json()),
    });

    let translated = "";
    const words = message.split(/\s+/);

    for (let word of words) {
        let punctuationBefore = "", punctuationAfter = "";

        if (word[0] in PUNCTUATION_MAP) {
            punctuationBefore = PUNCTUATION_MAP[word[0]];
            word = word.slice(1);
        }

        if (word[word.length - 1] in PUNCTUATION_MAP) {
            punctuationAfter = PUNCTUATION_MAP[word[word.length - 1]];
            word = word.slice(0, -1);
        }

        translated += punctuationBefore;

        if (word in dictionary) translated += dictionary[word];
        else translated += word;

        translated += punctuationAfter + " ";
    }

    return translated.trim();
}

let sitelenDictionary: Record<string, string> | undefined;
let sitelenPattern: RegExp | undefined;

async function translateSitelen(message: string) {
    message = Array.from(message).join(" ");

    const dictionary = await TestcordRequestCoordinator.request({
        key: `translatePlus:dict:${SITELEN_DICT_URL}`,
        ttlMs: DICT_TTL_MS,
        run: () => fetch(SITELEN_DICT_URL).then(r => r.json()),
    });

    if (dictionary !== sitelenDictionary || !sitelenPattern) {
        const sorted = Object.keys(dictionary).sort((a, b) => b.length - a.length);
        sitelenPattern = new RegExp(`(${sorted.join("|")})`, "g");
        sitelenDictionary = dictionary;
    }

    const translate = message.replace(sitelenPattern, match => dictionary[match]);

    return translate;
}

async function google(target: string, text: string) {
    if (!text) return { src: "", text: "" };
    try {
        const res = await fetch(`https://translate.googleapis.com/translate_a/single?${new URLSearchParams({ client: "gtx", sl: "auto", tl: target, dt: "t", dj: "1", source: "input", q: text })}`);
        if (!res.ok) throw new Error(`Request failed with status ${res.status}`);
        const translate = await res.json();

        return {
            src: translate.src,
            text: translate.sentences?.map(s => s.trans).filter(Boolean).join("\n")
        };
    } catch (error) {
        console.error("[TranslatePlus] Google Translate request failed:", error);
        return { src: "en", text: "Translation failed due to an error." };
    }
}

const inFlightTranslations = new Map<string, Promise<Translation>>();

export async function translate(text: string): Promise<Translation> {
    const { target, toki, sitelen, shavian } = settings.store;
    const key = `${target}\0${+toki}${+sitelen}${+shavian}\0${text}`;
    const existing = inFlightTranslations.get(key);
    if (existing) return existing;

    const promise = translateUncached(text, target, toki, sitelen, shavian);
    inFlightTranslations.set(key, promise);
    try {
        return await promise;
    } finally {
        if (inFlightTranslations.get(key) === promise) inFlightTranslations.delete(key);
    }
}

async function translateUncached(text: string, target: string, toki: boolean, sitelen: boolean, shavian: boolean): Promise<Translation> {
    const output = { src: "", text: "" };

    if ((isTokiPona(text) || isSitelen(text)) && (toki || sitelen)) {
        if (isSitelen(text) && sitelen) text = await translateSitelen(text);

        console.log(text);

        const translate = await (await fetch("https://aiapi.serversmp.xyz/toki", {
            method: "POST",
            headers: {
                "Accept": "application/json",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                text: text,
                src: "tl",
                target: "en"
            })
        })).json();

        console.log(translate);

        output.src = "tp";
        output.text = target === "en" ? translate.translation[0] : (await google(target, translate.translation[0])).text;
    } else if (isShavian(text) && shavian) {
        const translate = await translateShavian(text);

        output.src = "sh";
        output.text = target === "en" ? translate : (await google(target, translate)).text;
    } else {
        const translate = await google(target, text);

        output.src = translate.src;
        output.text = translate.text;
    }

    return output;
}

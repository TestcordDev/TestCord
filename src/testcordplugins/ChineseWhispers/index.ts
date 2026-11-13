/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessagePreSendListener, MessageSendListener,removeMessagePreSendListener, } from "@api/MessageEvents";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const languages: string[] = [
    "en", // English
    "af", // Afrikaans
    "sq", // Albanian
    "am", // Amharic
    "ar", // Arabic
    "hy", // Armenian
    "az", // Azerbaijani
    "eu", // Basque
    "be", // Belarusian
    "bn", // Bengali
    "bs", // Bosnian
    "bg", // Bulgarian
    "ca", // Catalan
    "ceb", // Cebuano
    "ny", // Chichewa (Chewa, Nyanja)
    "zh", // Chinese (Simplified and Traditional)
    "co", // Corsican
    "hr", // Croatian
    "cs", // Czech
    "da", // Danish
    "nl", // Dutch
    "eo", // Esperanto
    "et", // Estonian
    "tl", // Filipino (Tagalog)
    "fi", // Finnish
    "fr", // French
    "fy", // Frisian
    "gl", // Galician
    "ka", // Georgian
    "de", // German
    "el", // Greek
    "gu", // Gujarati
    "ht", // Haitian Creole
    "ha", // Hausa
    "haw", // Hawaiian
    "iw", // Hebrew
    "hi", // Hindi
    "hmn", // Hmong
    "hu", // Hungarian
    "is", // Icelandic
    "ig", // Igbo
    "id", // Indonesian
    "ga", // Irish
    "it", // Italian
    "ja", // Japanese
    "jv", // Javanese
    "kn", // Kannada
    "kk", // Kazakh
    "km", // Khmer
    "rw", // Kinyarwanda
    "ko", // Korean
    "ku", // Kurdish
    "ky", // Kyrgyz
    "lo", // Lao
    "la", // Latin
    "lv", // Latvian
    "lt", // Lithuanian
    "lb", // Luxembourgish
    "mk", // Macedonian
    "mg", // Malagasy
    "ms", // Malay
    "ml", // Malayalam
    "mt", // Maltese
    "mi", // Maori
    "mr", // Marathi
    "mn", // Mongolian
    "my", // Burmese
    "ne", // Nepali
    "no", // Norwegian
    "or", // Odia (Oriya)
    "ps", // Pashto
    "fa", // Persian
    "pl", // Polish
    "pt", // Portuguese
    "pa", // Punjabi
    "ro", // Romanian
    "ru", // Russian
    "sm", // Samoan
    "gd", // Scots Gaelic
    "sr", // Serbian
    "st", // Sesotho
    "sn", // Shona
    "sd", // Sindhi
    "si", // Sinhala
    "sk", // Slovak
    "sl", // Slovenian
    "so", // Somali
    "es", // Spanish
    "su", // Sundanese
    "sw", // Swahili
    "sv", // Swedish
    "tg", // Tajik
    "ta", // Tamil
    "tt", // Tatar
    "te", // Telugu
    "th", // Thai
    "tr", // Turkish
    "tk", // Turkmen
    "uk", // Ukrainian
    "ur", // Urdu
    "ug", // Uyghur
    "uz", // Uzbek
    "vi", // Vietnamese
    "cy", // Welsh
    "xh", // Xhosa
    "yi", // Yiddish
    "yo", // Yoruba
    "zu" // Zulu
];

const MAX_INTENSITY = 20;

const settings = definePluginSettings({
    intensity: {
        type: OptionType.SLIDER,
        description: "How many languages the message is translated between- More for more distortion, less for minor changes",
        default: 5,
        markers: [2, 3, 5, 8, 10, 15, MAX_INTENSITY],
        stickToMarkers: false,
    },
    shuffle: {
        type: OptionType.BOOLEAN,
        description: "If the languages array should be shuffled with every message. Better variety but you will not be able to reproduce messages",
        default: true
    }
});

export async function comedicChineseWhispers(inputText: string, language: string[]): Promise<string> {
    if (!inputText.trim()) return inputText;
    let currentText = inputText;
    const chain = language.concat("en");

    for (let i = 0; i < chain.length; i++) {
        const sourceLang = i === 0 ? "auto" : chain[i - 1];
        const targetLang = chain[i];

        try {
            const translation = await translateText(sourceLang, targetLang, currentText);
            if (translation) currentText = translation;
        } catch {
            break;
        }
    }

    return currentText;
}

async function translateText(sourceLang: string, targetLang: string, text: string): Promise<string> {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sourceLang}&tl=${targetLang}&dt=t&dj=1&q=${encodeURIComponent(text)}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
        throw new Error(`Failed to translate from ${sourceLang} to ${targetLang}: ${response.status}`);
    }

    const { sentences }: { sentences?: { trans?: string; }[]; } = await response.json();
    const translatedText = (sentences ?? []).map(s => s?.trans).filter(Boolean).join("");

    return translatedText || text;
}

const presendObject: MessageSendListener = async (_channelId, msg) => {
    if (!msg.content?.trim()) return;
    const count = Math.max(2, Math.min(MAX_INTENSITY, Math.round(settings.store.intensity || 5)));
    const pool = settings.store.shuffle
        ? [...languages].sort(() => Math.random() - 0.5)
        : languages;
    msg.content = await comedicChineseWhispers(msg.content, pool.slice(0, count));
};

export default definePlugin({
    id: "ChineseWhispers",
    name: "ChineseWhispers",
    description: "Translate plugin but 20x more funny",
    tags: ["Chat", "Fun"],
    authors: [TestcordDevs.x2b],
    dependencies: ["MessageEventsAPI"],
    start()
    {
        addMessagePreSendListener(presendObject);
    },
    stop()
    {
        removeMessagePreSendListener(presendObject);
    },
    settings
});

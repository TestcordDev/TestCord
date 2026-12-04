/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import messages from "./messages.json";

export type JokeKey = keyof typeof messages;

export function localizeJoke(original: string, key: JokeKey, locale: string, enabled: boolean) {
    if (!enabled) return original;
    const translations: Record<string, string> = messages[key];
    return translations[locale] ?? translations["en-US"] ?? original;
}

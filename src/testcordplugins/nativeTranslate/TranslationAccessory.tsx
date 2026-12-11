/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { rerenderMessageAccessories } from "@api/MessageAccessories";
import { Message } from "@vencord/discord-types";
import { Parser } from "@webpack/common";

import { TranslateIcon } from "./TranslateIcon";
import { cl, TranslationValue } from "./utils";

const activeTranslations = new Map<string, TranslationValue>();

export function hasTranslation(messageId: string | undefined): boolean {
    return !!messageId && activeTranslations.size > 0 && activeTranslations.has(messageId);
}

export function handleTranslate(messageId: string, data: TranslationValue) {
    activeTranslations.set(messageId, data);
    rerenderMessageAccessories(messageId);
}

function dismissTranslation(messageId: string) {
    if (activeTranslations.delete(messageId)) {
        rerenderMessageAccessories(messageId);
    }
}

function Dismiss({ onDismiss }: { onDismiss: () => void; }) {
    return (
        <button onClick={onDismiss} className={cl("dismiss")}>
            Dismiss
        </button>
    );
}

export function TranslationAccessory({ message }: { message: Message; }) {
    if ((message as any).vencordEmbeddedBy) return null;
    const translation = activeTranslations.get(message.id);
    if (!translation) return null;

    return (
        <span className={cl("accessory")}>
            <TranslateIcon width={16} height={16} className={cl("accessory-icon")} />
            {Parser.parse(translation.text)}
            <br />
            (translated from {translation.sourceLanguage} - <Dismiss onDismiss={() => dismissTranslation(message.id)} />)
        </span>
    );
}

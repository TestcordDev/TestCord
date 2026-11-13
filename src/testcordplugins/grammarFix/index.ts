/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
    addMessagePreSendListener,
    MessageSendListener,
    removeMessagePreSendListener,
} from "@api/MessageEvents";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

const logger = new Logger("GrammarFix");

const WORD_TOKEN_RE = /\b[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*\b/g;

const settings = definePluginSettings({
    autoCapitalization: {
        type: OptionType.BOOLEAN,
        description: "Auto Capitalization to the first letter",
        default: true,
    },
    autoPunctuation: {
        type: OptionType.BOOLEAN,
        description: "Auto Punctuation at the end of a sentence",
        default: true,
    },
    autoWordReplacement: {
        type: OptionType.BOOLEAN,
        description: "Auto replaces common misspelled words",
        default: true,
    },
});

const getPresend = (dictionary: Record<string, string>) => {
    const presendObject: MessageSendListener = (_, msg) => {
        msg.content = msg.content.trim();
        if (!msg.content.includes("```") && /\w/.test(msg.content.charAt(0))) {
            if (settings.store.autoWordReplacement && dictionary && typeof dictionary === "object") {
                msg.content = msg.content.replace(WORD_TOKEN_RE, match => {
                    const lower = match.toLowerCase();
                    return Object.hasOwn(dictionary, lower) ? dictionary[lower] : match;
                });
            }

            if (settings.store.autoPunctuation) {
                if (
                    /[A-Z0-9]/i.test(msg.content.charAt(msg.content.length - 1))
                ) {
                    if (
                        !msg.content.startsWith(
                            "http",
                            msg.content.lastIndexOf(" ") + 1,
                        )
                    )
                        msg.content += ".";
                }
            }

            // Ensure sentences are capitalized after punctuation
            if (settings.store.autoCapitalization) {
                msg.content = msg.content.replace(/([.!?])\s*(\w)/g, match =>
                    match.toUpperCase(),
                );

                // Ensure the first character of the entire message is capitalized
                if (!msg.content.startsWith("http")) {
                    msg.content =
                        msg.content.charAt(0).toUpperCase() +
                        msg.content.slice(1);
                }
            }
        }
    };
    return presendObject;
};

export default definePlugin({
    id: "GrammarFix",
    name: "GrammarFix",
    description: "Automatic punctuation, capitalization and word replacement",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["MessageEventsAPI"],
    settings,
    _presendListener: null as MessageSendListener | null,
    _abortController: null as AbortController | null,
    _generation: 0,
    async start() {
        const generation = ++this._generation;
        const abortController = new AbortController();
        this._abortController = abortController;

        try {
            const response = await fetch(
                "https://raw.githubusercontent.com/wont-stream/dictionary/6b9d2f06a1d89103fb7249f41de4db6811e3d374/index.min.json",
                { signal: abortController.signal }
            );
            if (!response.ok) {
                logger.warn(`Failed to fetch dictionary: HTTP ${response.status}`);
                return;
            }
            const dictionary = await response.json();
            if (abortController.signal.aborted || generation !== this._generation) return;

            this._presendListener = getPresend(dictionary);
            addMessagePreSendListener(this._presendListener);
        } catch (e) {
            if (!abortController.signal.aborted) {
                logger.error("Failed to load grammar dictionary:", e);
            }
        }
    },
    stop() {
        this._generation++;
        this._abortController?.abort();
        this._abortController = null;
        if (this._presendListener) {
            removeMessagePreSendListener(this._presendListener);
            this._presendListener = null;
        }
    },
});

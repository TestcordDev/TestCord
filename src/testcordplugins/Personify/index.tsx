/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { TestcordDevs } from "@utils/constants";

import { LOCAL_PROVIDER_OPTIONS, testcordChat } from "../../testcordplugins/TestcordAI/aiProvider";

const settings = definePluginSettings({
    rewriteEnabled: {
        type: OptionType.BOOLEAN,
        description: "Rewrite outgoing messages using the configured persona.",
        default: true
    },
    prompt: {
        type: OptionType.STRING,
        description: "Describe how outgoing messages should be rewritten.",
        default: "Rewrite the message in a playful, cute voice. Preserve its meaning, language, links, mentions, emojis, and formatting. Do not answer the message or add explanations."
    },
    provider: {
        type: OptionType.SELECT,
        description: "AI provider",
        options: LOCAL_PROVIDER_OPTIONS,
        default: "testcord"
    },
    groqModel: {
        type: OptionType.STRING,
        description: "Model override when using Groq",
        default: "llama-3.1-8b-instant",
        hidden: () => settings.store.provider !== "groq"
    }
});

export default definePlugin({
    name: "Personify",
    description: "Rewrite outgoing messages using a configurable AI persona.",
    authors: [TestcordDevs.x2b],
    tags: ["Chat", "Fun"],
    dependencies: ["MessageEventsAPI"],
    enabledByDefault: false,
    settings,

    async onBeforeMessageSend(_channelId, message) {
        const original = message.content;
        if (!settings.store.rewriteEnabled || !original.trim() || original.startsWith("/") || original.includes("```")) return;

        try {
            const rewritten = (await testcordChat({
                provider: settings.store.provider,
                groqModel: settings.store.groqModel,
                messages: [
                    { role: "system", content: settings.store.prompt },
                    { role: "user", content: original }
                ],
                temperature: 0.7,
                maxTokens: 512
            })).trim();

            if (rewritten && rewritten.length <= 1900 && rewritten.length <= original.length * 3) {
                message.content = rewritten;
            }
        } catch (error) {
            console.error("[Personify] Failed to rewrite message:", error);
        }
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Text } from "@webpack/common";

const UNICODE_WS = /\s/;

function isWhitespaceCode(code: number, ch: string): boolean {
    if (code <= 32) {
        return code === 32 || (code >= 9 && code <= 13);
    }
    return code >= 128 && UNICODE_WS.test(ch);
}

function countWords(text: string | undefined, stopAfter?: number): number {
    if (!text) return 0;
    let count = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i++) {
        const ws = isWhitespaceCode(text.charCodeAt(i), text[i]);
        if (ws) {
            inWord = false;
        } else if (!inWord) {
            inWord = true;
            count++;
            if (stopAfter !== undefined && count > stopAfter) return count;
        }
    }
    return count;
}

function WordCount({ messageContent }: { messageContent: string; }) {
    const wordCount = countWords(messageContent);
    if (wordCount <= 5) return null;
    const characters = messageContent.length;

    return (
        <div>
            <Text
                variant="text-xs/normal"
                style={{ color: "var(--text-muted)" }}
            >
                {wordCount} words, {characters} characters
            </Text>
        </div>
    );
}

export default definePlugin({
    id: "WordCount",
    name: "WordCount",
    description: "Shows the word count of a message below it",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["MessageAccessoriesAPI"],
    async start() {
        addMessageAccessory(
            "word-count",
            (props: Record<string, any>) => (
                <WordCount messageContent={props.message.content} />
            ),
            2,
            props => countWords(props.message?.content, 5) > 5
        );
    },
    stop() {
        removeMessageAccessory("word-count");
    }
});

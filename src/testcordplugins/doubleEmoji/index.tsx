/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";

let clickListener: ((e: MouseEvent) => void) | null = null;
const styledElements = new Set<HTMLElement>();

export default definePlugin({
    id: "DoubleEmoji",
    name: "DoubleEmoji",
    description: "Keeps the emoji picker open on click and highlights selected emojis with a blue border.",
    tags: ["Emotes", "Nightcord", "Shortcuts"],
    authors: [{ name: "Nightcord", id: 0n }],

    start() {
        clickListener = (e: MouseEvent) => {
            if (!(e.target instanceof Element)) return;
            const emojiWrapper = e.target.closest("[class*='emojiItem'], [class*='EmojiItem']");
            if (!(emojiWrapper instanceof HTMLElement)) return;
            if (!e.target.closest("[class*='emojiPicker'], #emoji-picker-tab-panel, [class*='expressionPicker']")) return;

            for (const el of styledElements) {
                if (!el.isConnected) styledElements.delete(el);
            }

            emojiWrapper.style.border = "1px solid #5865f2";
            emojiWrapper.style.borderRadius = "4px";
            emojiWrapper.style.background = "rgba(88, 101, 242, 0.05)";
            styledElements.add(emojiWrapper);

            try { Object.defineProperty(e, "shiftKey", { get: () => true, configurable: true }); } catch { }
        };

        document.addEventListener("click", clickListener, { capture: true });
    },
    stop() {
        if (clickListener) {
            document.removeEventListener("click", clickListener, { capture: true });
            clickListener = null;
        }
        for (const el of styledElements) {
            el.style.border = "";
            el.style.borderRadius = "";
            el.style.background = "";
        }
        styledElements.clear();
    }
});

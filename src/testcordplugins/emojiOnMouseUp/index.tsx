/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 sadan
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

let suppressNextClickUntil = 0;

export default definePlugin({
    id: "EmojiOnMouseUp",
    name: "EmojiOnMouseUp",
    description: "Sends the emoji you are hovering when you take your mouse button up.",
    tags: ["Emotes", "Utility"],
    authors: [TestcordDevs.x2b],
    patches: [
        {
            find: ".customItem;",
            replacement: {
                match: /onClick:(\i\?void 0:\i)/,
                replace: "onClick:$self.wrapClick($1),onMouseUp:$self.wrapMouseUp($1)"
            }
        }
    ],
    wrapMouseUp(handler?: (...args: any[]) => unknown) {
        if (!handler) return undefined;
        return (...args: any[]) => {
            suppressNextClickUntil = performance.now() + 250;
            return handler(...args);
        };
    },
    wrapClick(handler?: (...args: any[]) => unknown) {
        if (!handler) return undefined;
        return (...args: any[]) => {
            if (performance.now() < suppressNextClickUntil) {
                suppressNextClickUntil = 0;
                return;
            }
            return handler(...args);
        };
    },
    stop() {
        suppressNextClickUntil = 0;
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findByPropsLazy } from "@webpack";

const classes = findByPropsLazy("menu", "submenu");

let lastRightPressTime = 0;

export default definePlugin({
    id: "ContextMenuSelectFix",
    name: "ContextMenuSelectFix",
    description: "Releasing right click when hovering over a context menu entry selects it, bringing the behaviour in line with other apps",
    tags: ["Utility"],
    authors: [TestcordDevs.x2b],
    pointerDownEventHandler(e: PointerEvent) {
        if (e.button !== 2) return;
        lastRightPressTime = Date.now();
    },
    pointerUpEventHandler(e: PointerEvent) {
        if (e.button !== 2) return;
        if (Date.now() - lastRightPressTime < 120) return;
        if (!(e.target instanceof Element) || !classes?.menu) return;

        const menuEl = e.target.closest(`.${classes.menu}`);
        if (!menuEl) return;

        const item = e.target.closest('[role^="menuitem"]') as HTMLElement | null;
        if (!item || !menuEl.contains(item)) return;
        if (
            item.getAttribute("aria-disabled") === "true" ||
            item.hasAttribute("disabled") ||
            item.getAttribute("aria-haspopup") === "true" ||
            item.getAttribute("aria-expanded") !== null ||
            (classes.submenu && item.querySelector(`.${classes.submenu}`))
        ) {
            return;
        }
        item.click();
    },
    start() {
        document.addEventListener("pointerdown", this.pointerDownEventHandler);
        document.addEventListener("pointerup", this.pointerUpEventHandler);
    },
    stop() {
        document.removeEventListener("pointerdown", this.pointerDownEventHandler);
        document.removeEventListener("pointerup", this.pointerUpEventHandler);
    }
});

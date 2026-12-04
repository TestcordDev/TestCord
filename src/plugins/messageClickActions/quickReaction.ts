/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function getLastVisibleQuickReaction(root: ParentNode, resolveName: (name: string, id?: string) => string | null): string | null {
    const buttons = root.querySelectorAll<HTMLElement>('button[aria-label], [role="button"][aria-label], [role="menuitem"][aria-label]');
    for (let i = buttons.length - 1; i >= 0; i--) {
        const button = buttons[i];
        if (button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true") continue;
        const label = button.getAttribute("aria-label") ?? "";
        if (!/^(?:react with|add reaction.*:|add :)/i.test(label)) continue;
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth
            || style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) continue;
        const image = button.querySelector<HTMLImageElement>("img");
        if (!image) continue;
        const id = image.src.match(/\/emojis\/(\d+)/)?.[1];
        const name = image.alt.replace(/^:|:$/g, "").replace(/~\d+$/, "");
        const emoji = resolveName(name, id);
        if (emoji) return emoji;
    }
    return null;
}

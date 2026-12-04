/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function wrapDirectMessageToolbar<T>(
    items: T[] | null | undefined,
    channel: { isDM?(): boolean; } | null | undefined,
    wrap: (items: T[]) => T
) {
    if (!channel?.isDM?.() || !Array.isArray(items)) return items;

    const nativeItems: T[] = [];
    const extensions: T[] = [];
    for (const item of items) {
        // HeaderBarAPI's keyed host keeps plugin buttons, including Backpack, accessible inline.
        if (item && typeof item === "object" && "key" in item && item.key === "vc-channel-toolbar-buttons") extensions.push(item);
        else nativeItems.push(item);
    }

    return nativeItems.some(item => item != null) ? [...extensions, wrap(nativeItems)] : items;
}

export function shouldCollapseEmptySearch(text: string, focusStaysInSearch: boolean) {
    return !focusStaysInSearch && text.replaceAll(/[\u200B\uFEFF]/g, "").trim() === "";
}

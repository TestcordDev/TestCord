/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function shouldToggleDmSidebar(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat" | "defaultPrevented">, enabled: boolean, privateChannel: boolean, editable: boolean) {
    return enabled && privateChannel && !editable && !event.repeat && !event.defaultPrevented
        && event.code === "KeyB" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
}

export function shouldHideDmSidebar(privateChannel: boolean, collapsed: boolean, completely: boolean) {
    return privateChannel && collapsed && completely;
}

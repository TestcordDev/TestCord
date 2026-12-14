/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

function getPluginIconUrl(): string {
    if (IS_WEB || IS_EXTENSION || IS_USERSCRIPT) {
        const mod: unknown = require("file://./assets/icon.png?base64");
        const b64 = typeof mod === "string" ? mod : (mod as { default: string; }).default;
        return `data:image/png;base64,${b64}`;
    }
    return "vencord:///assets/pinterest-tool/icon.png";
}

export const PLUGIN_ICON = getPluginIconUrl();

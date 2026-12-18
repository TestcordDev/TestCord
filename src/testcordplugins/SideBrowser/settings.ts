/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

import { DEFAULT_WIDTH } from "./links";

export const settings = definePluginSettings({
    defaultView: {
        type: OptionType.SELECT,
        description: "Choose whether clicked links open as a Zen Glance-style popup, directly in the docked sidebar, or in a Chrome tab (requires ChromeTabs).",
        options: [
            { label: "Glance popup (recommended)", value: "glance", default: true },
            { label: "Docked sidebar", value: "sidebar" },
            { label: "Chrome tab (requires ChromeTabs)", value: "tab" },
        ]
    },
    mode: {
        type: OptionType.SELECT,
        description: "Choose which links you open in chat are shown in Side Browser. Ctrl/⌘-click or middle-click switches the normal action. Discord's own channel, invite, gift, and app links always stay in Discord.",
        options: [
            { label: "Every link", value: "all", default: true },
            { label: "Only Ctrl/⌘-click or middle-click", value: "modifier" },
            { label: "Only sites in the list below", value: "sites" },
        ]
    },
    sites: {
        type: OptionType.STRING,
        description: "One hostname per line (or comma-separated). In sites-only mode, these open in Side Browser. Prefix a host with ! to always use your browser; # begins a comment.",
        default: "",
        multiline: true,
        placeholder: "youtube.com\n!github.com",
        isValid(value: string) {
            if (value.length > 4000) return "Enter a shorter site list.";
            return true;
        }
    },
    privateMode: {
        type: OptionType.BOOLEAN,
        description: "Private mode: use a temporary session and wipe cookies, storage, and cache every time Side Browser closes.",
        default: false
    },
    width: {
        type: OptionType.NUMBER,
        description: "Remembered sidebar width in pixels.",
        default: DEFAULT_WIDTH,
        hidden: true
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export const settings = definePluginSettings({
    cordCatApiKey: {
        type: OptionType.STRING,
        description: "CordCat API key (required). Create one at https://cord.cat/dashboard.",
        default: "",
        isValid(value: string) {
            if (!value) return true;
            if (/[\r\n]/.test(value)) return "API key cannot contain line breaks.";
            if (value !== value.trim()) return "Remove leading or trailing spaces from the API key.";
            if (value.startsWith("cc_") && /^[0-9a-f]+$/i.test(value.slice(3)) && value.slice(3).length % 2 !== 0) {
                return "This CordCat API key appears truncated because its hex length is odd. Copy the full key again from https://cord.cat/dashboard.";
            }
            return true;
        },
    },
    cordCatApiBaseUrl: {
        type: OptionType.STRING,
        description: "Base URL for the CordCat intelligence query API.",
        default: "https://api.cord.cat",
    },
    dsaBrowseBaseUrl: {
        type: OptionType.STRING,
        description: "Optional custom DSA browse URL. Leave empty or default to open lookups on https://cord.cat.",
        default: "https://dsa.discord.food",
    },
});

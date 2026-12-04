/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";
import { Button, React } from "@webpack/common";

import { openBadgeSpooferModal } from "./components/BadgeSpooferModal";
import { HypeSquadPicker } from "./hypesquad";

export const settings = definePluginSettings({
    dashboardButton: {
        type: OptionType.COMPONENT,
        description: "Open the Badge Spoofer control center to configure and start inflating your Discord badges",
        component: () => (
            <Button
                color={Button.Colors.BRAND}
                onClick={openBadgeSpooferModal}
            >
                Open Badge Spoofer Dashboard
            </Button>
        )
    },
    defaultHours: {
        type: OptionType.NUMBER,
        description: "Default claimed playtime per game (capped at 24)",
        default: 24,
    },
    defaultStreamHours: {
        type: OptionType.NUMBER,
        description: "Hours to auto-stream (real Go Live; Discord requires at least one other user in voice to credit Streaming hours)",
        default: 2,
    },
    batchSize: {
        type: OptionType.NUMBER,
        description: "Games farmed per wave",
        default: 3,
    },
    batchDelay: {
        type: OptionType.NUMBER,
        description: "Delay between waves in milliseconds",
        default: 90_000,
    },
    customFingerprint: {
        type: OptionType.STRING,
        description: "Optional custom executable_fingerprint for the Games-Played badge counter",
        default: "",
    },
    housePicker: {
        type: OptionType.COMPONENT,
        description: "Pick your HypeSquad house visually",
        component: () => <HypeSquadPicker />
    }
});

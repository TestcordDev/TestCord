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
        description: "Open the Badge Spoofer control center to configure and start farming your Discord badges",
        component: () => (
            <Button
                color={Button.Colors.BRAND}
                onClick={openBadgeSpooferModal}
            >
                Open Badge Spoofer Dashboard
            </Button>
        )
    },
    sessionHours: {
        type: OptionType.NUMBER,
        description: "Real hours each fake play session runs before rotating to the next game",
        default: 1,
    },
    concurrency: {
        type: OptionType.NUMBER,
        description: "Games played simultaneously (real clients can run several at once)",
        default: 5,
    },
    defaultStreamHours: {
        type: OptionType.NUMBER,
        description: "Hours to auto-stream (real Go Live in an empty voice channel)",
        default: 2,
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

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption } from "@api/Commands";
import { HeaderBarButton } from "@api/HeaderBar";
import { PinIcon } from "@components/Icons";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import { openStickyPanel, StickySettings } from "./Panel";
import { getEntries, onConnectionOpen, onMessageCreate, onMessageDelete, onMessageDeleteBulk, start as startSticky, stop as stopSticky } from "./state";
import stickyStyle from "./style.css?managed";

function StickyHeaderButton() {
    return (
        <HeaderBarButton
            tooltip="Sticky Messages"
            aria-label="Sticky Messages"
            icon={PinIcon}
            onClick={() => openStickyPanel()}
        />
    );
}

export default definePlugin({
    id: "StickyMessages",
    name: "StickyMessages",
    description: "Keep your message at the bottom of a channel.",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["HeaderBarAPI", "CommandsAPI"],
    settingsAboutComponent: StickySettings,
    managedStyle: stickyStyle,
    headerBarButton: {
        render: StickyHeaderButton,
        icon: PinIcon,
    },
    commands: [{
        name: "stickymessage",
        description: "Create or edit the sticky message for this channel.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [{
            name: "message",
            description: "Optional message to put in the editor.",
            type: ApplicationCommandOptionType.STRING,
            required: false,
        }],
        execute(args, ctx) {
            const message = findOption<string>(args, "message", "").replaceAll("\\n", "\n");
            const existing = getEntries().find(entry => entry.channelId === ctx.channel.id);
            openStickyPanel({
                channelId: ctx.channel.id,
                message: message || undefined,
                editId: existing?.id,
                create: true,
            });
        },
    }],
    flux: {
        MESSAGE_CREATE({ message, optimistic }: {
            message: { id: string; channel_id: string; content?: string; author?: { id: string; }; nonce?: string | number; };
            optimistic?: boolean;
        }) {
            onMessageCreate(message, optimistic);
        },
        MESSAGE_DELETE({ channelId, id }: { channelId: string; id: string; }) {
            onMessageDelete(channelId, id);
        },
        MESSAGE_DELETE_BULK({ channelId, ids }: { channelId: string; ids?: string[]; }) {
            onMessageDeleteBulk(channelId, ids ?? []);
        },
        CONNECTION_OPEN() {
            void onConnectionOpen();
        },
        LOGOUT() {
            stopSticky();
        },
    },
    start: startSticky,
    stop: stopSticky,
});

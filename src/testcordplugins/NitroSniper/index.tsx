/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { NavigationRouter, UserStore } from "@webpack/common";

import { markExternalClaim, releaseExternalClaim } from "../autoRedeem/claimFence";

const logger = new Logger("NitroSniper");
const GiftActions = findByPropsLazy("redeemGiftCode");

let startTime = 0;
let claiming = false;
let activeClaim: { code: string; generation: number; } | undefined;
let pluginActive = false;
let generation = 0;
const codeQueue: Array<{ code: string; channelId: string; guildId?: string; messageId: string; }> = [];

const settings = definePluginSettings({
    notifyOnRedeem: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show a notification when successfully redeeming a nitro code."
    },
    notifyOnFail: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show a notification when failing to redeem a nitro code."
    }
});

function clearActiveClaim() {
    if (activeClaim) {
        releaseExternalClaim(activeClaim.code);
        activeClaim = undefined;
    }
    claiming = false;
}

async function processQueue() {
    if (isPluginEnabled("AutoRedeem")) return;
    if (!pluginActive || claiming || activeClaim || !codeQueue.length) return;

    claiming = true;
    const claimGeneration = generation;
    const { code, channelId, guildId, messageId } = codeQueue.shift()!;
    activeClaim = { code, generation: claimGeneration };
    markExternalClaim(code);

    logger.log(`Attempting to redeem code: ${code} (channel: ${channelId}, guild: ${guildId ?? "dm"})`);

    try {
        const result = await GiftActions.redeemGiftCode({ code });
        if (!pluginActive || claimGeneration !== generation) return;

        logger.log(`Successfully redeemed code: ${code} (channel: ${channelId}, guild: ${guildId ?? "dm"})`);

        if (settings.store.notifyOnRedeem) {
            const user = UserStore.getCurrentUser();
            const gift = result?.entitlement?.body ?? result?.entitlement ?? result;
            const giftType = gift?.subscription_plan?.name || "Nitro";

            showNotification({
                title: "Nitro Sniped! 🎉",
                body: `Successfully redeemed ${giftType} code`,
                color: "#5865F2",
                icon: user?.getAvatarURL(),
                onClick: () => {
                    NavigationRouter.transitionTo(`/channels/${guildId ?? "@me"}/${channelId}/${messageId}`);
                }
            });
        }
    } catch (err) {
        if (!pluginActive || claimGeneration !== generation) return;
        logger.error(`Failed to redeem code: ${code} (channel: ${channelId}, guild: ${guildId ?? "dm"})`, err);

        if (settings.store.notifyOnFail) {
            const user = UserStore.getCurrentUser();

            showNotification({
                title: "Nitro Redeem Failed ❌",
                body: `Failed to redeem code: ${code}`,
                color: "#ED4245",
                icon: user?.getAvatarURL(),
                onClick: () => {
                    NavigationRouter.transitionTo(`/channels/${guildId ?? "@me"}/${channelId}/${messageId}`);
                }
            });
        }
    } finally {
        if (activeClaim?.generation === claimGeneration) {
            releaseExternalClaim(code);
            activeClaim = undefined;
            claiming = false;
            if (pluginActive) void processQueue();
        }
    }
}

export default definePlugin({
    id: "NitroSniper",
    name: "NitroSniper",
    description: "Automatically redeems Nitro gift links sent in chat",
    tags: ["Utility"],
    authors: [
        { name: "neoarz", id: 1015372540937502851n },
        { name: "irritably", id: 928787166916640838n }
    ],

    settings,

    start() {
        pluginActive = true;
        generation++;
        startTime = Date.now();
        codeQueue.length = 0;
        clearActiveClaim();
    },

    stop() {
        pluginActive = false;
        generation++;
        codeQueue.length = 0;
        clearActiveClaim();
    },

    flux: {
        MESSAGE_CREATE({ message }) {
            if (isPluginEnabled("AutoRedeem")) return;
            if (!message.content) return;

            if (!message.content.includes("discord.gift") && !message.content.includes("discord.com/gift")) return;
            const match = message.content.match(/(?:discord\.gift\/|discord\.com\/gifts?\/)([a-zA-Z0-9]{16,24})/);
            if (!match) return;

            if (new Date(message.timestamp).getTime() < startTime) return;

            if (codeQueue.length < 50) {
                codeQueue.push({
                    code: match[1],
                    channelId: message.channel_id,
                    guildId: message.guild_id,
                    messageId: message.id
                });
            }
            processQueue();
        }
    }
});

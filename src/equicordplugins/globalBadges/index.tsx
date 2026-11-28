/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { BadgePosition, ProfileBadge } from "@api/Badges";
import { Button } from "@components/Button";
import { BadgeContextMenu } from "@plugins/_api/badges";
import { Devs, EquicordDevs } from "@utils/constants";
import { openInviteModal } from "@utils/discord";
import definePlugin from "@utils/types";
import { ContextMenuApi, React, showToast } from "@webpack/common";

import { settings } from "./settings";
import { cl, GlobalBadges, globalBadgesVersion, INVITE_LINK, loadBadges, serviceMap } from "./utils";

let intervalId: ReturnType<typeof setInterval> | undefined;

const MAX_USER_BADGE_CACHE = 4000;
const BADGE_PROPS: ProfileBadge["props"] = {
    style: {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }
};

const openBadgeContextMenu: NonNullable<ProfileBadge["onContextMenu"]> = (event, badge) => {
    ContextMenuApi.openContextMenu(event, () => <BadgeContextMenu badge={badge} />);
};

let cachedVersion = -1;
let cachedModStyle = "";
const userBadgeCache = new Map<string, ProfileBadge[] | undefined>();

export default definePlugin({
    id: "GlobalBadges",
    name: "GlobalBadges",
    description: "Adds global badges from other client mods",
    tags: ["Appearance"],
    authors: [Devs.HypedDomi, EquicordDevs.Wolfie, Devs.thororen],
    settings,
    settingsAboutComponent: () => (
        <>
            <Button
                variant="link"
                className={cl("settings-button")}
                onClick={() => openInviteModal(INVITE_LINK)}
            >
                Join GlobalBadges Server
            </Button>
        </>
    ),
    async start() {
        await loadBadges();
        if (intervalId !== undefined) clearInterval(intervalId);
        intervalId = setInterval(loadBadges, 1000 * 60 * 30);
    },
    async stop() {
        if (intervalId !== undefined) {
            clearInterval(intervalId);
            intervalId = undefined;
        }
        userBadgeCache.clear();
        cachedVersion = -1;
    },
    toolboxActions: {
        async "Refetch Global Badges"() {
            await loadBadges();
            showToast({ text: "Successfully refetched global badges!", variant: "success" });
        }
    },
    get GlobalBadges() {
        return GlobalBadges;
    },
    getGlobalBadges(userId: string) {
        const currentModStyle = settings.plain.showModStyle ?? "none";
        if (cachedVersion !== globalBadgesVersion || cachedModStyle !== currentModStyle) {
            userBadgeCache.clear();
            cachedVersion = globalBadgesVersion;
            cachedModStyle = currentModStyle;
        }

        if (userBadgeCache.has(userId)) {
            return userBadgeCache.get(userId);
        }

        const rawBadges = GlobalBadges[userId];
        const badges = rawBadges?.map((badge, idx) => {
            const modFormatted = serviceMap[badge.mod];
            const baseTooltip = badge.key || badge.tooltip;
            const description = currentModStyle === "prefix" && modFormatted
                ? `${modFormatted} - ${baseTooltip}`
                : currentModStyle === "suffix" && modFormatted
                    ? `${baseTooltip} - ${modFormatted}`
                    : baseTooltip;

            return {
                id: `global_badges_badge_${idx}`,
                iconSrc: badge.badge,
                description,
                position: BadgePosition.START,
                props: BADGE_PROPS,
                onContextMenu: openBadgeContextMenu,
            } satisfies ProfileBadge;
        });

        if (userBadgeCache.size >= MAX_USER_BADGE_CACHE) {
            const oldestKey = userBadgeCache.keys().next().value;
            if (oldestKey !== undefined) userBadgeCache.delete(oldestKey);
        }
        userBadgeCache.set(userId, badges);
        return badges;
    }
});

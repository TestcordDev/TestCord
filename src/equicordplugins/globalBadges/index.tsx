/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { BadgePosition, ProfileBadge } from "@api/Badges";
import { Button } from "@components/Button";
import { BadgeContextMenu, invalidateBadgeViews } from "@plugins/_api/badges";
import { Devs, EquicordDevs } from "@utils/constants";
import { openInviteModal } from "@utils/discord";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { ContextMenuApi, React, showToast } from "@webpack/common";

import { settings } from "./settings";
import { cl, GlobalBadges, globalBadgesVersion, INVITE_LINK, loadBadges } from "./utils";

let intervalId: ReturnType<typeof setInterval> | undefined;
let cancelInitialLoad: (() => void) | null = null;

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
const userBadgeCache = new Map<string, ProfileBadge[] | undefined>();

async function syncGlobalBadges() {
    const prevVersion = globalBadgesVersion;
    await loadBadges();
    if (globalBadgesVersion !== prevVersion) invalidateBadgeViews();
}

export default definePlugin({
    id: "GlobalBadges",
    name: "GlobalBadges",
    description: "Adds global badges from other client mods",
    tags: ["Appearance"],
    authors: [Devs.HypedDomi, EquicordDevs.Wolfie, Devs.thororen, EquicordDevs.auggeeo],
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
    start() {
        cancelInitialLoad?.();
        cancelInitialLoad = runAfterFirstRender(() => {
            cancelInitialLoad = null;
            void syncGlobalBadges();
        }, { delayMs: 400, fallbackMs: 12_000 });
        clearInterval(intervalId);
        intervalId = setInterval(() => void syncGlobalBadges(), 1000 * 60 * 30);
    },
    stop() {
        cancelInitialLoad?.();
        cancelInitialLoad = null;
        clearInterval(intervalId);
        intervalId = undefined;
        userBadgeCache.clear();
        cachedVersion = -1;
    },
    toolboxActions: {
        async "Refetch Global Badges"() {
            await syncGlobalBadges();
            showToast({ text: "Successfully refetched global badges!", variant: "success" });
        }
    },
    get GlobalBadges() {
        return GlobalBadges;
    },
    getGlobalBadges(userId: string) {
        if (cachedVersion !== globalBadgesVersion) {
            userBadgeCache.clear();
            cachedVersion = globalBadgesVersion;
        }

        if (userBadgeCache.has(userId)) {
            return userBadgeCache.get(userId);
        }

        const badges = GlobalBadges[userId]?.map((badge, idx) => ({
            id: `global_badges_badge_${idx}`,
            iconSrc: badge.badge,
            description: badge.tooltip,
            position: BadgePosition.START,
            infoLabel: badge.source,
            rarity: badge.rarity,
            props: BADGE_PROPS,
            onContextMenu: openBadgeContextMenu,
        } satisfies ProfileBadge));

        if (userBadgeCache.size >= MAX_USER_BADGE_CACHE) {
            const oldestKey = userBadgeCache.keys().next().value;
            if (oldestKey !== undefined) userBadgeCache.delete(oldestKey);
        }
        userBadgeCache.set(userId, badges);
        return badges;
    }
});

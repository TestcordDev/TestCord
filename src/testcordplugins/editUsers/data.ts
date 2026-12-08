/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import type { User } from "@vencord/discord-types";

const userSettingsKeys = ["users"] as const;

export const enum OverrideFlags {
    None = 0,
    PreferServerNicks = 1 << 0,
    DisableNicks = 1 << 1,
    KeepServerAvatar = 1 << 2,
    DisableServerAvatars = 1 << 3,
    KeepServerBanner = 1 << 4,
    DisableServerBanners = 1 << 5,
    OverrideRoleColor = 1 << 6,
}

export interface UserOverride {
    username: string;
    usernameColor?: string;
    avatarUrl: string;
    bannerUrl: string;
    pronouns: string;
    flags: OverrideFlags;
}

export const emptyOverride: UserOverride = Object.freeze({
    username: "",
    avatarUrl: "",
    bannerUrl: "",
    pronouns: "",
    flags: OverrideFlags.None,
});

export const settings = definePluginSettings({})
    .withPrivateSettings<{
        users?: Record<string, UserOverride>;
    }>();

export const getUserOverride = (userId?: string) => userId ? settings.store.users?.[userId] ?? emptyOverride : emptyOverride;

export const hasFlag = (field: OverrideFlags, flag: OverrideFlags) => (field & flag) === flag;

export function getNameColor(userId: string | undefined, roleColor?: string | null) {
    if (!isPluginEnabled("EditUsers")) return;

    const { usernameColor, flags } = getUserOverride(userId);
    if (usernameColor && (!roleColor || hasFlag(flags, OverrideFlags.OverrideRoleColor))) {
        return `#${usernameColor}`;
    }
}

export function useUserAvatarURL(user: User | undefined, guildId?: string | null, size?: number, canAnimate?: boolean) {
    settings.use(userSettingsKeys);
    return user?.getAvatarURL(guildId, size, canAnimate);
}

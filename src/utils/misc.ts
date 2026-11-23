/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { loadLazyChunks } from "@debug/loadLazyChunks";
import { User } from "@vencord/discord-types";
import { ChannelStore, GuildMemberStore, IconUtils, UserProfileStore } from "@webpack/common";

import Plugins, { PluginMeta } from "~plugins";

import { EQUICORD_GUILD_ID, EQUICORD_HELPERS, EquicordDevsById, KNOWN_ISSUES_CHANNEL_ID, KNOWN_ISSUES_CHANNEL_IDS, OG_CUTOFF, SUPPORT_CHANNEL_ID, SUPPORT_CHANNEL_IDS, TESTCORD_GUILD_ID, TestcordDevsById, VencordDevsById } from "./constants";
import { getInstallDate } from "./installDate";
import { getJoinTimestamp } from "./ogBadge";
import { TestcordAdminsById, TestcordArtistsById } from "./testcordAdmins";
import { ZWSP } from "./text";

/**
 * Calls .join(" ") on the arguments
 * classes("one", "two") => "one two"
 */
export function classes(...classes: Array<string | null | undefined | false>) {
    return classes.filter(Boolean).join(" ");
}

/**
 * Returns a promise that resolves after the specified amount of time
 */
export function sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
}

/**
 * Check if obj is a true object: of type "object" and not null or array
 */
export function isObject(obj: unknown): obj is object {
    return typeof obj === "object" && obj !== null && !Array.isArray(obj);
}

/**
 * Check if an object is empty or in other words has no own properties
 */
export function isObjectEmpty(obj: object) {
    for (const k in obj)
        if (Object.hasOwn(obj, k)) return false;

    return true;
}

/**
 * Returns null if value is not a URL, otherwise return URL object.
 * Avoids having to wrap url checks in a try/catch
 */
export function parseUrl(urlString: string): URL | null {
    try {
        return new URL(urlString);
    } catch {
        return null;
    }
}

/**
 * Checks whether an element is on screen
 */
export const checkIntersecting = (el: Element) => {
    const elementBox = el.getBoundingClientRect();
    const documentHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
    return !(elementBox.bottom < 0 || elementBox.top - documentHeight >= 0);
};

export function identity<T>(value: T): T {
    return value;
}

export const isPluginDev = (id: string) => Object.hasOwn(VencordDevsById, id);
export const shouldShowContributorBadge = (id: string) => isPluginDev(id) && VencordDevsById[id].badge !== false;

export const isEquicordPluginDev = (id: string) => Object.hasOwn(EquicordDevsById, id) || isPluginDev(id) && Object.values(Plugins).some(p =>
    PluginMeta[p.name]?.folderName.startsWith("src/equicordplugins/")
    && p.authors.some(a => a.id.toString() === id)
);
export const shouldShowEquicordContributorBadge = (id: string) => isEquicordPluginDev(id) && (EquicordDevsById[id] ?? VencordDevsById[id]).badge !== false;

export const isTestcordPluginDev = (id: string) => Object.hasOwn(TestcordDevsById, id);
export const shouldShowTestcordContributorBadge = (id: string) => isTestcordPluginDev(id) && TestcordDevsById[id].badge !== false;

export const isTestcordAdmin = (id: string) => Object.hasOwn(TestcordAdminsById, id);
export const shouldShowTestcordAdminBadge = (id: string) => isTestcordAdmin(id);

export const isTestcordArtist = (id: string) => Object.hasOwn(TestcordArtistsById, id);
export const shouldShowTestcordArtistBadge = (id: string) => isTestcordArtist(id);

export const isAnyPluginDev = (id: string) => Object.hasOwn(VencordDevsById, id) || Object.hasOwn(EquicordDevsById, id) || Object.hasOwn(TestcordDevsById, id);

export function pluralise(amount: number, singular: string, plural = singular + "s") {
    return amount === 1 ? `${amount} ${singular}` : `${amount} ${plural}`;
}

export function interpolateIfDefined(strings: TemplateStringsArray, ...args: any[]) {
    if (args.some(arg => arg == null)) return "";
    return String.raw({ raw: strings }, ...args);
}

export function tryOrElse<T>(func: () => T, fallback: T): T {
    try {
        const res = func();
        return res instanceof Promise
            ? res.catch(() => fallback) as T
            : res;
    } catch {
        return fallback;
    }
}

export function isEquicordGuild(id: string | null | undefined, isGuildId: boolean = false): boolean {
    if (!id) return false;
    if (isGuildId) return id === EQUICORD_GUILD_ID;
    const channel = ChannelStore.getChannel(id);
    if (!channel) return false;
    return channel.guild_id === EQUICORD_GUILD_ID;
}

export function isTestCordGuild(id: string | null | undefined, isGuildId: boolean = false): boolean {
    if (!id) return false;
    if (isGuildId) return id === TESTCORD_GUILD_ID;
    const channel = ChannelStore.getChannel(id);
    return channel?.guild_id === TESTCORD_GUILD_ID;
}

export function isSupportChannel(channelId: string | null | undefined, includeVencord: boolean = false): boolean {
    if (!channelId) return false;
    if (includeVencord) return SUPPORT_CHANNEL_IDS.includes(channelId);
    return channelId === SUPPORT_CHANNEL_ID;
}

export function isKnownIssuesCategory(channelId: string | null | undefined, includeVencord: boolean = false): boolean {
    if (!channelId) return false;
    if (includeVencord) return KNOWN_ISSUES_CHANNEL_IDS.includes(channelId);
    return channelId === KNOWN_ISSUES_CHANNEL_ID;
}

export function isEquicordSupport(userId: string | null | undefined): boolean {
    if (!userId) return false;

    const member = GuildMemberStore.getMember(EQUICORD_GUILD_ID, userId);
    if (!member) return false;
    return member.roles.includes(EQUICORD_HELPERS) || false;
}

export function removeFromArray<T>(arr: T[], predicate: (e: T) => boolean) {
    const idx = arr.findIndex(predicate);
    if (idx !== -1) arr.splice(idx, 1);
}

export function getUserAvatarUrl(user: User, guildId?: string, canAnimate?: boolean, size?: number): string {
    const memberAvatar = guildId ? GuildMemberStore.getMember(guildId, user.id)?.avatar || null : null;
    if (memberAvatar) {
        return IconUtils.getGuildMemberAvatarURLSimple({
            guildId: guildId!,
            userId: user.id,
            avatar: memberAvatar,
            canAnimate,
            size
        });
    }

    return IconUtils.getUserAvatarURL(user, canAnimate, size) ?? IconUtils.getDefaultAvatarURL(user.id, user?.discriminator);
}

// this is all the way down here because i dont feel like dealing with conflicts
export const pluralize = pluralise;

/**
 * Returns true if the user's stored Testcord join timestamp predates the OG cutoff.
 * Based on stored join timestamp, not current date.
 */
export function isTestcordOG(userId: string): boolean {
    if (!userId) return false;
    // Prefer the install-date marker embedded in the user's pronouns (stamped
    // on first Testcord install). Fall back to the stored guild-join timestamp
    // for older users who never got stamped.
    let joinedAt: number | undefined;
    try {
        const profile = UserProfileStore.getUserProfile?.(userId);
        const pronouns = profile?.pronouns;
        if (!pronouns?.includes(ZWSP)) return false;
        joinedAt = getInstallDate(pronouns);
    } catch {
        return false;
    }
    if (joinedAt == null) joinedAt = getJoinTimestamp(userId);
    return joinedAt != null && joinedAt < OG_CUTOFF;
}

export { loadLazyChunks };

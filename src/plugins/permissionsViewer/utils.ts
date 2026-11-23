/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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

import { classNameFactory } from "@utils/css";
import { Guild, GuildMember, Role } from "@vencord/discord-types";
import { PermissionOverwriteType } from "@vencord/discord-types/enums";
import { DefaultExtractAndLoadChunksRegex, extractAndLoadChunksLazy, findByPropsLazy } from "@webpack";
import { GuildRoleStore, i18n, PermissionsBits } from "@webpack/common";

import { PermissionsSortOrder, settings } from ".";

const memberModViewSidebar = 'name:"GuildMemberModViewSidebar"';

// The sidebar's import is available at startup and includes the guild permission spec.
const loadChunkInner = extractAndLoadChunksLazy(
    [memberModViewSidebar],
    new RegExp(String.raw`createPromise:\(\)=>${DefaultExtractAndLoadChunksRegex.source},webpackId:[^,]+,${memberModViewSidebar}`)
);
// Callers await this (and one calls it from a useEffect), so keep the async wrapper.
export const loadGetGuildPermissionSpecMap = async () => {
    try {
        await loadChunkInner();
    } catch {}
};
export const { getGuildPermissionSpecMap } = findByPropsLazy("getGuildPermissionSpecMap");

const PermissionNames: Record<string, string> = {
    CREATE_INSTANT_INVITE: "Create Invite",
    KICK_MEMBERS: "Kick Members",
    BAN_MEMBERS: "Ban Members",
    ADMINISTRATOR: "Administrator",
    MANAGE_CHANNELS: "Manage Channels",
    MANAGE_GUILD: "Manage Server",
    ADD_REACTIONS: "Add Reactions",
    VIEW_AUDIT_LOG: "View Audit Log",
    PRIORITY_SPEAKER: "Priority Speaker",
    STREAM: "Video",
    VIEW_CHANNEL: "View Channels",
    SEND_MESSAGES: "Send Messages",
    SEND_TTS_MESSAGES: "Send TTS Messages",
    MANAGE_MESSAGES: "Manage Messages",
    EMBED_LINKS: "Embed Links",
    ATTACH_FILES: "Attach Files",
    READ_MESSAGE_HISTORY: "Read Message History",
    MENTION_EVERYONE: "Mention @everyone, @here, and All Roles",
    USE_EXTERNAL_EMOJIS: "Use External Emojis",
    VIEW_GUILD_INSIGHTS: "View Server Insights",
    CONNECT: "Connect",
    SPEAK: "Speak",
    MUTE_MEMBERS: "Mute Members",
    DEAFEN_MEMBERS: "Deafen Members",
    MOVE_MEMBERS: "Move Members",
    USE_VAD: "Use Voice Activity",
    CHANGE_NICKNAME: "Change Nickname",
    MANAGE_NICKNAMES: "Manage Nicknames",
    MANAGE_ROLES: "Manage Roles",
    MANAGE_WEBHOOKS: "Manage Webhooks",
    MANAGE_GUILD_EXPRESSIONS: "Manage Expressions",
    CREATE_GUILD_EXPRESSIONS: "Create Expressions",
    USE_APPLICATION_COMMANDS: "Use Application Commands",
    REQUEST_TO_SPEAK: "Request to Speak",
    MANAGE_EVENTS: "Manage Events",
    MANAGE_THREADS: "Manage Threads",
    CREATE_PUBLIC_THREADS: "Create Public Threads",
    CREATE_PRIVATE_THREADS: "Create Private Threads",
    USE_EXTERNAL_STICKERS: "Use External Stickers",
    SEND_MESSAGES_IN_THREADS: "Send Messages in Threads",
    USE_EMBEDDED_ACTIVITIES: "Use Embedded Activities",
    MODERATE_MEMBERS: "Timeout Members",
    VIEW_CREATOR_MONETIZATION_ANALYTICS: "View Creator Monetization Analytics",
    USE_SOUNDBOARD: "Use Soundboard",
    USE_EXTERNAL_SOUNDS: "Use External Sounds",
    SEND_VOICE_MESSAGES: "Send Voice Messages",
    SEND_POLLS: "Create Polls",
    USE_EXTERNAL_APPS: "Use External Apps",
    PIN_MESSAGES: "Pin Messages",
    BYPASS_SLOWMODE: "Bypass Slowmode",
    MANAGE_OFFICIAL_MESSAGES: "Manage Official Messages"
};

export function getPermissionTitle(bit: bigint, specMap?: Record<string, { title: any; description?: any; }>): string {
    const bitStr = String(bit);
    const specTitle = specMap?.[bitStr]?.title;
    if (specTitle) {
        return typeof specTitle === "function" ? i18n.intl.format(specTitle, {}) : String(specTitle);
    }
    const entry = Object.entries(PermissionsBits).find(([_, b]) => b === bit);
    if (entry && PermissionNames[entry[0]]) {
        return PermissionNames[entry[0]];
    }
    if (entry) {
        return entry[0]
            .toLowerCase()
            .split("_")
            .map(w => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ");
    }
    return `Permission ${bitStr}`;
}

export function getPermissionDescription(bit: bigint, specMap?: Record<string, { title: any; description?: any; }>): string | undefined {
    const bitStr = String(bit);
    const desc = specMap?.[bitStr]?.description;
    if (!desc) return undefined;
    return typeof desc === "function" ? i18n.intl.format(desc, {}) : String(desc);
}

export const cl = classNameFactory("vc-permviewer-");

export function getSortedRolesForMember({ id: guildId }: Guild, member: GuildMember) {
    // The guild id is the @everyone role
    return GuildRoleStore
        .getSortedRoles(guildId)
        .filter(role => role.id === guildId || member.roles.includes(role.id));
}

export function sortUserRoles(roles: Role[]) {
    switch (settings.store.permissionsSortOrder) {
        case PermissionsSortOrder.HighestRole:
            return roles.sort((a, b) => b.position - a.position);
        case PermissionsSortOrder.LowestRole:
            return roles.sort((a, b) => a.position - b.position);
        default:
            return roles;
    }
}

export function sortPermissionOverwrites<T extends { id: string; type: number; }>(overwrites: T[], guildId: string) {
    const roles = GuildRoleStore.getRolesSnapshot(guildId);

    return overwrites.sort((a, b) => {
        if (a.type !== PermissionOverwriteType.ROLE || b.type !== PermissionOverwriteType.ROLE) return 0;

        const roleA = roles[a.id];
        const roleB = roles[b.id];

        const posA = roleA?.position ?? -Infinity;
        const posB = roleB?.position ?? -Infinity;

        return posB - posA;
    });
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findByPropsLazy, findStoreLazy } from "@webpack";
import { ChannelStore, GuildStore, PermissionStore } from "@webpack/common";

import { RawChannel } from "./types";

interface ChannelListT { getMutableGuildChannelsForGuild(guildId: string): Record<string, RawChannel>; }
interface SelectedChannelStoreT { getVoiceChannelId(): string | null | undefined; }

export const SelectedChannels = findStoreLazy("SelectedChannelStore") as SelectedChannelStoreT;
const ChannelList = findByPropsLazy("getMutableGuildChannelsForGuild") as ChannelListT;

export const SET_STATUS_BIT = 1n << 48n;

export function rawChannel(id: string | null | undefined): RawChannel | undefined {
    if (!id) return undefined;
    return ChannelStore.getChannel(id) as unknown as RawChannel | undefined;
}
export const guildName = (id: string | null | undefined) => (id ? GuildStore.getGuild(id)?.name ?? id : "-");
export const guildIds = (): string[] => GuildStore.getGuildIds();
export const myVoiceChannelId = (): string | null => SelectedChannels.getVoiceChannelId() ?? null;
export const isGuildVoice = (c: RawChannel | undefined): c is RawChannel => !!c && c.type === 2 && !!c.guild_id;

export function guildVoiceChannels(guildId: string): RawChannel[] {
    return Object.values(ChannelList.getMutableGuildChannelsForGuild(guildId) ?? {})
        .filter(c => c.type === 2).sort((a, b) => a.name.localeCompare(b.name));
}

export function canSetStatusIn(channelId: string): boolean {
    const c = ChannelStore.getChannel(channelId);
    if (!c) return false;
    try { return PermissionStore.can(SET_STATUS_BIT, c); } catch { return false; }
}

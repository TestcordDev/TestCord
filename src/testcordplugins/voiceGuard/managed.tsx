/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { GuildMember } from "@vencord/discord-types";
import { AuthenticationStore, ChannelStore, Constants, GuildMemberStore, GuildRoleStore, GuildStore, Menu, PermissionsBits, PermissionStore, React, RestAPI, showToast, Toasts, UserStore, VoiceStateStore } from "@webpack/common";

interface ManagedMember {
    actorId: string;
    guildId: string;
    userId: string;
    mute: boolean;
    deaf: boolean;
    failures: number;
    nextAt: number;
}

const members = new Map<string, ManagedMember>();
let running = false;
let generation = 0;
let enabled: () => boolean = () => false;
let activeRequest: symbol | undefined;
let nextAt = 0;
const MAX_BACKOFF = 300_000;
const keyOf = (guildId: string, userId: string) => `${guildId}:${userId}`;

function context(guildId: string, userId: string) {
    try {
        const actorId = AuthenticationStore.getId();
        // Cosmetic identity and PermissionStore overrides must not authorize real moderation.
        if (!actorId || UserStore.takeSnapshot().data.users[0]?.id !== actorId || actorId === userId) return;
        const state = VoiceStateStore.getVoiceStateForUser(userId);
        const channel = state?.channelId ? ChannelStore.getChannel(state.channelId) : null;
        const guild = GuildStore.getGuild(guildId);
        if (!state || !channel || channel.guild_id !== guildId || (channel.type !== 2 && channel.type !== 13) || !guild || guild.ownerId === userId) return;
        const actor = GuildMemberStore.getTrueMember(guildId, actorId);
        const target = GuildMemberStore.getTrueMember(guildId, userId);
        if (!actor || !target || actor.guildId !== guildId || target.guildId !== guildId || actor.userId !== actorId || target.userId !== userId) return;
        if ([actor, target].some(member => member.isPending || (member.communicationDisabledUntil != null && !(Date.parse(member.communicationDisabledUntil) <= Date.now())))) return;
        const rolesFor = (member: GuildMember) => [...new Set([guildId, ...member.roles])].map(id => {
            const role = GuildRoleStore.getRole(guildId, id);
            if (!role || role.id !== id || role.guildId !== guildId || typeof role.permissions !== "bigint" || !Number.isFinite(role.position)) throw new Error("Role data unavailable");
            return role;
        });
        const actorRoles = rolesFor(actor);
        const targetRoles = rolesFor(target);
        if (guild.ownerId !== actorId && Math.max(...actorRoles.map(role => role.position)) <= Math.max(...targetRoles.map(role => role.position))) return;
        let permissions = actorRoles.reduce((bits, role) => bits | role.permissions, 0n);
        const admin = guild.ownerId === actorId || (permissions & PermissionsBits.ADMINISTRATOR) !== 0n;
        if (!admin) {
            const overwrites = Object.values(channel.permissionOverwrites);
            if (overwrites.some(overwrite => typeof overwrite.allow !== "bigint" || typeof overwrite.deny !== "bigint" || (overwrite.type !== 0 && overwrite.type !== 1))) return;
            const apply = (entries: typeof overwrites) => {
                const deny = entries.reduce((bits, overwrite) => bits | overwrite.deny, 0n);
                const allow = entries.reduce((bits, overwrite) => bits | overwrite.allow, 0n);
                permissions = (permissions & ~deny) | allow;
            };
            apply(overwrites.filter(overwrite => overwrite.type === 0 && overwrite.id === guildId));
            apply(overwrites.filter(overwrite => overwrite.type === 0 && overwrite.id !== guildId && actor.roles.includes(overwrite.id)));
            apply(overwrites.filter(overwrite => overwrite.type === 1 && overwrite.id === actorId));
            const access = PermissionsBits.VIEW_CHANNEL | PermissionsBits.CONNECT;
            if ((permissions & access) !== access) return;
        }
        const can = (bit: bigint) => (admin || (permissions & bit) === bit) && PermissionStore.can(bit, channel);
        return { actorId, state, mute: can(PermissionsBits.MUTE_MEMBERS), deaf: can(PermissionsBits.DEAFEN_MEMBERS) };
    } catch {
        return;
    }
}

function record(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
}

function failure(member: ManagedMember, error: unknown) {
    const outer = record(error);
    const response = outer.response ? record(outer.response) : outer;
    const body = record(response.body);
    const { status } = response;
    member.failures++;
    const headers = record(response.headers);
    const retry = Number(body.retry_after ?? headers["retry-after"] ?? headers["Retry-After"]);
    if (status === 429 && retry * 1000 > MAX_BACKOFF) {
        members.clear();
        nextAt = Infinity;
        showToast("Managed voice controls paused. The server requested a long cooldown. Restart the plugin to rearm them later.", Toasts.Type.FAILURE);
        return;
    }
    if (status === 401 || status === 403 || status === 400 || status === 404 || member.failures >= 3) {
        members.delete(keyOf(member.guildId, member.userId));
        showToast("Managed voice controls stopped for this member after a failed request. Check permissions before enabling them again.", Toasts.Type.FAILURE);
        return;
    }
    const delay = status === 429
        ? Number.isFinite(retry) && retry > 0 ? Math.max(1000, retry * 1000) : 30_000
        : Math.min(MAX_BACKOFF, 5000 * 2 ** (member.failures - 1));
    member.nextAt = Date.now() + delay;
    nextAt = Math.max(nextAt, member.nextAt);
}

async function apply(member: ManagedMember) {
    if (!running || !enabled() || activeRequest || Date.now() < Math.max(nextAt, member.nextAt)) return;
    const current = context(member.guildId, member.userId);
    if (!current || current.actorId !== member.actorId) return;
    const body: { mute?: false; deaf?: false; } = {};
    if (member.mute && current.mute && current.state.mute === true) body.mute = false;
    if (member.deaf && current.deaf && current.state.deaf === true) body.deaf = false;
    if (!Object.keys(body).length) return;
    const request = activeRequest = Symbol();
    nextAt = Date.now() + 1000;
    member.nextAt = Date.now() + 3000;
    try {
        const response: unknown = await RestAPI.patch({
            url: Constants.Endpoints.GUILD_MEMBER(member.guildId, member.userId),
            body,
            rejectWithError: true,
            retries: 0
        });
        if (!running || members.get(keyOf(member.guildId, member.userId)) !== member) return;
        const result = record(response);
        if (result.ok !== true || (typeof result.status === "number" && (result.status < 200 || result.status >= 300))) failure(member, response);
        else member.failures = 0;
    } catch (error) {
        if (running && members.get(keyOf(member.guildId, member.userId)) === member) failure(member, error);
    } finally {
        // An in-flight request cannot be cancelled by Discord's REST wrapper.
        if (activeRequest === request) activeRequest = undefined;
    }
}

export function handleManagedVoiceStates(states: { userId: string; channelId?: string | null; guildId?: string; }[]) {
    if (!running || !enabled()) return;
    for (const state of states) {
        const channel = state.channelId ? ChannelStore.getChannel(state.channelId) : null;
        if (!channel?.guild_id || (state.guildId && state.guildId !== channel.guild_id)) continue;
        const member = members.get(keyOf(channel.guild_id, state.userId));
        if (member && VoiceStateStore.getVoiceStateForUser(state.userId)?.channelId === state.channelId) void apply(member);
    }
}

export const managedVoiceContextMenu: NavContextMenuPatchCallback = (children, { user, guildId }: { user?: { id: string; }; guildId?: string; }) => {
    if (!running || !enabled() || !user || !guildId) return;
    const session = generation;
    const key = keyOf(guildId, user.id);
    const member = members.get(key);
    const current = context(guildId, user.id);
    if (!member && !current?.mute && !current?.deaf) return;
    const toggle = (kind: "mute" | "deaf") => {
        if (!running || !enabled() || session !== generation) return;
        const old = members.get(key);
        if (old?.[kind]) {
            old[kind] = false;
            if (!old.mute && !old.deaf) members.delete(key);
            return;
        }
        const latest = context(guildId, user.id);
        if (!latest?.[kind] || (!old && members.size >= 100)) return;
        const next = old ?? { guildId, userId: user.id, actorId: latest.actorId, mute: false, deaf: false, failures: 0, nextAt: 0 };
        if (next.actorId !== latest.actorId) return;
        next[kind] = true;
        members.set(key, next);
        void apply(next);
    };
    children.push(
        <Menu.MenuItem id="voiceguard-managed" label="Managed voice controls (this session)">
            <Menu.MenuCheckboxItem id="voiceguard-managed-unmute" label="Keep server unmuted" checked={member?.mute ?? false} disabled={!member?.mute && !current?.mute} action={() => toggle("mute")} />
            <Menu.MenuCheckboxItem id="voiceguard-managed-undeafen" label="Keep server undeafened" checked={member?.deaf ?? false} disabled={!member?.deaf && !current?.deaf} action={() => toggle("deaf")} />
            <Menu.MenuItem id="voiceguard-managed-clear" label="Clear this member's controls" disabled={!member} action={() => members.delete(key)} />
            <Menu.MenuItem id="voiceguard-managed-clear-all" label="Clear all managed members" action={() => members.clear()} />
        </Menu.MenuItem>
    );
};

export function startManagedVoice(isEnabled: () => boolean) {
    generation++;
    members.clear();
    enabled = isEnabled;
    running = true;
    nextAt = 0;
}

export function stopManagedVoice() {
    generation++;
    running = false;
    members.clear();
    enabled = () => false;
    nextAt = 0;
}

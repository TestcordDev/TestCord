/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, User } from "@vencord/discord-types";
import { Button, GuildMemberStore, GuildStore, Menu, PermissionsBits, PermissionStore, React, RestAPI, SelectedGuildStore, showToast, Text, TextInput, Toasts, UserStore } from "@webpack/common";

const STORE_KEY = "AutoNickname_targets";
const TARGET_COOLDOWN_MS = 10_000;
const RETRY_WINDOW_MS = 60_000;
const MAX_RETRIES_PER_WINDOW = 3;
const RETRY_CAP_BACKOFF_MS = 5 * 60_000;

interface UserContextProps {
    channel?: Channel;
    guildId?: string;
    user?: User;
}

interface NicknameTarget {
    guildId: string;
    userId: string;
    nick: string | null;
}

interface GuildMemberUpdateEvent {
    guildId?: string;
    guild_id?: string;
    member?: {
        user?: User;
        userId?: string;
        nick?: string | null;
    };
    user?: User;
    userId?: string;
    nick?: string | null;
}

const settings = definePluginSettings({
    showToast: {
        type: OptionType.BOOLEAN,
        description: "Show a toast when AutoNickname restores a nickname.",
        default: true,
    }
});

interface TargetAttemptState {
    cooldownUntil: number;
    windowStart: number;
    attempts: number;
    blocked: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

const targets = new Map<string, NicknameTarget>();
const applyingTargets = new Set<string>();
const targetStates = new Map<string, TargetAttemptState>();
let pluginRunning = false;

function targetKey(guildId: string, userId: string) {
    return `${guildId}:${userId}`;
}

function getTargetState(key: string): TargetAttemptState {
    let state = targetStates.get(key);
    if (!state) {
        state = { cooldownUntil: 0, windowStart: 0, attempts: 0, blocked: false };
        targetStates.set(key, state);
    }
    return state;
}

function clearTargetState(key: string) {
    const state = targetStates.get(key);
    if (state?.timer !== undefined) clearTimeout(state.timer);
    targetStates.delete(key);
}

function clearAllTargetStates() {
    for (const state of targetStates.values()) {
        if (state.timer !== undefined) clearTimeout(state.timer);
    }
    targetStates.clear();
}

function normalizeNick(nick: string) {
    const trimmed = nick.trim();
    return trimmed.length ? trimmed : null;
}

function getGuildId(props?: UserContextProps | null) {
    return props?.guildId ?? props?.channel?.guild_id ?? SelectedGuildStore.getGuildId();
}

function getCurrentNick(guildId: string, userId: string) {
    return GuildMemberStore.getMember(guildId, userId)?.nick ?? null;
}

async function saveTargets() {
    await DataStore.set(STORE_KEY, Object.fromEntries(targets));
}

async function setTarget(guildId: string, userId: string, nick: string | null) {
    const key = targetKey(guildId, userId);
    clearTargetState(key);
    targets.set(key, { guildId, userId, nick });
    await saveTargets();
    await applyTarget(guildId, userId, nick, true);
}

async function removeTarget(guildId: string, userId: string) {
    const key = targetKey(guildId, userId);
    clearTargetState(key);
    targets.delete(key);
    await saveTargets();
}

function scheduleTargetRestore(guildId: string, userId: string) {
    const key = targetKey(guildId, userId);
    const target = targets.get(key);
    if (!pluginRunning || !target) return;

    const state = getTargetState(key);
    if (state.blocked) return;

    const now = Date.now();
    if (now < state.cooldownUntil) {
        if (state.timer === undefined) {
            state.timer = setTimeout(() => {
                state.timer = undefined;
                if (!pluginRunning) return;
                const latestTarget = targets.get(key);
                if (!latestTarget || state.blocked) return;
                const member = GuildMemberStore.getMember(guildId, userId);
                if (!member || (member.nick ?? null) === latestTarget.nick) return;
                void applyTarget(guildId, userId, latestTarget.nick);
            }, Math.max(0, state.cooldownUntil - now));
        }
        return;
    }

    void applyTarget(guildId, userId, target.nick);
}

async function applyTarget(guildId: string, userId: string, nick: string | null, manual = false) {
    const key = targetKey(guildId, userId);
    if (applyingTargets.has(key)) return;

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;

    const state = getTargetState(key);
    if (!manual) {
        if (state.blocked) return;
        const now = Date.now();
        if (now < state.cooldownUntil) return;
        if (now - state.windowStart > RETRY_WINDOW_MS) {
            state.windowStart = now;
            state.attempts = 0;
        }
        state.attempts++;
        state.cooldownUntil = state.attempts >= MAX_RETRIES_PER_WINDOW
            ? now + RETRY_CAP_BACKOFF_MS
            : now + TARGET_COOLDOWN_MS;
    } else {
        state.windowStart = Date.now();
        state.attempts = 0;
        state.cooldownUntil = Date.now() + TARGET_COOLDOWN_MS;
    }

    applyingTargets.add(key);
    try {
        await RestAPI.patch({
            url: `/guilds/${guildId}/members/${currentUserId === userId ? "@me" : userId}`,
            body: { nick }
        });
        state.windowStart = 0;
        state.attempts = 0;
        state.cooldownUntil = 0;

        if (settings.store.showToast) {
            showToast("AutoNickname restored a nickname.", Toasts.Type.SUCCESS);
        }
    } catch (error: any) {
        const status = Number(error?.status ?? error?.httpStatus ?? 0);
        if (status === 403 || status === 404) {
            state.blocked = true;
            if (state.timer !== undefined) {
                clearTimeout(state.timer);
                state.timer = undefined;
            }
        } else if (status === 429) {
            const retryAfter = Number(error?.body?.retry_after ?? error?.headers?.["retry-after"] ?? 0);
            const backoffMs = Number.isFinite(retryAfter) && retryAfter > 0
                ? Math.max(retryAfter * 1000, TARGET_COOLDOWN_MS)
                : 30_000;
            state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + backoffMs);
        } else {
            state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + TARGET_COOLDOWN_MS);
        }

        if (settings.store.showToast) {
            showToast("AutoNickname failed to restore a nickname.", Toasts.Type.FAILURE);
        }
    } finally {
        applyingTargets.delete(key);
        if (state.cooldownUntil > Date.now()) scheduleTargetRestore(guildId, userId);
    }
}

function AutoNicknameModal({ modalProps, guildId, user }: { modalProps: ModalProps; guildId: string; user: User; }) {
    const savedTarget = targets.get(targetKey(guildId, user.id));
    const [nick, setNick] = React.useState(savedTarget?.nick ?? getCurrentNick(guildId, user.id) ?? "");

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" tag="h1">Auto Nickname</Text>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent>
                <Text variant="text-sm/normal">Keep this member's server nickname set to this value. Leave it empty to keep it reset.</Text>
                <TextInput
                    value={nick}
                    onChange={setNick}
                    placeholder="Nickname"
                    autoFocus
                />
            </ModalContent>
            <ModalFooter>
                <Button
                    onClick={() => {
                        void setTarget(guildId, user.id, normalizeNick(nick));
                        modalProps.onClose();
                    }}
                >
                    Save
                </Button>
                {savedTarget && (
                    <Button
                        color={Button.Colors.RED}
                        look={Button.Looks.LINK}
                        onClick={() => {
                            void removeTarget(guildId, user.id);
                            modalProps.onClose();
                        }}
                    >
                        Disable
                    </Button>
                )}
            </ModalFooter>
        </ModalRoot>
    );
}

const UserContextMenuPatch: NavContextMenuPatchCallback = (children, props?: UserContextProps | null) => {
    const user = props?.user;
    const guildId = getGuildId(props);
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!user || !guildId || !currentUserId) return;

    const canEdit = user.id === currentUserId || PermissionStore.canWithPartialContext(PermissionsBits.MANAGE_NICKNAMES, { guildId });
    if (!canEdit) return;

    const savedTarget = targets.get(targetKey(guildId, user.id));

    children.push(
        <Menu.MenuItem
            id="vc-autonickname"
            label="Auto Nickname"
        >
            <Menu.MenuItem
                id="vc-autonickname-set"
                label={savedTarget ? "Edit Auto Nickname" : "Set Auto Nickname"}
                action={() => openModal(modalProps => <AutoNicknameModal modalProps={modalProps as ModalProps} guildId={guildId} user={user} />)}
            />
            {savedTarget && (
                <Menu.MenuItem
                    id="vc-autonickname-disable"
                    label="Disable Auto Nickname"
                    color="danger"
                    action={() => void removeTarget(guildId, user.id)}
                />
            )}
        </Menu.MenuItem>
    );
};

export default definePlugin({
    id: "AutoNickname",
    name: "AutoNickname",
    description: "Keeps selected server nicknames set to the value you choose.",
    tags: ["Utility", "Customisation"],
    authors: [TestcordDevs.x2b],
    settings,

    contextMenus: {
        "user-context": UserContextMenuPatch
    },

    flux: {
        GUILD_MEMBER_UPDATE(event: GuildMemberUpdateEvent) {
            const serverId = event.guildId ?? event.guild_id;
            const id = event.user?.id ?? event.userId ?? event.member?.user?.id ?? event.member?.userId;
            const nextNick = event.nick !== undefined ? event.nick : event.member?.nick;
            if (!serverId || !id || nextNick === undefined) return;

            const target = targets.get(targetKey(serverId, id));
            if (!target || target.nick === nextNick) return;

            scheduleTargetRestore(serverId, id);
        }
    },

    async start() {
        pluginRunning = true;
        targets.clear();
        clearAllTargetStates();

        const savedTargets = await DataStore.get<Record<string, NicknameTarget>>(STORE_KEY).catch(() => undefined);
        if (!pluginRunning || !savedTargets) return;

        for (const [key, target] of Object.entries(savedTargets)) {
            targets.set(key, target);

            if (!GuildStore.getGuild(target.guildId)) continue;
            const member = GuildMemberStore.getMember(target.guildId, target.userId);
            if (!member) continue;

            if ((member.nick ?? null) !== target.nick) {
                void applyTarget(target.guildId, target.userId, target.nick);
            }
        }
    },

    stop() {
        pluginRunning = false;
        targets.clear();
        applyingTargets.clear();
        clearAllTargetStates();
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize,openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { Button, ChannelStore, FluxDispatcher, Forms, GuildMemberStore, GuildRoleStore, GuildStore, Menu, React, RestAPI, TextInput, Toasts, UserStore } from "@webpack/common";

const VoiceStateStore = findStoreLazy("VoiceStateStore");
const SNOWFLAKE_RE = /^\d{17,20}$/;

function isValidSnowflake(id: unknown): id is string {
    return typeof id === "string" && SNOWFLAKE_RE.test(id);
}

let isCurrentlyVcOwner = false;
let currentVcChannel: string | null = null;
let currentVcGuild: string | null = null;
let pluginActive = false;
let vcOwnershipInterval: ReturnType<typeof setInterval> | null = null;
const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();
const voiceCommandStates = new Map<string, { blocked: boolean; retryUntil: number; }>();

function startVcOwnershipInterval() {
    if (!pluginActive || vcOwnershipInterval) return;
    vcOwnershipInterval = setInterval(checkVcOwnershipStatus, 1500);
}

function stopVcOwnershipInterval() {
    if (vcOwnershipInterval) {
        clearInterval(vcOwnershipInterval);
        vcOwnershipInterval = null;
    }
}

function sendVoiceBanCommand(channelId: string, userId: string) {
    if (!pluginActive || !isValidSnowflake(channelId) || !isValidSnowflake(userId)) return;
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId || VoiceStateStore.getVoiceStateForUser(currentUserId)?.channelId !== channelId) return;

    const requestState = voiceCommandStates.get(channelId) ?? { blocked: false, retryUntil: 0 };
    voiceCommandStates.set(channelId, requestState);
    if (requestState.blocked || Date.now() < requestState.retryUntil) return;

    RestAPI.post({
        url: `/channels/${channelId}/messages`,
        body: { content: `!voice-ban ${userId}`, nonce: String(Math.floor(Math.random() * 10000000000000)) }
    }).then(() => {
        voiceCommandStates.delete(channelId);
    }).catch(err => {
        const status = err?.status ?? err?.httpStatus;
        if (status === 403 || status === 404) {
            requestState.blocked = true;
        } else if (status === 429) {
            const retryAfter = Number(err?.body?.retry_after ?? err?.headers?.["retry-after"]);
            requestState.retryUntil = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5000);
        }
        console.error("[AutoBan] Failed to send voice-ban command:", err);
    });
}

function scheduleTimeout(callback: () => void, ms: number) {
    const timeout = setTimeout(() => {
        pendingTimeouts.delete(timeout);
        if (pluginActive) callback();
    }, ms);
    pendingTimeouts.add(timeout);
}

const settings = definePluginSettings({
    users: {
        type: OptionType.STRING,
        description: "User list separated by /",
        default: "",
    },
    store: {
        type: OptionType.STRING,
        description: "Reasons storage",
        default: "",
    },
    autoBanDelay: {
        type: OptionType.NUMBER,
        description: "Delay before auto-banning (seconds)",
        default: 2,
    },
    showVcOwnerStatus: {
        type: OptionType.BOOLEAN,
        description: "Show VC owner status notifications",
        default: true,
    },
    enableBulkAutoban: {
        type: OptionType.BOOLEAN,
        description: "Enable Bulk Autoban options in context menu",
        default: true,
    },
});

function toBigIntSafe(value: any): bigint {
    try {
        if (typeof value === "bigint") return value;
        if (typeof value === "number") return BigInt(Math.trunc(value));
        if (typeof value === "string") {
            const trimmed = value.replace(/n$/, "").trim();
            return trimmed ? BigInt(trimmed) : 0n;
        }
    } catch {
        // Ignore invalid values
    }
    return 0n;
}

function isValidJson(data: string): any[] {
    try {
        const parsed = JSON.parse(data);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// Core VC owner detection - simplified but comprehensive
function isVoiceChannelOwner(guildId: string, channelId: string): boolean {
    if (!guildId || !channelId) return false;

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return false;

    try {
        // Method 1: Check vcOwnerDetector plugin flag
        const vcOwnerPlugin = Vencord?.Plugins?.plugins?.vcOwnerDetector;
        if (vcOwnerPlugin?.settings?.store?.amivcowner) {
            return true;
        }

        const channel = ChannelStore.getChannel(channelId);
        if (!channel) return false;

        // Method 2: Check permission overwrites for VC owner permissions
        if (channel.permissionOverwrites) {
            const permissions = Object.values(channel.permissionOverwrites);
            const vcOwnerPerms = [0x10n, 0x10000000n, 0x400000n, 0x800000n, 0x1000000n];

            for (const perm of permissions) {
                const { id, allow } = perm;
                if (id === currentUserId) {
                    const allowBigInt = toBigIntSafe(allow);
                    for (const requiredPerm of vcOwnerPerms) {
                        if ((allowBigInt & requiredPerm) === requiredPerm) {
                            return true;
                        }
                    }
                }
            }
        }

        // Method 3: Check vcOwnerDetector guild settings
        if (vcOwnerPlugin?.settings?.store?.guildidetectionslol) {
            const guildSettings = isValidJson(vcOwnerPlugin.settings.store.guildidetectionslol);
            const guildSetting = guildSettings.find(g => g.name === guildId);

            if (guildSetting?.permrequirements && channel.permissionOverwrites) {
                const permissions = Object.values(channel.permissionOverwrites);
                for (const perm of permissions) {
                    const { id, allow } = perm;
                    if (id === currentUserId) {
                        const allowBigInt = toBigIntSafe(allow);
                        const reqBigInt = toBigIntSafe(guildSetting.permrequirements);
                        if (allowBigInt === reqBigInt) {
                            return true;
                        }
                    }
                }
            }
        }

        // Method 4: Check if guild owner or admin
        const guild = GuildStore.getGuild(guildId);
        if (guild?.ownerId === currentUserId) return true;

        const member = GuildMemberStore.getMember(guildId, currentUserId);
        if (member?.roles) {
            const roles = GuildRoleStore.getRolesSnapshot(guildId) ?? {};
            for (const roleId of member.roles) {
                const role = roles[roleId];
                if (role?.permissions) {
                    const rolePerms = toBigIntSafe(role.permissions);
                    if ((rolePerms & 0x8n) === 0x8n) return true;
                }
            }
        }

        return false;
    } catch (e) {
        console.error("VC owner check error:", e);
        return false;
    }
}

function forceCheckVcOwnership(guildId?: string, channelId?: string): boolean {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return false;

    if (!guildId || !channelId) {
        const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);
        if (currentVoiceState?.channelId) {
            channelId = currentVoiceState.channelId;
            const channel = ChannelStore.getChannel(channelId!);
            guildId = channel?.guild_id;
        }
    }

    if (!guildId || !channelId) return false;

    const isOwner = isVoiceChannelOwner(guildId, channelId);

    isCurrentlyVcOwner = isOwner;
    currentVcChannel = channelId;
    currentVcGuild = guildId;

    return isOwner;
}

function checkVcOwnershipStatus() {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;
    const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);

    if (!currentVoiceState?.channelId) {
        if (isCurrentlyVcOwner || currentVcChannel || currentVcGuild) {
            isCurrentlyVcOwner = false;
            currentVcChannel = null;
            currentVcGuild = null;
        }
        stopVcOwnershipInterval();
        return;
    }

    const channel = ChannelStore.getChannel(currentVoiceState.channelId);
    if (!channel?.guild_id) return;

    const wasOwner = isCurrentlyVcOwner;
    const actuallyIsOwner = forceCheckVcOwnership(channel.guild_id, currentVoiceState.channelId);

    if (settings.store.showVcOwnerStatus && wasOwner !== actuallyIsOwner) {
        if (actuallyIsOwner) {
            Toasts.show({
                message: "🟢 You are now the VC owner",
                type: Toasts.Type.SUCCESS,
                options: { position: Toasts.Position.BOTTOM, duration: 3000 }
            });
        } else {
            Toasts.show({
                message: "🔴 Not the VC owner",
                type: Toasts.Type.MESSAGE,
                options: { position: Toasts.Position.BOTTOM, duration: 3000 }
            });
        }
    }
}

function getAllUsersInVc(channelId: string): string[] {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return [];
    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {};
    return Object.keys(voiceStates).filter(userId => userId !== currentUserId);
}

function getAllUsersInCurrentVc(): string[] {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return [];
    const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);

    if (!currentVoiceState?.channelId) return [];

    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(currentVoiceState.channelId) ?? {};
    return Object.keys(voiceStates).filter(userId => userId !== currentUserId);
}

function banAllUsersInCurrentVc(): void {
    const usersInVc = getAllUsersInCurrentVc().filter(isValidSnowflake);
    if (usersInVc.length === 0) {
        Toasts.show({
            message: "No other users in current VC",
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM }
        });
        return;
    }

    const currentBannedUsers = settings.store.users.split("/").filter(isValidSnowflake);
    const newUsers = usersInVc.filter(userId => !currentBannedUsers.includes(userId));

    if (newUsers.length === 0) {
        Toasts.show({
            message: "All users in VC are already on auto-ban list",
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM }
        });
        return;
    }

    const allBannedUsers = [...currentBannedUsers, ...newUsers];
    settings.store.users = allBannedUsers.join("/");

    Toasts.show({
        message: `Added ${newUsers.length} users to auto-ban list`,
        type: Toasts.Type.SUCCESS,
        options: { position: Toasts.Position.BOTTOM }
    });

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;
    const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);
    if (currentVoiceState?.channelId) {
        const channel = ChannelStore.getChannel(currentVoiceState.channelId);
        if (channel?.guild_id && forceCheckVcOwnership(channel.guild_id, currentVoiceState.channelId)) {
            newUsers.forEach((userId, index) => {
                scheduleTimeout(() => banninguser(userId), (index + 1) * Math.random() * 1000);
            });
        }
    }
}

function makeUserContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props) => {
        const id = props?.user?.id;
        const currentUserId = UserStore.getCurrentUser()?.id;
        if (!isValidSnowflake(id) || !currentUserId || currentUserId === id) return;

        const isChecked = settings.store.users.split("/").filter(isValidSnowflake).includes(id);
        children.splice(-1, 0,
            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="auto-ban"
                    label="Auto-Ban"
                    checked={isChecked}
                    action={async () => {
                        openModal(modalProps => <EncModals {...modalProps} userId={id} />);
                        const updatedList = [...settings.store.users.split("/").filter(isValidSnowflake)];
                        const index = updatedList.indexOf(id);
                        const wasAdded = index === -1;

                        if (index === -1) updatedList.push(id);
                        else updatedList.splice(index, 1);
                        settings.store.users = updatedList.join("/");

                        if (wasAdded) {
                            banninguser(id);
                        } else {
                            Toasts.show({
                                message: `Removed ${id} from Auto-Ban List`,
                                type: Toasts.Type.MESSAGE,
                                options: { position: Toasts.Position.BOTTOM }
                            });
                        }
                    }}
                />
            </Menu.MenuGroup>
        );
    };
}

function makeChannelContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props) => {
        if (!props || !props.channel || props.channel.type !== 2) return;

        if (settings.store.enableBulkAutoban) {
            const bulkAutoBanSubmenu = BulkAutoBanSubmenu();
            if (bulkAutoBanSubmenu) {
                children.splice(-1, 0, <Menu.MenuGroup>{bulkAutoBanSubmenu}</Menu.MenuGroup>);
            }
        }
    };
}

function BulkAutoBanSubmenu() {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return null;
    const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);

    if (!currentVoiceState?.channelId) return null;

    const usersInVc = getAllUsersInCurrentVc();
    const channel = ChannelStore.getChannel(currentVoiceState.channelId);
    const actuallyIsOwner = channel?.guild_id ? forceCheckVcOwnership(channel.guild_id, currentVoiceState.channelId) : false;
    const vcOwnerStatus = actuallyIsOwner ? "🟢 VC Owner" : "🔴 Not VC Owner";

    return (
        <Menu.MenuItem
            id="bulk-autoban-submenu"
            label="Bulk Autoban"
        >
            <Menu.MenuItem
                id="bulk-autoban-all-vc"
                label={`Ban All in VC (${usersInVc.length} users)`}
                color="danger"
                action={() => banAllUsersInCurrentVc()}
            />
            <Menu.MenuSeparator />
            <Menu.MenuItem
                id="bulk-autoban-status"
                label={vcOwnerStatus}
                disabled={true}
                color={actuallyIsOwner ? "brand" : "default"}
            />
        </Menu.MenuItem>
    );
}

function banninguser(id: string) {
    if (!isValidSnowflake(id)) return;
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;
    let channelId: string | null = null;
    let guildId: string | null = null;

    // Find current VC
    const currentVoiceState = VoiceStateStore.getVoiceStateForUser(currentUserId);
    if (currentVoiceState?.channelId) {
        channelId = currentVoiceState.channelId;
        const channel = ChannelStore.getChannel(channelId!);
        guildId = channel?.guild_id ?? null;
    }

    // Fallback to global tracking
    if (!channelId && currentVcChannel) {
        channelId = currentVcChannel;
        guildId = currentVcGuild;
    }

    if (!channelId || !guildId) {
        Toasts.show({
            message: `Not in voice channel - ${id} added to auto-ban list`,
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM }
        });
        return;
    }

    // Check ownership
    const isOwner = forceCheckVcOwnership(guildId!, channelId!);

    if (!isOwner) {
        Toasts.show({
            message: `Not the VC owner - ${id} added to auto-ban list`,
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM }
        });
        return;
    }

    // Check if target is in same VC
    const targetVoiceState = VoiceStateStore.getVoiceStateForUser(id);
    if (!targetVoiceState?.channelId || targetVoiceState.channelId !== channelId) {
        Toasts.show({
            message: `User ${id} not in your VC - added to auto-ban list`,
            type: Toasts.Type.MESSAGE,
            options: { position: Toasts.Position.BOTTOM }
        });
        return;
    }

    // Execute ban
    Toasts.show({
        message: `Added ${id} to Auto-Ban List & Auto-banning`,
        type: Toasts.Type.SUCCESS,
        options: { position: Toasts.Position.BOTTOM }
    });

    const targetChannelId = channelId;
    scheduleTimeout(() => {
        sendVoiceBanCommand(targetChannelId, id);
    }, settings.store.autoBanDelay * 1000);
}

function checkExistingUsersInVC(channelId: string) {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;
    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(channelId) ?? {};
    const bannedUsers = settings.store.users.split("/").filter(isValidSnowflake);

    if (!Object.prototype.hasOwnProperty.call(voiceStates, currentUserId)) return;

    const channel = ChannelStore.getChannel(channelId);
    if (!channel?.guild_id || !forceCheckVcOwnership(channel.guild_id, channelId)) return;

    Object.keys(voiceStates).forEach((userId, index) => {
        if (userId === currentUserId || !isValidSnowflake(userId) || !bannedUsers.includes(userId)) return;

        Toasts.show({
            message: `Auto banning existing User ${userId}`,
            type: Toasts.Type.FAILURE,
            options: { position: Toasts.Position.BOTTOM }
        });

        scheduleTimeout(() => {
            sendVoiceBanCommand(channelId, userId);
        }, (index + 1) * settings.store.autoBanDelay * 1000);
    });
}

function EncModals(props) {
    const { userId } = props;
    const currentReasons = settings.store.store.split(".").filter(Boolean);
    const existingReasonEntry = currentReasons.find(entry => entry.startsWith(`${userId}/`));
    const existingReason = existingReasonEntry ? existingReasonEntry.split("/")[1] : "";
    const [reason, setReason] = React.useState(existingReason);

    return (
        <ModalRoot {...props} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Forms.FormTitle tag="h4">Autoban Reason</Forms.FormTitle>
            </ModalHeader>
            <ModalContent>
                <TextInput
                    style={{ marginBottom: "10px", minWidth: "600px" }}
                    value={reason}
                    placeholder="Enter the reason for banning this user"
                    onChange={setReason}
                />
            </ModalContent>
            <ModalFooter>
                <Button
                    color={Button.Colors.GREEN}
                    onClick={() => {
                        if (isValidSnowflake(userId)) {
                            const updatedReasons = currentReasons.filter(entry => !entry.startsWith(`${userId}/`));
                            updatedReasons.push(`${userId}/${reason}`);
                            settings.store.store = updatedReasons.join(".");
                            const currentList = settings.store.users.split("/").filter(isValidSnowflake);
                            if (!currentList.includes(userId)) {
                                currentList.push(userId);
                            }
                            settings.store.users = currentList.join("/");
                        }
                        props.onClose();
                    }}
                >
                    Confirm reason
                </Button>
                <Button
                    color={Button.Colors.TRANSPARENT}
                    look={Button.Looks.LINK}
                    onClick={props.onClose}
                >
                    Close
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

export default definePlugin({
    id: "AutoBan",
    name: "AutoBan",
    description: "Tools to automatically ban users. Enhanced VC owner detection",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.dot],
    settings,
    contextMenus: {
        "user-context": makeUserContextMenuPatch(),
        "channel-context": makeChannelContextMenuPatch()
    },
    start() {
        pluginActive = true;
        FluxDispatcher.subscribe("VOICE_STATE_UPDATES", cb);
        const uid = UserStore.getCurrentUser()?.id;
        if (uid && VoiceStateStore.getVoiceStateForUser(uid)?.channelId) {
            startVcOwnershipInterval();
        }
        scheduleTimeout(() => {
            const currentId = UserStore.getCurrentUser()?.id;
            if (currentId && VoiceStateStore.getVoiceStateForUser(currentId)?.channelId) {
                startVcOwnershipInterval();
                checkVcOwnershipStatus();
                forceCheckVcOwnership();
            }
        }, 1000);
    },

    stop() {
        pluginActive = false;
        FluxDispatcher.unsubscribe("VOICE_STATE_UPDATES", cb);
        stopVcOwnershipInterval();
        isCurrentlyVcOwner = false;
        currentVcChannel = null;
        currentVcGuild = null;
        for (const timeout of pendingTimeouts) clearTimeout(timeout);
        pendingTimeouts.clear();
        voiceCommandStates.clear();
    }
});

const cb = (e: { voiceStates?: any[]; }) => {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;

    for (const state of e?.voiceStates ?? []) {
        if (!state) continue;

        // Handle current user VC changes (including disconnect BEFORE !state.channelId continue!)
        if (state.userId === currentUserId) {
            if (!state.channelId) {
                isCurrentlyVcOwner = false;
                currentVcChannel = null;
                currentVcGuild = null;
                stopVcOwnershipInterval();
                continue;
            }

            startVcOwnershipInterval();

            if (state.channelId !== state.oldChannelId) {
                const joinedChannelId = state.channelId;
                scheduleTimeout(() => {
                    const channel = ChannelStore.getChannel(joinedChannelId);
                    if (channel?.guild_id) {
                        forceCheckVcOwnership(channel.guild_id, joinedChannelId);
                        checkExistingUsersInVC(joinedChannelId);
                    }
                }, 750);
            }
            continue;
        }

        if (!state.channelId) continue;
        if (state.channelId === state.oldChannelId) continue;

        const cvcStates = VoiceStateStore.getVoiceStatesForChannel(state.channelId) ?? {};
        if (!Object.prototype.hasOwnProperty.call(cvcStates, currentUserId)) continue;

        const bannedUsers = settings.store.users.split("/").filter(isValidSnowflake);
        if (isValidSnowflake(state.userId) && bannedUsers.includes(state.userId)) {
            const channel = ChannelStore.getChannel(state.channelId);
            if (!channel?.guild_id) continue;

            const isOwner = forceCheckVcOwnership(channel.guild_id, state.channelId);

            if (!isOwner) {
                Toasts.show({
                    message: `Not the VC owner - ${state.userId} already on auto-ban list`,
                    type: Toasts.Type.MESSAGE,
                    options: { position: Toasts.Position.BOTTOM }
                });
                continue;
            }

            Toasts.show({
                message: `Auto banning User ${state.userId}`,
                type: Toasts.Type.FAILURE,
                options: { position: Toasts.Position.BOTTOM }
            });

            const targetChannelId = state.channelId;
            const targetUserId = state.userId;
            scheduleTimeout(() => {
                sendVoiceBanCommand(targetChannelId, targetUserId);
            }, settings.store.autoBanDelay * 1000);
        }
    }
};

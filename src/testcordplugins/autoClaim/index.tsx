/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { classNameFactory } from "@api/Styles";
import { TestcordDevs } from "@utils/constants";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { User } from "@vencord/discord-types";
import { findStoreLazy } from "@webpack";
import { Button, ChannelStore, Menu, PermissionsBits, React, RestAPI, Toasts, Tooltip, UserStore } from "@webpack/common";

export const cl = classNameFactory("vc-voice-channel-log-");
const VoiceStateStore = findStoreLazy("VoiceStateStore");

const currentVcOwners: Map<string, string> = new Map();
let pluginActive = false;
let pluginGeneration = 0;
const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();
const claimRequestStates = new Map<string, { blocked: boolean; retryUntil: number; }>();

function scheduleTimeout(callback: () => void, ms: number) {
    const timeout = setTimeout(() => {
        pendingTimeouts.delete(timeout);
        if (pluginActive) callback();
    }, ms);
    pendingTimeouts.add(timeout);
}

const settings = definePluginSettings({
    allowedguilds: {
        type: OptionType.STRING,
        description: "allowed guilds separated by /",
        default: "319560327719026709",
    },
    autoClaimEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable automatic claiming when VC owner leaves",
        default: true,
    },
    claimOnJoinUnowned: {
        type: OptionType.BOOLEAN,
        description: "Auto-claim when joining a VC with no owner present",
        default: true,
    },
    autoClaimOnTransfer: {
        type: OptionType.BOOLEAN,
        description: "Auto-claim when transferred owner leaves while you're in VC",
        default: true,
    },
});

interface VoiceState {
    guildId?: string;
    channelId?: string;
    oldChannelId?: string;
    user: User;
    userId: string;
}

function toBigIntSafe(value: any): bigint {
    try {
        if (typeof value === "bigint") return value;
        if (typeof value === "number") return BigInt(Math.trunc(value));
        if (typeof value === "string") {
            const trimmed = value.replace(/n$/, "").trim();
            return trimmed ? BigInt(trimmed) : 0n;
        }
    } catch {
        // Ignore malformed permission values
    }
    return 0n;
}

function isCustomVoiceChannel(channelId: string): boolean {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || !channel.name) return false;

    const channelName = channel.name.trim();

    // Remove all infinity symbols, pipe symbols, and spaces from the start
    const cleanedName = channelName.replace(/^[\u221E|\s]+/, "");

    // Check if what remains matches "VC [number]"
    const vcPattern = /^VC\s+\d+$/;
    return !vcPattern.test(cleanedName);
}

function detectVcOwner(channelId: string): string | null {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || !channel.permissionOverwrites) return null;

    const ownerPermMask = PermissionsBits.MANAGE_CHANNELS | PermissionsBits.MOVE_MEMBERS;

    for (const [id, overwrite] of Object.entries(channel.permissionOverwrites)) {
        try {
            const { allow, type } = overwrite as any;
            if (type === 1 && allow != null) {
                if ((toBigIntSafe(allow) & ownerPermMask) !== 0n) {
                    return id;
                }
            }
        } catch (error) {
            console.error("Error checking permissions for", id, error);
        }
    }

    return null;
}

function isOwnerInChannel(channelId: string, ownerId: string): boolean {
    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(channelId);
    if (!voiceStates) return false;

    return Object.prototype.hasOwnProperty.call(voiceStates, ownerId);
}

function updateVcOwnerTracking(channelId: string) {
    if (!channelId) return;

    const newOwner = detectVcOwner(channelId);
    if (newOwner) {
        currentVcOwners.set(channelId, newOwner);
    } else {
        currentVcOwners.delete(channelId);
    }
}

function isGuildAllowed(guildId: string): boolean {
    const allowedGuilds = settings.store.allowedguilds.split("/").filter(item => item !== "");
    return allowedGuilds.includes(guildId);
}

function attemptClaim(channelId: string, _reason: string, isManual: boolean = false) {
    const generation = pluginGeneration;
    if (!pluginActive || (!isManual && !settings.store.autoClaimEnabled)) return;

    const requestState = claimRequestStates.get(channelId) ?? { blocked: false, retryUntil: 0 };
    claimRequestStates.set(channelId, requestState);
    if (requestState.blocked || Date.now() < requestState.retryUntil) return;

    if (!isCustomVoiceChannel(channelId)) {
        if (isManual) {
            Toasts.show({
                message: "Cannot claim default server voice channels",
                id: "not-custom-vc",
                type: Toasts.Type.FAILURE,
                options: {
                    position: Toasts.Position.BOTTOM
                }
            });
        }
        return;
    }

    // Check if client is already the owner
    const clientUserId = UserStore.getCurrentUser()?.id;
    if (!clientUserId || VoiceStateStore.getVoiceStateForUser(clientUserId)?.channelId !== channelId) return;
    const currentOwner = detectVcOwner(channelId);

    if (currentOwner === clientUserId) {
        if (isManual) {
            Toasts.show({
                message: "You already own this voice channel!",
                id: "already-owner",
                type: Toasts.Type.MESSAGE,
                options: {
                    position: Toasts.Position.BOTTOM
                }
            });
        }
        return;
    }

    RestAPI.post({
        url: `/channels/${channelId}/messages`,
        body: {
            content: "!voice-claim",
            nonce: Math.floor(Math.random() * 10000000000000).toString()
        }
    }).then(() => {
        if (!pluginActive || generation !== pluginGeneration) return;
        claimRequestStates.delete(channelId);
        currentVcOwners.set(channelId, clientUserId);

        Toasts.show({
            message: `Successfully ${isManual ? "claimed" : "auto-claimed"} voice channel!`,
            id: isManual ? "manual-claim-success" : "auto-claim-success",
            type: Toasts.Type.SUCCESS,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });
    }).catch(error => {
        if (!pluginActive || generation !== pluginGeneration) return;
        const status = error?.status ?? error?.httpStatus;
        if (status === 403 || status === 404) {
            requestState.blocked = true;
        } else if (status === 429) {
            const retryAfter = Number(error?.body?.retry_after ?? error?.headers?.["retry-after"]);
            requestState.retryUntil = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5000);
        }
        console.error("Failed to claim channel:", error);
        Toasts.show({
            message: `Failed to claim channel: ${error?.message ?? "Unknown error"}`,
            id: isManual ? "manual-claim-error" : "auto-claim-error",
            type: Toasts.Type.FAILURE,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });
    });
}

let ownershipMonitorInterval: NodeJS.Timeout | null = null;

function autoDetectVcOwnerOnJoin(channelId: string, guildId: string) {
    if (!channelId || !guildId || !isGuildAllowed(guildId)) return;
    if (!isCustomVoiceChannel(channelId)) return;

    scheduleTimeout(() => {
        const clientUserId = UserStore.getCurrentUser()?.id;
        if (!clientUserId) return;

        updateVcOwnerTracking(channelId);
        const owner = currentVcOwners.get(channelId);

        if (owner === clientUserId) {
            return;
        }

        if (owner && owner !== clientUserId) {
            const ownerInChannel = isOwnerInChannel(channelId, owner);

            if (!ownerInChannel && settings.store.claimOnJoinUnowned && settings.store.autoClaimEnabled) {
                attemptClaim(channelId, "VC owner not present when joined");
            }
        } else if (!owner) {
            if (settings.store.claimOnJoinUnowned && settings.store.autoClaimEnabled) {
                attemptClaim(channelId, "No VC owner detected when joined");
            }
        }
    }, 1500);
}

function makeContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props) => {
        const targetId = props?.user?.id;
        if (!targetId) return;
        if (settings.store.autoClaimEnabled) return;
        const claim = MenuItem(targetId);
        if (!claim) return;
        children.splice(-1, 0, <Menu.MenuGroup>{claim}</Menu.MenuGroup>);
    };
}

function MenuItem(id: string) {
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId || currentUserId === id) return;

    return (
        <Menu.MenuItem
            id="manual-claim-vc"
            label="Claim Voice Channel"
            action={async () => {
                const uid = UserStore.getCurrentUser()?.id;
                const currentChannelId = uid ? VoiceStateStore.getVoiceStateForUser(uid)?.channelId : undefined;
                if (currentChannelId) {
                    updateVcOwnerTracking(currentChannelId);
                    attemptClaim(currentChannelId, "Manual claim requested", true);
                } else {
                    Toasts.show({
                        message: "You're not in a voice channel",
                        id: "not-in-vc",
                        type: Toasts.Type.FAILURE,
                        options: {
                            position: Toasts.Position.BOTTOM
                        }
                    });
                }
            }}
        />
    );
}

function ToolBarClaimIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            className={classes("vc-claim-icon")}
            viewBox="0 0 15 15"
        >
            <path
                fill="currentColor"
                d="M 11.54 11.92 L 13.32 12.9 L 12.46 14.48 L 10.52 13.04 A 6.252 6.252 0 0 1 9.322 13.823 A 7.504 7.504 0 0 1 8.78 14.07 Q 7.78 14.48 6.5 14.48 A 6.964 6.964 0 0 1 4.93 14.31 A 5.746 5.746 0 0 1 3.77 13.91 Q 2.56 13.34 1.72 12.35 A 6.826 6.826 0 0 1 0.526 10.285 A 7.857 7.857 0 0 1 0.44 10.04 Q 0 8.72 0 7.22 A 9.35 9.35 0 0 1 0.22 5.153 A 7.663 7.663 0 0 1 0.78 3.53 Q 1.56 1.9 3.01 0.95 A 5.732 5.732 0 0 1 5.225 0.102 A 7.655 7.655 0 0 1 6.5 0 A 7.084 7.084 0 0 1 8.07 0.168 A 5.816 5.816 0 0 1 9.23 0.56 Q 10.44 1.12 11.28 2.12 A 7.2 7.2 0 0 1 12.569 4.418 A 9.549 9.549 0 0 1 12.57 4.42 A 8.288 8.288 0 0 1 13.004 6.665 A 9.643 9.643 0 0 1 13.02 7.22 A 9.325 9.325 0 0 1 12.936 8.507 Q 12.841 9.186 12.64 9.766 A 5.548 5.548 0 0 1 12.58 9.93 Q 12.14 11.08 11.54 11.92 Z M 9.1 12.14 L 7.58 11.18 L 8.38 9.72 L 10.18 11.02 Q 10.66 10.24 10.87 9.31 A 8.288 8.288 0 0 0 11.034 8.257 A 11.143 11.143 0 0 0 11.08 7.22 Q 11.08 6.14 10.77 5.14 A 5.929 5.929 0 0 0 10.013 3.551 A 5.561 5.561 0 0 0 9.87 3.35 Q 9.28 2.56 8.43 2.1 A 3.833 3.833 0 0 0 6.97 1.663 A 4.738 4.738 0 0 0 6.5 1.64 A 4.737 4.737 0 0 0 5.262 1.795 A 3.768 3.768 0 0 0 4.04 2.37 A 4.51 4.51 0 0 0 2.661 3.979 A 5.506 5.506 0 0 0 2.48 4.36 A 6.618 6.618 0 0 0 2.01 6.114 A 8.493 8.493 0 0 0 1.94 7.22 Q 1.94 8.3 2.24 9.31 Q 2.54 10.32 3.12 11.12 Q 3.7 11.92 4.54 12.38 Q 5.38 12.84 6.46 12.84 A 5.835 5.835 0 0 0 7.289 12.784 A 4.587 4.587 0 0 0 7.95 12.64 Q 8.609 12.443 9.084 12.15 A 3.467 3.467 0 0 0 9.1 12.14 Z"
            />
        </svg>
    );
}

let clientOldChannelId: string | undefined;

export default definePlugin({
    id: "AutoClaim",
    name: "AutoClaim",
    description: "Automatically claims a vc after the owner of it leaves or when joining unowned VCs (custom VCs only)",
    tags: ["Utility", "Servers"],
    authors: [TestcordDevs.dot],
    settings,

    start() {
        pluginActive = true;
        pluginGeneration++;
        const uid = UserStore.getCurrentUser()?.id;
        clientOldChannelId = uid ? VoiceStateStore.getVoiceStateForUser(uid)?.channelId : undefined;
        if (ownershipMonitorInterval) {
            clearInterval(ownershipMonitorInterval);
            ownershipMonitorInterval = null;
        }
    },

    stop() {
        pluginActive = false;
        pluginGeneration++;
        clientOldChannelId = undefined;
        if (ownershipMonitorInterval) {
            clearInterval(ownershipMonitorInterval);
            ownershipMonitorInterval = null;
        }
        for (const timeout of pendingTimeouts) clearTimeout(timeout);
        pendingTimeouts.clear();
        currentVcOwners.clear();
        claimRequestStates.clear();
    },

    contextMenus: {
        "user-context": makeContextMenuPatch()
    },

    patches: [
        {
            find: "\"invite-button\"",
            replacement: {
                match: /(\i\.Fragment,\{children:)(\i)/,
                replace: "$1[].concat($self.renderClaimButton(),$2)"
            }
        },
    ],

    renderClaimButton() {
        if (settings.store.autoClaimEnabled) return null;

        return (
            <Tooltip text="Claim Voice Channel">
                {tooltipProps => (
                    <Button
                        style={{ backgroundColor: "transparent" }}
                        {...tooltipProps}
                        size={"25"}
                        className={"vc-manual-claim-btn"}
                        onClick={() => {
                            const uid = UserStore.getCurrentUser()?.id;
                            const currentChannelId = uid ? VoiceStateStore.getVoiceStateForUser(uid)?.channelId : undefined;
                            if (currentChannelId) {
                                updateVcOwnerTracking(currentChannelId);
                                attemptClaim(currentChannelId, "Manual claim from toolbar", true);
                            } else {
                                Toasts.show({
                                    message: "You're not in a voice channel",
                                    id: "not-in-vc-toolbar",
                                    type: Toasts.Type.FAILURE,
                                    options: {
                                        position: Toasts.Position.BOTTOM
                                    }
                                });
                            }
                        }}
                    >
                        <ToolBarClaimIcon />
                    </Button>
                )}
            </Tooltip>
        );
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            const clientUserId = UserStore.getCurrentUser()?.id;
            if (!clientUserId || !Array.isArray(voiceStates)) return;

            voiceStates.forEach(state => {
                if (!state) return;
                const { userId, channelId, guildId } = state;
                let { oldChannelId } = state;

                // Handle client's own voice state changes
                if (userId === clientUserId && channelId !== clientOldChannelId) {
                    oldChannelId = clientOldChannelId;
                    clientOldChannelId = channelId;

                    // Client joined a new channel
                    if (channelId && guildId && isGuildAllowed(guildId)) {
                        autoDetectVcOwnerOnJoin(channelId, guildId);
                    }

                    // Client left a channel completely
                    if (oldChannelId && !channelId) {
                        currentVcOwners.delete(oldChannelId);

                        if (ownershipMonitorInterval) {
                            clearInterval(ownershipMonitorInterval);
                            ownershipMonitorInterval = null;
                        }
                    }

                    // Client switched channels
                    if (oldChannelId && channelId) {
                        currentVcOwners.delete(oldChannelId);
                    }
                }

                // Skip if no actual channel change for other users
                if (oldChannelId === channelId) return;
                if (userId === clientUserId) return;

                // Handle when someone leaves a channel (potential ownership reclaim)
                if (oldChannelId && !channelId) {
                    const trackedOwner = currentVcOwners.get(oldChannelId);
                    const clientCurrentChannel = VoiceStateStore.getVoiceStateForUser(clientUserId)?.channelId;

                    // Check if this was the tracked owner leaving
                    if (trackedOwner && trackedOwner === userId) {
                        if (clientCurrentChannel === oldChannelId && guildId && isGuildAllowed(guildId) && isCustomVoiceChannel(oldChannelId)) {
                            // Clear the old owner from tracking
                            currentVcOwners.delete(oldChannelId);

                            // Check if client is already the new owner before attempting claim
                            scheduleTimeout(() => {
                                const uid = UserStore.getCurrentUser()?.id;
                                if (!uid) return;
                                const newOwner = detectVcOwner(oldChannelId);
                                if (newOwner === uid) {
                                    currentVcOwners.set(oldChannelId, uid);
                                    return;
                                }
                                attemptClaim(oldChannelId, "Original VC owner left");
                            }, 1000);

                            // Fallback attempt
                            scheduleTimeout(() => {
                                const uid = UserStore.getCurrentUser()?.id;
                                if (!uid) return;
                                const newOwner = detectVcOwner(oldChannelId);
                                if (newOwner === uid) {
                                    currentVcOwners.set(oldChannelId, uid);
                                    return;
                                }
                                // Only attempt if we still don't have an owner tracked
                                if (!currentVcOwners.has(oldChannelId)) {
                                    attemptClaim(oldChannelId, "Fallback claim after owner left");
                                }
                            }, 3000);
                        } else {
                            currentVcOwners.delete(oldChannelId);
                        }
                    }
                    // Check if any other owner left while client is in the channel
                    else if (clientCurrentChannel === oldChannelId && guildId && isGuildAllowed(guildId) && isCustomVoiceChannel(oldChannelId)) {
                        // Update tracking to see if ownership changed
                        scheduleTimeout(() => {
                            const previousOwner = currentVcOwners.get(oldChannelId);
                            updateVcOwnerTracking(oldChannelId);
                            const newOwner = currentVcOwners.get(oldChannelId);

                            // If there's no owner now and someone just left, attempt to claim
                            if (!newOwner && settings.store.autoClaimOnTransfer && settings.store.autoClaimEnabled) {
                                attemptClaim(oldChannelId, "Auto-claim after user left - no owner detected");
                            }
                            // If ownership transferred to someone else who just left
                            else if (newOwner && newOwner !== previousOwner && !isOwnerInChannel(oldChannelId, newOwner) && settings.store.autoClaimOnTransfer) {
                                attemptClaim(oldChannelId, "Auto-claim - transferred owner not present");
                            }
                        }, 1500);
                    }
                }

                // Handle when someone joins a channel (refresh ownership tracking)
                if (!oldChannelId && channelId) {
                    const clientCurrentChannel = VoiceStateStore.getVoiceStateForUser(clientUserId)?.channelId;

                    if (clientCurrentChannel === channelId && guildId && isGuildAllowed(guildId) && isCustomVoiceChannel(channelId)) {
                        scheduleTimeout(() => {
                            updateVcOwnerTracking(channelId);
                        }, 1000);
                    }
                }
            });
        },
    }
});

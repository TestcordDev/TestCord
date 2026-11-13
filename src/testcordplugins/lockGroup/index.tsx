/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import {
    findGroupChildrenByChildId,
    NavContextMenuPatchCallback,
} from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, Menu, RestAPI, UserStore } from "@webpack/common";

// State of locked groups
const lockedGroups = new Set<string>();

const settings = definePluginSettings({
    showNotifications: {
        type: OptionType.BOOLEAN,
        description: "Show notifications for actions",
        default: true,
    },
    debugMode: {
        type: OptionType.BOOLEAN,
        description: "Debug mode (detailed logs)",
        default: false,
    },
});

// Log function with prefix
function log(message: string, level: "info" | "warn" | "error" = "info") {
    const timestamp = new Date().toLocaleTimeString();
    const prefix = `[LockGroup ${timestamp}]`;

    switch (level) {
        case "warn":
            console.warn(prefix, message);
            break;
        case "error":
            console.error(prefix, message);
            break;
        default:
            console.log(prefix, message);
    }
}

// Debug function
function debugLog(message: string) {
    if (settings.store.debugMode) {
        log(`🔍 DEBUG: ${message}`);
    }
}

// Function to enable/disable group locking
function toggleGroupLock(channelId: string) {
    const channel = ChannelStore.getChannel(channelId);
    const currentUserId = UserStore.getCurrentUser()?.id;

    if (!channel) {
        log("Channel not found", "error");
        return;
    }

    if (channel.type !== 3) {
        // 3 = GROUP_DM
        log("This is not a DM group", "error");
        return;
    }

    if (!currentUserId) {
        log("Unable to get current user ID", "error");
        return;
    }

    const channelName = channel.name || "Unnamed group";

    // Check if user is the group owner
    if (channel.ownerId !== currentUserId) {
        log("❌ Only the group owner can use this function", "error");

        if (settings.store.showNotifications) {
            showNotification({
                title: "❌ LockGroup",
                body: "Only the group owner can lock/unlock the group",
                icon: undefined,
            });
        }
        return;
    }

    const isCurrentlyLocked = lockedGroups.has(channelId);

    if (isCurrentlyLocked) {
        // Unlock the group
        lockedGroups.delete(channelId);
        log(`🔓 Group "${channelName}" unlocked`);

        if (settings.store.showNotifications) {
            showNotification({
                title: "🔓 LockGroup",
                body: `Group "${channelName}" unlocked - Member addition allowed`,
                icon: undefined,
            });
        }
    } else {
        // Lock the group
        lockedGroups.add(channelId);
        log(`🔒 Group "${channelName}" locked`);

        if (settings.store.showNotifications) {
            showNotification({
                title: "🔒 LockGroup",
                body: `Group "${channelName}" locked - Member addition blocked`,
                icon: undefined,
            });
        }
    }

    debugLog(`Locked groups state: ${Array.from(lockedGroups).join(", ")}`);
}

// Group context menu patch
const GroupContextMenuPatch: NavContextMenuPatchCallback = (
    children,
    { channel }: { channel: any; }
) => {
    if (!channel || channel.type !== 3) return; // 3 = GROUP_DM

    const currentUserId = UserStore.getCurrentUser()?.id;
    const isOwner = channel.ownerId === currentUserId;

    // Don't show the option if user is not owner
    if (!isOwner) return;

    const isLocked = lockedGroups.has(channel.id);
    const group = findGroupChildrenByChildId("leave-channel", children);

    if (group) {
        const menuItems = [<Menu.MenuSeparator key="separator" />];

        // Option to lock (only if not locked)
        if (!isLocked) {
            menuItems.push(
                <Menu.MenuItem
                    key="lock-group"
                    id="vc-lock-group"
                    label="🔒 Lock the group"
                    color="danger"
                    action={() => toggleGroupLock(channel.id)}
                    icon={() => (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h2c0-1.66 1.34-3 3-3s3 1.34 3 3v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2z" />
                        </svg>
                    )}
                />
            );
        }

        // Option to unlock (only if locked)
        if (isLocked) {
            menuItems.push(
                <Menu.MenuItem
                    key="unlock-group"
                    id="vc-unlock-group"
                    label="🔓 Unlock the group"
                    color="brand"
                    action={() => toggleGroupLock(channel.id)}
                    icon={() => (
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM9 6c0-1.66 1.34-3 3-3s3 1.34 3 3v2H9V6z" />
                        </svg>
                    )}
                />
            );
        }

        group.push(...menuItems);
    }
};

let pluginActive = false;
let pluginGeneration = 0;
const pendingKickTimeouts = new Set<ReturnType<typeof setTimeout>>();

function scheduleKick(callback: () => void, ms: number) {
    const timeout = setTimeout(() => {
        pendingKickTimeouts.delete(timeout);
        if (pluginActive) callback();
    }, ms);
    pendingKickTimeouts.add(timeout);
}

export default definePlugin({
    id: "LockGroup",
    name: "LockGroup",
    description:
        "Allows locking/unlocking groups via context menu (prevents adding members)",
    tags: ["Utility", "Chat"],
    authors: [
        {
            name: "Bash",
            id: 1327483363518582784n,
        },
        TestcordDevs.x2b,
    ],
    dependencies: ["ContextMenuAPI"],
    settings,

    contextMenus: {
        "gdm-context": GroupContextMenuPatch,
    },

    flux: {
        // Monitor messages to detect member additions
        MESSAGE_CREATE(event: { message: any; }) {
            const { message } = event;
            if (!message || message.type !== 1) return;
            const currentUserId = UserStore.getCurrentUser()?.id;

            const channelId = message.channel_id;
            if (!lockedGroups.has(channelId)) return;

            const channel = ChannelStore.getChannel(channelId);
            if (!channel || channel.type !== 3 || channel.ownerId !== currentUserId) return;

            const channelName = channel.name || "Unnamed group";
            const addedUserId = message.mentions?.[0]?.id;
            const addedByUserId = message.author?.id;

            log(`📨 Addition message detected in "${channelName}"`);
            debugLog(`Added by: ${addedByUserId}, User added: ${addedUserId}, Owner: ${currentUserId}`);

            // If addition was done by owner, don't kick
            if (addedByUserId === currentUserId) {
                debugLog("✅ Addition made by owner - Authorized");
                if (settings.store.showNotifications && settings.store.debugMode) {
                    showNotification({
                        title: "🔒 LockGroup - Owner addition",
                        body: `Member added by owner in "${channelName}" - Authorized`,
                    });
                }
                return;
            }

            // If someone else added, kick
            if (addedUserId && addedByUserId !== currentUserId) {
                debugLog(`🚫 Unauthorized addition by ${addedByUserId} - Kick scheduled`);
                scheduleKick(async () => {
                    try {
                        const generation = pluginGeneration;
                        await RestAPI.del({ url: `/channels/${channelId}/recipients/${addedUserId}` });
                        if (!pluginActive || generation !== pluginGeneration) return;
                        log(`🔒 Security kick performed for ${addedUserId} (added by ${addedByUserId})`);
                    } catch (error) {
                        debugLog(`Security kick error: ${error}`);
                    }
                }, 150);

                if (settings.store.showNotifications) {
                    showNotification({
                        title: "🔒 LockGroup - Unauthorized addition",
                        body: `Member added without authorization in "${channelName}" then removed`,
                    });
                }
            }
        },
    },

    start() {
        pluginActive = true;
        pluginGeneration++;
        log("🚀 LockGroup plugin started");
        debugLog(`Current configuration:
- Notifications: ${settings.store.showNotifications ? "ON" : "OFF"}
- Debug: ${settings.store.debugMode ? "ON" : "OFF"}`);
    },

    stop() {
        pluginActive = false;
        pluginGeneration++;
        log("🛑 LockGroup plugin stopped");

        // Clean up state
        lockedGroups.clear();
        for (const timeout of pendingKickTimeouts) clearTimeout(timeout);
        pendingKickTimeouts.clear();
    },
});

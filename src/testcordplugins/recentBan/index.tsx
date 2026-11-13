/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { ChannelStore, FluxDispatcher, RestAPI, Toasts, UserStore } from "@webpack/common";
// @ts-ignore
const VoiceStateStore = findStoreLazy("VoiceStateStore");
const vc = findByPropsLazy("getVoiceChannelId");
const trackedmfs: string[] = [];
const friendststore = findStoreLazy("RelationshipStore");
const settings = definePluginSettings({
    enablenormalkeybinds: {
        type: OptionType.BOOLEAN,
        description: "enable normal key binds (if streamer mode is not on at the method)",
        default: true,
    },
});

function isVcOwner(): boolean {
    const plugins = (Vencord as any)?.Plugins?.plugins;
    const detector = plugins?.vcOwnerDetector ?? plugins?.VCOwnerDetector;
    return Boolean(detector?.settings?.store?.amivcowner);
}

function isEditableInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return target.isContentEditable && (target.textContent?.trim().length ?? 0) > 0;
}

function removeTrackedUser(userId: string) {
    const idx = trackedmfs.lastIndexOf(userId);
    if (idx !== -1) trackedmfs.splice(idx, 1);
}

function keybind2(e: KeyboardEvent) {
    if (settings.store.enablenormalkeybinds === false) return;
    if (e.repeat || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key?.toLowerCase() !== "s") return;
    if (isEditableInput(e.target)) return;
    if (!isVcOwner()) {
        Toasts.show({
            message: "you're not the vc owner  also u gotta be in a vc to do this",
            id: "cutelittlemessage",
            type: Toasts.Type.FAILURE,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });
        return;
    }
    const cChannelId = vc.getVoiceChannelId();
    if (cChannelId) {
        const cChannel = ChannelStore.getChannel(cChannelId);
        if (cChannel) {
            const mftokick = trackedmfs[trackedmfs.length - 1] ?? "";
            if (mftokick && friendststore.getFriendIDs().includes(mftokick)) {
                removeTrackedUser(mftokick);
                Toasts.show({
                    message: "this person is on your friends list (skipping)",
                    id: "recent-ban-friend",
                    type: Toasts.Type.FAILURE,
                    options: {
                        position: Toasts.Position.BOTTOM
                    }
                });
                return;
            }
            if (mftokick) {
                Toasts.show({
                    message: "should be kicking the first person on the list now ",
                    id: "recent-kick",
                    type: Toasts.Type.FAILURE,
                    options: {
                        position: Toasts.Position.BOTTOM
                    }
                });
                RestAPI.post({
                    url: `/channels/${cChannelId}/messages`,
                    body: { content: `!voice-kick ${mftokick}`, nonce: Math.floor(Math.random() * 10000000000000) }
                }).then(() => {
                    removeTrackedUser(mftokick);
                }).catch(() => {});
            }
        }
    }
}

function keybind(e: KeyboardEvent) {
    if (settings.store.enablenormalkeybinds === false) return;
    if (e.repeat || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key?.toLowerCase() !== "z") return;
    if (isEditableInput(e.target)) return;
    if (!isVcOwner()) {
        Toasts.show({
            message: "you're not the vc owner",
            id: "cutelittlemessage",
            type: Toasts.Type.FAILURE,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });
        return;
    }
    const cChannelId = vc.getVoiceChannelId();
    if (cChannelId) {
        const cChannel = ChannelStore.getChannel(cChannelId);
        if (cChannel) {
            const mftoban = trackedmfs.pop() ?? "";
            if (mftoban && friendststore.getFriendIDs().includes(mftoban)) {
                Toasts.show({
                    message: "this person is on your friends list (skipping) ",
                    id: "recent-ban-friend",
                    type: Toasts.Type.FAILURE,
                    options: {
                        position: Toasts.Position.BOTTOM
                    }
                });
                return;
            }
            if (mftoban) {
                Toasts.show({
                    message: "should be banning the first person on the list now ",
                    id: "recent-ban",
                    type: Toasts.Type.FAILURE,
                    options: {
                        position: Toasts.Position.BOTTOM
                    }
                });
                RestAPI.post({
                    url: `/channels/${cChannelId}/messages`,
                    body: { content: `!voice-ban ${mftoban}`, nonce: Math.floor(Math.random() * 10000000000000) }
                }).catch(() => {});
            }
        }
    }
}

const MAX_TRACKED = 200;

const cb = async (e: { voiceStates?: Array<{ channelId?: string; oldChannelId?: string; userId?: string }> }) => {
    const state = e.voiceStates?.[0];
    if (!state?.channelId) return;
    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId || state.userId === currentUserId || !state.userId) return;
    if (state.channelId === state.oldChannelId) return;
    const Cvcstates = VoiceStateStore.getVoiceStatesForChannel(state.channelId) ?? {};
    if (!Object.keys(Cvcstates).includes(currentUserId)) return;
    trackedmfs.push(state.userId);
    // Cap growth: drop oldest entries (front of the stack) once over the limit
    while (trackedmfs.length > MAX_TRACKED) trackedmfs.shift();
};

const good = async () => {
    if (settings.store.enablenormalkeybinds === true) return;
    if (!isVcOwner()) {
        Toasts.show({
            message: "you're not the vc owner ",
            id: "cutelittlemessage",
            type: Toasts.Type.FAILURE,
            options: {
                position: Toasts.Position.BOTTOM
            }
        });
        return;
    }
    const currentUserId = UserStore.getCurrentUser()?.id;
    const cChannelId = vc.getVoiceChannelId();
    if (!currentUserId || !cChannelId) return;
    const Cvcstates = VoiceStateStore.getVoiceStatesForChannel(cChannelId) ?? {};
    if (!Object.keys(Cvcstates).includes(currentUserId)) return;
    const cChannel = ChannelStore.getChannel(cChannelId);
    if (cChannel) {
        const mftoban = trackedmfs.pop() ?? "";
        if (mftoban && friendststore.getFriendIDs().includes(mftoban)) {
            Toasts.show({
                message: "this person is on your friends list (skipping) ",
                id: "recent-ban-friend",
                type: Toasts.Type.FAILURE,
                options: {
                    position: Toasts.Position.BOTTOM
                }
            });
            return;
        }
        if (mftoban) {
            console.log("trying to ban first person on list (streamer mode method)");
            Toasts.show({
                message: "should be banning the first person on the list now (streamer mode method)",
                id: "recent-ban",
                type: Toasts.Type.FAILURE,
                options: {
                    position: Toasts.Position.BOTTOM
                }
            });
            RestAPI.post({
                url: `/channels/${cChannelId}/messages`,
                body: { content: `!voice-ban ${mftoban}`, nonce: Math.floor(Math.random() * 10000000000000) }
            }).catch(() => {});
        }
    }
};
export default definePlugin({
    id: "recentBan",
    name: "RecentBan",
    description: "Tools to ban recently joined VC users (only if owner)",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.dot],
    settings,
    start() {
        document.addEventListener("keydown", keybind);
        document.addEventListener("keydown", keybind2);
        FluxDispatcher.subscribe("STREAMER_MODE_UPDATE", good);
        FluxDispatcher.subscribe("VOICE_STATE_UPDATES", cb);
    },
    stop() {
        document.removeEventListener("keydown", keybind);
        document.removeEventListener("keydown", keybind2);
        FluxDispatcher.unsubscribe("STREAMER_MODE_UPDATE", good);
        FluxDispatcher.unsubscribe("VOICE_STATE_UPDATES", cb);
        trackedmfs.length = 0;
    },
});

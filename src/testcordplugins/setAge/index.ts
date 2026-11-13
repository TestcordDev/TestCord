/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, FluxDispatcher, SelectedChannelStore, showToast, Toasts, UserStore } from "@webpack/common";

const AgeVerificationStatus = {
    TEEN: 2,
    ADULT: 3
} as const;

let pluginStarted = false;
let capturedUserId: string | null = null;
let originalAgeVerificationStatus: unknown;
let originalNsfwAllowed: boolean | null | undefined;
let didModifyAgeStatus = false;
let didModifyNsfwAllowed = false;

function captureOriginalUserState(user: any) {
    if (!user || capturedUserId === user.id) return;
    capturedUserId = user.id;
    originalAgeVerificationStatus = user.ageVerificationStatus;
    originalNsfwAllowed = user.nsfwAllowed;
    didModifyAgeStatus = false;
    didModifyNsfwAllowed = false;
}

const settings = definePluginSettings({
    teen: {
        description: "Set the teen age group instead of adult",
        type: OptionType.BOOLEAN,
        default: false,
        onChange(newValue: boolean) {
            if (!pluginStarted) return;
            apply();
            showToast(`Age group set to ${newValue ? "teen" : "adult"}`, Toasts.Type.SUCCESS);
        }
    },
    allowNsfwChannels: {
        description: "Unblock age restricted channels",
        type: OptionType.BOOLEAN,
        default: true
    }
});

function setAgeGroup() {
    if (!pluginStarted) return;
    const user = UserStore.getCurrentUser();
    if (!user) return;
    captureOriginalUserState(user);

    const status = settings.plain.teen ? AgeVerificationStatus.TEEN : AgeVerificationStatus.ADULT;
    if (user.ageVerificationStatus === status) return;

    didModifyAgeStatus = true;
    // CLOSE_AGE_VERIFICATION_MODAL is only honoured while the current user is
    // pending, and INITIATE_AGE_VERIFICATION is what puts them in that state.
    FluxDispatcher.dispatch({ type: "INITIATE_AGE_VERIFICATION" });
    FluxDispatcher.dispatch({ type: "CLOSE_AGE_VERIFICATION_MODAL", status });
}

function allowNsfwChannels() {
    if (!pluginStarted || !settings.plain.allowNsfwChannels) return;

    const user = UserStore.getCurrentUser();
    if (!user) return;
    captureOriginalUserState(user);
    if (user.nsfwAllowed === true) return;

    didModifyNsfwAllowed = true;
    // nsfwAllowed is what the age restricted channel gate actually reads, not
    // ageVerificationStatus. The user object is immutable, so it has to go back
    // through the store's map for listeners to pick it up.
    UserStore.getUsers()[user.id] = user.set("nsfwAllowed", true);
    UserStore.emitChange();

    // Each guild keeps its own "I want to see this" consent, so agreeing for
    // one guild does nothing for the next one.
    const channel = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
    if (channel?.guild_id) FluxDispatcher.dispatch({ type: "GUILD_NSFW_AGREE", guildId: channel.guild_id });
}

function apply() {
    if (!pluginStarted) return;
    setAgeGroup();
    allowNsfwChannels();
}

function restoreUserState() {
    let user = UserStore.getCurrentUser() as any;
    if (user && capturedUserId === user.id) {
        if (didModifyAgeStatus && typeof originalAgeVerificationStatus === "number") {
            FluxDispatcher.dispatch({ type: "INITIATE_AGE_VERIFICATION" });
            FluxDispatcher.dispatch({ type: "CLOSE_AGE_VERIFICATION_MODAL", status: originalAgeVerificationStatus });
            user = UserStore.getCurrentUser() as any;
        }

        let updatedUser = user;
        if (didModifyAgeStatus && updatedUser && updatedUser.ageVerificationStatus !== originalAgeVerificationStatus && typeof updatedUser.set === "function") {
            updatedUser = updatedUser.set("ageVerificationStatus", originalAgeVerificationStatus);
        }
        if (didModifyNsfwAllowed && updatedUser && updatedUser.nsfwAllowed !== originalNsfwAllowed && typeof updatedUser.set === "function") {
            updatedUser = updatedUser.set("nsfwAllowed", originalNsfwAllowed);
        }
        if (updatedUser && updatedUser !== user) {
            UserStore.getUsers()[updatedUser.id] = updatedUser;
            UserStore.emitChange();
        }
    }

    capturedUserId = null;
    originalAgeVerificationStatus = undefined;
    originalNsfwAllowed = undefined;
    didModifyAgeStatus = false;
    didModifyNsfwAllowed = false;
}

export default definePlugin({
    id: "SetAge",
    name: "SetAge",
    description: "Gives accounts with no age group one, so Discord stops asking you to verify your age. Stays on this client only.",
    tags: ["Utility"],
    authors: [TestcordDevs.x2b],
    settings,

    start() {
        pluginStarted = true;
        apply();
    },

    stop() {
        pluginStarted = false;
        restoreUserState();
    },

    flux: {
        CURRENT_USER_UPDATE() {
            apply();
        },
        CHANNEL_SELECT() {
            allowNsfwChannels();
        }
    }
});

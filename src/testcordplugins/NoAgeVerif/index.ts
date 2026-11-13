/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";
import { UserStore } from "@webpack/common";

let previousAgeStatus: { userId: string; status: number | undefined; } | null = null;

function applyAgeVerification() {
    const currentUser = UserStore.getCurrentUser();
    if (!currentUser) return;
    if (!previousAgeStatus || previousAgeStatus.userId !== currentUser.id) {
        previousAgeStatus = {
            userId: currentUser.id,
            status: currentUser.ageVerificationStatus
        };
    }
    currentUser.ageVerificationStatus = 3;
}

export default definePlugin({
    id: "TrustMeBro",
    name: "TrustMeBro",
    description: "Bypasses Discord’s age verification required under the UK Online Safety Act.",
    tags: ["Privacy", "Utility"],
    authors: [{ name: "Menhera.st Team", id: 1325012503419420734n }],

    flux: {
        CONNECTION_OPEN: applyAgeVerification
    },

    start() {
        applyAgeVerification();
    },

    stop() {
        const currentUser = UserStore.getCurrentUser();
        if (currentUser && previousAgeStatus && previousAgeStatus.userId === currentUser.id) {
            (currentUser as { ageVerificationStatus?: number; }).ageVerificationStatus = previousAgeStatus.status;
        }
        previousAgeStatus = null;
    },
});

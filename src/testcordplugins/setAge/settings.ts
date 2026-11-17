/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export const DEFAULT_OLD_BUILD = 300_000;
export const MIN_OLD_BUILD = 100_000;
export const MAX_OLD_BUILD = 599_999;

export type AgeMethod = "flux" | "descriptor" | "direct" | "combined" | "off";
export type AgeGroupChoice = "adult" | "teen";
export type NsfwMethod = "consent_and_spoof" | "consent_only" | "channel_descriptor" | "all_nsfw" | "off";
export type InviteMethod = "off" | "store_only" | "full";
export type StageMethod = "off" | "unlock";

let onSettingsChanged: (() => void) | null = null;

export function setOnSettingsChanged(fn: (() => void) | null) {
    onSettingsChanged = fn;
}

function notifyChanged() {
    onSettingsChanged?.();
}

export function parseBuildNumber(raw: string): number | null {
    const n = Number(String(raw).trim());
    if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
    if (n < MIN_OLD_BUILD || n > MAX_OLD_BUILD) return null;
    return n;
}

export const settings = definePluginSettings({
    ageMethod: {
        type: OptionType.SELECT,
        description: "Method used to satisfy client-side age verification prompts.",
        options: [
            { label: "Flux Modal Dispatch (SetAge / SetAgeBypass)", value: "flux", default: true },
            { label: "User Property Descriptors & Flags (NSFWGateBypass)", value: "descriptor" },
            { label: "Direct User Status Field (TrustMeBro)", value: "direct" },
            { label: "Combined (Flux Dispatch + Property Descriptors)", value: "combined" },
            { label: "Disabled", value: "off" }
        ],
        onChange: notifyChanged
    },

    ageGroup: {
        type: OptionType.SELECT,
        description: "Target age group reported locally to the client.",
        options: [
            { label: "Adult (18+)", value: "adult", default: true },
            { label: "Teen", value: "teen" }
        ],
        onChange: notifyChanged
    },

    nsfwMethod: {
        type: OptionType.SELECT,
        description: "Method used to unlock NSFW / age-restricted channels.",
        options: [
            { label: "Client Consent + Old-Client Header Spoof (SetAgeBypass)", value: "consent_and_spoof", default: true },
            { label: "Client NSFW Consent Only (SetAge)", value: "consent_only" },
            { label: "Client Consent + ChannelNSFW Descriptor Override (NSFWGateBypass)", value: "channel_descriptor" },
            { label: "All Combined (Consent + Channel Descriptor + Header Spoof)", value: "all_nsfw" },
            { label: "Disabled", value: "off" }
        ],
        onChange: notifyChanged
    },

    inviteMethod: {
        type: OptionType.SELECT,
        description: "Method used for age-restricted server invites and join gates.",
        options: [
            { label: "Disabled", value: "off", default: true },
            { label: "Local InviteStore Unlock Only (NSFWGateBypass)", value: "store_only" },
            { label: "InviteStore + InviteActions Fallback + Join Header Spoof (Full)", value: "full" }
        ],
        onChange: notifyChanged
    },

    stageMethod: {
        type: OptionType.SELECT,
        description: "Method used for Stage channel speaker age-verification checks.",
        options: [
            { label: "Disabled", value: "off", default: true },
            { label: "Unlock Stage Speaker Verification (NSFWGateBypass)", value: "unlock" }
        ],
        onChange: notifyChanged
    },

    oldBuildNumber: {
        type: OptionType.STRING,
        description: `Spoofed client_build_number for header spoofing (${MIN_OLD_BUILD}-${MAX_OLD_BUILD}, default ${DEFAULT_OLD_BUILD}).`,
        default: String(DEFAULT_OLD_BUILD),
        isValid(value: string) {
            return parseBuildNumber(value) !== null || `Enter an integer between ${MIN_OLD_BUILD} and ${MAX_OLD_BUILD}.`;
        },
        onChange: notifyChanged
    }
});

export function getOldBuildNumber(): number {
    return parseBuildNumber(String(settings.store.oldBuildNumber ?? "")) ?? DEFAULT_OLD_BUILD;
}

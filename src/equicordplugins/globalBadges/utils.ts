/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { classNameFactory } from "@utils/css";

import { settings } from "./settings";

export interface GlobalBadgeItem {
    badge: string;
    tooltip: string;
    mod: string;
    key: string;
}

export let GlobalBadges: Record<string, GlobalBadgeItem[]> = {};
export let globalBadgesVersion = 0;
export const INVITE_LINK = "kwHCJPxp8t";
export const cl = classNameFactory("vc-global-badges-");
export const serviceMap: Record<string, string> = {
    badgevault: "BadgeVault",
    nekocord: "Nekocord",
    reviewdb: "ReviewDB",
    aero: "Aero",
    aliucord: "Aliucord",
    raincord: "Raincord",
    velocity: "Velocity",
    enmity: "Enmity",
    paicord: "Paicord",
    bunny: "Bunny",
    goosemod: "GooseMod",
    replugged: "Replugged",
    betterdiscord: "BetterDiscord",
    vendroidenhanced: "VendroidEnhanced",
    revenge: "Revenge",
    record: "ReCord",
    vencord: "Vencord",
    equicord: "Equicord"
};

const blockedMods = new Set(["vencord", "equicord"]);
let inFlightLoad: Promise<void> | null = null;

async function fetchGlobalBadges(): Promise<void> {
    try {
        const store = settings.plain;
        const url = store.apiUrl.endsWith("/") ? store.apiUrl + "users" : store.apiUrl + "/users";
        // `no-cache` forces a revalidation round trip on every poll even when the server
        // sent a usable cache lifetime or a matching ETag. Honouring the normal HTTP cache
        // keeps the 30-minute poll from re-downloading an unchanged badge list.
        const res = await fetch(url);
        if (!res.ok) return;
        const globalBadges = await res.json() as { users?: Record<string, Array<{ badge: string; tooltip: string; mod: string }>> };
        if (!globalBadges?.users) return;

        const conditionalMods: Record<string, boolean> = {
            aero: store.showAero,
            velocity: store.showVelocity,
            badgevault: store.showCustom,
            nekocord: store.showNekocord,
            reviewdb: store.showReviewDB,
            aliucord: store.showAliucord,
            raincord: store.showRaincord,
            enmity: store.showEnmity,
            paicord: store.showPaicord,
            bunny: store.showBunny,
            goosemod: store.showGooseMod,
            replugged: store.showReplugged,
            betterdiscord: store.showBetterDiscord,
            vendroidenhanced: store.showVendroidEnhanced,
            revenge: store.showRevenge,
            record: store.showReCord
        };
        const { showModStyle } = store;
        const filteredUsers: Record<string, GlobalBadgeItem[]> = {};

        for (const key in globalBadges.users) {
            filteredUsers[key] = globalBadges.users[key].filter(b => {
                const { mod } = b;
                if (!mod || blockedMods.has(mod)) return false;
                if (mod in conditionalMods && !conditionalMods[mod]) return false;
                return true;
            }).map(b => {
                const modFormatted = serviceMap[b.mod];
                const prefix = showModStyle === "prefix" ? `${modFormatted} - ` : "";
                const suffix = showModStyle === "suffix" ? ` - ${modFormatted}` : "";

                const tooltip = prefix + b.tooltip + suffix;
                return {
                    ...b,
                    key: b.tooltip,
                    tooltip
                };
            });
        }

        GlobalBadges = filteredUsers;
        globalBadgesVersion++;
    } catch { /* ignore network errors */ }
}

export function loadBadges(): Promise<void> {
    if (inFlightLoad) return inFlightLoad;
    inFlightLoad = fetchGlobalBadges().finally(() => {
        inFlightLoad = null;
    });
    return inFlightLoad;
}

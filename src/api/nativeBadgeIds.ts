/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const DIRECTORY_IDS: Record<string, number> = {
    premium: 1, partner: 2, certified_moderator: 3, hypesquad: 4,
    hypesquad_house_1: 5, hypesquad_house_2: 6, hypesquad_house_3: 7,
    bug_hunter_level_1: 8, bug_hunter_level_2: 9, verified_developer: 10,
    early_supporter: 11, legacy_username: 13, quest_completed: 14,
    orb_profile_badge: 16, gifting: 17, account_age: 18, streaming: 19,
    game_time: 20, game_variety: 21, staff: 22,
};

export function getDirectoryId(id: string): number | undefined {
    if (id.startsWith("guild_booster_lvl")) return 12;
    if (id.startsWith("premium_tenure")) return 1;
    if (id === "account_age" || id.startsWith("account_age_")) return 18;
    if (id === "streaming" || id.startsWith("streaming_")) return 19;
    if (id === "game_time" || id.startsWith("game_time_")) return 20;
    if (id === "game_variety" || id.startsWith("game_variety_")) return 21;
    if (id === "gifting" || id.startsWith("gifting_") || id.startsWith("gifting-")) return 17;
    return DIRECTORY_IDS[id];
}

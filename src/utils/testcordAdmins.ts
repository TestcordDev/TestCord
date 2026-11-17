/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface TestcordAdmin {
    name: string;
    id: bigint;
    github?: string;
}

// All Testcord role badges (Admin, Owner, Developer, Artist) are now served
// zero-snitch encrypted via https://api.testcord.dev (/v1/badges/query)
// so no raw Discord user IDs are exposed in client bundles.
export const TestcordAdmins = Object.freeze({} satisfies Record<string, TestcordAdmin>);
export const TestcordOwners = Object.freeze({} satisfies Record<string, TestcordAdmin>);
export const TestcordDevelopers = Object.freeze({} satisfies Record<string, TestcordAdmin>);
export const TestcordArtists = Object.freeze({} satisfies Record<string, TestcordAdmin>);

export const TestcordAdminsById = Object.freeze({}) as Record<string, TestcordAdmin>;
export const TestcordOwnersById = Object.freeze({}) as Record<string, TestcordAdmin>;
export const TestcordDevelopersById = Object.freeze({}) as Record<string, TestcordAdmin>;
export const TestcordArtistsById = Object.freeze({}) as Record<string, TestcordAdmin>;

export function isTestcordAdmin(userId: string): boolean {
    return Object.hasOwn(TestcordAdminsById, userId);
}

export function isTestcordOwner(userId: string): boolean {
    return Object.hasOwn(TestcordOwnersById, userId);
}

export function isTestcordDeveloper(userId: string): boolean {
    return Object.hasOwn(TestcordDevelopersById, userId);
}

export function isTestcordArtist(userId: string): boolean {
    return Object.hasOwn(TestcordArtistsById, userId);
}

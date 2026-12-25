/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const TESTCORD_MAIN_ENTRY_KEY = "testcord_main";

export function resolveVisibleTestcordTabs(
    validKeys: string[],
    storedVisible: unknown,
    knownKeys: ReadonlySet<string>,
    mainKey = TESTCORD_MAIN_ENTRY_KEY,
): string[] {
    // No customization yet -> everything is visible.
    if (!Array.isArray(storedVisible) || storedVisible.length === 0) return validKeys;

    const validKeySet = new Set(validKeys);
    const visible = storedVisible.filter((key): key is string => typeof key === "string" && validKeySet.has(key));

    // A valid key absent from the allowlist is either explicitly hidden (it's
    // in the "known" set) or brand-new (default visible).
    const newKeys = validKeys.filter(key => !knownKeys.has(key) && !visible.includes(key));

    const withNew = [...visible, ...newKeys];

    return withNew.includes(mainKey)
        ? withNew
        : [mainKey, ...withNew];
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const TESTCORD_MAIN_ENTRY_KEY = "testcord_main";

export const EXPERIMENTAL_API_TAB_KEYS = new Set<string>([
    "testcord_badges",
    "testcord_cosmetics",
]);

export function isExperimentalApiTabKey(key: string): boolean {
    return EXPERIMENTAL_API_TAB_KEYS.has(key);
}

export function filterAllowedTestcordTabKeys(validKeys: string[], enableExperimentalApi: boolean): string[] {
    if (enableExperimentalApi) return validKeys;
    return validKeys.filter(key => !EXPERIMENTAL_API_TAB_KEYS.has(key));
}

export function resolveVisibleTestcordTabs(
    validKeys: string[],
    storedVisible: unknown,
    knownKeys: ReadonlySet<string>,
    enableExperimentalApi: boolean,
    mainKey = TESTCORD_MAIN_ENTRY_KEY,
): string[] {
    const allowedKeys = filterAllowedTestcordTabKeys(validKeys, enableExperimentalApi);

    // No customization yet -> everything allowed is visible.
    if (!Array.isArray(storedVisible) || storedVisible.length === 0) return allowedKeys;

    const allowedKeySet = new Set(allowedKeys);
    const visible = storedVisible.filter((key): key is string => typeof key === "string" && allowedKeySet.has(key));

    // An allowed key absent from the allowlist is either explicitly hidden (it's
    // in the "known" set) or brand-new / freshly unlocked (default visible).
    const newKeys = allowedKeys.filter(key => !knownKeys.has(key) && !visible.includes(key));

    const withNew = [...visible, ...newKeys];

    return withNew.includes(mainKey)
        ? withNew
        : [mainKey, ...withNew];
}

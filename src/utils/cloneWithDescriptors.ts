/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Clones onto the source's prototype, copying property descriptors instead of
 * values. Discord's User objects keep `hasFlag` as a non-enumerable own method,
 * so Object.assign/spread silently drops it and `isProvisional` (and every
 * PresenceStore status lookup) then throws "hasFlag is not a function".
 */
export function cloneWithDescriptors<T extends object>(source: T, overrides?: Record<string, unknown>): T {
    return Object.create(Object.getPrototypeOf(source), {
        ...Object.getOwnPropertyDescriptors(source),
        ...(overrides ? Object.getOwnPropertyDescriptors(overrides) : {})
    }) as T;
}

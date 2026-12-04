/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface RoleOverride {
    name?: string;
    color?: string;
    icon?: string | null;
}

export type RoleOverrideMap = Record<string, RoleOverride>;

export function normalizeColor(value: string): string | undefined {
    const color = value.trim();
    if (!/^#[0-9a-f]{6}$/i.test(color) && !/^#[0-9a-f]{3}$/i.test(color)) return undefined;
    const full = color.length === 4 ? color.replace(/./g, (c, i) => i === 0 ? c : c + c) : color;
    return full.toUpperCase();
}

export function applyRoleOverride<T extends { id: string; name?: string; color?: number; colorString?: string; icon?: string | null }>(role: T, override?: RoleOverride): T {
    if (!override) return role;
    const next = { ...role } as T;
    if (override.name?.trim()) next.name = override.name.trim();
    const color = override.color && normalizeColor(override.color);
    if (color) {
        next.colorString = color;
        next.color = Number.parseInt(color.slice(1), 16);
    }
    if (override.icon !== undefined) next.icon = override.icon;
    return next;
}

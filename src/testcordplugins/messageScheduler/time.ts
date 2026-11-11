/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const TIME_UNITS: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000
};

/** Parse a duration exactly; incomplete or zero-length input is invalid. */
export function parseDuration(input: string): number | null {
    if (!/^\s*(?:\d+(?:\.\d+)?\s*[smhdw]\s*)+$/i.test(input)) return null;
    const total = [...input.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([smhdw])/g)]
        .reduce((sum, [, value, unit]) => sum + Number(value) * TIME_UNITS[unit], 0);
    return Number.isSafeInteger(Math.round(total)) && total >= 1 ? Math.round(total) : null;
}

export function nextRepeatTime(previousScheduledTime: number, now: number, interval: number, lastSentAt: number, slowmodeSeconds: number): number {
    const safeInterval = Math.max(1, interval);
    let next = previousScheduledTime + safeInterval;
    if (next <= now) next += Math.ceil((now - next + 1) / safeInterval) * safeInterval;
    return Math.max(next, lastSentAt + slowmodeSeconds * 1000);
}

export function remainingSendsAfterSuccess(remaining: number | undefined): number | undefined {
    return remaining === undefined ? undefined : Math.max(0, remaining - 1);
}

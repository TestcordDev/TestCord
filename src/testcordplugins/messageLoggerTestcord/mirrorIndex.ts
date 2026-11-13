/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/**
 * Constant-time replacement inside the per-channel log mirrors.
 *
 * The mirrors are plain arrays because readers iterate them; the writer needs to find the
 * row it replaces, and a linear `findIndex` per message event is what made a long session
 * slower than a fresh one. Positions are derived once per array and reused; a replacement
 * array (a refetch swaps it in wholesale) simply gets a fresh index.
 */
export interface MirrorRow {
    message_id: string;
}

export function indexRecords(rows: readonly MirrorRow[]): Map<string, number> {
    const positions = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) positions.set(rows[i].message_id, i);
    return positions;
}

export function upsertInPlace(rows: MirrorRow[], positions: Map<string, number>, record: MirrorRow): void {
    const index = positions.get(record.message_id);
    // The stored position is only trusted while the row is still the one it was built for,
    // so a reorder the index never saw appends instead of clobbering an unrelated row.
    if (index !== undefined && rows[index]?.message_id === record.message_id) {
        rows[index] = record;
        return;
    }
    rows.push(record);
    positions.set(record.message_id, rows.length - 1);
}

export function removeInPlace(rows: MirrorRow[], positions: Map<string, number>, messageId: string): boolean {
    const index = positions.get(messageId);
    if (index === undefined || rows[index]?.message_id !== messageId) return false;
    rows.splice(index, 1);
    positions.delete(messageId);
    for (let i = index; i < rows.length; i++) {
        positions.set(rows[i].message_id, i);
    }
    return true;
}

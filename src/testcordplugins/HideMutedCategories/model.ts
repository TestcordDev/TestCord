/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const RENDER_LEVEL = {
    CAN_NOT_SHOW: 1,
    DO_NOT_SHOW: 2,
    WOULD_SHOW_IF_UNCOLLAPSED: 3,
    SHOW: 4,
} as const;

export interface MutedCategoryRow {
    id: string;
    renderLevel: number;
    mentionCount?: number;
}

export interface MutedCategoryRowOptions {
    hideMutedChannels: boolean;
    categoryMuted: boolean;
    selectedChannelId?: string | null;
    selectedVoiceChannelId?: string | null;
}

/** Upstream's rule: a muted category hides every child except selection and mentions. */
export function filterMutedCategoryRows(
    rows: readonly MutedCategoryRow[],
    options: MutedCategoryRowOptions,
): { rows: MutedCategoryRow[]; shownChannelIds: string[]; } {
    const nextRows = rows.map(row => {
        const keep = row.id === options.selectedChannelId
            || row.id === options.selectedVoiceChannelId
            || (row.mentionCount ?? 0) > 0;
        const hide = options.hideMutedChannels
            && options.categoryMuted
            && row.renderLevel > RENDER_LEVEL.DO_NOT_SHOW
            && !keep;
        return { ...row, renderLevel: hide ? RENDER_LEVEL.CAN_NOT_SHOW : row.renderLevel };
    });

    return {
        rows: nextRows,
        shownChannelIds: nextRows.filter(row => row.renderLevel === RENDER_LEVEL.SHOW).map(row => row.id),
    };
}

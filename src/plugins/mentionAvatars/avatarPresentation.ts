/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function getAvatarPresentation(isReply: boolean, size: number, replySize: number, shape: string) {
    const requestedSize = isReply ? replySize : size;
    return {
        size: Number.isFinite(requestedSize) && requestedSize >= 8 && requestedSize <= 64 ? requestedSize : (isReply ? 12 : 16),
        borderRadius: shape === "rounded" ? "4px" : "50%"
    };
}

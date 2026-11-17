/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Message } from "@vencord/discord-types";

export interface ScheduledReaction {
    emoji: {
        id: string | null;
        name: string;
        animated?: boolean;
    };
    count: number;
}

export interface ScheduledAttachment {
    filename: string;
    /** base64 without the data: prefix */
    data: string;
    type: string;
}

export interface ScheduledMessage {
    id: string;
    userId?: string;
    paused?: boolean;
    lastError?: string;
    nextAttemptAt?: number;
    lastSentAt?: number;
    /** True only in memory while this entry's REST send is in flight. */
    sending?: boolean;
    /** Stable across retries; cleared only after Discord confirms a send. */
    nonce?: string;
    /** Persisted before POST; an interrupted delivery requires reconciliation. */
    deliveryPending?: boolean;
    channelId: string;
    content: string;
    /** Next time this entry fires (unix ms) */
    scheduledTime: number;
    createdAt: number;
    reactions?: ScheduledReaction[];
    attachments?: ScheduledAttachment[];
    /** ms between sends. Undefined = one-shot */
    repeatInterval?: number;
    /** Sends still to perform, including the next one. Undefined = infinite. */
    repeatRemaining?: number;
    sentCount?: number;
}

export interface PhantomMessageData {
    scheduledTime: number;
    messageId: string;
    channelId: string;
}

export interface FluxReactionEvent {
    type: string;
    messageId?: string;
    channelId?: string;
    emoji?: {
        id: string | null;
        name: string;
        animated?: boolean;
    };
    optimistic?: boolean;
}

export interface ExtendedMessage extends Message {
    scheduledMessageData?: {
        scheduledTime: number;
        messageId: string;
    };
}

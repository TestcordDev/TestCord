/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { takeSilentFlag } from "@plugins/silentMessageToggle";
import { Logger } from "@utils/Logger";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { CloudUploader, Constants, FluxDispatcher, MessageActions, PendingReplyStore, RestAPI, showToast, SnowflakeUtils } from "@webpack/common";

import { formatDuration } from "./waveform";

const logger = new Logger("WaveForge");
const VOICE_MESSAGE_FLAG = 1 << 13;

export interface VoiceMessagePayload {
    blob: Blob;
    /** base64 waveform */
    waveform: string;
    /** seconds shown on the player */
    duration: number;
    channelId: string;
    /** tell the user whether Discord kept the length that was sent */
    reportLength?: boolean;
}

function readSilentFlag() {
    try {
        return takeSilentFlag();
    } catch (e) {
        logger.warn("Could not read the silent flag", e);
        return 0;
    }
}

function describeError(e: any): string {
    return e?.body?.message ?? e?.message ?? "Unknown error";
}

export function sendVoiceMessage({ blob, waveform, duration, channelId, reportLength }: VoiceMessagePayload) {
    const reply = PendingReplyStore.getPendingReply(channelId);
    const silentFlag = readSilentFlag();
    if (reply) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId });

    const upload = new CloudUploader({
        file: new File([blob], "voice-message.ogg", { type: "audio/ogg; codecs=opus" }),
        isThumbnail: false,
        platform: CloudUploadPlatform.WEB,
    }, channelId);

    upload.on("complete", async () => {
        try {
            const res = await RestAPI.post({
                url: Constants.Endpoints.MESSAGES(channelId),
                body: {
                    flags: VOICE_MESSAGE_FLAG | silentFlag,
                    channel_id: channelId,
                    content: "",
                    nonce: SnowflakeUtils.fromTimestamp(Date.now()),
                    sticker_ids: [],
                    type: 0,
                    attachments: [{
                        id: "0",
                        filename: upload.filename,
                        uploaded_filename: upload.uploadedFilename,
                        waveform,
                        duration_secs: duration,
                    }],
                    message_reference: reply ? MessageActions.getSendMessageOptionsForReply(reply)?.messageReference : null,
                }
            });

            const kept = res?.body?.attachments?.[0]?.duration_secs;
            logger.info(`Sent voice message. Length sent: ${duration}s, length stored by Discord: ${kept}s`);

            if (reportLength && typeof kept === "number") {
                if (Math.abs(kept - duration) > 0.5)
                    showToast({ text: `Discord stored ${formatDuration(kept)} instead of ${formatDuration(duration)}.`, variant: "critical" });
                else
                    showToast({ text: `Sent. Discord kept the length ${formatDuration(kept)}.` });
            }
        } catch (e) {
            logger.error("Discord rejected the voice message", e);
            showToast({ text: `Discord rejected the voice message: ${describeError(e)}`, variant: "critical" });
        }
    });
    upload.on("error", () => showToast({ text: "Failed to upload voice message", variant: "critical" }));

    upload.upload();
}

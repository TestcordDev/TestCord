/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";

import { cl, previewHolder } from "../shared";

export interface VoicePreviewProps {
    src: string;
    waveform: string;
    durationSecs?: number;
}

/** Discord's own player, so the preview looks exactly like the sent message. Falls back to a plain player if it can't render. */
export function VoicePreview({ src, waveform, durationSecs }: VoicePreviewProps) {
    const Player = previewHolder.Component;
    const fallback = <audio className={cl("fallback-audio")} src={src} controls />;

    if (!Player) return fallback;

    return (
        <ErrorBoundary fallback={() => fallback}>
            <Player key={src} src={src} waveform={waveform} durationSecs={durationSecs} />
        </ErrorBoundary>
    );
}

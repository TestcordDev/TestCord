/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Text } from "@components/Text";
import { sendMessage } from "@utils/discord";
import { isObject } from "@utils/misc";
import type { RenderModalProps } from "@vencord/discord-types";
import { MaskedLink, Modal, openModal, showToast, Toasts, useRef, useState } from "@webpack/common";

export interface SearchTrack {
    id: string;
    name: string;
    artists: string;
    url: string;
}

export function parseTracks(body: unknown): SearchTrack[] {
    if (!isObject(body) || !("tracks" in body) || !isObject(body.tracks)
        || !("items" in body.tracks) || !Array.isArray(body.tracks.items))
        throw new Error("Invalid Spotify search response.");

    const tracks = new Map<string, SearchTrack>();
    for (const item of body.tracks.items.slice(0, 5)) {
        if (!isObject(item) || !("id" in item) || typeof item.id !== "string"
            || !/^[A-Za-z0-9]{22}$/.test(item.id) || !("name" in item) || typeof item.name !== "string") continue;
        const artists = "artists" in item && Array.isArray(item.artists)
            ? item.artists.flatMap(artist => isObject(artist) && "name" in artist && typeof artist.name === "string" ? [artist.name] : []).join(", ")
            : "";
        tracks.set(item.id, { id: item.id, name: item.name, artists, url: `https://open.spotify.com/track/${item.id}` });
    }
    return [...tracks.values()];
}

interface TrackPickerProps {
    modalProps: RenderModalProps;
    tracks: SearchTrack[];
    channelId: string;
    isCurrent: () => boolean;
}
function TrackPicker({ modalProps, tracks, channelId, isCurrent }: TrackPickerProps) {
    const [sending, setSending] = useState(false);
    const submitting = useRef(false);

    async function pick(track: SearchTrack) {
        if (!isCurrent() || submitting.current) return;
        submitting.current = true;
        setSending(true);
        try {
            await sendMessage(channelId, { content: track.url });
        } catch {
            if (isCurrent()) showToast("Couldn't send this track. Try again.", Toasts.Type.FAILURE);
            submitting.current = false;
            setSending(false);
            return;
        }
        if (isCurrent()) modalProps.onClose();
    }

    return (
        <Modal
            {...modalProps}
            title="Spotify search results"
            subtitle="Send a track link to the channel where you ran /spotify. Its embed can be added to your queue."
            size="md"
            actions={[{ text: "Cancel", variant: "secondary", onClick: modalProps.onClose }]}
        >
            {tracks.map(track => (
                <div key={track.id} style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16 }}>
                    <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                        <MaskedLink href={track.url}>{track.name}</MaskedLink>
                        <Text size="sm">{track.artists}</Text>
                    </div>
                    <Button size="small" disabled={sending} onClick={() => void pick(track)} aria-label={`Send ${track.name}`}>
                        Send link
                    </Button>
                </div>
            ))}
        </Modal>
    );
}

export function openTrackPicker(channelId: string, tracks: SearchTrack[], isCurrent: () => boolean, onClose: () => void) {
    return openModal(modalProps => <TrackPicker modalProps={modalProps} tracks={tracks} channelId={channelId} isCurrent={isCurrent} />, { onCloseCallback: onClose });
}

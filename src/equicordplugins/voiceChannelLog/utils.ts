/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { AudioPlayerInterface, playAudio } from "@api/AudioPlayer";
import { classNameFactory } from "@utils/css";
import { saveFile } from "@utils/web";
import { findByPropsLazy } from "@webpack";
import { showToast, SoundboardStore, Toasts } from "@webpack/common";

import settings from "./settings";
import { Emoji } from "./types";

export const cl = classNameFactory("vc-voice-channel-log-");

const EmojiManager = findByPropsLazy("getEmojiColors", "getURL");
const previews = new Set<AudioPlayerInterface>();
let actions: AbortController | undefined;

export function startSoundActions() {
    stopSoundActions();
    actions = new AbortController();
}

export function stopSoundActions() {
    actions?.abort();
    actions = undefined;
    for (const preview of previews) {
        preview.stop();
        preview.delete();
    }
    previews.clear();
}

export function soundActionSignal() {
    if (!actions) throw new Error("VoiceChannelLog is stopped.");
    return actions.signal;
}

export async function fetchSound(soundId: string, signal: AbortSignal) {
    if (!/^\d{1,20}$/.test(soundId)) throw new Error("Invalid sound ID.");
    signal.throwIfAborted();
    const response = await fetch(`https://cdn.discordapp.com/soundboard-sounds/${soundId}`, { signal });
    if (!response.ok) throw new Error(`Failed to fetch sound (${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    signal.throwIfAborted();
    if (!bytes.length || bytes.length > 512 * 1024) throw new Error("Sound files must be between 1 byte and 512 KB.");
    return bytes;
}

export function getEmojiUrl(emoji?: Emoji): string {
    if (!emoji) return EmojiManager.getURL("❓");
    return emoji.id ? `https://cdn.discordapp.com/emojis/${emoji.id}.png?size=32` : EmojiManager.getURL(emoji.name);
}

export function playSound(id: string) {
    try {
        soundActionSignal();
        if (!/^\d{1,20}$/.test(id)) throw new Error("Invalid sound ID.");
        const preview = playAudio(`https://cdn.discordapp.com/soundboard-sounds/${id}`, {
            volume: settings.store.soundboardVolume * 100,
            onEnded: () => previews.delete(preview),
            onError: () => { previews.delete(preview); showToast("Could not play sound.", Toasts.Type.FAILURE); }
        });
        previews.add(preview);
    } catch (error) {
        showToast(error instanceof Error ? error.message : "Could not play sound.", Toasts.Type.FAILURE);
    }
}

export async function downloadSound(id: string): Promise<void> {
    try {
        const signal = soundActionSignal();
        const original = await fetchSound(id, signal);
        signal.throwIfAborted();
        const filename = id + settings.store.soundboardFileType;
        if (IS_DISCORD_DESKTOP) {
            await DiscordNative.fileManager.saveWithDialog(original, filename);
        } else {
            saveFile(new File([original], filename, { type: "audio/ogg" }));
        }
    } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        showToast(error instanceof Error ? error.message : "Could not save sound.", Toasts.Type.FAILURE);
    }
}

export function getSoundName(soundId: string): string {
    return SoundboardStore.getSoundById(soundId)?.name ?? soundId;
}

export function formatElapsedTime(startTime: Date | null, eventTime: Date): string | null {
    if (!startTime) return null;
    const elapsed = eventTime.getTime() - startTime.getTime();
    if (elapsed < 0) return null;

    const totalMinutes = Math.floor(elapsed / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours > 0) return `${hours}h ${minutes}m into the call`;
    if (minutes > 0) return `${minutes}m into the call`;
    return "start of call";
}

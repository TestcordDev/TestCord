/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { AudioPlayerInternal } from "@api/AudioPlayer";
import AudioPlayerAPI from "@equicordplugins/_api/audioPlayer";

let audioContext: AudioContext | undefined;
let originalProcessAudio: typeof AudioPlayerAPI.processAudio | undefined;
let installedProcessAudio: typeof AudioPlayerAPI.processAudio | undefined;
let enabled = false;
const boostNodes = new WeakMap<HTMLAudioElement, { source: MediaElementAudioSourceNode; gain: GainNode; }>();
const gains = new Set<GainNode>();

export function applyBoost(player: AudioPlayerInternal, audio: HTMLAudioElement) {
    const { volume } = player.preprocessDataCurrent;
    const factor = enabled && Number.isFinite(volume) ? Math.max(1, Math.min(5, volume)) : 1;
    let nodes = boostNodes.get(audio);
    if (!nodes && factor === 1) return;
    try {
        audioContext ??= new AudioContext();
        if (audioContext.state === "suspended") audioContext.resume().catch(error => console.error("[CustomSounds] Audio resume failed:", error));
        if (!nodes) {
            const source = audioContext.createMediaElementSource(audio);
            const gain = audioContext.createGain();
            source.connect(gain);
            gain.connect(audioContext.destination);
            nodes = { source, gain };
            boostNodes.set(audio, nodes);
            gains.add(gain);
        }
        nodes.gain.gain.value = factor;
    } catch (error) {
        console.error("[CustomSounds] Audio boost failed:", error);
    }
}

export function cleanupBoost(audio: HTMLAudioElement) {
    const nodes = boostNodes.get(audio);
    if (!nodes) return;
    nodes.source.disconnect();
    nodes.gain.disconnect();
    gains.delete(nodes.gain);
    boostNodes.delete(audio);
    if (!gains.size && audioContext) {
        audioContext.close().catch(error => console.error("[CustomSounds] Audio cleanup failed:", error));
        audioContext = undefined;
    }
}

export function startVolumeBoost() {
    if (enabled) return;
    enabled = true;
    const original = AudioPlayerAPI.processAudio;
    originalProcessAudio = original;
    installedProcessAudio = player => {
        original.call(AudioPlayerAPI, player);
        player._audio?.then(audio => applyBoost(player, audio));
    };
    AudioPlayerAPI.processAudio = installedProcessAudio;
}

export function stopVolumeBoost() {
    enabled = false;
    if (AudioPlayerAPI.processAudio === installedProcessAudio && originalProcessAudio) AudioPlayerAPI.processAudio = originalProcessAudio;
    originalProcessAudio = undefined;
    installedProcessAudio = undefined;
    // Media elements already routed through Web Audio must keep a unity path until destroyed.
    for (const gain of gains) gain.gain.value = 1;
}

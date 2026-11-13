/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { escapeRegExp } from "@utils/text";

import { settings, SoundTrigger } from "./index";

const logger = new Logger("SoundTriggers");

type SoundTriggerMatch = SoundTrigger & {
    index: number;
};

let cachedTriggers: { regex: RegExp; trigger: SoundTrigger; }[] = [];
let lastTriggersStr = "";
let isStopped = false;
const activeAudios = new Map<HTMLAudioElement, () => void>();

export function startAudioEngine() {
    isStopped = false;
}

export function stopAllSounds() {
    isStopped = true;
    for (const [audio, settle] of activeAudios) {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        settle();
    }
    activeAudios.clear();
}

export const findAndPlayTriggers = async (message: string) => {
    if (isStopped) return;
    const rawTriggers = settings.store.soundTriggers;
    if (!Array.isArray(rawTriggers) || rawTriggers.length === 0) return;

    const triggersStr = JSON.stringify(rawTriggers);
    if (triggersStr !== lastTriggersStr) {
        lastTriggersStr = triggersStr;
        cachedTriggers = [];
        for (const trigger of rawTriggers as SoundTrigger[]) {
            if (!trigger || !Array.isArray(trigger.patterns) || !trigger.sound) continue;
            const escapedPatterns = trigger.patterns
                .filter(p => typeof p === "string" && p.length > 0 && p.length <= 500)
                .map(escapeRegExp);
            if (escapedPatterns.length === 0) continue;
            try {
                cachedTriggers.push({
                    regex: new RegExp(escapedPatterns.join("|"), trigger.caseSensitive ? "g" : "gi"),
                    trigger
                });
            } catch (e) {
                logger.warn("Skipping invalid sound trigger pattern", e);
            }
        }
    }

    const triggers = cachedTriggers
        .flatMap(({ regex, trigger }) => {
            regex.lastIndex = 0;
            return [...message.matchAll(regex)].map(m => ({ ...trigger, index: m.index }));
        })
        .filter((t): t is SoundTriggerMatch => t.index !== undefined)
        .toSorted((t, u) => t.index - u.index);

    try {
        for (const trigger of triggers) {
            if (isStopped) break;
            await playTrigger(trigger);
        }
    } catch (e) {
        logger.error(e);
    }
};

const playTrigger = async (trigger: SoundTrigger): Promise<void> => {
    if (isStopped) return;
    return new Promise((resolve, reject) => {
        const audio = document.createElement("audio");
        const cleanup = () => {
            activeAudios.delete(audio);
        };
        activeAudios.set(audio, () => {
            cleanup();
            resolve();
        });
        audio.src = trigger.sound;
        audio.volume = Math.min(1, Math.max(0, Number(trigger.volume) || 0));
        audio.onended = () => {
            cleanup();
            resolve();
        };
        audio.onerror = () => {
            cleanup();
            reject(new Error("Audio playback failed"));
        };
        audio.play().catch(err => {
            cleanup();
            reject(err);
        });
    });
};

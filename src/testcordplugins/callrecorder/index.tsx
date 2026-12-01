/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { showItemInFolder } from "@utils/native";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { MediaEngineStore, showToast, Toasts, UserStore, VoiceStateStore } from "@webpack/common";

interface DiscordVoiceModule {
    startLocalAudioRecording: (
        options: {
            echoCancellation: boolean;
            noiseCancellation: boolean;
            autoGainControl: boolean;
            deviceId?: string;
        },
        callback: (success: boolean) => void
    ) => void;
    stopLocalAudioRecording: (callback: (filePath: string) => void) => void;
}

interface DiscordNativeWindow extends Window {
    DiscordNative?: {
        nativeModules?: {
            requireModule?: (name: string) => unknown;
        };
    };
}

const logger = new Logger("RecordUrMic");
const Native = VencordNative?.pluginHelpers?.RecordUrMic as PluginNative<typeof import("./native")> | undefined;

const settings = definePluginSettings({
    autoStart: {
        type: OptionType.BOOLEAN,
        description: "Auto-start recording on VC join (captures your mic).",
        default: true,
    },
    outputFolder: {
        type: OptionType.STRING,
        description: "Output folder (full path). Leave empty for Downloads.",
        default: "",
    },
    lastSavedFile: {
        type: OptionType.STRING,
        description: "Last saved recording path.",
        default: "",
    },
});

let isRecording = false;
let isStopping = false;
let discordVoiceModule: DiscordVoiceModule | null = null;

function getFileName() {
    const formatted = new Date().toISOString().replace(/:/g, "-").replace(/\..+$/, "");
    return `call-${formatted}.ogg`;
}

async function saveRecordingFile(sourcePath: string) {
    if (!Native) {
        logger.warn("Native helper unavailable on this platform.");
        showToast("Recording helper is unavailable on this platform.", Toasts.Type.FAILURE);
        return;
    }
    if (!sourcePath) {
        showToast("No recording file was produced.", Toasts.Type.FAILURE);
        return;
    }

    try {
        await sleep(300);
        const fileData = await Native.readRecording(sourcePath);
        if (!fileData || !fileData.length) {
            logger.error("Empty recording");
            showToast("Recording was empty and could not be saved.", Toasts.Type.FAILURE);
            return;
        }
        logger.info("Recording:", fileData.length, "bytes");
        const buffer = fileData.buffer.slice(fileData.byteOffset, fileData.byteOffset + fileData.byteLength) as ArrayBuffer;
        const filePath = await Native.saveRecording(buffer, settings.store.outputFolder.trim(), getFileName());
        settings.store.lastSavedFile = filePath;
        logger.info("Saved:", filePath);
        showToast(`Recording saved to ${filePath}`, Toasts.Type.SUCCESS);
        showItemInFolder(filePath);
    } catch (error) {
        logger.error("Save failed", error);
        showToast("Failed to save recording.", Toasts.Type.FAILURE);
    }
}

async function startRecording() {
    if (isRecording || isStopping) return;
    if (!Native) {
        showToast("Recording is only supported on the desktop client.", Toasts.Type.FAILURE);
        return;
    }
    logger.info("Starting recording...");

    isRecording = true;

    try {
        const mod = (window as DiscordNativeWindow).DiscordNative?.nativeModules?.requireModule?.("discord_voice") as DiscordVoiceModule | undefined;
        discordVoiceModule = mod ?? null;

        if (!discordVoiceModule) {
            throw new Error("Discord voice module is not available. Join a voice channel first.");
        }

        const deviceId = MediaEngineStore.getInputDeviceId();
        logger.info("Starting native recording, device:", deviceId);

        await new Promise<void>(resolve => {
            discordVoiceModule?.startLocalAudioRecording(
                {
                    echoCancellation: false,
                    noiseCancellation: false,
                    autoGainControl: false,
                    deviceId: deviceId || undefined,
                },
                success => {
                    logger.info("Native recording started:", success);
                    resolve();
                }
            );
        });

        logger.info("Recording started");
        showNotification({ title: "RecordUrMic", body: "Recording your microphone." });
    } catch (error) {
        logger.error("Start failed:", error);
        const message = error instanceof Error ? error.message : "Failed to start recording.";
        showToast(message, Toasts.Type.FAILURE);
        isRecording = false;
    }
}

function stopRecording() {
    if (!isRecording || isStopping) return;

    logger.info("Stopping recording...");
    isStopping = true;

    if (discordVoiceModule) {
        discordVoiceModule.stopLocalAudioRecording(filePath => {
            logger.info("Native stopped, file:", filePath);
            void saveRecordingFile(filePath);
            isRecording = false;
            isStopping = false;
        });
    } else {
        isRecording = false;
        isStopping = false;
    }
}

export default definePlugin({
    id: "RecordUrMic",
    name: "RecordUrMic",
    description: "Records your microphone in voice channels, i coudnt make it record others' voices too, so im leaving it for whoever wants to hear what they were saying in vc.",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],
    native: true,
    settings,
    flux: {
        VOICE_STATE_UPDATES() {
            const user = UserStore.getCurrentUser();
            if (!user) return;
            const state = VoiceStateStore.getVoiceStateForUser(user.id);
            const inVoice = !!state?.channelId;

            if (inVoice && !isRecording && settings.store.autoStart) {
                void startRecording();
            }
            if (!inVoice && (isRecording || isStopping)) {
                stopRecording();
            }
        },
    },
    start() { },
    stop() { stopRecording(); },
});

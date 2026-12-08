/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { AudioProcessor, PreprocessAudioData } from "@api/AudioPlayer";
import { get as getFromDataStore } from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Devs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import definePlugin, { OptionType, StartAt } from "@utils/types";
import { findLazy, mapMangledModuleLazy } from "@webpack";
import { React, showToast, SoundpackStore, TextInput } from "@webpack/common";

import { ExportedAudioFile, getAllAudio, getAudioDataURI, importAudioFiles } from "./audioStore";
import { SoundOverrideComponent } from "./SoundOverrideComponent";
import { makeEmptyOverride, SoundOverride, soundTypes } from "./types";
import { applyBoost, cleanupBoost, startVolumeBoost, stopVolumeBoost } from "./volumeBoost";

const Soundpacks: Record<string, string> = findLazy(m => m.WINTER_HOLIDAY === "winter_holiday");
const { getSoundpackMap } = mapMangledModuleLazy('message1:"bit_message1"', {
    getSoundpackMap: m => typeof m === "function"
});

const cl = classNameFactory("vc-custom-sounds-");

const allSoundTypes = soundTypes || [];

const AUDIO_STORE_KEY = "ScattrdCustomSounds";

const dataUriCache = new Map<string, string>();

function getOverride(id: string): SoundOverride {
    const stored = settings.store[id];
    if (!stored) return makeEmptyOverride();

    if (typeof stored === "object") return stored;

    try {
        return JSON.parse(stored);
    } catch {
        return makeEmptyOverride();
    }
}

function setOverride(id: string, override: SoundOverride) {
    settings.store[id] = JSON.stringify(override);
}

export async function importSettings(json: string): Promise<void> {
    const imported: unknown = JSON.parse(json);
    if (!imported || typeof imported !== "object" || !("overrides" in imported) || !Array.isArray(imported.overrides)
        || ("files" in imported && !Array.isArray(imported.files))) {
        throw new Error("Invalid CustomSounds backup.");
    }

    const overrides = new Map<string, SoundOverride>();
    for (const setting of imported.overrides as unknown[]) {
        if (!setting || typeof setting !== "object" || !("id" in setting) || typeof setting.id !== "string"
            || !allSoundTypes.some(type => type.id === setting.id) || overrides.has(setting.id)) {
            throw new Error("Invalid sound ID in backup.");
        }
        const value = { ...makeEmptyOverride(), ...setting };
        if (typeof value.enabled !== "boolean" || typeof value.selectedSound !== "string" || !value.selectedSound
            || typeof value.volume !== "number" || !Number.isFinite(value.volume) || value.volume < 0 || value.volume > 500
            || (value.selectedFileId != null && (typeof value.selectedFileId !== "string" || !value.selectedFileId))) {
            throw new Error("Invalid sound override in backup.");
        }
        overrides.set(setting.id, {
            enabled: value.enabled,
            selectedSound: value.selectedSound,
            selectedFileId: value.selectedFileId ?? undefined,
            volume: value.volume,
            useFile: false
        });
    }

    const files: unknown[] = "files" in imported ? imported.files as unknown[] : [];
    const availableIds = new Set(Object.keys(await getAllAudio()));
    for (const file of files) {
        if (file && typeof file === "object" && "id" in file && typeof file.id === "string") availableIds.add(file.id);
    }
    for (const override of overrides.values()) {
        if (override.selectedFileId && !availableIds.has(override.selectedFileId)) throw new Error("A referenced audio file is missing from this backup and storage.");
    }
    const remap = await importAudioFiles(files);
    for (const override of overrides.values()) {
        if (override.selectedFileId) override.selectedFileId = remap.get(override.selectedFileId) ?? override.selectedFileId;
    }
    dataUriCache.clear();
    for (const override of overrides.values()) {
        if (override.selectedFileId) await ensureDataURICached(override.selectedFileId);
    }
    for (const type of allSoundTypes) setOverride(type.id, overrides.get(type.id) ?? makeEmptyOverride());
}

export async function exportSettings() {
    const overrides = allSoundTypes.map(type => ({ id: type.id, ...getOverride(type.id) }))
        .filter(override => override.enabled || override.selectedSound !== "default" || override.selectedFileId || override.volume !== 100);
    const files: ExportedAudioFile[] = [];
    const all = await getAllAudio();
    for (const id of new Set(overrides.map(override => override.selectedFileId).filter((id): id is string => !!id))) {
        const file = all[id];
        if (!file) throw new Error("A referenced audio file is missing. Re-upload it before exporting.");
        const dataUri = await getAudioDataURI(id);
        if (!dataUri) throw new Error("A referenced audio file could not be exported.");
        files.push({ id, name: file.name, type: file.type, dataUri });
    }
    return { overrides, files };
}

export const getCustomSoundURL: AudioProcessor = (data: PreprocessAudioData) => {
    if (settings.store.soundpack) {
        const current: Record<string, string> = getSoundpackMap(SoundpackStore.getSoundpack());
        const name = Object.keys(current).find(key => current[key] === data.audio) ?? data.audio;
        data.audio = getSoundpackMap(settings.store.soundpack)[name] ?? name;
    }

    const override = getOverride(soundTypes.find(sound => sound.seasonal?.includes(data.audio))?.id || data.audio);

    if (!override?.enabled) {
        return;
    }

    if (override.selectedSound === "custom" && override.selectedFileId) {
        const dataUri = dataUriCache.get(override.selectedFileId);
        if (dataUri) {
            data.audio = dataUri;
            data.volume = override.volume;
            return;
        } else {
            return;
        }
    }

    if (override.selectedSound !== "default" && override.selectedSound !== "custom") {
        data.audio = override.selectedSound;
    }

    data.volume = override.volume;
    return;
};

export async function ensureDataURICached(fileId: string): Promise<string | null> {
    if (dataUriCache.has(fileId)) {
        return dataUriCache.get(fileId)!;
    }

    try {
        const dataUri = await getAudioDataURI(fileId);
        if (dataUri) {
            dataUriCache.set(fileId, dataUri);
            console.log(`[CustomSounds] Cached data URI for file ${fileId}`);
            return dataUri;
        }
    } catch (error) {
        console.error(`[CustomSounds] Error generating data URI for ${fileId}:`, error);
    }

    return null;
}

export async function refreshDataURI(id: string): Promise<void> {
    const override = getOverride(id);
    if (!override?.selectedFileId) {
        console.log(`[CustomSounds] refreshDataURI called for ${id} but no selectedFileId`);
        return;
    }

    console.log(`[CustomSounds] Refreshing data URI for ${id} with file ID ${override.selectedFileId}`);

    const dataUri = await ensureDataURICached(override.selectedFileId);
    if (dataUri) {
        console.log(`[CustomSounds] Successfully cached data URI for ${id} (length: ${dataUri.length})`);
    } else {
        console.error(`[CustomSounds] Failed to cache data URI for ${id}`);
    }
}

async function preloadDataURIs() {
    console.log("[CustomSounds] Preloading data URIs into memory cache...");

    for (const soundType of allSoundTypes) {
        const override = getOverride(soundType.id);
        if (override?.enabled && override.selectedSound === "custom" && override.selectedFileId) {
            try {
                await ensureDataURICached(override.selectedFileId);
                console.log(`[CustomSounds] Preloaded data URI for ${soundType.id}`);
            } catch (error) {
                console.error(`[CustomSounds] Failed to preload data URI for ${soundType.id}:`, error);
            }
        }
    }

    console.log(`[CustomSounds] Memory cache contains ${dataUriCache.size} data URIs`);
}

export async function debugCustomSounds() {
    console.log("[CustomSounds] === DEBUG INFO ===");

    const rawDataStore = await getFromDataStore(AUDIO_STORE_KEY);
    console.log("[CustomSounds] Raw DataStore content:", rawDataStore);

    const allFiles = await getAllAudio();
    console.log(`[CustomSounds] Stored files: ${Object.keys(allFiles).length}`);

    let totalBufferSize = 0;
    let totalDataUriSize = 0;

    for (const [id, file] of Object.entries(allFiles)) {
        const bufferSize = file.buffer?.byteLength || 0;
        const dataUriSize = file.dataUri?.length || 0;
        totalBufferSize += bufferSize;
        totalDataUriSize += dataUriSize;

        console.log(`[CustomSounds] File ${id}:`, {
            name: file.name,
            type: file.type,
            bufferSize: `${(bufferSize / 1024).toFixed(1)}KB`,
            hasValidBuffer: file.buffer instanceof ArrayBuffer,
            hasDataUri: !!file.dataUri,
            dataUriSize: `${(dataUriSize / 1024).toFixed(1)}KB`
        });
    }

    console.log(`[CustomSounds] Total storage - Buffers: ${(totalBufferSize / 1024).toFixed(1)}KB, DataURIs: ${(totalDataUriSize / 1024).toFixed(1)}KB`);

    console.log(`[CustomSounds] Memory cache contains ${dataUriCache.size} data URIs`);

    console.log("[CustomSounds] Settings store structure:", Object.keys(settings.store));

    console.log("[CustomSounds] Sound override status:");
    let enabledCount = 0;
    let totalSettingsSize = 0;

    for (const [soundId, storedValue] of Object.entries(settings.store)) {
        if (soundId === "overrides" || soundId === "soundpack") continue;

        const override = getOverride(soundId);
        const settingsSize = JSON.stringify(override).length;
        totalSettingsSize += settingsSize;

        console.log(`[CustomSounds] ${soundId}:`, {
            enabled: override.enabled,
            selectedSound: override.selectedSound,
            selectedFileId: override.selectedFileId,
            volume: override.volume,
            settingsSize: `${settingsSize}B`
        });

        if (override.enabled) enabledCount++;
    }

    console.log(`[CustomSounds] Total enabled overrides: ${enabledCount}`);
    console.log(`[CustomSounds] Estimated settings size: ${(totalSettingsSize / 1024).toFixed(1)}KB`);
    console.log("[CustomSounds] === END DEBUG ===");
}

const soundSettings = Object.fromEntries(
    allSoundTypes.map(type => [
        type.id,
        {
            type: OptionType.STRING,
            description: `Override for ${type.name}`,
            default: JSON.stringify(makeEmptyOverride()),
            hidden: true
        }
    ])
);

const settings = definePluginSettings({
    ...soundSettings,
    soundpack: {
        type: OptionType.SELECT,
        description: "Soundpack to use instead of the one set in Discord.",
        get options() {
            return [
                { label: "Discord Default", value: "", default: true },
                ...Object.entries(Soundpacks).map(([key, value]) => ({
                    label: key.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
                    value
                }))
            ];
        }
    },
    overrides: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => {
            const [resetTrigger, setResetTrigger] = React.useState(0);
            const [searchQuery, setSearchQuery] = React.useState("");
            const fileInputRef = React.useRef<HTMLInputElement>(null);

            React.useEffect(() => {
                allSoundTypes.forEach(type => {
                    if (!settings.store[type.id]) {
                        setOverride(type.id, makeEmptyOverride());
                    }
                });
            }, []);

            const resetOverrides = () => {
                allSoundTypes.forEach(type => {
                    setOverride(type.id, makeEmptyOverride());
                });
                dataUriCache.clear();
                setResetTrigger(prev => prev + 1);
                showToast({ text: "All overrides reset successfully!" });
            };

            const triggerFileUpload = () => {
                fileInputRef.current?.click();
            };

            const handleSettingsUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
                const file = event.target.files?.[0];
                if (file) {
                    const reader = new FileReader();
                    reader.onload = async (e: ProgressEvent<FileReader>) => {
                        try {
                            await importSettings(e.target?.result as string);
                            setResetTrigger(prev => prev + 1);
                            showToast({ text: "Settings imported successfully!" });
                        } catch (error) {
                            console.error("Error importing settings:", error);
                            showToast({ text: "Error importing settings. Check console for details." });
                        }
                    };

                    reader.readAsText(file);
                    event.target.value = "";
                }
            };

            const downloadSettings = async () => {
                try {
                    const exportPayload = await exportSettings();
                    const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: "application/json" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "customSounds-settings.json";
                    a.click();
                    URL.revokeObjectURL(url);
                    showToast({ text: `Exported ${exportPayload.overrides.length} settings and ${exportPayload.files.length} audio files` });
                } catch (error) {
                    console.error("[CustomSounds] Export failed:", error);
                    showToast({ text: "Error exporting settings. Check console for details." });
                }
            };

            const filteredSoundTypes = allSoundTypes.filter(type =>
                type.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                type.id.toLowerCase().includes(searchQuery.toLowerCase())
            );

            return (
                <div>
                    <div className="vc-custom-sounds-buttons">
                        <Button variant="primary" onClick={triggerFileUpload}>Import</Button>
                        <Button variant="secondary" onClick={downloadSettings}>Export</Button>
                        <Button variant="dangerPrimary" onClick={resetOverrides}>Reset All</Button>
                        <Button variant="overlayPrimary" onClick={debugCustomSounds}>Debug</Button>
                        <input
                            className={cl("file-input")}
                            ref={fileInputRef}
                            type="file"
                            accept=".json"
                            onChange={handleSettingsUpload}
                        />
                    </div>

                    <div className={cl("search")}>
                        <Heading>Search Sounds</Heading>
                        <TextInput
                            value={searchQuery}
                            onChange={e => setSearchQuery(e)}
                            placeholder="Search by name or ID"
                        />
                    </div>

                    <div className={cl("sounds-list")}>
                        {filteredSoundTypes.map(type => {
                            const currentOverride = getOverride(type.id);

                            return (
                                <SoundOverrideComponent
                                    key={`${type.id}-${resetTrigger}`}
                                    type={type}
                                    override={currentOverride}
                                    onChange={async () => {

                                        setOverride(type.id, currentOverride);

                                        if (currentOverride.enabled && currentOverride.selectedSound === "custom" && currentOverride.selectedFileId) {
                                            try {
                                                await ensureDataURICached(currentOverride.selectedFileId);
                                            } catch (error) {
                                                console.error(`[CustomSounds] Failed to cache data URI for ${type.id}:`, error);
                                                showToast({ text: "Error loading custom sound file" });
                                            }
                                        }

                                        console.log(`[CustomSounds] Settings saved for ${type.id}:`, currentOverride);
                                    }}
                                />
                            );
                        })}
                    </div>
                </div>
            );
        }
    }
});

export function isOverriden(id: string): boolean {
    return !!getOverride(id)?.enabled;
}

export function findOverride(id: string): SoundOverride | null {
    const override = getOverride(id);
    return override?.enabled ? override : null;
}

export default definePlugin({
    id: "CustomSounds",
    name: "CustomSounds",
    description: "Customize Discord's sounds.",
    dependencies: ["AudioPlayerAPI"],
    tags: ["Customisation", "Notifications", "Voice"],
    authors: [Devs.ScattrdBlade, Devs.TheKodeToad],
    settings,
    startAt: StartAt.Init,
    audioProcessor: getCustomSoundURL,
    applyBoost,
    cleanupBoost,

    patches: [{
        find: "could not play audio",
        group: true,
        replacement: [
            { match: /(?<=(\i).onloadeddata=\(\)=>{)/, replace: "$self.applyBoost(this,$1)," },
            { match: /(\i.pause\(\),(\i).src="".{0,20}?null)/, replace: "$self.cleanupBoost($2),$1" }
        ]
    }],

    async start() {
        startVolumeBoost();
        console.log("[CustomSounds] Plugin starting...");

        try {
            await preloadDataURIs();
            console.log("[CustomSounds] Startup complete");
        } catch (error) {
            console.error("[CustomSounds] Startup failed:", error);
        }
    },

    stop() {
        stopVolumeBoost();
        dataUriCache.clear();
        console.log("[CustomSounds] Plugin stopped");
    }
});

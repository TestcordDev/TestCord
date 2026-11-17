/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors, visiuun
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { defaultAudioNames } from "@api/AudioPlayer";
import { Button } from "@components/Button";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { chooseFile } from "@utils/web";
import { Alerts, Select, showToast, Slider, TextInput, Toasts, useEffect, useState } from "@webpack/common";

import { addFile, loadFile, preview, pruneFileCache, removeFile, stopPreview } from "./audio";
import { CATEGORIES, DEFAULT_CFG, FileMeta, settings, SoundConfig } from "./settings";

const PANEL_KEYS = ["categories", "sounds", "files"] as const;

interface SoundRowProps {
    title: string;
    config: SoundConfig;
    files: Record<string, FileMeta>;
    names: string[];
    fallback: string;
    category?: boolean;
    onChange(config: SoundConfig): void;
}

function SoundRow({ title, config, files, names, fallback, category, onChange }: SoundRowProps) {
    const options = [
        { label: category ? `Default (${fallback})` : "Discord default", value: "" },
        ...(category ? [{ label: "Keep Discord's sound", value: "keep" }] : []),
        { label: "Silent", value: "none" },
        ...Object.entries(files).map(([id, file]) => ({ label: `My sounds: ${file.name}`, value: `f:${id}` })),
        ...names.map(name => ({ label: name, value: `d:${name}` }))
    ];
    const update = (next: SoundConfig) => {
        onChange(next);
        pruneFileCache();
        if (next.src.startsWith("f:")) void loadFile(next.src.slice(2));
    };
    return <div className="vc-notification-sounds-row">
        <div className="vc-notification-sounds-heading">
            <Heading>{title}</Heading>
            <Button size="small" disabled={config.src === "none"} onClick={() => preview(config, fallback)}>Preview</Button>
        </div>
        <Select options={options} serialize={value => value} isSelected={value => value === config.src} select={src => update({ ...config, src })} closeOnSelect />
        <Slider minValue={0} maxValue={100} markers={[0, 25, 50, 75, 100]} initialValue={config.volume}
            onValueRender={value => `${Math.round(value)}%`} onValueChange={volume => update({ ...config, volume })} />
        <FormSwitch title="Silent while invisible" value={!!config.muteInvisible} hideBorder onChange={muteInvisible => update({ ...config, muteInvisible })} />
        <FormSwitch title="Silent while streaming" value={!!config.muteStreaming} hideBorder onChange={muteStreaming => update({ ...config, muteStreaming })} />
    </div>;
}

export function SettingsPanel() {
    const { categories, sounds, files } = settings.use(PANEL_KEYS);
    const [query, setQuery] = useState("");
    const [changedOnly, setChangedOnly] = useState(false);
    const [busy, setBusy] = useState(false);
    const names = [...defaultAudioNames()].sort();
    const needle = query.trim().toLowerCase();
    const shown = names.filter(name => (!changedOnly || !!sounds[name]) && name.toLowerCase().includes(needle));
    useEffect(() => () => stopPreview(), []);

    async function upload() {
        const file = await chooseFile("audio/*,video/webm,.mp3,.ogg,.wav,.m4a,.webm");
        if (!file) return;
        setBusy(true);
        try {
            await addFile(file);
            showToast("Sound uploaded. Select it from a sound dropdown.", Toasts.Type.SUCCESS);
        } catch (error) {
            showToast(error instanceof Error ? error.message : "Could not upload this sound.", Toasts.Type.FAILURE);
        } finally {
            setBusy(false);
        }
    }

    function deleteFile(id: string, name: string) {
        Alerts.show({
            title: "Delete sound?",
            body: `Delete ${name}? Rules using this sound will return to their defaults.`,
            confirmText: "Delete",
            cancelText: "Cancel",
            onConfirm: () => removeFile(id).catch(() => showToast("Could not delete the sound.", Toasts.Type.FAILURE))
        });
    }

    return <div className="vc-notification-sounds-root">
        <Heading>Message notifications</Heading>
        <p>Discord still decides whether a notification plays. Mutes, Do Not Disturb, focus, streamer mode, and notification settings still apply.</p>
        {CATEGORIES.map(item => <SoundRow key={item.id} title={item.name} config={{ ...DEFAULT_CFG, ...categories[item.id] }} files={files} names={names} fallback={item.def} category
            onChange={config => settings.store.categories = { ...settings.store.categories, [item.id]: config }} />)}
        <Heading>My sounds</Heading>
        <p>Upload MP3, OGG, WAV, M4A, or WebM audio up to 4 MB. Files stay on this device.</p>
        {Object.entries(files).map(([id, file]) => <div key={id} className="vc-notification-sounds-file">
            <span>{file.name} ({Math.ceil(file.size / 1024)} KB)</span>
            <Button size="small" onClick={() => preview({ src: `f:${id}`, volume: 100 })}>Preview</Button>
            <Button size="small" variant="dangerPrimary" onClick={() => deleteFile(id, file.name)}>Delete</Button>
        </div>)}
        <Button onClick={upload} disabled={busy}>{busy ? "Uploading…" : "Upload sound"}</Button>
        <Heading>Other Discord sounds</Heading>
        <TextInput value={query} onChange={setQuery} placeholder="Search sounds" />
        <FormSwitch title="Changed only" value={changedOnly} onChange={setChangedOnly} hideBorder />
        {shown.map(name => <SoundRow key={name} title={name} config={{ ...DEFAULT_CFG, ...sounds[name] }} files={files} names={names} fallback={name}
            onChange={config => settings.store.sounds = { ...settings.store.sounds, [name]: config }} />)}
    </div>;
}

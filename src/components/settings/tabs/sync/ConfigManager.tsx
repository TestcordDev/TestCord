/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./config.css";

import { SettingsStore } from "@api/Settings";
import { applyConfig, cleanConfig, cleanupCandidates, configSnapshot, configText, listRecoveryCopies, loadRecoveryCopy, MAX_CONFIG_BYTES, parseConfig, RecoveryCopy, saveRecoveryCopy, validateConfig } from "@api/SettingsSync/config";
import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { classes } from "@utils/misc";
import { chooseFile, saveFile } from "@utils/web";
import { Alerts, React, TextArea, TextInput, useEffect, useRef, useState } from "@webpack/common";

import { scrollbarClassName } from "../../../../avivFixes";

export default function ConfigManager() {
    const [draft, setDraft] = useState(() => ({ text: configText(), base: configSnapshot(), dirty: false }));
    const [name, setName] = useState("");
    const [copies, setCopies] = useState<RecoveryCopy[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [message, setMessage] = useState("");
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const running = useRef(false);
    const active = useRef(true);
    const [, refresh] = useState(0);
    let validation = "";
    try { validateConfig(draft.text); } catch (error) { validation = String(error); }
    const candidates = cleanupCandidates(parseConfig(configText()));
    const conflict = draft.dirty && draft.base !== configSnapshot();

    useEffect(() => {
        active.current = true;
        const changed = () => {
            setDraft(previous => previous.dirty ? previous : { text: configText(), base: configSnapshot(), dirty: false });
            refresh(value => value + 1);
        };
        SettingsStore.addGlobalChangeListener(changed);
        return () => {
            active.current = false;
            SettingsStore.removeGlobalChangeListener(changed);
        };
    }, []);

    async function run(action: () => Promise<string>) {
        if (running.current || !active.current) return;
        running.current = true;
        setBusy(true);
        setMessage("");
        try {
            const result = await action();
            if (active.current) { setFailed(false); setMessage(result); }
        } catch (error) {
            if (active.current) { setFailed(true); setMessage(error instanceof Error ? error.message : "The configuration operation failed."); }
        } finally {
            running.current = false;
            if (active.current) setBusy(false);
        }
    }

    function reload() {
        setDraft({ text: configText(), base: configSnapshot(), dirty: false });
    }

    function confirmApply(text: string, base: string, reason: string, body: string) {
        Alerts.show({
            title: "Apply configuration changes?",
            body,
            confirmText: "Back up and apply",
            cancelText: "Cancel",
            onConfirm: () => void run(async () => {
                await applyConfig(text, base, reason, () => active.current);
                if (active.current) { reload(); setSelected([]); }
                return "Configuration saved. A recovery copy is available. Restart manually to apply plugin activation and startup changes.";
            })
        });
    }

    function stage(text: string) {
        validateConfig(text);
        setDraft({ text, base: configSnapshot(), dirty: true });
        return "Configuration loaded into the editor only. Review it, then click Apply draft.";
    }

    return <section className="vc-settings-config-stack">
        <Heading>Full configuration editor</Heading>
        <Notice.Warning>These local values can include secrets. Do not share the editor or recovery JSON. Nothing is saved while typing. Applying creates a full settings.json recovery copy first. QuickCSS, native settings, theme files and plugin DataStore data are separate.</Notice.Warning>
        <Paragraph>Config folder preferences must stay unchanged here. Plugin activation and startup options require a manual restart; this editor does not start or stop plugins.</Paragraph>
        {conflict ? <Notice.Warning>Settings changed elsewhere. Your draft has been kept, but Apply is blocked. Copy any edits you need before reloading the current configuration.</Notice.Warning> : null}
        <TextArea
            className={classes("vc-settings-config-input", scrollbarClassName)}
            value={draft.text}
            onChange={text => setDraft({ ...draft, text, dirty: true })}
            spellCheck={false}
            readOnly={busy}
            autosize={false}
            aria-label="Full settings.json editor"
            aria-invalid={Boolean(validation)}
            aria-describedby="vc-settings-config-validation"
        />
        <Paragraph id="vc-settings-config-validation" role="status">{validation || "Valid configuration. Review changes before applying."}</Paragraph>
        <Flex gap="8px">
            <Button size="small" disabled={busy || conflict || Boolean(validation) || draft.text === configText()} onClick={() => confirmApply(draft.text, draft.base, "Before configuration edit", "Replace settings.json with the reviewed draft? A local recovery copy must finish saving first. This does not install plugins or restart the client.")}>Apply draft</Button>
            <Button size="small" variant="secondary" disabled={busy} onClick={() => Alerts.show({ title: "Discard draft?", body: "Reload current settings and discard the unsaved draft?", confirmText: "Reload", cancelText: "Cancel", onConfirm: reload })}>Reload current</Button>
            <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                const file = await chooseFile("application/json,.json");
                if (!file || !active.current) return "No file loaded.";
                if (file.size > MAX_CONFIG_BYTES) throw new Error("The configuration must be smaller than 5 MiB.");
                const text = await file.text();
                if (!active.current) return "Preview closed.";
                return stage(text);
            })}>Load settings.json draft</Button>
        </Flex>
        <Divider />
        <Heading tag="h3">Named full-config recovery</Heading>
        <Paragraph>Copies are saved locally in Testcord's DataStore, with their name and date. They include all settings.json values, not just the plugin/theme scopes in Presets. No copies are deleted automatically. Download a private copy for recovery outside this client.</Paragraph>
        <TextInput value={name} onChange={setName} maxLength={80} disabled={busy} placeholder="Recovery name" aria-label="Recovery copy name" />
        <Flex gap="8px">
            <Button size="small" disabled={busy || !name.trim()} onClick={() => void run(async () => {
                await saveRecoveryCopy(name);
                const loaded = await listRecoveryCopies();
                if (active.current) { setCopies(loaded); setName(""); }
                return "Full configuration recovery copy saved locally.";
            })}>Save recovery copy</Button>
            <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                const loaded = await listRecoveryCopies();
                if (active.current) setCopies(loaded);
                return `${loaded.length} recovery copies loaded.`;
            })}>List recovery copies</Button>
        </Flex>
        {copies.map(copy => <div className="vc-settings-config-row" key={copy.id}>
            <Paragraph>{copy.name} · {new Date(copy.createdAt).toLocaleString()}</Paragraph>
            <Flex gap="8px">
                <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                    const loaded = await loadRecoveryCopy(copy.id);
                    if (!active.current) return "Preview closed.";
                    return stage(loaded.text);
                })}>Preview restore</Button>
                <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                    const loaded = await loadRecoveryCopy(copy.id);
                    if (active.current) saveFile(new File([loaded.text], "testcord-private-settings-recovery.json", { type: "application/json" }));
                    return "Private recovery download prepared. Keep it secure.";
                })}>Download private copy</Button>
            </Flex>
        </div>)}
        <Divider />
        <Heading tag="h3">Selected plugin cleanup</Heading>
        <Paragraph>Nothing is selected by default. Missing plugins may belong to another platform or build. Cleanup only resets explicitly selected entries after a full recovery copy is saved. Disabled plugins keep enabled: false and their favourite flag. Unselected settings and separate plugin data stay untouched.</Paragraph>
        {candidates.map(candidate => <label key={candidate.name} className="vc-settings-config-row">
            <input type="checkbox" checked={selected.includes(candidate.name)} disabled={busy} onChange={event => setSelected(event.currentTarget.checked ? [...selected, candidate.name] : selected.filter(name => name !== candidate.name))} />
            <Paragraph>{candidate.name} ({candidate.kind === "removed" ? "Not in this build" : "Disabled, reset saved options"})</Paragraph>
        </label>)}
        <Button size="small" disabled={busy || !selected.length} onClick={() => {
            const names = candidates.filter(candidate => selected.includes(candidate.name)).map(candidate => candidate.name);
            confirmApply(JSON.stringify(cleanConfig(parseConfig(configText()), names)), configSnapshot(), "Before selected plugin cleanup", `Reset configuration for these selected plugins: ${names.join(", ")}? Disabled flags are preserved. All previous values are kept in a local recovery copy.`);
        }}>Back up and clean selected</Button>
        {busy ? <Paragraph role="status">Saving recovery data and configuration…</Paragraph> : null}
        {message ? <Notice variant={failed ? "warning" : "positive"} role="status">{message}</Notice> : null}
    </section>;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { configSnapshot, MAX_CONFIG_BYTES } from "@api/SettingsSync/config";
import { applySharedConfig, createSharedConfig, isSharedConfigAttachment, previewSharedConfig, SHARED_CONFIG_FILENAME, SharedConfigPreview } from "@api/SettingsSync/sharedConfig";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { chooseFile, saveFile } from "@utils/web";
import { Alerts, React, TextArea, useEffect, useRef, useState } from "@webpack/common";

export default function SharedConfig() {
    const [outgoing, setOutgoing] = useState("");
    const [incoming, setIncoming] = useState("");
    const [preview, setPreview] = useState<SharedConfigPreview | null>(null);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const running = useRef(false);
    const active = useRef(true);
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; };
    }, []);

    async function run(action: () => Promise<string>) {
        if (running.current || !active.current) return;
        running.current = true;
        setBusy(true);
        try {
            const result = await action();
            if (active.current) setMessage(result);
        } catch (error) {
            if (active.current) setMessage(error instanceof Error ? error.message : "The shared configuration operation failed.");
        } finally {
            running.current = false;
            if (active.current) setBusy(false);
        }
    }

    return <section className="vc-settings-config-stack">
        <Heading>Share a sanitized configuration</Heading>
        <Paragraph>Only plugin enabled flags, public boolean/number settings, declared choices and a small set of client appearance flags are shared. Free text, nested/custom values, arrays, hidden/private fields, credentials, endpoints, cloud settings, theme links, folder preferences, QuickCSS and DataStore are excluded. Review the exact attachment below before downloading it to share manually.</Paragraph>
        <Button size="small" disabled={busy} onClick={() => void run(async () => {
            const text = await createSharedConfig();
            if (active.current) setOutgoing(text);
            return "Sanitized attachment prepared for review. Nothing has been sent.";
        })}>Prepare sanitized attachment preview</Button>
        {outgoing ? <>
            <TextArea className="vc-settings-config-input" value={outgoing} onChange={() => { }} readOnly autosize={false} aria-label="Sanitized outgoing configuration attachment" />
            <Button size="small" disabled={busy} onClick={() => Alerts.show({
                title: "Download reviewed configuration?",
                body: "Download exactly the sanitized JSON shown in the preview? This does not send anything to chat.",
                confirmText: "Download attachment",
                cancelText: "Cancel",
                onConfirm: () => {
                    if (active.current) saveFile(new File([outgoing], SHARED_CONFIG_FILENAME, { type: "application/json" }));
                }
            })}>Download reviewed attachment</Button>
        </> : null}
        <Heading tag="h3">Preview a shared configuration</Heading>
        <Paragraph>Paste sanitized attachment JSON or select a downloaded {SHARED_CONFIG_FILENAME}. Preparing a preview does not apply it. Imported fields are filtered again; existing private values and config folder preferences remain unchanged. Missing plugins are not installed. Applying requires a saved local recovery copy.</Paragraph>
        <TextArea className="vc-settings-config-input" value={incoming} onChange={text => { setIncoming(text); setPreview(null); }} readOnly={busy} autosize={false} aria-label="Incoming shared configuration JSON" />
        <Flex gap="8px">
            <Button size="small" variant="secondary" disabled={busy} onClick={() => void run(async () => {
                const file = await chooseFile("application/json,.json");
                if (!file || !active.current) return "No file selected.";
                if (!isSharedConfigAttachment({ filename: file.name, size: file.size })) throw new Error(`Select a ${SHARED_CONFIG_FILENAME} file smaller than ${MAX_CONFIG_BYTES / 1024 / 1024} MiB.`);
                const text = await file.text();
                if (active.current) { setIncoming(text); setPreview(null); }
                return "Attachment loaded for review. No settings were changed.";
            })}>Open shared attachment</Button>
            <Button size="small" disabled={busy || !incoming.trim()} onClick={() => void run(async () => {
                setPreview(previewSharedConfig(incoming));
                return "Import preview prepared. Review the plugin counts and confirm only if you trust this configuration.";
            })}>Prepare import preview</Button>
        </Flex>
        {preview ? <>
            <Notice.Warning>{preview.enabled} plugin(s) enabled, {preview.disabled} disabled; {preview.omitted} additional unshareable field(s) omitted on import. Unmentioned values remain unchanged. No plugin is started or stopped until the usual manual restart. Local private values are deliberately not displayed in this preview.</Notice.Warning>
            <TextArea className="vc-settings-config-input" value={preview.sharedText} onChange={() => { }} readOnly autosize={false} aria-label="Filtered shared configuration to apply" />
            <Button size="small" disabled={busy} onClick={() => {
                if (preview.base !== configSnapshot()) { setMessage("Settings changed since preview. Prepare a fresh import preview."); return; }
                Alerts.show({
                    title: "Apply reviewed shared configuration?",
                    body: `Apply the filtered configuration, enabling ${preview.enabled} plugins and disabling ${preview.disabled}? Unmentioned and private values remain unchanged. Current settings must be backed up locally first.`,
                    confirmText: "Back up and apply",
                    cancelText: "Cancel",
                    onConfirm: () => void run(async () => {
                        await applySharedConfig(preview, () => active.current);
                        if (active.current) setPreview(null);
                        return "Shared configuration saved with a recovery copy. Restart manually to apply plugin activation and startup changes.";
                    })
                });
            }}>Confirm preview and apply</Button>
        </> : null}
        {message ? <Paragraph role="status">{message}</Paragraph> : null}
    </section>;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal, type RenderModalProps } from "@utils/modal";
import type { PluginNative } from "@utils/types";
import { Checkbox, Select, showToast, TextArea, TextInput, Toasts, useEffect, useState } from "@webpack/common";

import type { PluginMeta } from "./repo";
import type { RepositoryCatalog, RepositoryReview } from "./repositoryImports";

const Native = VencordNative.pluginHelpers.UserpluginInstaller as PluginNative<typeof import("./native")>;

function SourceReview({ modalProps, review, onImported }: { modalProps: RenderModalProps; review: RepositoryReview; onImported: () => void; }) {
    const [trusted, setTrusted] = useState(false);
    const [busy, setBusy] = useState(false);
    const save = async (install: boolean) => {
        setBusy(true);
        try {
            const result = await Native.saveRepositoryImport(review.token, review.reviewSha256, trusted, install);
            if (result.saved) {
                showToast(result.installed ? "Reviewed source imported. Build and restart manually when ready; nothing was enabled or executed." : `Review saved locally as ${result.savedName}. Nothing was executed.`, Toasts.Type.SUCCESS);
                if (result.installed) onImported();
            }
            modalProps.onClose();
        } catch (error) {
            showToast(String(error), Toasts.Type.FAILURE);
        } finally {
            setBusy(false);
        }
    };
    return <ModalRoot {...modalProps} size={ModalSize.LARGE}>
        <ModalHeader><Paragraph>Review {review.entry.name}</Paragraph></ModalHeader>
        <ModalContent>
            <Paragraph>Manifest: {review.manifestUrl}</Paragraph>
            <Paragraph size="xs">Manifest SHA-256: {review.manifestSha256}</Paragraph>
            <Paragraph size="xs">Repository claimed by manifest: {review.entry.repository || "Not provided"}</Paragraph>
            <Paragraph size="xs">Review SHA-256: {review.reviewSha256}</Paragraph>
            <Paragraph>Hashes pin these exact bytes, not their safety or authorship. Plugins cannot be sandboxed. When built and run, trusted code can access your account and machine.</Paragraph>
            {!review.installable && <Paragraph>This is not a named TestCord source plugin. You can save the source for review, but runtime registration scripts are never evaluated or registered by this installer.</Paragraph>}
            {review.files.map(file => <div key={file.path}>
                <Paragraph>{file.path}</Paragraph>
                <Paragraph size="xs">{file.url}</Paragraph>
                <Paragraph size="xs">SHA-256: {file.sha256}</Paragraph>
                <TextArea className="vc-userplugin-source" value={file.source} readOnly onChange={() => { }} autosize={false} aria-label={`Exact source of ${file.path}`} />
            </div>)}
            <Checkbox value={trusted} onChange={(_, value) => setTrusted(value)} disabled={busy}>
                I reviewed every file above and explicitly trust this source. Saving does not execute it.
            </Checkbox>
        </ModalContent>
        <ModalFooter><Flex gap="8px">
            <Button variant="secondary" disabled={busy} onClick={modalProps.onClose}>Cancel</Button>
            <Button variant="secondary" disabled={busy || !trusted} onClick={() => void save(false)}>Save hash-pinned review</Button>
            <Button disabled={busy || !trusted || !review.installable} onClick={() => void save(true)}>Import for manual build</Button>
        </Flex></ModalFooter>
    </ModalRoot>;
}

export function RepositoryCatalogPanel({ installed, onImported }: { installed: PluginMeta[]; onImported: () => void; }) {
    const [url, setUrl] = useState("");
    const [consent, setConsent] = useState(false);
    const [catalog, setCatalog] = useState<RepositoryCatalog | null>(null);
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => () => { if (catalog) void Native.cancelRepositoryImport(catalog.token); }, [catalog]);
    const load = async () => {
        setBusy(true);
        setError("");
        setCatalog(null);
        try {
            setCatalog(await Native.loadRepositoryManifest(url, consent));
        } catch (error) {
            setError(String(error));
        } finally {
            setBusy(false);
        }
    };
    const preview = async (name: string) => {
        if (!catalog) return;
        setBusy(true);
        setError("");
        try {
            const review = await Native.previewRepositoryImport(catalog.token, name);
            openModal(modalProps => <SourceReview modalProps={modalProps} review={review} onImported={onImported} />, {
                onCloseCallback: () => { void Native.cancelRepositoryImport(review.token); }
            });
        } catch (error) {
            setError(String(error));
        } finally {
            setBusy(false);
        }
    };
    const isInstalled = (name: string) => installed.some(plugin => [plugin.name, plugin.directory].some(value => value.toLowerCase() === name.toLowerCase()));
    const entries = catalog?.plugins.filter(entry =>
        [entry.name, entry.description, ...entry.tags].join(" ").toLowerCase().includes(query.toLowerCase())
        && (filter === "all" || isInstalled(entry.name) === (filter === "installed"))
    ).sort((a, b) => a.name.localeCompare(b.name)) ?? [];
    return <section className="vc-userplugin-list" aria-label="Repository imports">
        <Paragraph>Repository imports</Paragraph>
        <Paragraph size="sm">Choose a trusted HTTPS JSON manifest yourself. No default catalog, startup fetch, script injection, automatic builds or updates. Refresh only fetches the manifest; preview fetches the selected files as inert text.</Paragraph>
        <TextInput value={url} disabled={busy} placeholder="https://your-repository/manifest.json" aria-label="Repository manifest URL" onChange={value => { setUrl(value); setConsent(false); setCatalog(null); }} />
        <Checkbox value={consent} disabled={busy} onChange={(_, value) => setConsent(value)}>
            I chose this trusted source and consent to requesting its manifest and selected source files.
        </Checkbox>
        <Button variant="secondary" disabled={busy || !consent || !url} onClick={() => void load()}>Load or refresh selected manifest</Button>
        {error && <Paragraph role="alert">{error}</Paragraph>}
        {catalog && <>
            <Paragraph size="xs">{catalog.manifestUrl} SHA-256: {catalog.manifestSha256}</Paragraph>
            <TextInput value={query} onChange={setQuery} placeholder="Search names, descriptions and tags" aria-label="Search repository plugins" />
            <Select options={[{ label: "All", value: "all" }, { label: "Installed", value: "installed" }, { label: "Not installed", value: "missing" }]} serialize={String} select={setFilter} isSelected={value => value === filter} />
            {entries.map(entry => <div key={entry.name} className="vc-userplugin-row">
                <div><Paragraph>{entry.name}{isInstalled(entry.name) ? " (installed)" : ""}</Paragraph><Paragraph size="sm">{entry.description}</Paragraph><Paragraph size="xs">{entry.tags.join(", ")}</Paragraph></div>
                <Button variant="secondary" size="small" disabled={busy || isInstalled(entry.name) || !consent} onClick={() => void preview(entry.name)}>Preview exact source</Button>
            </div>)}
            {!entries.length && <Paragraph>No matching entries.</Paragraph>}
        </>}
    </section>;
}

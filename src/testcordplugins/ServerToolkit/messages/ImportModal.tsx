/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { FormSwitch } from "@components/FormSwitch";
import { InfoIcon } from "@components/Icons";
import { sleep } from "@utils/misc";
import type { Guild, RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Checkbox, lodash, Modal, openModal, PermissionStore, useEffect, useMemo, useRef, useState, useStateFromStores } from "@webpack/common";
import type { ChangeEvent } from "react";

import { ProgressLog, Section, ToolkitInput, ToolkitSelect } from "../components";
import { settings } from "../settings";
import { copyProgressLog, SendMode, useCopyProgress } from "./components";
import { errMsg, guildChans, IMPORT_PARENT_TYPES, IMPORT_TEXT_TYPES, type ImportItem, nativeAvailable, runner, targetChoices } from "./engine";
import { clearImported, FileResolver, IMPORT_EXTENSIONS, type ImportedChannel, listImported, parseExportFile, putImported } from "./importer";

const OPTION_SWITCHES = [
    ["addTimestamp", "Original timestamp"], ["reuploadAttachments", "Re-upload attachments"], ["includeEmbeds", "Rich embeds"],
    ["includeReactions", "Reaction counts"], ["includeSystemMessages", "System messages"], ["copyPins", "Re-pin copied messages (JSON and TXT)"],
    ["silent", "Send silently"], ["deleteWebhooks", "Delete temporary webhooks when done"],
] as const;
const SETTINGS = ["sendMode", ...OPTION_SWITCHES.map(([key]) => key)] as const;
const directoryProps = { webkitdirectory: "" };

function isExportFile(file: File) {
    const path = file.webkitRelativePath || file.name;
    return !path.split(/[/\\]/).some(segment => segment.endsWith("_Files")) && IMPORT_EXTENSIONS.some(ext => file.name.toLowerCase().endsWith(ext));
}

export function openImportModal(guild: Guild) {
    openModal(props => <ImportModal modalProps={props} guild={guild} />, { modalKey: "vc-st-import" });
}

function ImportModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: Guild; }) {
    const s = settings.use(SETTINGS);
    const mode = s.sendMode === "plain" ? "plain" : "webhook";
    const canPost = mode === "plain" || nativeAvailable;
    const [exports, setExports] = useState(listImported);
    const source = exports.find(item => item.guildId !== "0")?.guildId ?? "0";
    const fileKeys = useMemo(() => new Set(exports.map(item => item.key)), [exports]);
    const { busy, running, ready, saved, status, log, reset } = useCopyProgress(`import:${source}`, guild.id, fileKeys);
    const [overrides, setOverrides] = useState<Record<string, Pick<ImportItem, "targetId" | "include">>>({});
    const [parsing, setParsing] = useState<string | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    const [filter, setFilter] = useState("");
    const filesInput = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);
    const currentLoad = useRef<symbol | null>(null);
    useEffect(() => () => { currentLoad.current = null; }, []);

    const choices = useStateFromStores([ChannelStore, PermissionStore], () => targetChoices(guild.id, mode), [guild.id, mode], lodash.isEqual);
    const channels = useStateFromStores([ChannelStore], () => guildChans(guild.id), [guild.id], lodash.isEqual);
    const optionsByKind = useMemo(() => {
        const options = (types: Set<number>) => [{ value: "", label: "No match" }, ...choices.filter(c => types.has(c.type)).map(c => ({ value: c.id, label: c.label }))];
        return { channel: options(IMPORT_TEXT_TYPES), thread: options(IMPORT_PARENT_TYPES) };
    }, [choices]);

    const rows = useMemo(() => {
        const categoryNames = new Map(channels.filter(c => c.type === 4).map(c => [c.id, c.name.toLowerCase()]));
        const byId = new Map(channels.map(c => [c.id, c]));
        const candidatesByKind = {
            channel: optionsByKind.channel.map(option => byId.get(option.value)).filter(c => !!c),
            thread: optionsByKind.thread.map(option => byId.get(option.value)).filter(c => !!c),
        };
        return exports.map(item => {
            const kind = item.isThread ? "thread" : "channel";
            const chosen = overrides[item.key];
            const candidates = candidatesByKind[kind];
            const channelName = item.channelName.toLowerCase();
            const category = item.categoryName.toLowerCase();
            const nameMatches = candidates.filter(c => c.name.toLowerCase() === (item.isThread ? category : channelName));
            const exact = item.isThread ? nameMatches : nameMatches.filter(c => (categoryNames.get(c.parentId ?? "") ?? "") === category);
            const guessed = exact.length === 1 ? exact[0].id : !exact.length && !item.isThread && nameMatches.length === 1 ? nameMatches[0].id : null;
            const match = chosen ? chosen.targetId : saved[item.key]?.targetId ?? guessed;
            const targetId = match && candidates.some(option => option.id === match) ? match : null;
            const include = !!targetId && item.messages.length > 0 && (chosen?.include ?? true);
            return { ...item, kind, name: item.channelName || item.fileNames[0], targetId, include } satisfies ImportItem & ImportedChannel;
        });
    }, [channels, optionsByKind, exports, overrides, saved]);
    const query = filter.trim().toLowerCase();
    const visible = rows.filter(row => row.name.toLowerCase().includes(query) || row.categoryName.toLowerCase().includes(query));
    const selected = rows.filter(row => row.include);
    const hasProgress = rows.some(row => saved[row.key]);
    const warnings = new Set(rows.flatMap(row => row.warnings));
    const blocked = busy || parsing !== null;

    async function load(event: ChangeEvent<HTMLInputElement>) {
        const picked = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        if (runner.busy || currentLoad.current || !picked.length) return;
        const token = Symbol();
        currentLoad.current = token;
        setErrors([]);
        const files = picked.filter(isExportFile);
        const parsed: ImportedChannel[] = [];
        const failures: string[] = [];
        if (!files.length) failures.push("No supported export files were found.");
        const resolver = new FileResolver(picked);
        for (const [index, file] of files.entries()) {
            if (currentLoad.current !== token) return;
            setParsing(`Reading ${index + 1} of ${files.length}: ${file.name}`);
            await sleep(0);
            try {
                parsed.push(await parseExportFile(file, resolver));
            } catch (error) {
                failures.push(`${file.name}: ${errMsg(error)}`);
            }
        }
        if (currentLoad.current !== token) return;
        const identifiedGuilds = new Set(parsed.map(item => item.guildId).filter(id => id !== "0"));
        if (identifiedGuilds.size > 1) failures.push("Select exports from one source server at a time.");
        else if (parsed.length && !runner.busy) {
            clearImported();
            parsed.forEach(putImported);
            setExports(listImported());
            setOverrides({});
        } else if (parsed.length) failures.push("Wait for the current job to finish before loading these files.");
        setErrors(failures);
        setParsing(null);
        currentLoad.current = null;
    }

    const update = (key: string, value: Pick<ImportItem, "targetId" | "include">) => setOverrides(prev => ({ ...prev, [key]: value }));
    const setAll = (include: boolean) => setOverrides(prev => ({ ...prev, ...Object.fromEntries(
        visible.map(row => [row.key, { targetId: row.targetId, include: include && !!row.targetId && row.messages.length > 0 }])
    ) }));

    function start() {
        if (!ready || blocked || !canPost || !selected.length) return;
        const items = selected.map(({ key, name, kind, targetId, include }) => ({ key, name, kind, targetId, include }));
        void runner.startImport({ tgtGuildId: guild.id, guildId: source, items });
    }

    return (
        <Modal {...modalProps} size="lg" title={`Import Messages: ${guild.name}`} actions={[
            { text: "Close", variant: "secondary", onClick: modalProps.onClose },
            running ? { text: "Stop current job", variant: "critical-primary", onClick: () => runner.stop() } : {
                text: hasProgress ? "Resume import" : "Start import", variant: "primary", onClick: start,
                disabled: !ready || blocked || !canPost || !selected.length,
            },
        ]}>
            <div className="vc-st-content">
                <Section title="Export files">
                    <p className="vc-st-muted">Supports DiscordChatExporter JSON, HTML, TXT and CSV. JSON keeps the most detail. Select a whole folder to include downloaded attachments.</p>
                    <input ref={filesInput} type="file" hidden multiple accept={IMPORT_EXTENSIONS.join(",")} onChange={load} />
                    <input ref={folderInput} type="file" hidden multiple {...directoryProps} onChange={load} />
                    <div className="vc-st-toolbar">
                        <Button size="small" onClick={() => filesInput.current?.click()} disabled={blocked}>Select files…</Button>
                        <Button size="small" variant="secondary" onClick={() => folderInput.current?.click()} disabled={blocked}>Select folder…</Button>
                    </div>
                    {parsing ? <p role="status">{parsing}</p> : null}
                    {errors.map((error, index) => <p key={index} className="vc-st-danger">{error}</p>)}
                </Section>

                <SendMode mode={mode} disabled={busy} />
                <Section title="Import options">
                    <div>
                        {OPTION_SWITCHES.map(([key, title]) => (
                            <FormSwitch key={key} value={s[key]} disabled={busy} title={title} onChange={value => { settings.store[key] = value; }} />
                        ))}
                    </div>
                </Section>

                <Section title={`Channels (${selected.length} selected, ${selected.reduce((count, row) => count + row.messages.length, 0).toLocaleString()} messages)`}>
                    <div className="vc-st-toolbar">
                        <div className="vc-st-filter"><ToolkitInput fullWidth aria-label="Filter exported channels" placeholder="Filter channels…" value={filter} onChange={setFilter} /></div>
                        <Button size="small" variant="secondary" disabled={blocked || !visible.length} onClick={() => setAll(true)}>Select shown</Button>
                        <Button size="small" variant="secondary" disabled={blocked || !visible.length} onClick={() => setAll(false)}>Clear shown</Button>
                    </div>
                    {visible.length ? (
                        <ul className="vc-st-list vc-st-picker" aria-label="Import channel mappings" tabIndex={0}>
                            {visible.map(row => (
                                <li key={row.key} className="vc-st-picker-row">
                                    <Checkbox value={row.include} disabled={blocked || !row.messages.length || !row.targetId} size={18}
                                        onChange={(_, checked) => update(row.key, { targetId: row.targetId, include: checked })}>
                                        <span className="vc-st-record-main">
                                            <strong>{row.name}</strong><span className="vc-st-pill">{row.format.toUpperCase()}</span>
                                            {row.isThread ? <span className="vc-st-pill">Thread</span> : null}
                                            <span className="vc-st-muted">{row.messages.length.toLocaleString()} messages{row.categoryName ? ` · ${row.categoryName}` : ""}</span>
                                        </span>
                                    </Checkbox>
                                    <div className="vc-st-picker-target">
                                        <ToolkitSelect aria-label={row.isThread ? `Parent channel for ${row.name}` : `Destination for ${row.name}`} placeholder="No match"
                                            options={optionsByKind[row.kind]} isDisabled={blocked} isSelected={(value: string) => value === (row.targetId ?? "")}
                                            serialize={(value: string) => value} select={(value: string) => update(row.key, { targetId: value || null, include: !!value })} />
                                    </div>
                                    {row.targetId && ((running && status[row.key]) || saved[row.key]?.targetId === row.targetId) ? (
                                        <span className="vc-st-status vc-st-muted">{(running && status[row.key]) || saved[row.key]?.text}</span>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    ) : <p className="vc-st-muted">{rows.length ? "No exports match the filter." : "No exports loaded yet."}</p>}
                    {Array.from(warnings, warning => <p className="vc-st-icon-label vc-st-muted" key={warning}><InfoIcon width={14} height={14} aria-hidden="true" />{warning}</p>)}
                </Section>

                {log.length ? <ProgressLog entries={log.slice(-200)} /> : null}
                {log.length || hasProgress ? (
                    <div className="vc-st-toolbar">
                        {log.length ? <Button size="small" variant="secondary" onClick={copyProgressLog}>Copy log</Button> : null}
                        {hasProgress ? <Button size="small" variant="dangerSecondary" disabled={blocked} onClick={reset}>Reset progress for loaded files</Button> : null}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}

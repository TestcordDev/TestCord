/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { FormSwitch } from "@components/FormSwitch";
import { ModalContent, ModalFooter, openModal,RenderModalProps } from "@utils/modal";
import {
    Button,
    Forms,
    Modal,
    React,
    Text,
    TextInput,
    useEffect,
    useMemo,
    useState,
} from "@webpack/common";

import { settings } from "../settings";
import {
    guildChans,
    type ImportItem,
    loadSummary,
    nativeAvailable,
    resetImportProgress,
    runner,
    targetChoices,
} from "./engine";
import {
    clearImported,
    FileResolver,
    IMPORT_EXTENSIONS,
    type ImportedChannel,
    listImported,
    parseExportFile,
    putImported,
} from "./importer";

type AnyGuild = { id: string; name: string; [k: string]: any; };

interface Row {
    key: string;
    name: string;
    category: string;
    kind: "channel" | "thread";
    format: string;
    count: number;
    targetId: string | null;
    include: boolean;
    warnings: string[];
}

export function openImportModal(guild: AnyGuild) {
    openModal(props => <ImportModal modalProps={props} guild={guild} />);
}

const TEXT_TYPES = new Set([0, 5, 2, 13]);
const PARENT_TYPES = new Set([0, 5, 15, 16]);

function pickFiles(directory: boolean): Promise<File[]> {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        if (directory) (input as any).webkitdirectory = true;
        else input.accept = IMPORT_EXTENSIONS.join(",");
        input.onchange = () => resolve(Array.from(input.files ?? []));
        input.addEventListener("cancel", () => resolve([]));
        input.click();
    });
}

function isExportFile(f: File): boolean {
    const path = ((f as any).webkitRelativePath || f.name).replace(/\\/g, "/");
    if (path.split("/").some(seg => seg.endsWith("_Files"))) return false; // downloaded media folder
    const lower = f.name.toLowerCase();
    return IMPORT_EXTENSIONS.some(ext => lower.endsWith(ext));
}

function guessTarget(tgtId: string, imp: ImportedChannel): string | null {
    const chans = guildChans(tgtId);
    const cats = new Map(chans.filter(c => c.type === 4).map(c => [c.id, c.name.toLowerCase()] as const));
    const name = imp.channelName.toLowerCase();
    if (imp.isThread) {
        // DiscordChatExporter lists the parent channel of a thread as its "category"
        const parent = imp.categoryName.toLowerCase();
        return chans.find(c => PARENT_TYPES.has(c.type) && c.name.toLowerCase() === parent)?.id ?? null;
    }
    const pool = chans.filter(c => TEXT_TYPES.has(c.type) && c.name.toLowerCase() === name);
    const cat = imp.categoryName.toLowerCase();
    return (pool.find(c => (cats.get(c.parentId ?? "") ?? "") === cat) ?? pool[0])?.id ?? null;
}

function toRow(tgtId: string, imp: ImportedChannel): Row {
    const targetId = guessTarget(tgtId, imp);
    return {
        key: imp.key,
        name: imp.channelName || imp.key,
        category: imp.categoryName,
        kind: imp.isThread ? "thread" : "channel",
        format: imp.format.toUpperCase(),
        count: imp.messages.length,
        targetId,
        include: !!targetId && imp.messages.length > 0,
        warnings: imp.warnings,
    };
}

function exportGuildId(): string {
    const counts = new Map<string, number>();
    for (const c of listImported()) if (c.guildId && c.guildId !== "0") counts.set(c.guildId, (counts.get(c.guildId) ?? 0) + 1);
    let best = "0";
    let n = 0;
    for (const [id, c] of counts) if (c > n) { best = id; n = c; }
    return best;
}

function ImportModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: AnyGuild; }) {
    const s = settings.use(["sendMode", "addTimestamp", "includeEmbeds", "includeReactions", "includeSystemMessages", "copyPins", "silent", "deleteWebhooks"]);

    const [, tick] = useState(0);
    useEffect(() => runner.subscribe(() => tick(n => n + 1)), []);
    const { running } = runner;

    const [rows, setRows] = useState<Row[]>(() => listImported().map(c => toRow(guild.id, c)));
    const [parsing, setParsing] = useState<string | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    const [saved, setSaved] = useState<Record<string, string>>({});
    const [filter, setFilter] = useState("");

    const choices = useMemo(() => targetChoices(guild.id), [guild.id]);
    const optionsByKind = useMemo(() => {
        const build = (types: Set<number>) => [
            <option key="" value="">- no match -</option>,
            ...choices.filter(c => types.has(c.type)).map(c => <option key={c.id} value={c.id}>{c.label}</option>),
        ];
        return { channel: build(TEXT_TYPES), thread: build(PARENT_TYPES) };
    }, [choices]);

    useEffect(() => {
        let alive = true;
        loadSummary(`import:${exportGuildId()}`, guild.id).then(r => { if (alive) setSaved(r); }).catch(() => { });
        return () => { alive = false; };
    }, [guild.id, rows.length, running]);

    async function load(directory: boolean) {
        if (running || parsing) return;
        const picked = await pickFiles(directory);
        if (!picked.length) return;
        clearImported();
        setRows([]);
        setErrors([]);
        const resolver = new FileResolver(picked);
        const files = picked.filter(isExportFile);
        const errs: string[] = [];
        let i = 0;
        for (const f of files) {
            i++;
            setParsing(`Reading ${i}/${files.length}: ${f.name}`);
            // let the UI paint between big files
            await new Promise(r => setTimeout(r, 0));
            try {
                putImported(await parseExportFile(f, resolver));
            } catch (e: any) {
                errs.push(`${f.name}: ${e?.message ?? e}`);
            }
        }
        setParsing(null);
        setErrors(errs);
        setRows(listImported().map(c => toRow(guild.id, c)));
    }

    const updateRow = (key: string, patch: Partial<Row>) => setRows(prev => prev.map(r => (r.key === key ? { ...r, ...patch } : r)));
    const setAll = (include: boolean) => setRows(prev => prev.map(r => ({ ...r, include: include && !!r.targetId })));

    const visible = rows.filter(r => !filter || r.name.toLowerCase().includes(filter.toLowerCase()) || r.category.toLowerCase().includes(filter.toLowerCase()));
    const selected = rows.filter(r => r.include && r.targetId).length;
    const totalMessages = rows.filter(r => r.include && r.targetId).reduce((n, r) => n + r.count, 0);
    const hasProgress = Object.keys(saved).length > 0;
    const warnings = [...new Set(rows.flatMap(r => r.warnings))];

    function start() {
        const items: ImportItem[] = rows.map(r => ({ key: r.key, name: r.name, kind: r.kind, targetId: r.targetId, include: r.include }));
        runner.startImport({ tgtGuildId: guild.id, guildId: exportGuildId(), items });
    }

    async function reset() {
        await resetImportProgress(exportGuildId(), guild.id);
        setSaved({});
    }

    return (
        <Modal {...modalProps} size="lg" className="mc-modal" title={`Import Messages from Export - ${guild.name}`}>
            <ModalContent className="mc-content">
                <Forms.FormSection title="Export files">
                    <Text variant="text-sm/normal" className="mc-hint">
                        Supports DiscordChatExporter / DiscordChatExporterPlus exports: JSON (best), HTML (dark/light), TXT and CSV.
                        Pick a whole export folder to also use downloaded media (<code>--media</code>).
                        Messages are posted into the matching channels of <strong>{guild.name}</strong>.
                    </Text>
                    <div className="mc-mode">
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.BRAND} onClick={() => load(false)} disabled={running || !!parsing}>
                            Select files…
                        </Button>
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => load(true)} disabled={running || !!parsing}>
                            Select folder…
                        </Button>
                    </div>
                    {parsing && <Text variant="text-sm/normal">{parsing}</Text>}
                    {errors.map((e, i) => (
                        <Text key={i} variant="text-xs/normal" style={{ color: "var(--text-danger)" }}>{e}</Text>
                    ))}
                </Forms.FormSection>

                <Forms.FormSection title="How to post">
                    <div className="mc-mode">
                        <Button size={Button.Sizes.SMALL} color={s.sendMode !== "plain" ? Button.Colors.BRAND : Button.Colors.PRIMARY} onClick={() => { settings.store.sendMode = "webhook"; }} disabled={running}>
                            Webhooks (author name + avatar)
                        </Button>
                        <Button size={Button.Sizes.SMALL} color={s.sendMode === "plain" ? Button.Colors.BRAND : Button.Colors.PRIMARY} onClick={() => { settings.store.sendMode = "plain"; }} disabled={running}>
                            Plain (sent as you)
                        </Button>
                    </div>
                    {!nativeAvailable && s.sendMode !== "plain" && (
                        <Text variant="text-xs/normal" style={{ color: "var(--text-danger)", marginBottom: 8 }}>
                            The native module is not loaded: webhooks will fail with error 50067. Rebuild the desktop client or use Plain mode.
                        </Text>
                    )}
                    <FormSwitch value={s.addTimestamp} onChange={v => { settings.store.addTimestamp = v; }} title="Original timestamp" />
                    <FormSwitch value={s.includeEmbeds} onChange={v => { settings.store.includeEmbeds = v; }} title="Rich embeds" />
                    <FormSwitch value={s.includeReactions} onChange={v => { settings.store.includeReactions = v; }} title="Reaction counts" />
                    <FormSwitch value={s.includeSystemMessages} onChange={v => { settings.store.includeSystemMessages = v; }} title="System messages" />
                    <FormSwitch value={s.copyPins} onChange={v => { settings.store.copyPins = v; }} title="Re-pin pinned messages" description="JSON and TXT exports only" />
                    <FormSwitch value={s.silent} onChange={v => { settings.store.silent = v; }} title="Silent (no notifications)" />
                </Forms.FormSection>

                <Forms.FormSection title={`Channels (${selected} selected, ${totalMessages.toLocaleString()} messages)`}>
                    <div className="mc-toolbar">
                        <TextInput placeholder="Filter…" value={filter} onChange={setFilter} className="mc-input mc-filter" />
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => setAll(true)} disabled={running}>All</Button>
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => setAll(false)} disabled={running}>None</Button>
                    </div>
                    <div className="mc-list">
                        {rows.length === 0 && (
                            <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>No export loaded yet.</Text>
                        )}
                        {visible.map(r => (
                            <div key={r.key} className="mc-row">
                                <input
                                    type="checkbox"
                                    checked={r.include}
                                    disabled={!r.targetId || running}
                                    onChange={e => updateRow(r.key, { include: e.target.checked })}
                                />
                                <div className="mc-row-main">
                                    <span className="mc-name">{r.name}</span>
                                    <span className="mc-badge">{r.format}</span>
                                    {r.kind === "thread" && <span className="mc-badge">thread</span>}
                                    <span className="mc-cat">{r.count.toLocaleString()} msg{r.category ? ` · ${r.category}` : ""}</span>
                                </div>
                                <select
                                    className="mc-select"
                                    value={r.targetId ?? ""}
                                    disabled={running}
                                    title={r.kind === "thread" ? "Parent channel for the thread" : "Target channel"}
                                    onChange={e => updateRow(r.key, { targetId: e.target.value || null, include: !!e.target.value })}
                                >
                                    {optionsByKind[r.kind]}
                                </select>
                                <span className="mc-status">{runner.status[r.key] ?? saved[r.key] ?? ""}</span>
                            </div>
                        ))}
                    </div>
                    {warnings.map((w, i) => (
                        <Text key={i} variant="text-xs/normal" className="mc-hint">ⓘ {w}</Text>
                    ))}
                </Forms.FormSection>

                {runner.log.length > 0 && (
                    <Forms.FormSection title="Progress">
                        <div className="mc-log">
                            {runner.log.slice(-200).map((line, i) => (
                                <div key={i} className="mc-log-line">{line}</div>
                            ))}
                        </div>
                    </Forms.FormSection>
                )}
            </ModalContent>

            <ModalFooter>
                <div className="mc-footer">
                    <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={modalProps.onClose}>Close</Button>
                    <Button
                        color={Button.Colors.PRIMARY}
                        look={Button.Looks.LINK}
                        onClick={() => { try { navigator.clipboard.writeText(runner.log.join("\n")); } catch { /* ignore */ } }}
                        disabled={runner.log.length === 0}
                    >
                        Copy log
                    </Button>
                    <Button color={Button.Colors.RED} look={Button.Looks.LINK} onClick={reset} disabled={running || !hasProgress}>Reset progress</Button>
                    {running ? (
                        <Button color={Button.Colors.RED} onClick={() => runner.stop()}>Stop</Button>
                    ) : (
                        <Button color={Button.Colors.BRAND} onClick={start} disabled={selected === 0 || !!parsing}>
                            {hasProgress ? "Resume import" : "Start import"}
                        </Button>
                    )}
                </div>
            </ModalFooter>
        </Modal>
    );
}

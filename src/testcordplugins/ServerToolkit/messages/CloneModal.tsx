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
    Select,
    Text,
    TextInput,
    useEffect,
    useMemo,
    useState,
} from "@webpack/common";

import { getMirrorPairs, setMirrorPair, settings } from "../settings";
import {
    buildRows,
    type ChannelRow,
    channelsCompatible,
    guessTarget,
    listTargetGuilds,
    loadSummary,
    nativeAvailable,
    resetProgress,
    runner,
    targetChoices,
    TYPE_LABEL,
} from "./engine";

type AnyGuild = { id: string; name: string; [k: string]: any; };

export function openCloneModal(guild: AnyGuild) {
    openModal(props => <CloneModal modalProps={props} guild={guild} />);
}

function CloneModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: AnyGuild; }) {
    const s = settings.use([
        "sendMode",
        "delayMs",
        "addTimestamp",
        "reuploadAttachments",
        "includeEmbeds",
        "includeReactions",
        "includeSystemMessages",
        "copyPins",
        "copyThreads",
        "silent",
        "deleteWebhooks",
        "liveMirror",
        "mirrorPairs",
        "mirrorEdits",
        "mirrorDeletes",
        "startupConfirm",
    ]);

    const [, tick] = useState(0);
    useEffect(() => runner.subscribe(() => tick(n => n + 1)), []);

    const guilds = useMemo(() => listTargetGuilds(guild.id), [guild.id]);
    const [targetId, setTargetId] = useState<string>(() => guessTarget(guild.id, guilds));
    const [rows, setRows] = useState<ChannelRow[]>([]);
    const [saved, setSaved] = useState<Record<string, string>>({});
    const [filter, setFilter] = useState("");
    const [delayStr, setDelayStr] = useState(String(s.delayMs));

    const { running } = runner;

    useEffect(() => {
        if (!targetId) {
            setRows([]);
            return;
        }
        setRows(buildRows(guild.id, targetId));
    }, [guild.id, targetId]);

    useEffect(() => {
        if (!targetId) return;
        let alive = true;
        loadSummary(guild.id, targetId).then(r => { if (alive) setSaved(r); }).catch(() => { });
        return () => { alive = false; };
    }, [guild.id, targetId, running]);

    const choices = useMemo(() => (targetId ? targetChoices(targetId) : []), [targetId]);
    const optionsForType = useMemo(() => {
        const cache = new Map<number, React.ReactNode[]>();
        return (type: number) => {
            const cached = cache.get(type);
            if (cached) return cached;
            const options = [
                <option key="" value="">- no match -</option>,
                ...choices.filter(c => channelsCompatible(type, c.type)).map(c => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                )),
            ];
            cache.set(type, options);
            return options;
        };
    }, [choices]);

    const visible = rows.filter(r => !filter || r.name.toLowerCase().includes(filter.toLowerCase()) || r.category.toLowerCase().includes(filter.toLowerCase()));
    const selected = rows.filter(r => r.include && r.targetId).length;
    const hasProgress = Object.keys(saved).length > 0;

    const updateRow = (id: string, patch: Partial<ChannelRow>) =>
        setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));

    const setAll = (include: boolean) =>
        setRows(prev => prev.map(r => ({ ...r, include: include && !!r.targetId && r.readable })));

    function start() {
        runner.start({
            srcGuildId: guild.id,
            tgtGuildId: targetId,
            rows: rows.map(r => ({ id: r.id, name: r.name, type: r.type, targetId: r.targetId, include: r.include })),
        });
    }

    async function reset() {
        await resetProgress(guild.id, targetId);
        setSaved({});
    }

    const copyLog = () => {
        try { navigator.clipboard.writeText(runner.log.join("\n")); } catch { /* ignore */ }
    };

    const mirrorOn = !!s.liveMirror && getMirrorPairs().some(p => p.src === guild.id && p.tgt === targetId);

    return (
        <Modal
            {...modalProps}
            size="lg"
            className="mc-modal"
            title={`Clone Messages - ${guild.name}`}
        >
            <ModalContent className="mc-content">
                <Forms.FormSection title="Target server (the copy)">
                    {guilds.length === 0 ? (
                        <Text variant="text-sm/normal" style={{ color: "var(--text-danger)" }}>
                            No other servers found.
                        </Text>
                    ) : (
                        <Select
                            options={guilds.map(g => ({ label: `${g.owned ? "★ " : ""}${g.name}`, value: g.id }))}
                            isSelected={(v: string) => v === targetId}
                            select={(v: string) => !running && setTargetId(v)}
                            serialize={(v: string) => v}
                        />
                    )}
                    <Text variant="text-xs/normal" className="mc-hint">
                        Channels are matched by name, type and category (works out of the box for a server made with ServerToolkit).
                        You can override any match below.
                    </Text>
                </Forms.FormSection>

                <Forms.FormSection title="How to post">
                    <div className="mc-mode">
                        <Button
                            size={Button.Sizes.SMALL}
                            color={s.sendMode !== "plain" ? Button.Colors.BRAND : Button.Colors.PRIMARY}
                            onClick={() => { settings.store.sendMode = "webhook"; }}
                            disabled={running}
                        >
                            Webhooks (author name + avatar)
                        </Button>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={s.sendMode === "plain" ? Button.Colors.BRAND : Button.Colors.PRIMARY}
                            onClick={() => { settings.store.sendMode = "plain"; }}
                            disabled={running}
                        >
                            Plain (sent as you)
                        </Button>
                    </div>
                    {!nativeAvailable && s.sendMode !== "plain" && (
                        <Text variant="text-xs/normal" style={{ color: "var(--text-danger)", marginBottom: 8 }}>
                            The native module is not loaded (web client or the client was not rebuilt): webhooks will fail with error 50067. Rebuild the desktop client or use Plain mode.
                        </Text>
                    )}
                    <Text variant="text-xs/normal" className="mc-hint">
                        Webhook mode needs Manage Webhooks in the target. Discord cannot backdate messages, so the original
                        date is appended as a timestamp.
                    </Text>
                    <FormSwitch value={s.addTimestamp} onChange={v => { settings.store.addTimestamp = v; }} title="Original timestamp" description="Add the original date/time under each message" />
                    <FormSwitch value={s.reuploadAttachments} onChange={v => { settings.store.reuploadAttachments = v; }} title="Re-upload attachments" description="Old CDN links expire; files are downloaded and uploaded again" />
                    <FormSwitch value={s.includeEmbeds} onChange={v => { settings.store.includeEmbeds = v; }} title="Rich embeds" />
                    <FormSwitch value={s.includeReactions} onChange={v => { settings.store.includeReactions = v; }} title="Reaction counts" description="Small line like “👍 5 · ❤️ 2” under each message" />
                    <FormSwitch value={s.includeSystemMessages} onChange={v => { settings.store.includeSystemMessages = v; }} title="System messages" description="Joins, boosts, thread notices" />
                    <FormSwitch value={s.copyPins} onChange={v => { settings.store.copyPins = v; }} title="Re-pin pinned messages" />
                    <FormSwitch value={s.copyThreads} onChange={v => { settings.store.copyThreads = v; }} title="Threads and forum posts" />
                    <FormSwitch value={s.silent} onChange={v => { settings.store.silent = v; }} title="Silent (no notifications)" />
                    <FormSwitch value={s.deleteWebhooks} onChange={v => { settings.store.deleteWebhooks = v; }} title="Delete temporary webhooks when done" />
                    <Forms.FormText>Delay between messages (ms, min 250):</Forms.FormText>
                    <TextInput
                        value={delayStr}
                        onChange={(v: string) => {
                            setDelayStr(v);
                            const n = Number(v);
                            if (Number.isFinite(n) && n >= 0) settings.store.delayMs = n;
                        }}
                        className="mc-input"
                    />
                </Forms.FormSection>

                <Forms.FormSection title={`Channels (${selected} selected)`}>
                    <div className="mc-toolbar">
                        <TextInput
                            placeholder="Filter channels…"
                            value={filter}
                            onChange={setFilter}
                            className="mc-input mc-filter"
                        />
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => setAll(true)} disabled={running}>All</Button>
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.PRIMARY} onClick={() => setAll(false)} disabled={running}>None</Button>
                    </div>
                    <div className="mc-list">
                        {visible.length === 0 && (
                            <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>No channels.</Text>
                        )}
                        {visible.map(r => (
                            <div key={r.id} className="mc-row">
                                <input
                                    type="checkbox"
                                    checked={r.include}
                                    disabled={!r.targetId || running}
                                    onChange={e => updateRow(r.id, { include: e.target.checked })}
                                />
                                <div className="mc-row-main">
                                    <span className="mc-name">{r.name}</span>
                                    <span className="mc-badge">{TYPE_LABEL[r.type] ?? r.type}</span>
                                    {r.category && <span className="mc-cat">{r.category}</span>}
                                    {!r.readable && <span className="mc-badge mc-bad">no access</span>}
                                </div>
                                <select
                                    className="mc-select"
                                    value={r.targetId ?? ""}
                                    disabled={running}
                                    onChange={e => updateRow(r.id, { targetId: e.target.value || null, include: !!e.target.value && r.readable })}
                                >
                                    {optionsForType(r.type)}
                                </select>
                                <span className="mc-status">{runner.status[r.id] ?? saved[r.id] ?? ""}</span>
                            </div>
                        ))}
                    </div>
                </Forms.FormSection>

                <Forms.FormSection title="Live clone">
                    <FormSwitch
                        value={mirrorOn}
                        onChange={v => {
                            setMirrorPair(guild.id, targetId, v);
                            if (v) {
                                settings.store.liveMirror = true;
                                runner.setLive(true);
                            }
                        }}
                        title="Clone new messages instantly"
                        description="While this client is open, every new message in the already cloned channels of this server is copied to the target right away. Finish the initial clone of a channel first."
                        disabled={!targetId}
                    />
                    <FormSwitch value={s.mirrorEdits} onChange={v => { settings.store.mirrorEdits = v; }} title="Also copy edits" description="Single-part text messages" />
                    <FormSwitch value={s.mirrorDeletes} onChange={v => { settings.store.mirrorDeletes = v; }} title="Also copy deletions" description="Off = the copy keeps messages that were deleted on the original (archive mode)" />
                    <Text variant="text-xs/normal" className="mc-hint">
                        Live clone in this client: <strong>{runner.liveActive ? "active" : "paused"}</strong>.
                        On startup the client asks before it starts (so two open clients never clone at once).
                    </Text>
                    {mirrorOn && !runner.liveActive && (
                        <Button size={Button.Sizes.SMALL} color={Button.Colors.BRAND} onClick={() => runner.setLive(true)}>
                            Activate in this client
                        </Button>
                    )}
                    <Forms.FormText>Prompt when the client starts:</Forms.FormText>
                    <select
                        className="mc-select mc-wide"
                        value={s.startupConfirm ?? "pending"}
                        onChange={e => { settings.store.startupConfirm = e.target.value as any; }}
                    >
                        <option value="pending">Ask only if there is something new to clone</option>
                        <option value="always">Always ask</option>
                        <option value="never">Never ask (start automatically)</option>
                    </select>
                </Forms.FormSection>

                {(runner.log.length > 0) && (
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
                    <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={modalProps.onClose}>
                        Close
                    </Button>
                    <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={copyLog} disabled={runner.log.length === 0}>
                        Copy log
                    </Button>
                    <Button color={Button.Colors.RED} look={Button.Looks.LINK} onClick={reset} disabled={running || !hasProgress}>
                        Reset progress
                    </Button>
                    {running ? (
                        <Button color={Button.Colors.RED} onClick={() => runner.stop()}>
                            Stop
                        </Button>
                    ) : (
                        <Button color={Button.Colors.BRAND} onClick={start} disabled={!targetId || selected === 0}>
                            {hasProgress ? "Resume / sync" : "Start cloning"}
                        </Button>
                    )}
                </div>
            </ModalFooter>
        </Modal>
    );
}

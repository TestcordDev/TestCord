/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { FormSwitch } from "@components/FormSwitch";
import { OwnerCrownIcon } from "@components/Icons";
import type { Guild, RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Checkbox, GuildStore, lodash, Modal, openModal, PermissionStore, showToast, Toasts, useMemo, UserStore, useState, useStateFromStores } from "@webpack/common";

import { ProgressLog, Section, ToolkitInput, ToolkitSelect } from "../components";
import { getMirrorPairs, setMirrorPair, settings } from "../settings";
import { copyProgressLog, SendMode, useCopyProgress } from "./components";
import { buildRows, type ChannelRow, channelsCompatible, guessTarget, listTargetGuilds, nativeAvailable, runner, targetChoices, TYPE_LABEL } from "./engine";

const SETTINGS = [
    "sendMode", "delayMs", "addTimestamp", "reuploadAttachments", "includeEmbeds", "includeReactions", "includeSystemMessages",
    "copyPins", "copyThreads", "silent", "deleteWebhooks", "liveMirror", "mirrorPairs", "mirrorEdits", "mirrorDeletes", "startupConfirm",
] as const;

const OPTION_SWITCHES = [
    ["addTimestamp", "Original timestamp", "Show the original date and time on each copied message."],
    ["reuploadAttachments", "Re-upload attachments", "Download and upload files again instead of relying on expiring links."],
    ["includeEmbeds", "Rich embeds"], ["includeReactions", "Reaction counts"],
    ["includeSystemMessages", "System messages", "Copy join, boost and thread notices."],
    ["copyPins", "Re-pin copied messages"], ["copyThreads", "Threads and forum posts"],
    ["silent", "Send silently"], ["deleteWebhooks", "Delete temporary webhooks when done"],
] as const;

const STARTUP_OPTIONS = [
    { value: "pending", label: "Ask if there are new messages" },
    { value: "always", label: "Always ask" },
    { value: "never", label: "Start automatically" },
] as const;

export function openCloneModal(guild: Guild) {
    openModal(props => <CloneModal modalProps={props} guild={guild} />, { modalKey: `vc-st-clone:${guild.id}` });
}

function CloneModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: Guild; }) {
    const s = settings.use(SETTINGS);
    const mode = s.sendMode === "plain" ? "plain" : "webhook";
    const guilds = useStateFromStores([GuildStore, UserStore], () => listTargetGuilds(guild.id), [guild.id], lodash.isEqual);
    const [target, setTarget] = useState(() => guessTarget(guild.id, guilds, mode));
    const targetId = guilds.some(g => g.id === target) ? target : "";
    const [overrides, setOverrides] = useState<Record<string, Pick<ChannelRow, "targetId" | "include">>>({});
    const [filter, setFilter] = useState("");
    const [delay, setDelay] = useState(String(s.delayMs));
    const delayValid = delay.trim() !== "" && Number.isFinite(Number(delay)) && Number(delay) >= 250;
    const { busy, running, ready, saved, status, log, reset } = useCopyProgress(guild.id, targetId);

    const rows = useStateFromStores([ChannelStore, PermissionStore], () => targetId ? buildRows(guild.id, targetId, mode) : [], [guild.id, targetId, mode], lodash.isEqual);
    const choices = useStateFromStores([ChannelStore, PermissionStore], () => targetId ? targetChoices(targetId, mode) : [], [targetId, mode], lodash.isEqual);
    const optionsByType = useMemo(() => {
        const empty = { value: "", label: "No match" };
        return new Map(Object.keys(TYPE_LABEL).map(key => [Number(key), [empty, ...choices
            .filter(c => channelsCompatible(Number(key), c.type)).map(c => ({ value: c.id, label: c.label }))]]));
    }, [choices]);

    const resolved = useMemo(() => rows.map(row => {
        const chosen = overrides[row.id];
        const selected = chosen ? chosen.targetId : saved[row.id]?.targetId ?? row.targetId;
        const canInclude = row.readable && (s.copyThreads || (row.type !== 15 && row.type !== 16));
        const targetId = selected && optionsByType.get(row.type)?.some(option => option.value === selected) ? selected : null;
        const include = !!targetId && canInclude && (chosen?.include ?? (!!saved[row.id] || row.include));
        return { ...row, canInclude, targetId, include };
    }), [rows, overrides, saved, s.copyThreads, optionsByType]);
    const query = filter.trim().toLowerCase();
    const visible = resolved.filter(row => row.name.toLowerCase().includes(query) || row.category.toLowerCase().includes(query) || row.id.includes(query));
    const selected = resolved.filter(row => row.include).length;
    const hasProgress = Object.keys(saved).length > 0;
    const canPost = mode === "plain" || nativeAvailable;

    const setAll = (include: boolean) => setOverrides(prev => ({ ...prev, ...Object.fromEntries(
        visible.map(row => [row.id, { targetId: row.targetId, include: include && !!row.targetId && row.canInclude }])
    ) }));
    const update = (id: string, value: Pick<ChannelRow, "targetId" | "include">) => setOverrides(prev => ({ ...prev, [id]: value }));

    const pairs = getMirrorPairs();
    const mirrorOn = s.liveMirror && pairs.some(pair => pair.src === guild.id && pair.tgt === targetId);
    function toggleMirror(on: boolean) {
        if (!targetId || busy || (on && !canPost)) return;
        if (!setMirrorPair(guild.id, targetId, on)) {
            showToast("This pairing would send copied messages back to the source server.", Toasts.Type.FAILURE);
            return;
        }
        if (on) {
            settings.store.liveMirror = true;
            runner.setLive(true);
        } else if (!getMirrorPairs().length) {
            runner.setLive(false);
        }
    }

    function start() {
        if (!ready || !canPost || !delayValid || !selected || busy) return;
        void runner.start({ srcGuildId: guild.id, tgtGuildId: targetId, rows: resolved });
    }

    return (
        <Modal {...modalProps} size="lg" title={`Clone Messages: ${guild.name}`} actions={[
            { text: "Close", variant: "secondary", onClick: modalProps.onClose },
            running ? { text: "Stop current job", variant: "critical-primary", onClick: () => runner.stop() } : {
                text: hasProgress ? "Resume or sync" : "Start cloning", variant: "primary", onClick: start,
                disabled: busy || !targetId || !ready || !canPost || !delayValid || !selected,
            },
        ]}>
            <div className="vc-st-content">
                <Section title="Destination server">
                    {guilds.length ? (
                        <ToolkitSelect aria-label="Destination server" placeholder="Choose a destination server"
                            options={guilds.map(g => ({ label: g.name, value: g.id, key: g.id }))}
                            isSelected={(value: string) => value === targetId} isDisabled={busy} serialize={(value: string) => value}
                            select={(value: string) => { setTarget(value); setOverrides({}); }} />
                    ) : <p className="vc-st-muted">No other servers are available.</p>}
                    {guilds.some(g => g.id === targetId && g.owned) ? (
                        <p className="vc-st-icon-label vc-st-muted"><OwnerCrownIcon width={14} height={14} aria-hidden="true" /> You own this server.</p>
                    ) : null}
                    <p className="vc-st-muted">Matching uses name, channel type and category. Changing a saved destination starts that channel from the beginning.</p>
                </Section>

                <SendMode mode={mode} disabled={busy} />
                <Section title="Copy options">
                    <div>
                        {OPTION_SWITCHES.map(([key, title, description]) => (
                            <FormSwitch key={key} value={s[key]} disabled={busy} title={title} description={description} onChange={value => { settings.store[key] = value; }} />
                        ))}
                    </div>
                    <label>
                        <span className="vc-st-muted">Delay between messages (milliseconds)</span>
                        <ToolkitInput fullWidth type="number" min={250} value={delay} disabled={busy} error={delayValid ? undefined : "Enter at least 250 ms."}
                            onChange={value => {
                                setDelay(value);
                                const next = Number(value);
                                if (Number.isFinite(next) && next >= 250) settings.store.delayMs = next;
                            }} />
                    </label>
                </Section>

                <Section title={`Channels (${selected} selected)`}>
                    <div className="vc-st-toolbar">
                        <div className="vc-st-filter"><ToolkitInput fullWidth aria-label="Filter source channels" placeholder="Filter channels…" value={filter} onChange={setFilter} /></div>
                        <Button size="small" variant="secondary" onClick={() => setAll(true)} disabled={busy || !visible.length}>Select shown</Button>
                        <Button size="small" variant="secondary" onClick={() => setAll(false)} disabled={busy || !visible.length}>Clear shown</Button>
                    </div>
                    {visible.length ? (
                        <ul className="vc-st-list vc-st-picker" aria-label="Channel mappings" tabIndex={0}>
                            {visible.map(row => (
                                <li key={row.id} className="vc-st-picker-row">
                                    <Checkbox value={row.include} disabled={busy || !row.targetId || !row.canInclude}
                                        onChange={(_, checked) => update(row.id, { targetId: row.targetId, include: checked })} size={18}>
                                        <span className="vc-st-record-main">
                                            <strong>{row.name}</strong><span className="vc-st-pill">{TYPE_LABEL[row.type]}</span>
                                            {row.category ? <span className="vc-st-muted">{row.category}</span> : null}
                                            {!row.canInclude ? <span className="vc-st-danger">{row.readable ? "Requires thread copying" : "No history access"}</span> : null}
                                        </span>
                                    </Checkbox>
                                    <div className="vc-st-picker-target">
                                        <ToolkitSelect aria-label={`Destination for ${row.name}`} placeholder="No match" options={optionsByType.get(row.type) ?? []}
                                            isSelected={(value: string) => value === (row.targetId ?? "")} isDisabled={busy || !row.canInclude}
                                            serialize={(value: string) => value} select={(value: string) => update(row.id, { targetId: value || null, include: !!value })} />
                                    </div>
                                    {row.targetId && ((running && status[row.id]) || saved[row.id]?.targetId === row.targetId) ? (
                                        <span className="vc-st-status vc-st-muted">{(running && status[row.id]) || saved[row.id]?.text}</span>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    ) : <p className="vc-st-muted">{targetId ? "No source channels match." : "Choose a destination to match channels."}</p>}
                </Section>

                <Section title="Live clone">
                    <div>
                        <FormSwitch value={mirrorOn} onChange={toggleMirror} title="Copy new messages as they arrive"
                            description="Only channels whose history was copied are mirrored. Keep the client open."
                            disabled={busy || !targetId || (!canPost && !mirrorOn) || (!hasProgress && !mirrorOn)} />
                        <FormSwitch value={s.mirrorEdits} onChange={v => { settings.store.mirrorEdits = v; }} title="Copy edits to single-part messages" />
                        <FormSwitch value={s.mirrorDeletes} onChange={v => { settings.store.mirrorDeletes = v; }} title="Copy deletions" description="Turn this off to keep an archive." />
                    </div>
                    {mirrorOn ? <p className="vc-st-muted">Live clone for this pair is {runner.liveActive ? "active" : "paused"} in this client.</p> : null}
                    {mirrorOn && !runner.liveActive ? (
                        <Button size="small" variant="secondary" disabled={busy || !canPost} onClick={() => runner.setLive(true)}>Activate in this client</Button>
                    ) : null}
                    <ToolkitSelect aria-label="Live clone startup behavior" options={STARTUP_OPTIONS}
                        isSelected={(value: string) => value === s.startupConfirm} serialize={(value: string) => value}
                        select={(value: typeof STARTUP_OPTIONS[number]["value"]) => { settings.store.startupConfirm = value; }} />
                </Section>

                {log.length ? <ProgressLog entries={log.slice(-200)} /> : null}
                {log.length || hasProgress ? (
                    <div className="vc-st-toolbar">
                        {log.length ? <Button size="small" variant="secondary" onClick={copyProgressLog}>Copy log</Button> : null}
                        {hasProgress ? <Button size="small" variant="dangerSecondary" disabled={busy} onClick={reset}>Reset progress</Button> : null}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}

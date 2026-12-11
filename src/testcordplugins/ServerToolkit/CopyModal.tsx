/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { FormSwitch } from "@components/FormSwitch";
import type { Guild, RenderModalProps } from "@vencord/discord-types";
import { GuildStore, Modal, openModal, Select, useEffect, useRef, UserStore, useState, useStateFromStores } from "@webpack/common";

import { type LogEntry, ProgressLog, Section, ToolkitInput } from "./components";
import { type CopyOptions, runCopy } from "./copy/engine";
import { settings } from "./settings";

let activeCopy: AbortController | null = null;

export function stopCopy() {
    activeCopy?.abort();
}

export function openCopyModal(guild: Guild) {
    openModal(props => <CopyModal modalProps={props} guild={guild} />, { modalKey: "vc-st-duplicate" });
}

function CopyModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: Guild; }) {
    const ownedGuilds = useStateFromStores([GuildStore, UserStore], () => {
        const me = UserStore.getCurrentUser().id;
        return Object.values(GuildStore.getGuilds()).filter(g => g.ownerId === me && g.id !== guild.id).sort((a, b) => a.name.localeCompare(b.name));
    }, [guild.id], (before, after) => before.length === after.length && before.every((server, i) => server === after[i]));

    const [mode, setMode] = useState<"new" | "existing">("new");
    const [newName, setNewName] = useState(guild.name);
    const [existingName, setExistingName] = useState("");
    const [existingId, setExistingId] = useState(ownedGuilds[0]?.id ?? "");
    const [include, setInclude] = useState<CopyOptions["include"]>(() => {
        const s = settings.store;
        return {
            roles: s.defaultIncludeRoles,
            channels: s.defaultIncludeChannels,
            emojis: s.defaultIncludeEmojis,
            stickers: s.defaultIncludeStickers,
            webhooks: s.defaultIncludeWebhooks,
            serverSettings: s.defaultIncludeServerSettings,
            ownNickname: s.defaultIncludeOwnNickname,
            otherNicknames: false,
            bots: s.defaultIncludeBots,
        };
    });
    const [wipe, setWipe] = useState<CopyOptions["wipe"]>({ roles: false, channels: false, emojis: false, stickers: false });
    const [confirmation, setConfirmation] = useState("");
    const [running, setRunning] = useState(false);
    const [log, setLog] = useState<LogEntry[]>([]);
    const current = useRef<AbortController | null>(null);

    useEffect(() => () => {
        current.current?.abort();
        current.current = null;
    }, []);

    const existing = mode === "existing";
    const destination = ownedGuilds.find(g => g.id === existingId);
    const destructive = existing && Object.values(wipe).some(Boolean);
    const name = (existing ? existingName : newName).trim();
    const effectiveInclude = { ...include, webhooks: include.channels && include.webhooks, otherNicknames: existing && include.otherNicknames };
    const canRun = !running && (existing ? !!destination && (name.length === 0 || name.length >= 2) : name.length >= 2)
        && (!destructive || confirmation === "OVERWRITE") && (Object.values(effectiveInclude).some(Boolean) || (existing && !!name));

    async function start() {
        if (!canRun) return;
        if (activeCopy) {
            setLog([{ id: 0, text: "Another duplication is still running or stopping.", level: "warning" }]);
            return;
        }
        const controller = new AbortController();
        current.current = activeCopy = controller;
        setLog([]);
        setRunning(true);
        const s = settings.store;
        const append = (text: string, level: LogEntry["level"] = "info") => {
            if (current.current === controller) setLog(prev => [...prev, { id: prev.length, text, level }]);
        };
        try {
            await runCopy({
                source: guild,
                target: existing ? { kind: "existing", guildId: existingId, name: name || undefined } : { kind: "new", name },
                include: effectiveInclude,
                wipe,
                limits: { emojis: s.emojiCount, stickers: s.stickerCount, nicknames: s.nicknameBudgetThreshold },
                signal: controller.signal,
                onLog: append,
            });
        } catch (error) {
            if (controller.signal.aborted) append("Stopped. Changes already made were not undone.", "warning");
            else append(error instanceof Error ? error.message : "Could not duplicate the server.", "error");
        } finally {
            activeCopy = null;
            if (current.current === controller) {
                current.current = null;
                setRunning(false);
                setConfirmation("");
            }
        }
    }

    function chooseMode(next: typeof mode) {
        setMode(next);
        setConfirmation("");
    }

    const copySwitch = (key: keyof typeof include, title: string, description?: string, unavailable = false) => (
        <FormSwitch title={title} description={description} value={!unavailable && include[key]} disabled={running || unavailable}
            onChange={value => setInclude(prev => ({ ...prev, [key]: value }))} />
    );

    return (
        <Modal {...modalProps} size="lg" title={`Duplicate Server: ${guild.name}`} actions={[
            { text: "Close", variant: "secondary", onClick: () => { current.current?.abort(); modalProps.onClose(); }, disabled: running },
            running ? { text: "Stop", variant: "critical-primary", onClick: stopCopy }
                : { text: "Start duplication", variant: destructive ? "critical-primary" : "primary", onClick: start, disabled: !canRun },
        ]}>
            <div className="vc-st-content">
                <Section title="Destination">
                    <div className="vc-st-toolbar">
                        <Button size="small" variant={existing ? "secondary" : "primary"} aria-pressed={!existing} disabled={running} onClick={() => chooseMode("new")}>Create a new server</Button>
                        <Button size="small" variant={existing ? "primary" : "secondary"} aria-pressed={existing} disabled={running || !ownedGuilds.length} onClick={() => chooseMode("existing")}>Use a server I own</Button>
                    </div>
                    {existing ? (
                        <>
                            <Select options={ownedGuilds.map(g => ({ value: g.id, label: g.name }))} placeholder="Choose a destination server"
                                isSelected={(value: string) => value === destination?.id} isDisabled={running} serialize={(value: string) => value}
                                select={(value: string) => { setExistingId(value); setExistingName(""); setConfirmation(""); }} />
                            <ToolkitInput fullWidth aria-label="New name for the destination server" placeholder="New name (optional)" maxLength={100} disabled={running} value={existingName} onChange={setExistingName} />
                        </>
                    ) : (
                        <ToolkitInput fullWidth aria-label="New server name" placeholder="New server name" maxLength={100} disabled={running} value={newName} onChange={setNewName} />
                    )}
                </Section>

                <Section title="What to copy">
                    <div>
                        {copySwitch("roles", "Roles", "Copy role settings and permissions. Member assignments aren't copied.")}
                        {copySwitch("channels", "Channels and categories", "Channels with role overrides require those roles to be copied too.")}
                        {copySwitch("emojis", "Emojis")}
                        {copySwitch("stickers", "Stickers")}
                        {copySwitch("webhooks", "Webhooks", "Recreate incoming webhooks in copied channels. Their URLs will change.", !include.channels)}
                        {copySwitch("serverSettings", "Server settings", "Copy the icon, configuration, and supported banner or splash. Channel assignments require copied channels.")}
                        {copySwitch("ownNickname", "Your nickname")}
                        {existing ? copySwitch("otherNicknames", "Other members’ nicknames", "Only members loaded in both servers can be updated.") : null}
                        {copySwitch("bots", "Bot list", "Create a channel with invite links for bots loaded by your client.")}
                    </div>
                </Section>

                {existing ? (
                    <Section title="Delete items before copying">
                        <p className="vc-st-danger">These changes cannot be undone.</p>
                        <div>
                            {(["roles", "channels", "emojis", "stickers"] as const).map(key => (
                                <FormSwitch key={key} title={`Delete existing ${key}`} value={wipe[key]} disabled={running}
                                    onChange={value => { setWipe(prev => ({ ...prev, [key]: value })); setConfirmation(""); }} />
                            ))}
                        </div>
                        {destructive ? (
                            <>
                                <p>Type <strong>OVERWRITE</strong> to confirm deletion in <strong>{destination?.name ?? "the destination"}</strong>.</p>
                                <ToolkitInput fullWidth aria-label="Type OVERWRITE to confirm deletion" placeholder="OVERWRITE" disabled={running} value={confirmation} onChange={setConfirmation} />
                            </>
                        ) : null}
                    </Section>
                ) : null}

                {log.length ? <ProgressLog entries={log} /> : null}
            </div>
        </Modal>
    );
}

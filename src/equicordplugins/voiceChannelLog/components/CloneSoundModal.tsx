/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Paragraph } from "@components/Paragraph";
import { RenderModalProps } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import { GuildStore, Modal, openModal, PermissionsBits, PermissionStore, showToast, SoundboardStore, Toasts, useEffect, useRef, UserStore, useState } from "@webpack/common";

import { getCloneableSoundGuildIds, toBase64 } from "../soundHistory";
import { cl, fetchSound, getSoundName, soundActionSignal } from "../utils";

const soundboardApi: {
    uploadSound(sound: { guildId: string; name: string; sound: string; emojiName?: string; volume: number; }): Promise<void>;
} = findByPropsLazy("uploadSound", "updateSound");

function canClone(guildId: string, accountId: string) {
    const guild = GuildStore.getGuild(guildId);
    return !!guild && UserStore.getCurrentUser()?.id === accountId && (guild.ownerId === accountId ||
        (PermissionStore.getGuildPermissions({ id: guildId }) & PermissionsBits.CREATE_GUILD_EXPRESSIONS) === PermissionsBits.CREATE_GUILD_EXPRESSIONS);
}

export async function cloneSound(soundId: string, guildId: string, signal: AbortSignal) {
    const accountId = UserStore.getCurrentUser()?.id;
    if (!accountId || !canClone(guildId, accountId)) throw new Error("You need permission to create expressions in this server.");
    const bytes = await fetchSound(soundId, signal);
    signal.throwIfAborted();
    if (!canClone(guildId, accountId)) throw new Error("Your account or server permissions changed. Open the dialog again.");
    const sound = SoundboardStore.getSoundById(soundId);
    await soundboardApi.uploadSound({
        guildId,
        name: getSoundName(soundId).slice(0, 32).padEnd(2, "_"),
        sound: `data:audio/ogg;base64,${toBase64(bytes)}`,
        ...(sound?.emojiName ? { emojiName: sound.emojiName } : {}),
        volume: sound?.volume ?? 1
    });
    signal.throwIfAborted();
}

function CloneSoundModal({ soundId, modalProps }: { soundId: string; modalProps: RenderModalProps; }) {
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const controller = useRef(new AbortController());
    useEffect(() => () => controller.current.abort(), []);
    const accountId = UserStore.getCurrentUser()?.id;
    const guilds = accountId ? getCloneableSoundGuildIds(
        Object.values(GuildStore.getGuilds()), accountId, guildId => canClone(guildId, accountId)
    ) : [];
    return (
        <Modal {...modalProps} size="sm" title={`Clone ${getSoundName(soundId)}`}>
            {guilds.length ? guilds.map(guildId => (
                <Button
                    key={guildId}
                    variant="secondary"
                    className={cl("clone-guild")}
                    disabled={busy}
                    onClick={async () => {
                        if (pending.current) return;
                        pending.current = true;
                        setBusy(true);
                        try {
                            const signal = AbortSignal.any([soundActionSignal(), controller.current.signal]);
                            await cloneSound(soundId, guildId, signal);
                            showToast(`Sound added to ${GuildStore.getGuild(guildId)?.name ?? "the server"}`, Toasts.Type.SUCCESS);
                            modalProps.onClose();
                        } catch (error) {
                            if (controller.current.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
                            const serverMessage = (error as { body?: { message?: string; }; })?.body?.message;
                            showToast(serverMessage || (error instanceof Error ? error.message : "Failed to clone sound."), Toasts.Type.FAILURE);
                        } finally {
                            pending.current = false;
                            if (!controller.current.signal.aborted) setBusy(false);
                        }
                    }}
                >
                    {GuildStore.getGuild(guildId)?.name ?? guildId}
                </Button>
            )) : <Paragraph>You need a server where you can create expressions.</Paragraph>}
        </Modal>
    );
}

export function openCloneSoundModal(soundId: string) {
    openModal(props => <CloneSoundModal soundId={soundId} modalProps={props} />);
}

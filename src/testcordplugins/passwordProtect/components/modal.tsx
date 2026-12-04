/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { Button, React, Text, TextInput, useState } from "@webpack/common";

export enum ModalType { Lock = "Set Password", Unlock = "Remove Protection", Access = "Unlock Chat" }
interface Props {
    channelId: string;
    type: ModalType;
    callback: (password: string) => Promise<void>;
    modalProps: RenderModalProps;
}

export function PasswordModal({ type, callback, modalProps }: Props) {
    const [password, setPassword] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (busy) return;
        if (!password) return setError("Enter a password.");
        if (type === ModalType.Lock && password !== confirmation) return setError("Passwords do not match.");
        setBusy(true);
        try {
            await callback(password);
            setPassword("");
            setConfirmation("");
            modalProps.onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : "Unable to update protection. Nothing has been reset.");
        } finally { setBusy(false); }
    }
    return (
        <ModalRoot {...modalProps}>
            <form onSubmit={submit}>
                <ModalHeader><Text variant="heading-lg/semibold">{type}</Text><ModalCloseButton onClick={modalProps.onClose} /></ModalHeader>
                <ModalContent>
                    <Text>Local privacy screen only. This does not encrypt messages or secure your Discord account.</Text>
                    <TextInput type="password" aria-label="Password" autoComplete="off" autoFocus maxLength={1024} value={password} onChange={setPassword} disabled={busy} />
                    {type === ModalType.Lock && <TextInput type="password" aria-label="Confirm password" autoComplete="off" maxLength={1024} value={confirmation} onChange={setConfirmation} disabled={busy} />}
                    {error && <Text color="text-danger" role="alert">{error}</Text>}
                </ModalContent>
                <ModalFooter><Button type="submit" disabled={busy}>{busy ? "Please wait…" : type}</Button><Button onClick={modalProps.onClose} look={Button.Looks.LINK}>Cancel</Button></ModalFooter>
            </form>
        </ModalRoot>
    );
}

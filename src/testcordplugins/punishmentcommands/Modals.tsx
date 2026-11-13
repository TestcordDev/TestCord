/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal, type RenderModalProps } from "@utils/modal";
import { Forms, showToast, TextInput, Toasts, useState } from "@webpack/common";

interface Props {
    username: string;
    presetDuration?: string;
    onSubmit: (duration: string, reason: string) => Promise<void>;
}

function PunishModal({ modalProps, username, presetDuration, onSubmit }: Props & { modalProps: RenderModalProps; }) {
    const [duration, setDuration] = useState(presetDuration ?? "");
    const [reason, setReason] = useState("");
    const [sending, setSending] = useState(false);
    const trimmedDuration = presetDuration ?? duration.trim();

    return (
        <ModalRoot {...modalProps} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Forms.FormText>Mute {username}</Forms.FormText>
            </ModalHeader>
            <ModalContent>
                <Flex flexDirection="column">
                    {!presetDuration && (
                        <TextInput
                            placeholder="Duration, for example 2h"
                            value={duration}
                            onChange={setDuration}
                        />
                    )}
                    <TextInput
                        placeholder="Reason (optional)"
                        value={reason}
                        onChange={setReason}
                    />
                </Flex>
            </ModalContent>
            <ModalFooter>
                <Flex justifyContent="flex-end">
                    <Button
                        variant="primary"
                        disabled={sending || !trimmedDuration}
                        onClick={async () => {
                            setSending(true);
                            try {
                                await onSubmit(trimmedDuration, reason);
                                modalProps.onClose();
                            } catch (e) {
                                showToast(e instanceof Error ? e.message : "Failed to send punishment command", Toasts.Type.FAILURE);
                            } finally {
                                setSending(false);
                            }
                        }}
                    >
                        Send
                    </Button>
                </Flex>
            </ModalFooter>
        </ModalRoot>
    );
}

export function openPunishModal(props: Props) {
    openModal(modalProps => (
        <ErrorBoundary>
            <PunishModal {...props} modalProps={modalProps} />
        </ErrorBoundary>
    ));
}

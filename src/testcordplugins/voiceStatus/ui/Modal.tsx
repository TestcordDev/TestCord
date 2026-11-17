/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalRoot, ModalSize, openModal, type RenderModalProps } from "@utils/modal";

import { isLeader, toggleEnabled, useEngine } from "../engine";
import { getData } from "../store";
import { cl, Toggle } from "./common";
import { Panel } from "./Panel";

export function openVoiceStatus() {
    openModal(props => <VoiceStatusModal modalProps={props} />);
}

function VoiceStatusModal({ modalProps }: { modalProps: RenderModalProps; }) {
    useEngine();
    const d = getData();
    return (
        <ModalRoot {...modalProps} size={ModalSize.MEDIUM} className={cl("modal")}>
            <div className={cl("modal-head")}>
                <div className={cl("logo")}>💬</div>
                <div className={cl("modal-title")}>
                    <h2>Voice Status</h2>
                    <span className={cl("muted")}>{d.enabled ? (isLeader() ? "Protection active" : "Managed by another window") : "Plugin disabled"}</span>
                </div>
                <span className={cl("spacer")} />
                <Toggle value={d.enabled} onChange={toggleEnabled} title="Enable or disable plugin" />
                <ModalCloseButton onClick={modalProps.onClose} />
            </div>
            <ModalContent className={cl("modal-content")}>
                <Panel />
            </ModalContent>
        </ModalRoot>
    );
}

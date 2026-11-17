/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";

import { Manager } from "./Manager";

export function openManager() {
    openModal(p => (
        <ModalRoot {...p} size={ModalSize.LARGE}>
            <ModalHeader>
                <h2 className="uwl-title">uwulock</h2>
                <ModalCloseButton onClick={p.onClose} />
            </ModalHeader>
            <ModalContent>
                <Manager />
            </ModalContent>
        </ModalRoot>
    ));
}

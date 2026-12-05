/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as t from "@vencord/discord-types";
import { filters, findByCodeLazy, mapMangledModuleLazy } from "@webpack";

export const Modal: t.Modal = findByCodeLazy("leadingLayout:", "actions:", ".message");

export {
    /** @deprecated Use the ConfirmModal from "@components/ConfirmModal" instead */
    ConfirmModal
} from "@components/ConfirmModal";

// Modal key: "Media Viewer Modal"
export const openMediaModal: (props: t.MediaModalProps) => void = findByCodeLazy("hasMediaOptions", "shouldHideMediaOptions");

const ModalAPI: t.ModalAPI = mapMangledModuleLazy(".modalKey?", {
    openModalLazy: filters.byCode(".modalKey?"),
    openModal: filters.byCode(",instant:"),
    closeModal: filters.byCode(".onCloseCallback()"),
    closeAllModals: filters.byCode(".getState();for", " in ")
});

const ModalsStoreAPI = mapMangledModuleLazy(".modalKey?", {
    useModalsStore: filters.byProps("getState", "setState")
}) as {
    useModalsStore?: {
        getState(): Record<string, Array<{ key?: string; }>>;
    };
};

export const { openModalLazy, openModal, closeModal } = ModalAPI;

export function closeAllModals(): void {
    const state = ModalsStoreAPI.useModalsStore?.getState?.();
    if (state && typeof ModalAPI.closeModal === "function") {
        for (const contextKey in state) {
            const modals = state[contextKey];
            if (!Array.isArray(modals)) continue;
            for (const modal of [...modals]) {
                if (modal?.key) ModalAPI.closeModal(modal.key, contextKey);
            }
        }
        return;
    }
    try {
        ModalAPI.closeAllModals();
    } catch {
        (ModalAPI.closeAllModals as unknown as (excluded?: Set<string>) => void)(new Set());
    }
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeModal, openModal } from "@webpack/common";

import { ExporterModal, type OpenOptions } from "./ExporterModal";

let currentKey: string | null = null;

export function closeExporter() {
    if (!currentKey) return;
    try { closeModal(currentKey); } catch { /* already gone */ }
    currentKey = null;
}

/**
 * Always safe to call. The previous version kept an `isModalOpen` flag that was only reset by
 * the modal's own Close button, so closing with Esc / a backdrop click left it stuck on `true`
 * and the exporter could never be opened again. There is no flag any more: an existing window
 * is replaced, and the registry is cleared from the modal's unmount.
 */
export function openExporter(init?: OpenOptions) {
    closeExporter();
    const key: string = openModal((props: any) => (
        <ExporterModal
            modalProps={props}
            init={init}
            onGone={() => { if (currentKey === key) currentKey = null; }}
        />
    ));
    currentKey = key;
}

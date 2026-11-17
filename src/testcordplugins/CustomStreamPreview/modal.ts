/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeModal, ModalCloseButton as ModalCloseButtonRaw, ModalContent as ModalContentRaw, ModalFooter as ModalFooterRaw, ModalHeader as ModalHeaderRaw, ModalRoot as ModalRootRaw, ModalSize, openModal } from "@utils/modal";
import type { React } from "@webpack/common";

// The low-level Modal* components in @utils/modal are deprecated and typed `never`
// to push migration; at runtime they still resolve to the real components. Re-type
// them as renderable components so the modals compile without changing behavior.
export const ModalRoot = ModalRootRaw as unknown as React.ComponentType<any>;
export const ModalHeader = ModalHeaderRaw as unknown as React.ComponentType<any>;
export const ModalContent = ModalContentRaw as unknown as React.ComponentType<any>;
export const ModalFooter = ModalFooterRaw as unknown as React.ComponentType<any>;
export const ModalCloseButton = ModalCloseButtonRaw as unknown as React.ComponentType<any>;

export { closeModal, ModalSize, openModal };

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openModalLazy } from "@utils/modal";

import { removePassword } from "../data";
import { ModalType, PasswordModal } from "./modal";

export async function openUnlockModal(channelId: string) {
    await openModalLazy(async () => modalProps => <PasswordModal modalProps={modalProps} channelId={channelId} type={ModalType.Unlock} callback={password => removePassword(channelId, password)} />);
}

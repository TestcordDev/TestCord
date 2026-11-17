/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { openUI, playSound } from "../notify";
import { Btn, cl } from "./common";

export function SettingsActions() {
    return (
        <div className={cl("btnrow")} style={{ marginTop: 8 }}>
            <Btn kind="primary" onClick={() => openUI()}>Open Panel</Btn>
            <Btn onClick={() => playSound(true)}>Test Sound</Btn>
        </div>
    );
}

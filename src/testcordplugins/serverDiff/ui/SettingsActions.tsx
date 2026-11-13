/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { scan } from "../engine";
import { openUI, playSound, showBanner } from "../notify";
import { Btn, cl } from "./common";

export function SettingsActions() {
    return (
        <div className={cl("btnrow")} style={{ marginTop: 8 }}>
            <Btn kind="primary" onClick={() => openUI()}>Open ServerDiff</Btn>
            <Btn onClick={() => void scan("manual")}>Scan all servers</Btn>
            <Btn onClick={() => playSound("info", true)}>Test sound</Btn>
            <Btn onClick={() => playSound("danger", true)}>Test critical sound</Btn>
            <Btn onClick={() => showBanner({
                title: "ServerDiff: Sample Banner",
                lines: ['Deleted #general from "General"', "Permissions for @everyone in #admin: ✓2"],
                severity: "warn", persistent: false,
                actions: [{ label: "Open", primary: true, onClick: () => openUI() }]
            })}>Test banner</Btn>
        </div>
    );
}

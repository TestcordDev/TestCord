/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { useEffect, useState } from "@webpack/common";

import { openControlPanel } from "./ControlPanel";
import { CalendarIcon } from "./Icons";

export let isScheduleModeEnabled = false;

const updaters = new Set<(value: boolean) => void>();

export function setScheduleModeEnabled(value: boolean): void {
    isScheduleModeEnabled = value;
    updaters.forEach(updater => updater(value));
}

export const ScheduledMessagesButton: ChatBarButtonFactory = ({ isMainChat }) => {
    const [enabled, setEnabled] = useState(isScheduleModeEnabled);

    useEffect(() => {
        updaters.add(setEnabled);
        return () => { updaters.delete(setEnabled); };
    }, []);

    if (!isMainChat) return null;

    return (
        <ChatBarButton
            tooltip={enabled
                ? "Schedule mode ON — the next message gets scheduled instead of sent. Right-click to open the panel."
                : "Schedule the next message instead of sending it. Right-click to open the panel."}
            onClick={() => setScheduleModeEnabled(!enabled)}
            onContextMenu={event => {
                event.preventDefault();
                openControlPanel();
            }}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <CalendarIcon color={enabled ? "var(--status-positive)" : undefined} />
        </ChatBarButton>
    );
};

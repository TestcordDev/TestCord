/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelToolbarButton, HeaderBarButton } from "@api/HeaderBar";

import { useCaptureStatus } from "./capture";
import { StreamPreviewIcon, StreamPreviewRecIcon } from "./Icons";
import { openQuickMenu } from "./menus";
import { openPluginMenu } from "./PluginMenu";
import { settings } from "./settings";

function useButtonState() {
    const s = settings.use(["showHeaderButton", "headerButtonLocation", "paused"]);
    const status = useCaptureStatus();

    const n = status.sessions.length;
    const recording = !s.paused && n > 0;
    const tooltip = s.paused
        ? "Stream Previews (Paused)"
        : recording
            ? `Stream Previews: Recording (${n})`
            : "Stream Previews";

    return {
        show: !!s.showHeaderButton,
        location: (s.headerButtonLocation as string) ?? "headerbar",
        icon: recording ? StreamPreviewRecIcon : StreamPreviewIcon,
        tooltip
    };
}

/** Window title bar button. Left-click opens the plugin menu, right-click opens quick actions. */
export function HeaderBarEntry() {
    const st = useButtonState();
    if (!st.show || st.location !== "headerbar") return null;
    return (
        <HeaderBarButton
            icon={st.icon}
            tooltip={st.tooltip}
            onClick={() => openPluginMenu("overview")}
            onContextMenu={openQuickMenu}
        />
    );
}

/** Channel toolbar button (when selected in settings). */
export function ChannelToolbarEntry() {
    const st = useButtonState();
    if (!st.show || st.location !== "channeltoolbar") return null;
    return (
        <ChannelToolbarButton
            icon={st.icon}
            tooltip={st.tooltip}
            onClick={() => openPluginMenu("overview")}
            onContextMenu={openQuickMenu}
        />
    );
}

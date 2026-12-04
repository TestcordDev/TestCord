/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, HeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { IconProps, OptionType, PluginNative } from "@utils/types";
import { NavigationRouter } from "@webpack/common";

const Native = IS_DISCORD_DESKTOP
    ? VencordNative.pluginHelpers.OldTitleBar as PluginNative<typeof import("./native")>
    : null;
const settings = definePluginSettings({
    minimizeButton: {
        type: OptionType.BOOLEAN,
        description: "Show a minimize button.",
        default: true,
        onChange: syncButtons
    },
    maximizeButton: { type: OptionType.BOOLEAN, description: "Show a maximize or restore button.", default: true, onChange: syncButtons },
    closeButton: { type: OptionType.BOOLEAN, description: "Show a close button.", default: true, onChange: syncButtons },
    reloadButton: { type: OptionType.BOOLEAN, description: "Show a reload button.", default: true, onChange: syncButtons },
    copyHistoryButtons: { type: OptionType.BOOLEAN, description: "Show back and forward navigation buttons.", default: true, onChange: syncButtons }
});

const buttonSettings = ["minimizeButton", "maximizeButton", "closeButton", "reloadButton", "copyHistoryButtons"] as const;
type ButtonSetting = typeof buttonSettings[number];

function Glyph({ height = 18, width = 18, className, kind }: IconProps & { kind: string; }) {
    const paths: Record<string, string> = {
        minimize: "M4 12h16",
        maximize: "M5 5h14v14H5z",
        close: "M5 5l14 14M19 5 5 19",
        reload: "M20 11a8 8 0 1 0 2 5M20 4v7h-7",
        back: "M19 12H5m7 7-7-7 7-7",
        forward: "M5 12h14m-7-7 7 7-7 7"
    };
    return <svg width={width} height={height} className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d={paths[kind]} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function renderButton(setting: ButtonSetting, kind: string, label: string, onClick: () => void) {
    if (!settings.store[setting]) return;
    const id = `OldTitleBar.${setting}`;
    addHeaderBarButton(id, () => <HeaderBarButton icon={props => <Glyph {...props} kind={kind} />} tooltip={label} aria-label={label} onClick={onClick} />);
}

function syncButtons() {
    for (const setting of buttonSettings) removeHeaderBarButton(`OldTitleBar.${setting}`);
    if (!Native) return;
    renderButton("minimizeButton", "minimize", "Minimize window", () => void Native.minimizeWindow());
    renderButton("maximizeButton", "maximize", "Maximize or restore window", () => void Native.maximizeWindow());
    renderButton("closeButton", "close", "Close window", () => void Native.closeWindow());
    renderButton("reloadButton", "reload", "Reload Discord", () => window.location.reload());
    renderButton("copyHistoryButtons", "back", "Go back", () => NavigationRouter.back());
    if (settings.store.copyHistoryButtons) {
        addHeaderBarButton("OldTitleBar.forwardButton", () => <HeaderBarButton icon={props => <Glyph {...props} kind="forward" />} tooltip="Go forward" aria-label="Go forward" onClick={() => NavigationRouter.forward()} />);
    } else removeHeaderBarButton("OldTitleBar.forwardButton");
}

export default definePlugin({
    name: "OldTitleBar",
    description: "Adds legacy window and navigation controls to Discord's header bar.",
    authors: [{ name: "DevilBro", id: 278543574059057154n }],
    tags: ["Appearance", "Utility"],
    dependencies: ["HeaderBarAPI"],
    settings,
    start: syncButtons,
    stop() {
        for (const setting of buttonSettings) removeHeaderBarButton(`OldTitleBar.${setting}`);
        removeHeaderBarButton("OldTitleBar.forwardButton");
    }
});

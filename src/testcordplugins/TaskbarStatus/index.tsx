/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getUserSettingLazy } from "@api/UserSettings";
import { IS_WINDOWS } from "@utils/constants";
import definePlugin, { PluginNative } from "@utils/types";
import { UserSettingsProtoStore } from "@webpack/common";

import type { Status } from "./merge";

const Native = IS_DISCORD_DESKTOP ? VencordNative.pluginHelpers.TaskbarStatus as PluginNative<typeof import("./native")> : undefined;
const StatusSettings = getUserSettingLazy<Status>("status", "status")!;

let lastStatus: Status | null = null;
let generation = 0;

function onSettingsChange() {
    const status = StatusSettings.getSetting();
    if (!status || status === lastStatus) return;
    lastStatus = status;
    if (IS_WINDOWS) void Native?.update(status).catch(error => console.warn("Taskbar status update failed", error));
}

export default definePlugin({
    name: "TaskbarStatus",
    description: "Change your status from the Windows taskbar: buttons in the hover preview and tasks in the right-click jump list",
    authors: [{ name: "yusufaf", id: 0n }],
    tags: ["Utility"],
    enabledByDefault: false,
    dependencies: ["UserSettingsAPI"],
    async setStatus(status: Status) {
        await StatusSettings.updateSetting(status);
        lastStatus = status;
        if (IS_WINDOWS) void Native?.update(status).catch(error => console.warn("Taskbar status update failed", error));
    },

    async start() {
        if (!IS_WINDOWS || !Native) return;
        const currentGeneration = ++generation;
        const initial = StatusSettings.getSetting();
        lastStatus = initial ?? null;
        UserSettingsProtoStore.addChangeListener(onSettingsChange);
        try {
            const pending = await Native.start(initial ?? "online");
            if (currentGeneration === generation && pending && pending !== initial) await this.setStatus(pending);
        } catch (error) {
            UserSettingsProtoStore.removeChangeListener(onSettingsChange);
            console.warn("Taskbar status initialization failed", error);
        }
    },

    stop() {
        generation++;
        if (!IS_WINDOWS || !Native) return;
        UserSettingsProtoStore.removeChangeListener(onSettingsChange);
        void Native.stop().catch(error => console.warn("Taskbar status cleanup failed", error));
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { openUserProfile } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { React } from "@webpack/common";

import { BannerHandlers, destroyBanner, ensureBanner, renderBanner } from "./banner";
import * as core from "./core";
import { WatchPanel } from "./panel";
import { disposeSound, playAlertSound } from "./sound";

const settings = definePluginSettings({
    watchIds: {
        type: OptionType.STRING,
        description: "User IDs to watch, separated by spaces, commas, or newlines (mentions like <@id> also work).",
        default: "",
        onChange: () => core.settingsChanged()
    },
    intervalMinutes: {
        type: OptionType.NUMBER,
        description: "Check interval in minutes (minimum 5).",
        default: 15,
        onChange: () => core.settingsChanged()
    },
    playSound: {
        type: OptionType.BOOLEAN,
        description: "Play a short alert sound when a watched user is detected.",
        default: true
    },
    soundVolume: {
        type: OptionType.NUMBER,
        description: "Alert sound volume from 0 to 100.",
        default: 60
    },
    desktopNotification: {
        type: OptionType.BOOLEAN,
        description: "Also send a desktop notification when detected. The in-app banner always stays visible until confirmed.",
        default: true
    },
    panel: {
        type: OptionType.COMPONENT,
        component: () => <WatchPanel onTestSound={testSound} onShowBanner={forceBanner} />
    }
});

const bannerHandlers: BannerHandlers = {
    onOpenProfile: id => { void Promise.resolve(openUserProfile(id)).catch(() => { }); },
    onConfirm: id => core.confirm(id),
    onConfirmAll: () => core.confirmAll()
};

let unsubscribe: (() => void) | null = null;
let ensureTimer: ReturnType<typeof setInterval> | null = null;
let lastSignature = "";

function syncBanner(force = false) {
    const pending = [...core.state.pending.values()].sort((a, b) => a.detectedAt - b.detectedAt);
    const signature = pending.map(p => p.id).join(",");
    if (!force && signature === lastSignature) {
        ensureBanner();
        return;
    }
    lastSignature = signature;
    renderBanner(
        pending.map(p => ({
            id: p.id,
            name: core.displayName(p.id),
            detectedAt: p.detectedAt,
            avatarUrl: core.avatarUrl(p.id, p.avatar)
        })),
        bannerHandlers
    );
}

function forceBanner() {
    syncBanner(true);
}

function testSound() {
    playAlertSound(Number(settings.store.soundVolume));
}

function desktopNotify(alerts: core.PendingAlert[]) {
    try {
        if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
        new Notification("TestCord: Watched user detected", {
            body: alerts.map(a => core.displayName(a.id)).join(", "),
            silent: true
        });
    } catch { /* notifications are best-effort */ }
}

function onAlert(alerts: core.PendingAlert[], restored: boolean) {
    syncBanner(true);
    if (settings.store.playSound) playAlertSound(Number(settings.store.soundVolume));
    if (!restored && settings.store.desktopNotification) desktopNotify(alerts);
}

export default definePlugin({
    id: "TestcordWatch",
    name: "TestcordWatch",
    description: "Watches specified users and alerts you with a sound and confirmation banner when they get the TestCord User badge.",
    authors: [TestcordDevs.dsghwww_41599],
    tags: ["Utility"],
    settings,

    flux: {
        CONNECTION_OPEN() {
            void core.refreshAccount();
        }
    },

    start() {
        core.configure(() => ({
            watchIds: settings.store.watchIds,
            intervalMinutes: settings.store.intervalMinutes
        }));
        core.setHandlers({ onAlert });
        unsubscribe = core.subscribe(() => syncBanner());
        ensureTimer = setInterval(ensureBanner, 5000);
        void core.start().catch(e => console.error("[TestcordWatch] start failed", e));
    },

    stop() {
        unsubscribe?.();
        unsubscribe = null;
        if (ensureTimer) { clearInterval(ensureTimer); ensureTimer = null; }
        core.setHandlers({});
        core.dispose();
        destroyBanner();
        disposeSound();
        lastSignature = "";
    }
});

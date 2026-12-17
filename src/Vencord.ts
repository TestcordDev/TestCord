/*!
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

// DO NOT REMOVE UNLESS YOU WISH TO FACE THE WRATH OF THE CIRCULAR DEPENDENCY DEMON!!!!!!!
import "~plugins";

import avivFixesStyles from "./avivFixes.css?managed";
import fixWeirdAppRegionBugStyles from "./fixWeirdAppRegionBug.css?managed";
import nativeTitleBarStyles from "./nativeTitleBar.css?managed";
import scrollerCompositingStyles from "./scrollerCompositing.css?managed";

export * as Api from "./api";
export * as Plugins from "./api/PluginManager";
export * as Components from "./components";
export * as Util from "./utils";
export * as Updater from "./utils/updater";
export * as Webpack from "./webpack";
export * as WebpackPatcher from "./webpack/patchWebpack";
export { PlainSettings, Settings };

import { enableStyle, initStyles, setStyleClassNames } from "@api/Styles";
import { openSettingsTabModal, UpdaterTab } from "@components/settings";
import { openUpdateAvailableModal } from "@components/UpdateAvailableModal";
import { debounce } from "@shared/debounce";
import { StartAt } from "@utils/types";
import { SettingsRouter } from "@webpack/common";

import { _initDevtoolsCommitDefer } from "./api/ContextMenu";
import { get as dsGet } from "./api/DataStore";
import { popNotice, showNotice } from "./api/Notices";
import { showNotification } from "./api/Notifications";
import { PatchVersioning } from "./api/PatchVersioning";
import { initPluginManager, PMLogger, startAllPlugins } from "./api/PluginManager";
import { PlainSettings, Settings, SettingsStore } from "./api/Settings";
import { areLocalSettingsDirty, getCloudSettings, getCloudSyncDirection, markLocalSettingsDirty, putCloudSettings, shouldCloudSync } from "./api/SettingsSync/cloudSync";
import { relaunch } from "./utils/native";
import { runAfterFirstRender } from "./utils/startup";
import { changes, checkForUpdates, forceUpdate, hasDiverged, isOutdated as getIsOutdated, update, UpdateLogger } from "./utils/updater";
import { filters, mapMangledCssClasses, onceReady, waitFor } from "./webpack";
import { patches } from "./webpack/patchWebpack";

if (typeof __DEV__ === "undefined") {
    try {
        Object.defineProperty(globalThis, "__DEV__", {
            value: false,
            writable: true,
            configurable: true,
            enumerable: false
        });
    } catch {
        globalThis.__DEV__ = false;
    }
}

if (IS_REPORTER) {
    require("./debug/runReporter");
}

async function syncSettings() {
    const hasCloudAuth = await dsGet("Vencord_cloudSecret");
    if (!hasCloudAuth) {
        if (Settings.cloud.authenticated) {
            // User switched to an account that isn't connected to cloud
            showNotification({
                title: "Cloud Settings",
                body: "Cloud sync was disabled because this account isn't connected to the cloud App. You can enable it again by connecting this account in Cloud Settings. (note: it will store your preferences separately)",
                color: "var(--yellow-360)",
                onClick: () => SettingsRouter.openUserSettings("testcord_cloud_panel")
            });
            // Disable cloud sync globally
            Settings.cloud.authenticated = false;
        }
        return;
    }

    // pre-check for local shared settings
    if (
        Settings.cloud.authenticated &&
        !hasCloudAuth // this has been enabled due to local settings share or some other bug
    ) {
        // show a notification letting them know and tell them how to fix it
        showNotification({
            title: "Cloud Integrations",
            body: "We've noticed you have cloud integrations enabled in another client! Due to limitations, you will " +
                "need to re-authenticate to continue using them. Click here to go to the settings page to do so!",
            color: "var(--yellow-360)",
            onClick: () => SettingsRouter.openUserSettings("testcord_cloud_panel"),
            noPersist: true
        });
        return;
    }

    if (
        Settings.cloud.settingsSync && // if it's enabled
        Settings.cloud.authenticated && // if cloud integrations are enabled
        getCloudSyncDirection() !== "manual" // if we're not in manual mode
    ) {
        if (areLocalSettingsDirty() && shouldCloudSync("push")) {
            await putCloudSettings();
        } else if (shouldCloudSync("pull") && await getCloudSettings(false)) { // if we synchronized something (false means no sync)
            // we show a notification here instead of allowing getCloudSettings() to show one to declutter the amount of
            // potential notifications that might occur. getCloudSettings() will always send a notification regardless if
            // there was an error to notify the user, but besides that we only want to show one notification instead of all
            // of the possible ones it has (such as when your settings are newer).
            showNotification({
                title: "Cloud Settings",
                body: "Your settings have been updated! Click here to restart to fully apply changes!",
                color: "var(--green-360)",
                onClick: relaunch
            });
        }
    }

    const saveSettingsOnFrequentAction = debounce(async () => {
        if (Settings.cloud.settingsSync && Settings.cloud.authenticated && shouldCloudSync("push")) {
            await putCloudSettings();
        }
    }, 60_000);

    SettingsStore.addGlobalChangeListener(() => {
        markLocalSettingsDirty();
        saveSettingsOnFrequentAction();
    });
}

let notifiedForUpdatesThisSession = false;

async function runUpdateCheck() {
    if (IS_UPDATER_DISABLED) return;

    const notifyUpdaterIssue = (title: string, body: string) => {
        if (notifiedForUpdatesThisSession) return;
        notifiedForUpdatesThisSession = true;

        showNotification({
            title,
            body,
            permanent: true,
            noPersist: true,
            onClick: () => openSettingsTabModal(UpdaterTab!)
        });
    };

    try {
        const isOutdated = await checkForUpdates();
        if (!isOutdated) return;

        if (Settings.autoUpdate) {
            // only claim success when the rebuild actually happened. update()
            // returns false when it refused to touch the working tree
            // (diverged) or the build failed.
            try {
                const updated = await update();
                if (!updated) {
                    UpdateLogger.error("Automatic update did not complete; leaving the local copy untouched");
                    notifyUpdaterIssue(
                        "TestCord auto-update paused",
                        "Local changes prevented automatic updating. Click to review in Updater settings."
                    );
                    return;
                }
            } catch (err) {
                UpdateLogger.error("Automatic update failed", err);
                notifyUpdaterIssue(
                    "TestCord auto-update failed",
                    "Click to view error details in Updater settings."
                );
                return;
            }

            if (Settings.autoUpdateNotification) {
                if (notifiedForUpdatesThisSession) return;
                notifiedForUpdatesThisSession = true;

                openUpdateAvailableModal({
                    commits: changes,
                    title: "TestCord has updated!",
                    confirmText: "View Updates",
                    onConfirm: () => openSettingsTabModal(UpdaterTab!),
                    onUpdate: relaunch,
                    updateText: "Restart"
                });
            }
            return;
        }

        if (notifiedForUpdatesThisSession) return;
        notifiedForUpdatesThisSession = true;

        openUpdateAvailableModal({
            commits: changes,
            title: "A TestCord update is available!",
            confirmText: "View Updates",
            onConfirm: () => openSettingsTabModal(UpdaterTab!),
            onUpdate: async () => {
                try {
                    // don't relaunch on a declined or failed update
                    if (await update()) {
                        relaunch();
                        return;
                    }
                    showNotice(
                        "Local changes prevented Testcord from updating automatically.",
                        "View Updates",
                        () => {
                            popNotice();
                            openSettingsTabModal(UpdaterTab!);
                        }
                    );
                } catch (err) {
                    UpdateLogger.error("Failed to update Testcord", err);
                    showNotice(
                        "Failed to update Testcord. Check Updater settings for details.",
                        "View Updates",
                        () => {
                            popNotice();
                            openSettingsTabModal(UpdaterTab!);
                        }
                    );
                }
            }
        });
    } catch (err) {
        UpdateLogger.error("Failed to check for updates", err);
    }
}

function initTrayIpc() {
    if (IS_WEB || IS_UPDATER_DISABLED) return;

    VencordNative.tray.onCheckUpdates(async () => {
        try {
            const isOutdated = await checkForUpdates();

            if (isOutdated) {
                showNotice("A Testcord update is available!", "View Update", () => openSettingsTabModal(UpdaterTab!));
            } else {
                showNotice("No updates available, you're on the latest version!", "OK", popNotice);
            }
        } catch (err) {
            UpdateLogger.error("Failed to check for updates from tray", err);
            showNotice("Failed to check for updates, check the console for more info", "OK", popNotice);
        }
    });

    VencordNative.tray.onRepair(async () => {
        try {
            await checkForUpdates();
            if (hasDiverged() && !confirm("Your local copy has changes that aren't on the remote. Discard local changes and repair Testcord?")) {
                openSettingsTabModal(UpdaterTab!);
                return;
            }
            if (await forceUpdate()) relaunch();
        } catch (err) {
            UpdateLogger.error("Failed to repair Testcord", err);
            showNotice("Failed to repair Testcord, check the console for more info", "OK", popNotice);
        }
    });

    VencordNative.tray.setUpdateState(getIsOutdated);
}

async function init() {
    await onceReady;
    startAllPlugins(StartAt.WebpackReady);

    runAfterFirstRender(() => {
        void syncSettings();
    }, { delayMs: 800, fallbackMs: 12_000 });

    if (!IS_DEV && !IS_WEB && !IS_UPDATER_DISABLED) {
        runAfterFirstRender(() => {
            void runUpdateCheck();
        }, { delayMs: 2000, fallbackMs: 15_000 });

        // Poll every 30 minutes and check Settings.autoUpdate dynamically so
        // enabling auto-update in settings takes effect without a restart.
        setInterval(() => {
            if (Settings.autoUpdate) void runUpdateCheck();
        }, 1000 * 60 * 30); // 30 minutes
    }

    if (IS_DEV) {
        const pendingPatches = patches.filter(p => !p.all && p.predicate?.() !== false);
        if (pendingPatches.length)
            PMLogger.warn(
                "Webpack has finished initialising, but some patches haven't been applied yet.",
                "This might be expected since some Modules are lazy loaded, but please verify",
                "that all plugins are working as intended.",
                "You are seeing this warning because this is a Development build of TestCord.",
                "\nThe following patches have not been applied:",
                "\n\n" + pendingPatches.map(p => `${p.plugin}: ${p.find}`).join("\n")
            );
    }

    // Initialise patch versioning so that codeChanged entries are recorded
    // when Discord updates the underlying code for a patched module.
    void PatchVersioning.init();

    // Defer non-critical IPC init to not block the critical startup path
    setTimeout(initTrayIpc, 0);
}

_initDevtoolsCommitDefer();
initPluginManager();

if (!IS_DEV) {
    window.onerror = (message, source, lineno, colno, error) => {
        const msg = String(message);
        if (msg.includes("startsWith") || msg.includes("Cannot read properties") || msg.includes("__DEV__")) return true;
    };
    window.addEventListener("unhandledrejection", e => {
        const { reason } = e;
        if (reason?.message?.includes?.("startsWith")) e.preventDefault();
    });
}

function initNotificationSafeguard() {
    if (typeof window === "undefined") return;

    if (window.Notification && !(window.Notification as any)._safePatched) {
        const OrigNotification = window.Notification;
        const SafeNotification = function (title: string, options?: NotificationOptions) {
            const safeTitle = typeof title === "string" ? title : (title == null ? "" : String(title));
            const safeOptions = options ? { ...options } : {};
            if ("body" in safeOptions) {
                safeOptions.body = typeof safeOptions.body === "string" ? safeOptions.body : (safeOptions.body == null ? "" : String(safeOptions.body));
            }
            return new OrigNotification(safeTitle, safeOptions);
        } as any;
        SafeNotification.prototype = OrigNotification.prototype;
        SafeNotification.permission = OrigNotification.permission;
        SafeNotification.requestPermission = OrigNotification.requestPermission ? OrigNotification.requestPermission.bind(OrigNotification) : undefined;
        SafeNotification._safePatched = true;
        try {
            window.Notification = SafeNotification;
        } catch {}
    }

    const patchDiscordNative = () => {
        try {
            const dn = (window as any).DiscordNative;
            if (dn?.notifications?.sendNotification && !dn.notifications._safePatched) {
                const origSend = dn.notifications.sendNotification.bind(dn.notifications);
                dn.notifications.sendNotification = function (opts: any, ...rest: any[]) {
                    if (opts && typeof opts === "object") {
                        if ("title" in opts && typeof opts.title !== "string") {
                            opts.title = opts.title == null ? "" : String(opts.title);
                        }
                        if ("body" in opts && typeof opts.body !== "string") {
                            opts.body = opts.body == null ? "" : String(opts.body);
                        }
                        if ("text" in opts && typeof opts.text !== "string") {
                            opts.text = opts.text == null ? "" : String(opts.text);
                        }
                    }
                    return origSend(opts, ...rest);
                };
                dn.notifications._safePatched = true;
            }
        } catch {}
    };

    patchDiscordNative();
    setTimeout(patchDiscordNative, 500);
}

initNotificationSafeguard();
initStyles();
startAllPlugins(StartAt.Init);
init();

window.addEventListener("keydown", e => {
    const isCtrl = e.ctrlKey || e.metaKey;
    const key = e.key?.toLowerCase();
    if ((isCtrl && e.shiftKey && key === "i") || (isCtrl && e.altKey && key === "i") || key === "f12") {
        try {
            const winApi = (window as any).DiscordNative?.window || (window as any).VencordNative?.window;
            if (typeof winApi?.openDevTools === "function") {
                winApi.openDevTools();
            } else if (typeof winApi?.toggleDevTools === "function") {
                winApi.toggleDevTools();
            }
        } catch (err) {
            console.error("[TestCord] Failed to open DevTools:", err);
        }
    }
}, true);

document.addEventListener("DOMContentLoaded", () => {
    startAllPlugins(StartAt.DOMContentLoaded);

    if (IS_DISCORD_DESKTOP && Settings.nativeTitleBar) {
        enableStyle(nativeTitleBarStyles);
    }

    enableStyle(fixWeirdAppRegionBugStyles);
    enableStyle(scrollerCompositingStyles);
    runAfterFirstRender(() => {
        waitFor(filters.byClassNames("statusEmoji"), mod => {
            try {
                const cls = mapMangledCssClasses(mod, ["statusEmoji"]);
                if (cls.statusEmoji) setStyleClassNames(fixWeirdAppRegionBugStyles, { statusEmoji: cls.statusEmoji.split(" ")[0] });
            } catch {}
        });

        const scrollerClasses: Record<string, string> = {};
        let flushQueued = false;
        const updateScrollers = (token: string, raw?: string) => {
            const first = raw?.split(" ")[0];
            if (!first || scrollerClasses[token] === first) return;
            scrollerClasses[token] = first;
            if (!flushQueued) {
                flushQueued = true;
                queueMicrotask(() => {
                    flushQueued = false;
                    setStyleClassNames(scrollerCompositingStyles, { ...scrollerClasses });
                });
            }
        };
        waitFor(filters.byClassNames("scroller", "scrollerInner", "scrollerContent", "messagesWrapper"), mod => {
            try {
                updateScrollers("chatScroller", mapMangledCssClasses(mod, ["scroller"]).scroller);
            } catch {}
        });
        waitFor(filters.byClassNames("members", "membersWrap"), mod => {
            try {
                updateScrollers("memberScroller", mapMangledCssClasses(mod, ["members"]).members);
            } catch {}
        });
        waitFor(filters.byClassNames("scroller", "unreadTop", "unreadBottom"), mod => {
            try {
                updateScrollers("channelScroller", mapMangledCssClasses(mod, ["scroller"]).scroller);
            } catch {}
        });
    }, { delayMs: 0 });
    enableStyle(avivFixesStyles);
    if (!(IS_DISCORD_DESKTOP && Settings.nativeTitleBar)) {
        // Mark the titlebar so CSS can make it draggable without expensive :has().
        // Once found, observe only the titlebar's parent (without subtree) so chat,
        // member list, and scroll mutations never wake this observer.
        let markedTitlebar: Element | null = null;
        let searchRaf: number | null = null;
        let observingBody = false;
        let searchTimeout: ReturnType<typeof setTimeout> | undefined;

        const markTitlebar = () => {
            if (markedTitlebar?.isConnected) return true;
            // Never query broad "buttons_" selectors: PanelLayout buttons also match them.
            const buttons = document.querySelectorAll('[class*="winButtons_"], [class*="winButton_"]');
            for (const wb of buttons) {
                let cur: Element | null = wb.parentElement;
                while (cur && cur !== document.body) {
                    // A substring match for "bar_" also matches "sidebar_". Require a class
                    // token starting with "bar_" and refuse to mark navigation containers.
                    const isNoDragContainer = [...cur.classList].some(c => /^(sidebar|guilds|stack|tree|channelList|friends|scroller)_/.test(c));
                    if (isNoDragContainer) break;
                    if ([...cur.classList].some(c => /^bar_/.test(c))) {
                        cur.classList.add("vc-titlebar-drag");
                        markedTitlebar = cur;
                        return true;
                    }
                    cur = cur.parentElement;
                }
            }
            return false;
        };

        const stopTitlebarSearch = () => {
            titlebarObserver.disconnect();
            observingBody = false;
            if (searchTimeout !== undefined) {
                clearTimeout(searchTimeout);
                searchTimeout = undefined;
            }
            if (searchRaf !== null) {
                cancelAnimationFrame(searchRaf);
                searchRaf = null;
            }
        };

        const watchTitlebarParent = () => {
            stopTitlebarSearch();
            const parent = markedTitlebar?.parentElement;
            if (parent) {
                titlebarObserver.observe(parent, { childList: true });
            }
        };

        const watchBodyForTitlebar = () => {
            if (observingBody) return;
            titlebarObserver.disconnect();
            observingBody = true;
            searchTimeout = setTimeout(stopTitlebarSearch, 15_000);
            titlebarObserver.observe(document.body, { childList: true, subtree: true });
        };

        const titlebarObserver = new MutationObserver(() => {
            if (markedTitlebar?.isConnected) return;
            markedTitlebar = null;
            if (searchRaf !== null) return;
            searchRaf = requestAnimationFrame(() => {
                searchRaf = null;
                if (markTitlebar()) {
                    watchTitlebarParent();
                } else {
                    watchBodyForTitlebar();
                }
            });
        });

        if (markTitlebar()) {
            watchTitlebarParent();
        } else {
            watchBodyForTitlebar();
        }
    }
}, { once: true });

/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { showToast, Toasts } from "@webpack/common";
import type { SVGProps } from "react";

import { ENGINES } from "./shared";

const Native = VencordNative.pluginHelpers["PrivateSearchBrowser"] as PluginNative<typeof import("./native")> | undefined;
const ENGINE_KEYS = ["searchEngine"] as const;
const settings = definePluginSettings({
    hideFromToolbox: {
        type: OptionType.BOOLEAN,
        description: "Hide the Private Search actions from Toolbox. Right-click the header button for BrowserLeaks.",
        default: true
    },
    searchEngine: {
        type: OptionType.SELECT,
        description: "Search engine opened in a separate, temporary browser session.",
        options: [
            { label: "Qwant", value: "qwant", default: true },
            { label: "Searloc", value: "searloc" },
            { label: "Araa", value: "araa" },
            { label: "Degoog", value: "degoog" },
            { label: "Heexy", value: "heexy" }
        ] as const
    },
    hardenFingerprinting: {
        type: OptionType.BOOLEAN,
        description: "Send DNT/GPC, remove referrers and cross-host cookies, and restrict non-proxied WebRTC UDP. Does not hide your IP or fingerprint.",
        default: true
    },
    blockTrackers: {
        type: OptionType.BOOLEAN,
        description: "Block the bundled list of common tracking hosts. Not a complete ad blocker.",
        default: true
    },
    antiPopups: {
        type: OptionType.BOOLEAN,
        description: "Require a recent click or keypress for links requesting a new window. Accepted links use this same private window.",
        default: true
    }
});

let running = false;
let opening = false;

async function openBrowser(test = false) {
    if (!running || opening) return;
    if (!Native) {
        showToast("Private Search native helper is unavailable.", Toasts.Type.FAILURE);
        return;
    }
    opening = true;
    try {
        const { searchEngine, hardenFingerprinting, blockTrackers, antiPopups } = settings.store;
        const options = { searchEngine, hardenFingerprinting, blockTrackers, antiPopups };
        const result = await (test ? Native.openBrowserLeaks(options) : Native.openSearchEngine(options));
        if (running && !result.success) showToast(result.error ?? "Could not open Private Search.", Toasts.Type.FAILURE);
    } catch {
        if (running) showToast("Could not communicate with the Private Search native helper.", Toasts.Type.FAILURE);
    } finally {
        opening = false;
    }
}

function SearchIcon({ width = 20, height = 20, className }: SVGProps<SVGSVGElement>) {
    return (
        <svg className={className} width={width} height={height} viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M10.75 18.5a7.75 7.75 0 1 1 0-15.5 7.75 7.75 0 0 1 0 15.5Z" stroke="currentColor" strokeWidth="2" />
            <path d="m16.5 16.5 4.25 4.25" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" />
            <path d="M7.75 9.25a3.25 3.25 0 0 1 6 0" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
    );
}

function SearchButton() {
    const { searchEngine } = settings.use(ENGINE_KEYS);
    const label = searchEngine && Object.hasOwn(ENGINES, searchEngine) ? ENGINES[searchEngine].label : "Search";
    return <HeaderBarButton
        icon={SearchIcon}
        tooltip={`Private Search: ${label}. Right-click for BrowserLeaks.`}
        onClick={() => void openBrowser()}
        onContextMenu={event => { event.preventDefault(); void openBrowser(true); }}
    />;
}
const SafeSearchButton = ErrorBoundary.wrap(SearchButton, { noop: true });

export default definePlugin({
    id: "PrivateSearchBrowser",
    name: "PrivateSearchBrowser",
    description: "Open a separate HTTPS search window with temporary cookies and storage. Does not anonymize browsing.",
    authors: [{ name: "irritably", id: 928787166916640838n }],
    tags: ["Privacy", "Utility"],
    enabledByDefault: false,
    dependencies: ["HeaderBarAPI"],
    settings,
    settingsAboutComponent: () => <p>
        Click the header search button to open your engine. Right-click it for BrowserLeaks.
        The window menu (or right-click menu) provides Back, Forward, Home, Reload, and Close. Downloads and site permissions are disabled.
        Closing the window or disabling the plugin clears its temporary session. Sites and your network can still identify you.
        No extensions, DNS overrides, or browser fingerprint spoofing are installed.
    </p>,
    headerBarButton: { icon: SearchIcon, render: () => <SafeSearchButton />, priority: 8 },
    get toolboxActions(): Record<string, () => void> {
        return settings.store.hideFromToolbox ? {} : {
            "Open Private Search": () => void openBrowser(),
            "Open BrowserLeaks Test": () => void openBrowser(true)
        };
    },
    start() { running = true; },
    stop() {
        running = false;
        void Native?.close().catch(() => console.warn("Private Search could not close its window."));
    }
});

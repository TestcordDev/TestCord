/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { addChannelToolbarButton, addHeaderBarButton, ChannelToolbarButton, HeaderBarButton, removeChannelToolbarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, React } from "@webpack/common";

const settings = definePluginSettings({
    location: {
        type: OptionType.SELECT,
        description: "Where to show the button",
        options: [
            { label: "Chat bar", value: "chatbar", default: true },
            { label: "Header bar", value: "headerbar" },
            { label: "Channel toolbar", value: "channeltoolbar" },
            { label: "Disabled", value: "disabled" },
        ],
        restartNeeded: true,
    },
    showIcon: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Show an icon for toggling the plugin",
    },
    contextMenu: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Add a context menu option to toggle the button",
    },
    isEnabled: {
        type: OptionType.BOOLEAN,
        description: "Toggle functionality",
        default: true,
    }
});

const toggle = () => settings.store.isEnabled = !settings.store.isEnabled;

const ComposeModeIcon = ({ width = 24, height = 24 }: { width?: number; height?: number; }) => (
    <svg width={width} height={height} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512">
        <path fill="currentColor" d="M528 448H48c-26.51 0-48-21.49-48-48V112c0-26.51 21.49-48 48-48h480c26.51 0 48 21.49 48 48v288c0 26.51-21.49 48-48 48zM128 180v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm288 0v-40c0-6.627-5.373-12-12-12H172c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h232c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12z" />
    </svg>
);

const COMPOSE_CTX_KEYS = ["isEnabled", "contextMenu"] as const;
const COMPOSE_BUTTON_KEYS = ["isEnabled", "showIcon"] as const;

const ContextMenuPatch: NavContextMenuPatchCallback = (children, props: any) => {
    const { isEnabled } = settings.store;
    const { contextMenu } = settings.store;
    const container = findGroupChildrenByChildId("submit-button", children);
    if (container && contextMenu) {
        const idx = container.findIndex(c => c?.props?.id === "submit-button");
        container.splice(idx + 1, 0,
            <Menu.MenuCheckboxItem
                id="vc-compose-mode"
                label="Compose Mode"
                checked={isEnabled}
                action={toggle}
            />
        );
    }
};

const ComposeModeToggleButton: ChatBarButtonFactory = ({ isMainChat }) => {
    const { isEnabled, showIcon } = settings.use(COMPOSE_BUTTON_KEYS);

    if (!isMainChat || !showIcon || settings.store.location !== "chatbar") return null;

    return (
        <ChatBarButton
            tooltip={isEnabled ? "Disable Compose Mode" : "Enable Compose Mode"}
            onClick={toggle}
        >
            <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512">
                <path fill="currentColor" d="M528 448H48c-26.51 0-48-21.49-48-48V112c0-26.51 21.49-48 48-48h480c26.51 0 48 21.49 48 48v288c0 26.51-21.49 48-48 48zM128 180v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm288 0v-40c0-6.627-5.373-12-12-12H172c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h232c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12z" />
                {isEnabled && <path d="M13 432L590 48" stroke="var(--red-500)" strokeWidth="72" strokeLinecap="round" />}
            </svg>
        </ChatBarButton>
    );
};

function onComposeKeyDown(e: KeyboardEvent) {
    if (!settings.store.isEnabled) return;
    if (e.key !== "Enter" || e.altKey || e.isComposing) return;
    if (!(e.target instanceof HTMLElement)) return;
    if (!e.target.closest('[data-slate-editor="true"]')) return;
    if (document.querySelector('[class*="autocomplete_"]')) return;

    const sendCombo = e.shiftKey || e.ctrlKey || e.metaKey;
    if (sendCombo) {
        Object.defineProperty(e, "shiftKey", { get: () => false, configurable: true });
        Object.defineProperty(e, "ctrlKey", { get: () => false, configurable: true });
        Object.defineProperty(e, "metaKey", { get: () => false, configurable: true });
    } else {
        Object.defineProperty(e, "shiftKey", { get: () => true, configurable: true });
    }
}

function ComposeHeaderBarButton() {
    const { isEnabled } = settings.use(["isEnabled"]);
    return (
        <HeaderBarButton
            icon={ComposeModeIcon}
            selected={isEnabled}
            tooltip={isEnabled ? "Disable Compose Mode" : "Enable Compose Mode"}
            onClick={toggle}
        />
    );
}

function ComposeChannelToolbarButton() {
    const { isEnabled } = settings.use(["isEnabled"]);
    return (
        <ChannelToolbarButton
            icon={ComposeModeIcon}
            selected={isEnabled}
            tooltip={isEnabled ? "Disable Compose Mode" : "Enable Compose Mode"}
            onClick={toggle}
        />
    );
}

export default definePlugin({
    id: "ComposeMode",
    name: "ComposeMode",
    authors: [TestcordDevs.x2b],
    description: "Toggle writing multi-line messages by default",
    tags: ["Chat", "Utility"],
    dependencies: ["ChatInputButtonAPI", "HeaderBarAPI", "ContextMenuAPI"],
    settings,

    contextMenus: {
        "textarea-context": ContextMenuPatch
    },

    chatBarButton: {
        icon: ComposeModeIcon as any,
        render: ComposeModeToggleButton,
    },

    start() {
        window.addEventListener("keydown", onComposeKeyDown, true);
        const { location } = settings.store;
        if (location === "headerbar") {
            addHeaderBarButton("ComposeMode", ComposeHeaderBarButton, 5);
        } else if (location === "channeltoolbar") {
            addChannelToolbarButton("ComposeMode", ComposeChannelToolbarButton, 5);
        }
    },

    stop() {
        window.removeEventListener("keydown", onComposeKeyDown, true);
        removeHeaderBarButton("ComposeMode");
        removeChannelToolbarButton("ComposeMode");
    },
});

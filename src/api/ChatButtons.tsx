/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./ChatButton.css";
import "./PluginIconColor.css";

import { PluginHealth } from "@api/PluginHealth";
import ErrorBoundary from "@components/ErrorBoundary";
import { getTestcordIconColor } from "@testcordplugins/TestcordHelper/iconColors";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { IconComponent } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { Clickable, Menu, Tooltip, useEffect, useMemo, useState } from "@webpack/common";
import { CSSProperties, HTMLProps, JSX, MouseEventHandler, ReactNode } from "react";

import { addContextMenuPatch, findGroupChildrenByChildId, refreshContextMenus } from "./ContextMenu";
import { SettingsStore, useSettings } from "./Settings";

const ButtonWrapperClasses = findCssClassesLazy("button", "buttonWrapper", "notificationDot");
const ChannelTextAreaClasses = findCssClassesLazy("buttonContainer", "channelTextArea", "button");
const TESTCORD_CHAT_BOX_ICON_COLOR_SETTING: ["plugins.TestcordHelper.chatBoxButtonIconColor"] = ["plugins.TestcordHelper.chatBoxButtonIconColor"];

export interface ChatBarProps {
    channel: Channel;
    disabled: boolean;
    isEmpty: boolean;
    type: {
        analyticsName: string;
        attachments: boolean;
        autocomplete: {
            addReactionShortcut: boolean,
            forceChatLayer: boolean,
            reactions: boolean;
        },
        commands: {
            enabled: boolean;
        },
        drafts: {
            type: number,
            commandType: number,
            autoSave: boolean;
        },
        emojis: {
            button: boolean;
        },
        gifs: {
            button: boolean,
            allowSending: boolean;
        },
        gifts: {
            button: boolean;
        },
        permissions: {
            requireSendMessages: boolean;
        },
        showThreadPromptOnReply: boolean,
        stickers: {
            button: boolean,
            allowSending: boolean,
            autoSuggest: boolean;
        },
        users: {
            allowMentioning: boolean;
        },
        submit: {
            button: boolean,
            ignorePreference: boolean,
            disableEnterToSubmit: boolean,
            clearOnSubmit: boolean,
            useDisabledStylesOnSubmit: boolean;
        },
        uploadLongMessages: boolean,
        upsellLongMessages: {
            iconOnly: boolean;
        },
        showCharacterCount: boolean,
        sedReplace: boolean;
    };
}

export type ChatBarButtonFactory = (props: ChatBarProps & { isMainChat: boolean; isAnyChat: boolean; }) => JSX.Element | null;
export type ChatBarButtonData = {
    render: ChatBarButtonFactory;
    /**
     * This icon is used only for Settings UI. Your render function must still render an icon,
     * and it can be different from this one.
     */
    icon: IconComponent;
};

/**
 * Don't use this directly, use {@link addChatBarButton} and {@link removeChatBarButton} instead.
 */
export const ChatBarButtonMap = new Map<string, ChatBarButtonData>();
const logger = new Logger("ChatButtons");

/** Buttons are shown unless the user turned them off. */
export function isChatBarButtonEnabled(id: string): boolean {
    return SettingsStore.store.uiElements.chatBarButtons[id]?.enabled !== false;
}

export function setChatBarButtonEnabled(id: string, enabled: boolean) {
    const { chatBarButtons } = SettingsStore.store.uiElements;
    if (isChatBarButtonEnabled(id) === enabled) return;

    chatBarButtons[id] ??= {} as any;
    chatBarButtons[id].enabled = enabled;
    void PluginHealth.recordPluginChange(id, enabled);
}

// The checkboxes below render straight from settings, so an open menu has to be
// re-patched when they change.
SettingsStore.addGlobalChangeListener((_, path) => {
    if (path === "" || path.startsWith("uiElements.chatBarButtons")) refreshContextMenus();
});

export const chatBarButtonListeners = new Set<() => void>();
function notifyChatBarButtonChange() { chatBarButtonListeners.forEach(l => l()); }

/**
 * Set of button IDs hidden by the Backpack plugin (Nightcord compat).
 * Buttons in this set should be rendered inside the Backpack popout instead of the main bar.
 */
export const BackpackedButtons = new Set<string>();
export const backpackListeners = new Set<() => void>();
export function notifyBackpackChange() { backpackListeners.forEach(l => l()); }

export type ChatBarButtonOrderResolver = (buttons: { key: string; render: ChatBarButtonFactory; }[]) => { key: string; render: ChatBarButtonFactory; }[];
let chatBarButtonOrderResolver: ChatBarButtonOrderResolver | null = null;

export function setChatBarButtonOrderResolver(resolver: ChatBarButtonOrderResolver | null) {
    chatBarButtonOrderResolver = resolver;
    cachedChatBarButtons = null;
    notifyChatBarButtonChange();
}

let cachedChatBarButtons: { key: string; render: ChatBarButtonFactory; }[] | null = null;

function getSortedChatBarButtons() {
    if (cachedChatBarButtons && cachedChatBarButtons.length === ChatBarButtonMap.size) return cachedChatBarButtons;
    let buttons = Array.from(ChatBarButtonMap)
        .map(([key, { render }]) => ({ key, render }));
    if (chatBarButtonOrderResolver) {
        buttons = chatBarButtonOrderResolver(buttons);
    }
    cachedChatBarButtons = buttons;
    return cachedChatBarButtons;
}

const CHAT_BAR_BUTTON_SETTINGS: readonly ["uiElements.chatBarButtons.*"] = ["uiElements.chatBarButtons.*"];

function VencordChatBarButtons(props: ChatBarProps) {
    useSettings(CHAT_BAR_BUTTON_SETTINGS);
    const [, forceUpdate] = useState(0);

    useEffect(() => {
        const listener = () => { cachedChatBarButtons = null; forceUpdate(n => n + 1); };
        chatBarButtonListeners.add(listener);
        backpackListeners.add(listener);
        return () => {
            chatBarButtonListeners.delete(listener);
            backpackListeners.delete(listener);
        };
    }, []);

    const analyticsName = props.type?.analyticsName;
    const isMainChat = analyticsName === "normal";
    const isAnyChat = isMainChat || analyticsName === "sidebar";
    const sortedButtons = getSortedChatBarButtons();
    let enabledKey = "";
    for (let i = 0; i < sortedButtons.length; i++) {
        const { key } = sortedButtons[i];
        if (isChatBarButtonEnabled(key) && !BackpackedButtons.has(key)) {
            enabledKey += key + ",";
        }
    }

    // The parent re-renders on every keystroke (Discord-driven). Re-running
    // all ~40 factories per keystroke is the typing lag. Skip it when nothing
    // a factory consumes changed: same channel, same empty state, same chat
    // type, same enabled set, no settings change. Verified: factories only
    // read channel.id/guild_id/type (immutable per channel), analyticsName,
    // attachments and isEmpty from props; everything live (draft, settings,
    // local state) flows through their own hooks, which still fire.
    const buttons = useMemo(() => {
        const rendered: ReactNode[] = [];
        for (let i = 0; i < sortedButtons.length; i++) {
            const { key, render: Button } = sortedButtons[i];
            if (!isChatBarButtonEnabled(key) || BackpackedButtons.has(key)) continue;
            rendered.push(
                <ErrorBoundary noop key={key} onError={e => logger.error(`Failed to render ${key}`, e.error)}>
                    <Button {...props} isMainChat={isMainChat} isAnyChat={isAnyChat} />
                </ErrorBoundary>
            );
        }
        return rendered;
    }, [props.channel?.id, analyticsName, enabledKey]);

    return <>{buttons}</>;
}

export function _injectButtons(buttons: ReactNode[], props: ChatBarProps) {
    if (props.disabled || buttons.length === 0) return;

    buttons.unshift(<VencordChatBarButtons key="vencord-chat-buttons" {...props} />);
}

/**
 * The icon argument is used only for Settings UI. Your render function must still render an icon,
 * and it can be different from this one.
 */
export const addChatBarButton = (id: string, render: ChatBarButtonFactory, icon: IconComponent) => {
    ChatBarButtonMap.set(id, { render, icon });
    notifyChatBarButtonChange();
};
export const removeChatBarButton = (id: string) => {
    ChatBarButtonMap.delete(id);
    notifyChatBarButtonChange();
};

export interface ChatBarButtonProps {
    children: ReactNode;
    tooltip: string;
    onClick: MouseEventHandler;
    onContextMenu?: MouseEventHandler;
    onAuxClick?: MouseEventHandler;
    buttonProps?: Omit<HTMLProps<HTMLDivElement>, "size" | "onClick" | "onContextMenu" | "onAuxClick">;
}

export const ChatBarButton = ErrorBoundary.wrap((props: ChatBarButtonProps) => {
    useSettings(TESTCORD_CHAT_BOX_ICON_COLOR_SETTING);
    const iconColor = getTestcordIconColor("chatBoxButtonIconColor");
    const buttonStyle: CSSProperties & Record<"--vc-plugin-icon-color", string | undefined> = {
        ...props.buttonProps?.style,
        "--vc-plugin-icon-color": iconColor
    };

    return (
        <Tooltip text={props.tooltip}>
            {({ onMouseEnter, onMouseLeave }) => (
                <div className={`expression-picker-chat-input-button ${ChannelTextAreaClasses?.buttonContainer ?? ""} vc-chatbar-button`}>
                    <Clickable
                        aria-label={props.tooltip}
                        onMouseEnter={onMouseEnter}
                        onMouseLeave={onMouseLeave}
                        className={classes(ButtonWrapperClasses.button, ChannelTextAreaClasses?.button, "vc-plugin-icon-button", props.buttonProps?.className)}
                        onClick={props.onClick}
                        onContextMenu={props.onContextMenu}
                        onAuxClick={props.onAuxClick}
                        {...props.buttonProps}
                        style={buttonStyle}
                    >
                        <div className={ButtonWrapperClasses.buttonWrapper}>
                            {props.children}
                        </div>
                    </Clickable>
                </div>
            )}
        </Tooltip>
    );
}, { noop: true });

addContextMenuPatch("textarea-context", children => {
    const buttons = Array.from(ChatBarButtonMap.keys());
    if (!buttons.length) return;

    const group = findGroupChildrenByChildId("submit-button", children);
    if (!group) return;

    const idx = group.findIndex(c => c?.props?.id === "submit-button");
    if (idx === -1) return;

    group.splice(idx, 0,
        <Menu.MenuItem id="vc-chat-buttons" key="vencord-chat-buttons" label="Testcord Buttons">
            {buttons.map(id => (
                <Menu.MenuCheckboxItem
                    label={id}
                    key={id}
                    id={`vc-chat-button-${id}`}
                    checked={isChatBarButtonEnabled(id)}
                    action={e => {
                        // Keep the click from reaching the parent row, which closes the submenu.
                        e?.stopPropagation();
                        setChatBarButtonEnabled(id, !isChatBarButtonEnabled(id));
                    }}
                />
            ))}
        </Menu.MenuItem>
    );
});

export type ChatBarButtonWrapper = (buttons: ReactNode) => ReactNode;

export interface ChatBarButtonWrapperData {
    wrapper: ChatBarButtonWrapper;
    priority: number;
}

/**
 * Registry for plugins that need to wrap the entire chat bar button container.
 * Wrappers are applied in ascending priority order (lower number = outermost wrapper).
 */
export const ChatBarButtonWrappers = new Map<string, ChatBarButtonWrapperData>();

let cachedSortedWrappers: ChatBarButtonWrapperData[] | null = null;

function getSortedChatBarWrappers(): ChatBarButtonWrapperData[] {
    if (!cachedSortedWrappers) {
        cachedSortedWrappers = [...ChatBarButtonWrappers.values()]
            .sort((a, b) => a.priority - b.priority);
    }
    return cachedSortedWrappers;
}

export const addChatBarButtonWrapper = (id: string, wrapper: ChatBarButtonWrapper, priority: number = 0) => {
    cachedSortedWrappers = null;
    return ChatBarButtonWrappers.set(id, { wrapper, priority });
};
export const removeChatBarButtonWrapper = (id: string) => {
    cachedSortedWrappers = null;
    return ChatBarButtonWrappers.delete(id);
};

export function _wrapButtons(buttons: ReactNode) {
    if (ChatBarButtonWrappers.size === 0) return buttons;

    const sorted = getSortedChatBarWrappers();
    let wrapped = buttons;
    for (let i = 0; i < sorted.length; i++) {
        wrapped = sorted[i].wrapper(wrapped);
    }
    return <ErrorBoundary fallback={() => <>{buttons}</>}>{wrapped}</ErrorBoundary>;
}

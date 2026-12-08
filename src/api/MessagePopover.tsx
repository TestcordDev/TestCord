/*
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

import "./MessagePopover.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { ChevronSmallLeftIcon, ChevronSmallRightIcon } from "@components/Icons";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { IconComponent, IconProps } from "@utils/types";
import { Channel, Message } from "@vencord/discord-types";
import { findCssClassesLazy } from "@webpack";
import { Clickable, React, useEffect, useMemo, useRef } from "@webpack/common";
import type { ComponentType, Context, HTMLProps, MouseEventHandler, ReactElement, ReactNode } from "react";

import { useSettings } from "./Settings";

const logger = new Logger("MessagePopover");

const ToolbarClasses = findCssClassesLazy("wrapper", "button", "selected", "separator", "disabled", "dangerous");
const HoverBarClasses = findCssClassesLazy("popover", "hoverBarButton", "icon", "buttonContent");
const MESSAGE_POPOVER_SETTINGS: readonly ["uiElements.messagePopoverButtons.*"] = ["uiElements.messagePopoverButtons.*"];

let InsidePopoverOverflowContext: Context<boolean> | null = null;
function getInsidePopoverOverflowContext(): Context<boolean> {
    return (InsidePopoverOverflowContext ??= React.createContext(false));
}

export interface MessagePopoverButtonItem extends HTMLProps<HTMLDivElement> {
    key?: string,
    label: string,
    icon: ComponentType<any>,
    message?: Message,
    channel?: Channel,
    // HTMLElement: the button is Discord's on a native build and a Clickable div on
    // the fallback path, and these handlers never touch the event target type.
    onClick?: MouseEventHandler<HTMLElement>,
    onContextMenu?: MouseEventHandler<HTMLElement>;
    ariaLabel?: string,
    buttonClassName?: string
    dangerous?: boolean,
    disabled?: boolean,
    iconProps?: IconProps,
    onTooltipShow?: () => void,
    onTooltipHide?: () => void,
    separator?: boolean,
    tooltipText?: ReactElement,
}

export type MessagePopoverButtonFactory = (message: Message) => MessagePopoverButtonItem | null;
export type MessagePopoverButtonData = {
    render: MessagePopoverButtonFactory;
    /**
     * This icon is used only for Settings UI. Your render function must still return an icon,
     * and it can be different from this one.
     */
    icon: IconComponent;
};

export const MessagePopoverButtonMap = new Map<string, MessagePopoverButtonData>();

/**
 * The icon argument is used only for Settings UI. Your render function must still return an icon,
 * and it can be different from this one.
 */
export function addMessagePopoverButton(
    identifier: string,
    render: MessagePopoverButtonFactory,
    icon: IconComponent
) {
    MessagePopoverButtonMap.set(identifier, { render, icon });
}

export function removeMessagePopoverButton(identifier: string) {
    MessagePopoverButtonMap.delete(identifier);
}

/**
 * Captured toolbar button component used by fallback patches on PTB/Stable.
 * Set by _captureToolbarButton during the first successful patch application.
 */
let _capturedToolbarButton: any = null;

export function _captureToolbarButton(comp: any) {
    if (!_capturedToolbarButton) _capturedToolbarButton = comp;
    return _capturedToolbarButton;
}

function VencordPopoverButtons(props: { Component?: React.ComponentType<MessagePopoverButtonItem> | null; message: Message; }) {
    const { Component, message } = props;
    const isInsideOverflow = React.useContext(getInsidePopoverOverflowContext());

    const { messagePopoverButtons } = useSettings(MESSAGE_POPOVER_SETTINGS).uiElements;

    // Same rationale as the chat bar row: the popover re-renders on every
    // hover, re-running all factories each time. Skip when nothing a factory
    // consumes changed. Factories only get the message; live data flows
    // through their own hooks/subscriptions.
    let enabledKey = "";
    for (const [mapKey] of MessagePopoverButtonMap) {
        if (messagePopoverButtons[mapKey]?.enabled !== false) enabledKey += mapKey + ",";
    }

    const elements = useMemo(() => {
        const nodes: React.ReactNode[] = [];
        for (const [key, { render }] of MessagePopoverButtonMap) {
            if (messagePopoverButtons[key]?.enabled !== false) {
                try {
                    const item = render(message);
                    if (!item) continue;

                    const ButtonComponent = (Component ?? _capturedToolbarButton) as React.ComponentType<MessagePopoverButtonItem> | null;

                    nodes.push(
                        <ErrorBoundary noop key={key}>
                            {ButtonComponent
                                ? <ButtonComponent {...item} />
                                // The captured toolbar button is only wired up when the
                                // capturing patch matches. Fall back to Discord's own
                                // hover-bar button styling instead of a bare icon, which
                                // renders unstyled and squashed in the toolbar row.
                                : <Clickable
                                    className={classes(ToolbarClasses.button, HoverBarClasses.hoverBarButton)}
                                    onClick={item.onClick}
                                    onContextMenu={item.onContextMenu}
                                    aria-label={item.label}
                                >
                                    <item.icon className={HoverBarClasses.icon} width={16} height={16} />
                                </Clickable>
                            }
                        </ErrorBoundary>
                    );
                } catch (err) {
                    logger.error(`[${key}]`, err);
                }
            }
        }
        return nodes;
    }, [Component, message.id, message.editedTimestamp, message.channel_id, enabledKey, _capturedToolbarButton ? 1 : 0]);

    // When _wrapPopoverBar already wrapped the entire bar in PopoverOverflow,
    // render our buttons directly instead of nesting a second overflow scroller.
    // Keep the fallback wrapper when the bar patch didn't match Discord's build.
    if (isInsideOverflow) return <>{elements}</>;
    return <PopoverOverflow>{elements}</PopoverOverflow>;
}

function OverflowArrow({ direction, onClick }: { direction: "left" | "right", onClick(): void; }) {
    const Icon = direction === "left" ? ChevronSmallLeftIcon : ChevronSmallRightIcon;

    return (
        <div className={`vc-popover-overflow-arrow vc-popover-overflow-arrow-${direction}`}>
            <Clickable
                className={classes(ToolbarClasses.button, HoverBarClasses.hoverBarButton)}
                onClick={onClick}
                aria-label={direction === "left" ? "Scroll left" : "Scroll right"}
            >
                <Icon className={HoverBarClasses.icon} />
            </Clickable>
        </div>
    );
}

function PopoverOverflow({ children }: { children: ReactNode; }) {
    const scrollerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const scroller = scrollerRef.current;
        if (!scroller) return;

        let wheelAttached = false;
        const onWheel = (e: WheelEvent) => {
            if (scroller.scrollWidth <= scroller.clientWidth) return;
            e.preventDefault();
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            scroller.scrollLeft += e.deltaMode === WheelEvent.DOM_DELTA_LINE ? delta * 16 : delta;
        };

        // Check overflow on the next animation frame instead of forcing a synchronous
        // layout inside useLayoutEffect on every hovered message. Only attach the
        // non-passive wheel handler when the bar actually overflows horizontally so
        // normal message hovers keep Chromium's compositor-thread scroll path active.
        const rafId = requestAnimationFrame(() => {
            if (!scroller.isConnected) return;
            if (scroller.scrollWidth > scroller.clientWidth) {
                scroller.scrollLeft = scroller.scrollWidth;
                scroller.addEventListener("wheel", onWheel, { passive: false });
                wheelAttached = true;
            }
        });

        return () => {
            cancelAnimationFrame(rafId);
            if (wheelAttached) {
                scroller.removeEventListener("wheel", onWheel);
            }
        };
    }, []);

    const scroll = (direction: 1 | -1) => {
        const scroller = scrollerRef.current;
        scroller?.scrollBy({ left: direction * scroller.clientWidth * 0.75, behavior: "smooth" });
    };

    const OverflowContext = getInsidePopoverOverflowContext();

    return (
        <OverflowContext.Provider value={true}>
            <div ref={scrollerRef} className="vc-popover-overflow">
                <div className="vc-popover-overflow-track">
                    <OverflowArrow direction="left" onClick={() => scroll(-1)} />
                    {children}
                    <OverflowArrow direction="right" onClick={() => scroll(1)} />
                </div>
            </div>
        </OverflowContext.Provider>
    );
}

export function _wrapPopoverBar(children: ReactNode[]) {
    return (
        <ErrorBoundary fallback={() => <>{...children}</>}>
            <PopoverOverflow>{...children}</PopoverOverflow>
        </ErrorBoundary>
    );
}

let MemoizedVencordPopoverButtons: React.MemoExoticComponent<typeof VencordPopoverButtons> | null = null;

function arePopoverButtonPropsEqual(
    prev: { Component?: React.ComponentType<MessagePopoverButtonItem> | null; message: Message; },
    next: { Component?: React.ComponentType<MessagePopoverButtonItem> | null; message: Message; }
): boolean {
    return (
        prev.Component === next.Component &&
        prev.message.id === next.message.id &&
        prev.message.editedTimestamp === next.message.editedTimestamp &&
        prev.message.channel_id === next.message.channel_id
    );
}

export function _buildPopoverElements(
    Component: React.ComponentType<MessagePopoverButtonItem> | null,
    message: Message
) {
    MemoizedVencordPopoverButtons ??= React.memo(VencordPopoverButtons, arePopoverButtonPropsEqual);
    return <MemoizedVencordPopoverButtons Component={Component} message={message} />;
}

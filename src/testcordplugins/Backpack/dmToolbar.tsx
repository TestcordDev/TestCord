/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { SearchIcon } from "@components/Icons";
import type { Channel } from "@vencord/discord-types";
import { Popout, Tooltip, useEffect, useLayoutEffect, useRef, useState } from "@webpack/common";
import type { ReactNode } from "react";

import { shouldCollapseEmptySearch, wrapDirectMessageToolbar } from "./toolbarBehavior";

const TOOLBAR = '[class^="toolbar_"], [class*=" toolbar_"]';
const SEARCH_BOX = ':scope > :is([class^="search_"], [class*=" search_"])';
const SEARCH_INPUT = '[contenteditable="true"], input';
const SEARCH_COLLAPSED = "data-tc-backpack-dm-search-collapsed";

function DirectMessageToolbar({ items }: { items: ReactNode[]; }) {
    const trigger = useRef<HTMLButtonElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);

    useLayoutEffect(() => {
        const toolbar = trigger.current?.closest(TOOLBAR);
        if (!toolbar || searchOpen) return;

        toolbar.setAttribute(SEARCH_COLLAPSED, "");
        return () => toolbar.removeAttribute(SEARCH_COLLAPSED);
    }, [searchOpen]);

    useEffect(() => {
        const toolbar = trigger.current?.closest(TOOLBAR);
        if (!toolbar || !searchOpen) return;

        const getSearchBox = () => toolbar.querySelector(SEARCH_BOX);
        const focusFrame = requestAnimationFrame(() => getSearchBox()?.querySelector<HTMLElement>(SEARCH_INPUT)?.focus());
        function onFocusOut(event: Event) {
            const focusEvent = event as FocusEvent;
            const box = getSearchBox();
            if (!box?.contains(event.target as Node | null)) return;

            const input = box.querySelector<HTMLElement>(SEARCH_INPUT);
            if (!input) return;

            const text = "value" in input && typeof input.value === "string" ? input.value : input.textContent ?? "";
            if (shouldCollapseEmptySearch(text, box.contains(focusEvent.relatedTarget as Node | null))) setSearchOpen(false);
        }

        toolbar.addEventListener("focusout", onFocusOut);
        return () => {
            cancelAnimationFrame(focusFrame);
            toolbar.removeEventListener("focusout", onFocusOut);
        };
    }, [searchOpen]);

    const searchLabel = searchOpen ? "Hide search" : "Search this DM";
    return (
        <Popout
            position="bottom"
            align="right"
            animation={Popout.Animation.NONE}
            shouldShow={menuOpen}
            onRequestOpen={() => setMenuOpen(true)}
            onRequestClose={() => setMenuOpen(false)}
            targetElementRef={trigger}
            nudgeAlignIntoViewport
            renderPopout={({ setPopoutRef }) => (
                <div ref={setPopoutRef} className="tc-backpack-dm-toolbar" role="group" aria-label="DM toolbar actions">
                    {items}
                    <Tooltip text={searchLabel}>
                        {tooltipProps => (
                            <Button
                                {...tooltipProps}
                                type="button"
                                size="iconOnly"
                                variant="none"
                                aria-label={searchLabel}
                                onClick={() => {
                                    setSearchOpen(!searchOpen);
                                    setMenuOpen(false);
                                }}
                            >
                                <SearchIcon width={20} height={20} />
                            </Button>
                        )}
                    </Tooltip>
                </div>
            )}
        >
            {(popoutProps, { isShown }) => (
                <Tooltip text="DM toolbar" shouldShow={!isShown}>
                    {tooltipProps => (
                        <Button
                            {...tooltipProps}
                            {...popoutProps}
                            ref={trigger}
                            type="button"
                            size="iconOnly"
                            variant="none"
                            aria-label="DM toolbar"
                            onClick={() => setMenuOpen(open => !open)}
                        >
                            <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="2" />
                                <circle cx="12" cy="12" r="2" />
                                <circle cx="19" cy="12" r="2" />
                            </svg>
                        </Button>
                    )}
                </Tooltip>
            )}
        </Popout>
    );
}

// Ported from fagner's DMHeaderMenu. Render the original elements, not replicas of their actions.
export function renderDirectMessageToolbar(items: ReactNode[] | null | undefined, channel: Pick<Channel, "id" | "isDM"> | null | undefined) {
    return wrapDirectMessageToolbar(items, channel, nativeItems => (
        <ErrorBoundary key={`tc-backpack-dm-toolbar-${channel?.id}`} fallback={() => <>{nativeItems}</>}>
            <DirectMessageToolbar items={nativeItems} />
        </ErrorBoundary>
    ));
}

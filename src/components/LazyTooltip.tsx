/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { React, Tooltip } from "@webpack/common";

interface LazyTooltipProps {
    text: React.ReactNode;
    children: (props: Record<string, any>) => React.ReactElement;
}

/**
 * Defers mounting Discord's heavy Tooltip (class component + react-spring transition
 * + Layer) until the element is first hovered or focused. Renders the exact same
 * Discord Tooltip with `forceOpen` on the first hover/focus, then hands off to
 * native Tooltip state on leave/blur.
 */
export function LazyTooltip({ text, children }: LazyTooltipProps) {
    // null = never interacted (unmounted), true = initial hover/focus active, false = mounted & idle
    const [phase, setPhase] = React.useState<boolean | null>(null);

    if (phase === null) {
        return children({
            "aria-label": typeof text === "string" ? text : undefined,
            onMouseEnter: () => setPhase(true),
            onFocus: () => setPhase(true),
        });
    }

    return (
        <Tooltip text={text} forceOpen={phase || undefined}>
            {tooltipProps => children({
                ...tooltipProps,
                onMouseLeave: (e: any) => {
                    if (phase) setPhase(false);
                    tooltipProps.onMouseLeave?.(e);
                },
                onBlur: (e: any) => {
                    if (phase) setPhase(false);
                    tooltipProps.onBlur?.(e);
                },
            })}
        </Tooltip>
    );
}

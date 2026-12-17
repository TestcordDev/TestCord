/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { _getTooltipSweepDelay, _markTooltipLeave } from "@api/ContextMenu";
import { React, Tooltip } from "@webpack/common";

interface LazyTooltipProps {
    text: React.ReactNode;
    children: (props: Record<string, any>) => React.ReactElement;
}

interface PendingTrigger {
    kind: "mouse" | "focus";
    x: number;
    y: number;
    el: Element | null;
    timer: ReturnType<typeof setTimeout> | null;
}

function isTriggerStillUnderPointer(el: Element, x: number, y: number): boolean {
    if (!el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    if (el.matches(":hover")) return true;

    const hasCoords = x !== 0 || y !== 0;
    if (hasCoords && (x < rect.left - 4 || x > rect.right + 4 || y < rect.top - 4 || y > rect.bottom + 4)) {
        return false;
    }

    const doc = el.ownerDocument;
    if (!doc) return true;

    if (hasCoords) {
        const hitAtEntry = doc.elementFromPoint(x, y);
        if (hitAtEntry && el.contains(hitAtEntry)) return true;
    }

    const hitAtCenter = doc.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    return !hitAtCenter || el.contains(hitAtCenter);
}

interface MountedLazyTooltipProps extends LazyTooltipProps {
    pendingRef: React.MutableRefObject<PendingTrigger | null>;
}

function MountedLazyTooltip({ text, children, pendingRef }: MountedLazyTooltipProps) {
    const triggerElRef = React.useRef<Element | null>(null);
    const latestTooltipPropsRef = React.useRef<Record<string, any> | null>(null);
    const cleanupGuardRef = React.useRef<(() => void) | null>(null);

    const clearGuard = React.useCallback(() => {
        const cleanup = cleanupGuardRef.current;
        if (cleanup) {
            cleanupGuardRef.current = null;
            cleanup();
        }
    }, []);

    const setTriggerEl = React.useCallback((node: Element | null) => {
        triggerElRef.current = node;
    }, []);

    React.useLayoutEffect(() => {
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (!pending) return;

        if (pending.timer !== null) {
            clearTimeout(pending.timer);
            pending.timer = null;
        }

        const el = triggerElRef.current;
        const tooltipProps = latestTooltipPropsRef.current;
        if (!tooltipProps) return;

        if (pending.kind === "mouse") {
            if (el && !isTriggerStillUnderPointer(el, pending.x, pending.y)) return;

            tooltipProps.onMouseEnter?.();

            const doc = el?.ownerDocument ?? document;
            const win = doc.defaultView ?? window;

            const dismiss = () => {
                clearGuard();
                latestTooltipPropsRef.current?.onMouseLeave?.();
            };

            const onPointerMoveOrOver = (ev: Event) => {
                const target = ev.target as Node | null;
                const currentEl = triggerElRef.current;
                if (!currentEl) return;
                if (!currentEl.isConnected || (target != null && !currentEl.contains(target))) {
                    dismiss();
                }
            };

            const onKeyDown = (ev: KeyboardEvent) => {
                if (ev.key === "Escape" || ev.key === "Esc") {
                    dismiss();
                }
            };

            doc.addEventListener("pointermove", onPointerMoveOrOver, { capture: true, passive: true });
            doc.addEventListener("mouseover", onPointerMoveOrOver, { capture: true, passive: true });
            doc.addEventListener("pointerdown", dismiss, { capture: true, passive: true });
            doc.addEventListener("scroll", dismiss, { capture: true, passive: true });
            doc.addEventListener("keydown", onKeyDown, true);
            doc.addEventListener("mouseleave", dismiss);
            win.addEventListener("blur", dismiss);

            cleanupGuardRef.current = () => {
                doc.removeEventListener("pointermove", onPointerMoveOrOver, true);
                doc.removeEventListener("mouseover", onPointerMoveOrOver, true);
                doc.removeEventListener("pointerdown", dismiss, true);
                doc.removeEventListener("scroll", dismiss, true);
                doc.removeEventListener("keydown", onKeyDown, true);
                doc.removeEventListener("mouseleave", dismiss);
                win.removeEventListener("blur", dismiss);
            };
        } else {
            if (el instanceof HTMLElement) {
                el.focus({ preventScroll: true });
            }
            tooltipProps.onFocus?.();

            const doc = el?.ownerDocument ?? document;
            const win = doc.defaultView ?? window;

            const dismiss = () => {
                clearGuard();
                latestTooltipPropsRef.current?.onBlur?.();
            };

            const onKeyDown = (ev: KeyboardEvent) => {
                if (ev.key === "Escape" || ev.key === "Esc") {
                    dismiss();
                }
            };

            doc.addEventListener("pointerdown", dismiss, { capture: true, passive: true });
            doc.addEventListener("keydown", onKeyDown, true);
            win.addEventListener("blur", dismiss);

            cleanupGuardRef.current = () => {
                doc.removeEventListener("pointerdown", dismiss, true);
                doc.removeEventListener("keydown", onKeyDown, true);
                win.removeEventListener("blur", dismiss);
            };
        }

        return () => {
            clearGuard();
        };
    }, [clearGuard, pendingRef]);

    return (
        <Tooltip text={text}>
            {tooltipProps => {
                latestTooltipPropsRef.current = tooltipProps;
                return children({
                    ...tooltipProps,
                    ref: setTriggerEl,
                    onMouseLeave: () => {
                        clearGuard();
                        tooltipProps.onMouseLeave?.();
                    },
                    onBlur: () => {
                        clearGuard();
                        tooltipProps.onBlur?.();
                    },
                    onClick: () => {
                        clearGuard();
                        tooltipProps.onClick?.();
                    },
                    onContextMenu: () => {
                        clearGuard();
                        tooltipProps.onContextMenu?.();
                    },
                });
            }}
        </Tooltip>
    );
}

/**
 * Defers mounting Discord's heavy Tooltip (class component + react-spring transition
 * + Layer) until the element is first hovered or focused. Avoids `forceOpen` and
 * guards the initial trigger remount so rapid sweeps, clicks, scrolls, or overlays
 * can never leave a floating tooltip stuck open.
 */
export function LazyTooltip({ text, children }: LazyTooltipProps) {
    const [mounted, setMounted] = React.useState(false);
    const pendingRef = React.useRef<PendingTrigger | null>(null);

    React.useEffect(() => () => {
        const pending = pendingRef.current;
        if (pending?.timer != null) clearTimeout(pending.timer);
        pendingRef.current = null;
    }, []);

    if (mounted) {
        return <MountedLazyTooltip text={text} pendingRef={pendingRef}>{children}</MountedLazyTooltip>;
    }

    const cancelPending = (markLeave: boolean) => {
        const pending = pendingRef.current;
        if (pending) {
            if (pending.timer !== null) {
                clearTimeout(pending.timer);
            }
            pendingRef.current = null;
            if (markLeave) _markTooltipLeave();
        }
        setMounted(false);
    };

    return children({
        "aria-label": typeof text === "string" ? text : undefined,
        onMouseEnter: (e: React.MouseEvent<Element>) => {
            const existing = pendingRef.current;
            if (existing?.timer != null) clearTimeout(existing.timer);

            const el = e.currentTarget;
            const x = e.clientX;
            const y = e.clientY;
            const delay = _getTooltipSweepDelay(0);

            if (delay > 0) {
                const pending: PendingTrigger = {
                    kind: "mouse",
                    x,
                    y,
                    el,
                    timer: null,
                };
                pending.timer = setTimeout(() => {
                    pending.timer = null;
                    if (pendingRef.current !== pending) return;
                    if (!el.isConnected || !el.matches(":hover")) {
                        pendingRef.current = null;
                        return;
                    }
                    setMounted(true);
                }, delay);
                pendingRef.current = pending;
            } else {
                pendingRef.current = {
                    kind: "mouse",
                    x,
                    y,
                    el,
                    timer: null,
                };
                setMounted(true);
            }
        },
        onMouseLeave: () => cancelPending(true),
        onFocus: (e: React.FocusEvent<Element>) => {
            const existing = pendingRef.current;
            if (existing?.timer != null) clearTimeout(existing.timer);

            pendingRef.current = {
                kind: "focus",
                x: 0,
                y: 0,
                el: e.currentTarget,
                timer: null,
            };
            setMounted(true);
        },
        onBlur: () => cancelPending(false),
        onClick: () => cancelPending(false),
        onContextMenu: () => cancelPending(false),
    });
}

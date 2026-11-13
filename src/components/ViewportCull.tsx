/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef, useState } from "@webpack/common";
import type { CSSProperties, ReactNode } from "react";

export interface ViewportCullProps {
    children: ReactNode;
    minHeight?: number | string;
    rootMargin?: string;
    placeholder?: ReactNode;
    className?: string;
    style?: CSSProperties;
    enabled?: boolean;
}

const sharedCullObservers = new Map<string, {
    observer: IntersectionObserver;
    callbacks: WeakMap<Element, (entry: IntersectionObserverEntry) => void>;
}>();

function observeCullElement(
    element: Element,
    rootMargin: string,
    cb: (entry: IntersectionObserverEntry) => void
) {
    let bucket = sharedCullObservers.get(rootMargin);
    if (!bucket) {
        const callbacks = new WeakMap<Element, (entry: IntersectionObserverEntry) => void>();
        const observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                callbacks.get(entry.target)?.(entry);
            }
        }, { rootMargin });
        bucket = { observer, callbacks };
        sharedCullObservers.set(rootMargin, bucket);
    }

    bucket.callbacks.set(element, cb);
    bucket.observer.observe(element);

    return () => {
        bucket.callbacks.delete(element);
        bucket.observer.unobserve(element);
    };
}

/**
 * A wrapper component that uses IntersectionObserver to cull off-screen React subtrees.
 * When off-screen (beyond rootMargin), children are unmounted to free CPU/GPU rendering resources.
 */
export function ViewportCull({
    children,
    minHeight = 100,
    rootMargin = "200px 0px",
    placeholder,
    className,
    style,
    enabled = true,
}: ViewportCullProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [isVisible, setIsVisible] = useState(!enabled);
    const [recordedHeight, setRecordedHeight] = useState<number | null>(null);

    useEffect(() => {
        if (!enabled) {
            setIsVisible(true);
            return;
        }

        const element = containerRef.current;
        if (!element) return;

        return observeCullElement(element, rootMargin, entry => {
            if (entry.isIntersecting) {
                setIsVisible(true);
            } else {
                // Save exact border-box height to prevent ResizeObserver oscillation in ListScroller
                const { height } = element.getBoundingClientRect();
                if (height > 0) {
                    setRecordedHeight(height);
                }
                setIsVisible(false);
            }
        });
    }, [enabled, rootMargin]);

    if (!enabled) {
        return <>{children}</>;
    }

    const currentMinHeight = recordedHeight != null ? `${recordedHeight}px` : (typeof minHeight === "number" ? `${minHeight}px` : minHeight);

    return (
        <div
            ref={containerRef}
            className={className}
            style={{
                minHeight: isVisible ? undefined : currentMinHeight,
                boxSizing: !isVisible && recordedHeight != null ? "border-box" : undefined,
                contain: isVisible ? undefined : "layout paint",
                ...style,
            }}
        >
            {isVisible ? children : (placeholder ?? null)}
        </div>
    );
}

export default ViewportCull;

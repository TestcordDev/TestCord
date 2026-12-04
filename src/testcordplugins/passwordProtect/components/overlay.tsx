/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "../style.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { findCssClassesLazy } from "@webpack";
import { Button, createRoot, NavigationRouter, React, SelectedChannelStore, Text, useEffect, useReducer, useStateFromStores } from "@webpack/common";

import { getLoadError, initData, isDataLoaded, isLocked, subscribeLocks } from "../data";
import { settings } from "../settings";
import { openAccessModal } from "./accessModal";

const ChatClasses = findCssClassesLazy("chat", "chatContent");
const OVERLAY_SETTINGS = ["backgroundImage", "blur"] as const;
let mount: HTMLDivElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;
let observer: MutationObserver | undefined;
let restoreChildren: (() => void) | undefined;
let protectChildren: (() => void) | undefined;

export function lockBackgroundStyle(url: string, blur: number): React.CSSProperties {
    let image: string | undefined;
    try { if (url.length <= 4096 && new URL(url).protocol === "https:") image = `url(${JSON.stringify(url)})`; } catch { /* Invalid imported settings use the opaque fallback. */ }
    return { backgroundImage: image, filter: `blur(${Math.max(0, Math.min(40, Number.isFinite(blur) ? blur : 24))}px)` };
}

export function LockScreen({ channelId, loading, error, backgroundImage, blur, onUnlock, onRetry, onLeave }: {
    channelId: string;
    loading: boolean;
    error: string;
    backgroundImage: string;
    blur: number;
    onUnlock: () => void;
    onRetry: () => void;
    onLeave: () => void;
}) {
    return <section className="vc-password-overlay" aria-label="Password protected chat" data-channel-id={channelId}>
        <div className="vc-password-background" aria-hidden="true" style={lockBackgroundStyle(backgroundImage, blur)} />
        <div className="vc-password-card">
            <Text variant="heading-lg/semibold">{loading ? "Loading saved chat locks…" : "This chat is locked"}</Text>
            <Text>{error || "Enter the password to view this chat. This local screen does not encrypt messages."}</Text>
            {!loading && <Button onClick={onUnlock}>Unlock Chat</Button>}
            {error && <Button onClick={onRetry}>Retry loading locks</Button>}
            <Button look={Button.Looks.LINK} onClick={onLeave}>Leave Chat</Button>
        </div>
    </section>;
}

function LockOverlay({ target }: { target: HTMLElement; }) {
    const channelId = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const [, update] = useReducer(value => value + 1, 0);
    const config = settings.use(OVERLAY_SETTINGS);
    useEffect(() => subscribeLocks(update), []);
    const locked = !!channelId && isLocked(channelId);
    useEffect(() => {
        if (!locked) return;
        const saved = new Map<HTMLElement, { inert: boolean; aria: string | null; }>();
        const protect = () => {
            for (const child of Array.from(target.children)) {
                if (!(child instanceof HTMLElement) || child === mount || saved.has(child)) continue;
                saved.set(child, { inert: child.inert, aria: child.getAttribute("aria-hidden") });
                child.inert = true;
                child.setAttribute("aria-hidden", "true");
                child.classList.add("vc-password-obscured");
            }
        };
        const restore = () => {
            saved.forEach((value, child) => {
                child.inert = value.inert;
                if (value.aria === null) child.removeAttribute("aria-hidden"); else child.setAttribute("aria-hidden", value.aria);
                child.classList.remove("vc-password-obscured");
            });
            target.classList.remove("vc-password-chat");
        };
        target.classList.add("vc-password-chat");
        protect();
        protectChildren = protect;
        restoreChildren = restore;
        return () => { protectChildren = undefined; restoreChildren = undefined; restore(); };
    }, [target, locked]);
    if (!locked) return null;
    return <LockScreen channelId={channelId} loading={!isDataLoaded()} error={getLoadError()} backgroundImage={config.backgroundImage} blur={config.blur}
        onUnlock={() => openAccessModal(channelId)} onRetry={() => { void initData(); }} onLeave={() => NavigationRouter.transitionTo("/channels/@me")} />;
}

function syncOverlay() {
    const token = ChatClasses.chatContent?.split(" ")[0];
    const target = token ? document.getElementsByClassName(token)[0] : undefined;
    if (!(target instanceof HTMLElement)) {
        if (mount && !mount.isConnected) detachOverlay();
        return;
    }
    if (mount?.parentElement === target) { protectChildren?.(); return; }
    detachOverlay();
    mount = document.createElement("div");
    mount.className = "vc-password-mount";
    target.appendChild(mount);
    root = createRoot(mount);
    root.render(<ErrorBoundary fallback={() => <div className="vc-password-overlay">Unable to display the lock. Disable PasswordProtect to recover access.</div>}><LockOverlay target={target} /></ErrorBoundary>);
}

function detachOverlay() {
    restoreChildren?.();
    restoreChildren = undefined;
    protectChildren = undefined;
    root?.unmount();
    root = undefined;
    mount?.remove();
    mount = undefined;
}

export function startOverlay() {
    syncOverlay();
    observer = new MutationObserver(syncOverlay);
    observer.observe(document.body, { childList: true, subtree: true });
}
export function stopOverlay() {
    observer?.disconnect();
    observer = undefined;
    detachOverlay();
}

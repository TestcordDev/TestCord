/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { HeaderBarButton } from "@api/HeaderBar";
import { ContextMenuApi, Menu } from "@webpack/common";

import { isPaused, markRead, scan, setPaused, unreadCount, useEngine } from "./engine";
import { openUI } from "./notify";
import { settings } from "./settings";

export function DiffIcon({ className }: { className?: string; }) {
    return (
        <svg className={className} width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 5a7 7 0 1 1-6.6 4.7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M3.2 5.2 5.4 10l4.5-2.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M12 8.5V12l2.4 1.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function quickMenu(e: any) {
    ContextMenuApi.openContextMenu(e, () => (
        <Menu.Menu navId="vc-serverdiff-quick" onClose={ContextMenuApi.closeContextMenu} aria-label="ServerDiff">
            <Menu.MenuItem id="sd-open" label="Open ServerDiff" action={() => openUI()} />
            <Menu.MenuItem id="sd-scan" label="Scan All Servers" action={() => void scan("manual")} />
            <Menu.MenuItem id="sd-read" label="Mark All as Read" action={() => markRead("all")} />
            <Menu.MenuSeparator />
            <Menu.MenuCheckboxItem id="sd-pause" label="Pause Monitoring" checked={isPaused()} action={() => void setPaused(!isPaused())} />
        </Menu.Menu>
    ));
}

export function ServerDiffHeaderButton() {
    useEngine();
    const n = unreadCount();
    return (
        <div className="vc-sd-hb">
            <HeaderBarButton
                tooltip={`ServerDiff${n ? ` · ${n} new` : ""}${isPaused() ? " (paused)" : ""}`}
                icon={DiffIcon}
                onClick={() => openUI()}
                onContextMenu={quickMenu}
            />
            {n > 0 && settings.store.unreadBadge && <span className="vc-sd-hb-badge">{n > 99 ? "99+" : n}</span>}
        </div>
    );
}

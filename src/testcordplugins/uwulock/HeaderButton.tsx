/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// All header bar integration is isolated here.
import { addHeaderBarButton, HeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { ContextMenuApi, Menu, React } from "@webpack/common";

import { openManager } from "./modal";
import { clearLocks, settings } from "./settings";
import { setArmed, state, subscribe } from "./state";

function UwuIcon({ on }: { on: boolean }) {
    return (
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: on ? 1 : 0.6 }}>
            <circle cx="12" cy="12" r="9" />
            <path d="M7.5 10.2c.6-.9 1.6-.9 2.2 0" />
            <path d="M14.3 10.2c.6-.9 1.6-.9 2.2 0" />
            <path d="M9.5 14.2c.9 1.1 2 1.1 2.5 0 .5 1.1 1.6 1.1 2.5 0" />
            {!on && <path d="M4 4l16 16" />}
        </svg>
    );
}

function toggle() {
    const next = !settings.store.enabled;
    settings.store.enabled = next;
    setArmed(next);
}

function Btn() {
    const { enabled } = settings.use(["enabled"]);
    const [, force] = React.useReducer((x: number) => x + 1, 0);
    React.useEffect(() => subscribe(force), []);
    const on = enabled && state.armed;
    const tip = on ? "uwulock: active (right-click for menu)" : enabled ? "uwulock: waiting for activation" : "uwulock: disabled";

    return (
        <HeaderBarButton
            tooltip={tip}
            icon={() => <UwuIcon on={on} />}
            onClick={toggle}
            onContextMenu={(e: React.MouseEvent) =>
                ContextMenuApi.openContextMenu(e, () => (
                    <Menu.Menu navId="uwulock-header" onClose={ContextMenuApi.closeContextMenu} aria-label="uwulock">
                        <Menu.MenuItem id="uwl-manager" label="Open Manager" action={openManager} />
                        <Menu.MenuItem id="uwl-toggle" label={enabled ? "Disable" : "Enable"} action={toggle} />
                        {!state.armed && <Menu.MenuItem id="uwl-arm" label="Activate in This Client" action={() => setArmed(true)} />}
                        <Menu.MenuSeparator />
                        <Menu.MenuItem id="uwl-clear" label="Unlock Everyone" color="danger" action={clearLocks} />
                    </Menu.Menu>
                ))
            }
        />
    );
}

export const addButton = () => addHeaderBarButton("uwulock", () => <Btn />, 1);
export const removeButton = () => removeHeaderBarButton("uwulock");

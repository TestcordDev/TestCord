/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { Button } from "@components/Button";
import { Forms, React, showToast, Toasts } from "@webpack/common";

import { DEFAULT_VIEWS, type DefaultView, parseSiteRules } from "./links";
import { settings } from "./settings";
import { clearBrowserData } from "./sideBrowser";

export function SettingsPanel() {
    const values = settings.use(["defaultView", "mode", "sites", "privateMode"]);
    const [clearing, setClearing] = React.useState(false);
    const parsed = parseSiteRules(values.sites);
    const chromeTabsEnabled = isPluginEnabled("ChromeTabs");
    const selectedDefaultView = DEFAULT_VIEWS.includes(values.defaultView as DefaultView) ? values.defaultView : "glance";

    const onClearData = () => {
        if (clearing) return;
        setClearing(true);
        void clearBrowserData().then(ok => {
            showToast(
                ok ? "Side Browser cookies, storage, and cache cleared." : "Couldn't clear Side Browser data.",
                ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE
            );
        }).finally(() => setClearing(false));
    };

    return (
        <section className="tc-side-browser-settings">
            <Forms.FormTitle tag="h3">Side Browser</Forms.FormTitle>
            <Forms.FormText>
                Clicked links open in a Glance popup, docked sidebar, or Chrome tab (when ChromeTabs is enabled). With ChromeTabs enabled, you can also use Open in Chrome Tab to move an open Glance or sidebar page into a full-size tab. Web tabs stay open as you switch tabs, but are not restored after restarting Discord. Untrusted-link confirmations still run before opening.
            </Forms.FormText>
            <Forms.FormDivider />

            <div className="tc-side-browser-settings-mode">
                <Forms.FormTitle tag="h5">Opening behavior</Forms.FormTitle>
                <label>
                    <span>Default view</span>
                    <select
                        aria-label="Default view"
                        value={selectedDefaultView}
                        onChange={event => { settings.store.defaultView = event.currentTarget.value as DefaultView; }}
                    >
                        <option value="glance">Glance popup (recommended)</option>
                        <option value="sidebar">Docked sidebar</option>
                        <option value="tab">Chrome tab (requires ChromeTabs)</option>
                    </select>
                </label>
                {selectedDefaultView === "tab" && !chromeTabsEnabled && (
                    <Forms.FormText>ChromeTabs is currently disabled. Links will open in the Glance popup until ChromeTabs is enabled.</Forms.FormText>
                )}
                <label>
                    <span>Links to intercept</span>
                    <select
                        aria-label="Links to open in Side Browser"
                        value={values.mode}
                        onChange={event => { settings.store.mode = event.currentTarget.value as "all" | "modifier" | "sites"; }}
                    >
                        <option value="all">Every link</option>
                        <option value="modifier">Only Ctrl/⌘-click or middle-click</option>
                        <option value="sites">Only listed sites</option>
                    </select>
                </label>
                <Forms.FormText>Ctrl/⌘-click or middle-click switches the normal action.</Forms.FormText>
            </div>

            <div className="tc-side-browser-settings-sites">
                <Forms.FormTitle tag="h5">Site rules</Forms.FormTitle>
                <Forms.FormText>
                    Hostnames only: subdomains are included; schemes and paths are ignored. Prefix a host with ! to always open it in your default browser.
                </Forms.FormText>
                <textarea
                    aria-label="Side Browser site rules"
                    value={values.sites}
                    onChange={event => { settings.store.sites = event.currentTarget.value; }}
                    placeholder={"youtube.com\n!github.com"}
                    rows={4}
                />
                <p>{parsed.open.length} in-app rules; {parsed.never.length} external-browser rules. Invalid lines are ignored.</p>
                <div className="tc-side-browser-settings-row">
                    <Button onClick={() => { settings.store.sites = ""; }}>Clear site list</Button>
                </div>
            </div>

            <Forms.FormDivider />

            <div className="tc-side-browser-settings-session">
                <Forms.FormTitle tag="h5">Browser session &amp; privacy</Forms.FormTitle>
                <Forms.FormText>
                    Side Browser runs in its own isolated browser partition completely separate from Discord&apos;s session and cookies. By default, logins and cookies are remembered across opens.
                </Forms.FormText>
                <label className="tc-side-browser-settings-toggle">
                    <input
                        type="checkbox"
                        checked={!!values.privateMode}
                        onChange={event => { settings.store.privateMode = event.currentTarget.checked; }}
                    />
                    <span>Private mode (wipe cookies, storage, and cache on every close)</span>
                </label>
                <div className="tc-side-browser-settings-row">
                    <Button disabled={clearing} onClick={onClearData}>
                        {clearing ? "Clearing…" : "Clear browsing data"}
                    </Button>
                </div>
            </div>
        </section>
    );
}

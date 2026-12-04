/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * Adapted from Evi's Side Browser (BleedDev/evi), 2026.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { copyToClipboard } from "@utils/clipboard";
import { Button } from "@components/Button";
import { definePluginSettings } from "@api/Settings";
import { Forms } from "@webpack/common";
import { OptionType } from "@utils/types";
import { parseSiteRules } from "./links";

const settings = definePluginSettings({
    mode: {
        type: OptionType.SELECT,
        description: "Choose which links you open in chat are shown beside the conversation. Ctrl/⌘-click or middle-click switches the normal action. Discord invite, channel, message and application links always stay in Discord.",
        options: [
            { label: "Every link", value: "all", default: true },
            { label: "Only Ctrl/⌘-click or middle-click", value: "modifier" },
            { label: "Only sites in the list below", value: "sites" },
        ]
    },
    sites: {
        type: OptionType.STRING,
        description: "One hostname per line or comma-separated. In sites-only mode, these open in the panel. Prefix a host with ! to always use your browser; # begins a comment.",
        default: "",
        multiline: true,
        placeholder: "youtube.com\n!github.com",
        isValid(value: string) { return value.length <= 4000 ? true : "Enter a shorter site list."; }
    }
});

export function SettingsPanel() {
    const values = settings.use(["mode", "sites"]);
    const parsed = parseSiteRules(values.sites);
    return <section className="tc-side-browser-settings">
        <Forms.FormTitle tag="h3">Side Browser</Forms.FormTitle>
        <Forms.FormText>Links which start a browser window are covered by Discord's own untrusted-link confirmation before the side panel opens. Links refused by Link Safety still need its separate confirmation.</Forms.FormText>
        <Forms.FormDivider />
        <div className="tc-side-browser-settings-mode">
            <Forms.FormTitle tag="h5">Links to open in the panel</Forms.FormTitle>
            <Forms.FormText>Use the mode setting below. Ctrl/⌘-click or middle-click switches the normal action.</Forms.FormText>
            <label>
                <span>Mode</span>
                <select aria-label="Links to open in the panel" value={values.mode} onChange={event => { settings.store.mode = event.currentTarget.value as "all" | "modifier" | "sites"; }}>
                    <option value="all">Every link</option>
                    <option value="modifier">Only Ctrl/⌘-click or middle-click</option>
                    <option value="sites">Only listed sites</option>
                </select>
            </label>
        </div>
        <div className="tc-side-browser-settings-sites">
            <Forms.FormTitle tag="h5">Sites</Forms.FormTitle>
            <Forms.FormText>Hostnames only: subdomains are included; schemes and paths are ignored. Prefix a host with ! to always open it in your browser.</Forms.FormText>
            <textarea aria-label="Side Browser site rules" value={values.sites} onChange={event => { settings.store.sites = event.currentTarget.value; }} placeholder="youtube.com&#10;!github.com" rows={5} />
            <p>{parsed.open.length} panel rules; {parsed.never.length} browser-only rules. Invalid lines are ignored.</p>
            <Button onClick={() => { settings.store.sites = ""; }}>Clear site list</Button>
        </div>
        <Forms.FormDivider />
        <Forms.FormTitle tag="h5">Separate page session</Forms.FormTitle>
        <Forms.FormText>Pages use a separate temporary browser session without Discord cookies or storage. Camera, microphone, other device permissions, pop-ups and app protocols are blocked. Closing the panel clears this session's stored data and cache.</Forms.FormText>
    </section>;
}

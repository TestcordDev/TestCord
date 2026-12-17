/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { OptionComponentMap } from "@components/settings/tabs/plugins/components";
import { openPluginModal } from "@components/settings/tabs/plugins/PluginModal";
import { getPluginId } from "@utils/pluginIds";
import { Modal, React, SettingsRouter, TextInput, useEffect, useReducer, useState } from "@webpack/common";

import Plugins from "~plugins";

import { getKeybinds, KeybindDefinition, onRegistryChange, setKeybindEnabled, updateKeybind } from "./registry";
import { searchSettings, SettingResult } from "./search";

function SelectedSetting({ result, close }: { result: SettingResult; close(): void; }) {
    const { plugin, schema, key } = result;
    const pluginId = getPluginId(plugin);
    useSettings([`plugins.${pluginId}.*`]);
    const [restart, setRestart] = useState(false);
    if (!key) return null;
    const binding = getKeybinds().find(binding => binding.plugin === schema.plugin && (binding.key === key || binding.enabledKey === key));
    if (binding) return <KeybindRow definition={binding} />;
    const setting = schema.settings.def[key];
    if (!setting) return null;
    const Component = OptionComponentMap[setting.type];
    return <section className="vc-better-settings-selection">
        <Heading tag="h3">{schema.plugin} / {result.label}</Heading>
        {result.section && <Paragraph>{result.section}</Paragraph>}
        <Component id={key} setting={setting} definedSettings={schema.settings} pluginSettings={schema.settings.store as { enabled: boolean; [key: string]: unknown; }} closePluginSettings={close} onChange={value => {
            schema.settings.store[key] = value;
            if (setting.restartNeeded) setRestart(true);
        }} />
        {restart && <Paragraph role="status">Restart Discord to apply this setting. Nothing has been restarted.</Paragraph>}
        <Button variant="secondary" onClick={() => openPluginModal(plugin)}>All {schema.plugin} settings</Button>
    </section>;
}

function KeybindRow({ definition }: { definition: KeybindDefinition; }) {
    const { settings, key, enabledKey } = definition;
    const keys = enabledKey ? [key, enabledKey] : [key];
    const store = settings.use(keys);
    const [draft, setDraft] = useState(String(store[key]));
    const [error, setError] = useState<string | null>(null);
    useEffect(() => setDraft(String(store[key])), [store[key]]);
    return <section className="vc-better-settings-keybind">
        <Heading tag="h4">{definition.plugin}: {definition.label}</Heading>
        {definition.unavailableReason && <Paragraph>{definition.unavailableReason}</Paragraph>}
        <TextInput aria-label={`${definition.plugin}: ${definition.label}`} value={draft} disabled={Boolean(definition.unavailableReason)} onChange={setDraft} />
        <Button disabled={Boolean(definition.unavailableReason)} onClick={() => setError(updateKeybind(definition, draft))}>Save keybind</Button>
        {enabledKey && <FormSwitch title="Enable shortcut" value={store[enabledKey] === true} onChange={value => setError(setKeybindEnabled(definition, value))} />}
        {error && <Paragraph role="alert">{error}</Paragraph>}
    </section>;
}

export const SettingsHub = ErrorBoundary.wrap(function SettingsHub({ initialQuery = "", close = () => {} }: { initialQuery?: string; close?(): void; }) {
    const [query, setQuery] = useState(initialQuery);
    const [selected, setSelected] = useState<SettingResult | null>(null);
    const [keybindView, setKeybindView] = useState(false);
    const [, update] = useReducer(n => n + 1, 0);
    useEffect(() => onRegistryChange(update), []);
    const results = keybindView ? [] : searchSettings(Plugins, query);
    const keybinds = getKeybinds().filter(definition => `${definition.plugin} ${definition.label}`.toLowerCase().includes(query.trim().toLowerCase()));
    return <div className="vc-better-settings-hub">
        <Heading tag="h2">Plugin settings and keybinds</Heading>
        <div className="vc-better-settings-actions">
            <Button aria-pressed={!keybindView} variant="secondary" onClick={() => setKeybindView(false)}>Plugin settings</Button>
            <Button aria-pressed={keybindView} variant="secondary" onClick={() => setKeybindView(true)}>Global plugin keybinds</Button>
            <Button variant="secondary" onClick={() => SettingsRouter.openUserSettings("keybinds_panel")}>Discord keybinds</Button>
        </div>
        <TextInput aria-label="Search plugins, settings and keybinds" placeholder="Search plugins, setting names or descriptions" value={query} onChange={setQuery} />
        {keybindView
            ? <><Paragraph>Shortcuts are edited in their owners' existing settings. HotkeyNav layers use modifiers plus digits 1 to 9. Conflicts cover registered plugin shortcuts, not Discord or operating-system shortcuts.</Paragraph>{keybinds.map(definition => <ErrorBoundary key={`${definition.plugin}:${definition.key}`}><KeybindRow definition={definition} /></ErrorBoundary>)}</>
            : <>
                <Paragraph role="status">{results.length} matching plugins and settings. Showing up to 60; narrow your search for more.</Paragraph>
                <div className="vc-better-settings-results">{results.slice(0, 60).map(result => <Button key={`${result.schema.plugin}:${result.key ?? ""}`} variant="secondary" onClick={() => result.key ? setSelected(result) : openPluginModal(result.plugin)}>{result.schema.plugin}{result.key ? ` / ${result.label}` : " (all settings)"}</Button>)}</div>
                {selected && <ErrorBoundary key={`${selected.schema.plugin}:${selected.key}`}><SelectedSetting result={selected} close={close} /></ErrorBoundary>}
            </>}
    </div>;
}, { noop: true });

export function HubModal(props: Omit<React.ComponentProps<typeof Modal>, "title"> & { initialQuery?: string; }) {
    return <Modal {...props} size="lg" title="Plugin settings and keybinds"><SettingsHub initialQuery={props.initialQuery} close={props.onClose} /></Modal>;
}

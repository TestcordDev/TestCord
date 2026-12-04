/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { React, Select, TextArea, TextInput, useState } from "@webpack/common";

import { DEFAULT_PROFILE, type DeliveryProfile, parseConfiguration, type RuleConditions, type VipRule } from "./rules";

interface EditorProps {
    rulesRaw: string;
    profilesRaw: string;
    onSave(rules: string, profiles: string): void;
}

const CONDITION_FIELDS = [
    ["userIds", "Author user IDs"], ["channelIds", "Channel IDs"], ["categoryIds", "Category IDs"],
    ["guildIds", "Guild IDs"], ["roleIds", "Author role IDs (not mentions)"], ["mentionedRoleIds", "Mentioned role IDs"],
    ["channelKinds", "Channel kinds: dm, groupDm, guild"], ["mentionTypes", "Mention types: user, role, everyone, here"]
] as const;
const OVERRIDES = [
    ["allowDnd", "Allow in Do Not Disturb"], ["allowStreamer", "Allow in streamer mode (generic text only)"],
    ["allowMuted", "Allow in muted channels/categories/guilds/DMs"], ["allowNoMessages", "Allow when notifications are set to No Messages"],
    ["allowSelectedChannel", "Allow in the selected channel"]
] as const;

function Choice({ label, value, values, onChange }: { label: string; value: string; values: readonly string[]; onChange(value: string): void; }) {
    return <div role="group" aria-label={label}>
        <Paragraph>{label}</Paragraph>
        <Select options={values.map(v => ({ label: v || "First profile", value: v }))} select={(v: string) => onChange(v)} isSelected={v => v === value} serialize={v => String(v)} />
    </div>;
}

function ListField({ label, values, onChange, keywords = false }: { label: string; values?: readonly string[]; onChange(values: string[]): void; keywords?: boolean; }) {
    const [text, setText] = useState((values ?? []).join(keywords ? "\n" : ", "));
    const change = (value: string) => {
        setText(value);
        onChange(value.split(keywords ? "\n" : ",").map(v => v.trim()).filter(Boolean));
    };
    return <label><Paragraph>{label}</Paragraph>{keywords
        ? <TextArea value={text} onChange={change} />
        : <TextInput value={text} onChange={change} />}</label>;
}

export function ConfigEditor({ rulesRaw, profilesRaw, onSave }: EditorProps) {
    const initial = parseConfiguration(rulesRaw, profilesRaw);
    const [rules, setRules] = useState<VipRule[]>(initial.ok ? initial.value.rules : []);
    const [profiles, setProfiles] = useState<DeliveryProfile[]>(initial.ok ? initial.value.profiles : [{ ...DEFAULT_PROFILE }]);
    const [rawRules, setRawRules] = useState(rulesRaw);
    const [rawProfiles, setRawProfiles] = useState(profilesRaw);
    const [error, setError] = useState(initial.ok ? "" : initial.error);
    const [repair, setRepair] = useState(!initial.ok);
    const [version, setVersion] = useState(0);
    const [saved, setSaved] = useState(false);
    const updateRule = (index: number, change: Partial<VipRule>) => { setSaved(false); setRules(rules.map((r, i) => i === index ? { ...r, ...change } : r)); };
    const updateProfile = (index: number, change: Partial<DeliveryProfile>) => { setSaved(false); setProfiles(profiles.map((p, i) => i === index ? { ...p, ...change } : p)); };
    const updateCondition = (index: number, change: Partial<RuleConditions>) => updateRule(index, { conditions: { ...rules[index].conditions, ...change } });
    return <section aria-label="Message notification rules and profiles">
        <Paragraph>First matching enabled rule wins. Groups use ALL by default, values in a list use ANY. Legacy Users below remains a final fallback using the safe built-in profile. Rules and profiles are saved together, only after validation.</Paragraph>
        <Paragraph>Each profile can request native desktop, in-client toast and/or sound. Native needs existing granted permission and can still be suppressed by the OS. No permission prompt or client settings are changed. Toast/audio APIs confirm submission or completion, not guaranteed visibility/audibility. HTTPS audio follows the normal CSP. Streamer overrides use generic text, never message contents.</Paragraph>
        <Paragraph>Native notification permission: {typeof Notification === "undefined" ? "unavailable on this platform" : Notification.permission}. Failed attempts are deduplicated for 60 seconds. Cooldown is consumed only when at least one requested delivery succeeds.</Paragraph>
        {error && <Paragraph role="alert">{error}</Paragraph>}
        {saved && <Paragraph role="status">Rules and profiles saved.</Paragraph>}
        {!repair && <div key={version}>
            <Heading>Delivery profiles</Heading>
            {profiles.map((profile, index) => <fieldset key={index}>
                <legend>Profile {index + 1}</legend>
                <label><Paragraph>Name</Paragraph><TextInput value={profile.name} onChange={name => {
                    setRules(rules.map(rule => rule.profile === profile.name ? { ...rule, profile: name } : rule));
                    updateProfile(index, { name });
                }} /></label>
                <FormSwitch title="Native desktop notification" value={profile.native === true} onChange={native => updateProfile(index, { native })} />
                <FormSwitch title="In-client toast" value={profile.toast !== false} onChange={toast => updateProfile(index, { toast })} />
                <label><Paragraph>Sound (empty to disable, built-in name such as message1, or HTTPS URL)</Paragraph><TextInput value={profile.sound ?? ""} onChange={sound => updateProfile(index, { sound })} /></label>
                <label><Paragraph>Volume (0 to 100)</Paragraph><TextInput type="number" value={String(profile.volume ?? 100)} onChange={value => updateProfile(index, { volume: Number(value) })} /></label>
                <label><Paragraph>Cooldown in milliseconds (0 to 3600000)</Paragraph><TextInput type="number" value={String(profile.cooldownMs ?? 0)} onChange={value => updateProfile(index, { cooldownMs: Number(value) })} /></label>
                <Choice label="Share cooldown by" value={profile.cooldownKey ?? "channel"} values={["channel", "rule", "author", "profile"]} onChange={value => {
                    if (value === "channel" || value === "rule" || value === "author" || value === "profile") updateProfile(index, { cooldownKey: value });
                }} />
                {OVERRIDES.map(([key, label]) => <FormSwitch key={key} title={label} value={profile[key] === true} onChange={value => updateProfile(index, { [key]: value })} />)}
                <Button variant="dangerSecondary" disabled={profiles.length < 2} onClick={() => { setProfiles(profiles.filter((_, i) => i !== index)); setSaved(false); }}>Remove profile</Button>
            </fieldset>)}
            <Button disabled={profiles.length >= 50} onClick={() => { setProfiles([...profiles, { ...DEFAULT_PROFILE, name: `profile-${crypto.randomUUID()}` }]); setSaved(false); }}>Add profile</Button>
            <Heading>Ordered rules</Heading>
            {rules.map((rule, index) => <fieldset key={rule.id}>
                <legend>Rule {index + 1}</legend>
                <label><Paragraph>Name</Paragraph><TextInput value={rule.name ?? rule.id} onChange={name => updateRule(index, { name })} /></label>
                <FormSwitch title="Enabled" value={rule.enabled !== false} onChange={enabled => updateRule(index, { enabled })} />
                <Choice label="Delivery profile" value={rule.profile ?? ""} values={["", ...profiles.map(p => p.name)]} onChange={profile => updateRule(index, { profile: profile || undefined })} />
                <Choice label="Combine populated condition groups" value={rule.conditionMode ?? "all"} values={["all", "any"]} onChange={value => {
                    if (value === "all" || value === "any") updateRule(index, { conditionMode: value });
                }} />
                {CONDITION_FIELDS.map(([key, label]) => <ListField key={key} label={`${label} (comma separated)`} values={rule.conditions[key]} onChange={values => updateCondition(index, { [key]: values })} />)}
                <ListField label="Keywords (one per line)" keywords values={rule.conditions.keywords} onChange={keywords => updateCondition(index, { keywords })} />
                <Choice label="Keywords must match" value={rule.conditions.keywordMode ?? "any"} values={["any", "all"]} onChange={value => {
                    if (value === "all" || value === "any") updateCondition(index, { keywordMode: value });
                }} />
                <FormSwitch title="Case sensitive keywords" value={rule.conditions.caseSensitive === true} onChange={caseSensitive => updateCondition(index, { caseSensitive })} />
                <Button variant="secondary" disabled={index === 0} onClick={() => {
                    const next = [...rules]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setRules(next); setSaved(false);
                }}>Move up</Button>
                <Button variant="secondary" disabled={index === rules.length - 1} onClick={() => {
                    const next = [...rules]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; setRules(next); setSaved(false);
                }}>Move down</Button>
                <Button variant="dangerSecondary" onClick={() => { setRules(rules.filter((_, i) => i !== index)); setSaved(false); }}>Remove rule</Button>
            </fieldset>)}
            <Button disabled={rules.length >= 100} onClick={() => { setRules([...rules, { id: crypto.randomUUID(), enabled: true, conditions: {} }]); setSaved(false); }}>Add rule</Button>
            <Button onClick={() => {
                const rulesJson = JSON.stringify(rules);
                const profilesJson = JSON.stringify(profiles);
                const parsed = parseConfiguration(rulesJson, profilesJson);
                setError(parsed.ok ? "" : parsed.error);
                if (!parsed.ok) return;
                onSave(rulesJson, profilesJson);
                setRawRules(rulesJson); setRawProfiles(profilesJson); setSaved(true);
            }}>Save rules and profiles</Button>
        </div>}
        <details open={repair}>
            <summary>Advanced JSON import and repair (does not save until Save rules and profiles)</summary>
            <label><Paragraph>Rules JSON</Paragraph><TextArea value={rawRules} onChange={setRawRules} /></label>
            <label><Paragraph>Profiles JSON</Paragraph><TextArea value={rawProfiles} onChange={setRawProfiles} /></label>
            <Button variant="secondary" onClick={() => {
                const parsed = parseConfiguration(rawRules, rawProfiles);
                setError(parsed.ok ? "" : parsed.error);
                if (!parsed.ok) return;
                setRules(parsed.value.rules); setProfiles(parsed.value.profiles); setRepair(false); setSaved(false); setVersion(version + 1);
            }}>Load JSON into editor</Button>
        </details>
    </section>;
}

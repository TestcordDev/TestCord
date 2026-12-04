/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import managedStyle from "./styles.css?managed";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput } from "@webpack/common";

type WarningRule = { id: string; match: string; message: string; };

const makeRule = (): WarningRule => ({ id: Math.random().toString(36).slice(2), match: "", message: "" });
const defaultRules = (): WarningRule[] => [makeRule()];

const settings = definePluginSettings({
    noEveryoneWarning: {
        type: OptionType.BOOLEAN,
        description: "Suppress Discord's @everyone and @here mention warning.",
        default: true
    },
    noTokenWarning: {
        type: OptionType.BOOLEAN,
        description: "Suppress Discord's API token warning.",
        default: true
    },
    warningRules: {
        type: OptionType.CUSTOM,
        description: "Literal or /regex/flags rules that show a warning before sending.",
        default: defaultRules()
    },
    customWarnings: {
        type: OptionType.COMPONENT,
        description: "Configure custom send warnings.",
        component: () => {
            const { warningRules } = settings.use(["warningRules"]);
            const rules = (warningRules ?? []) as WarningRule[];
            const setRules = (next: WarningRule[]) => { (settings.store as any).warningRules = next; };
            return (
                <div>
                    <div>Use plain text or /pattern/flags. The last empty row is ready for a new rule.</div>
                    {rules.map((rule, index) => (
                        <div key={rule.id} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: "8px", marginBottom: "8px" }}>
                            <TextInput
                                value={rule.match}
                                placeholder="Match text or /regex/flags"
                                onChange={value => setRules(rules.map((r, i) => i === index ? { ...r, match: value } : r))}
                                spellCheck={false}
                            />
                            <TextInput
                                value={rule.message}
                                placeholder="Warning message"
                                onChange={value => setRules(rules.map((r, i) => i === index ? { ...r, message: value } : r))}
                                spellCheck={false}
                            />
                            <Button variant="dangerPrimary" onClick={() => setRules(rules.filter((_, i) => i !== index))}>Remove</Button>
                        </div>
                    ))}
                    <Button variant="secondary" onClick={() => setRules([...rules, makeRule()])}>Add rule</Button>
                </div>
            );
        }
    }
});

function getCustomWarnings() {
    return (settings.store.warningRules as WarningRule[]).flatMap(rule => {
        if (!rule.match) return [];
        const regexMatch = rule.match.match(/^\/(.+)\/([gimsuy]*)$/);
        let matcher: (content: string) => boolean;
        if (regexMatch) {
            try {
                const regex = new RegExp(regexMatch[1], regexMatch[2]);
                matcher = content => { regex.lastIndex = 0; return regex.test(content); };
            } catch {
                return [];
            }
        } else {
            const needle = rule.match.toLowerCase();
            matcher = content => content.toLowerCase().includes(needle);
        }
        return [{
            check: (content: string) => matcher(content) && { body: rule.message || "Are you sure you want to send this?" },
            analyticsType: `Custom: ${rule.match}`
        }];
    });
}

export default definePlugin({
    id: "CustomSendWarnings",
    name: "CustomSendWarnings",
    description: "Suppress Discord's token and @everyone warnings and add configurable literal or regex send warnings.",
    authors: [{ name: "RoScripter999", id: 1352787303168344095n }],
    tags: ["Utility", "Chat"],
    enabledByDefault: false,
    managedStyle,
    searchTerms: ["NoSendWarnings"],
    settings,
    getCustomWarnings,
    patches: [
        {
            find: "@Everyone Warning",
            replacement: [
                {
                    match: /check\((\i),(\i),(\i)\)\{/,
                    replace: "check($1,$2,$3){if($self.settings.store.noEveryoneWarning)return false;"
                },
                {
                    match: /check:(\i)=>(!!\i\.\i\.test\(\1\))/,
                    replace: "check:$1=>!$self.settings.store.noTokenWarning&&$2"
                },
                {
                    match: /analyticsType:"API Token Warning"\}/,
                    replace: 'analyticsType:"API Token Warning"},...$self.getCustomWarnings()'
                }
            ]
        }
    ]
});

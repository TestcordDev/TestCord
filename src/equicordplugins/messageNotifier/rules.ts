/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ChannelKind = "dm" | "groupDm" | "guild";
export type MentionType = "user" | "role" | "everyone" | "here";
export type CooldownKey = "channel" | "rule" | "author" | "profile";
export type MatchMode = "all" | "any";

export interface RuleConditions {
    userIds?: string[];
    channelIds?: string[];
    categoryIds?: string[];
    guildIds?: string[];
    roleIds?: string[];
    mentionedRoleIds?: string[];
    channelKinds?: ChannelKind[];
    mentionTypes?: MentionType[];
    keywords?: string[];
    keywordMode?: MatchMode;
    caseSensitive?: boolean;
}

export interface VipRule {
    id: string;
    name?: string;
    enabled?: boolean;
    profile?: string;
    conditionMode?: MatchMode;
    conditions: RuleConditions;
}

export interface DeliveryProfile {
    name: string;
    sound?: string;
    volume?: number;
    native?: boolean;
    toast?: boolean;
    cooldownMs?: number;
    cooldownKey?: CooldownKey;
    allowDnd?: boolean;
    allowStreamer?: boolean;
    allowMuted?: boolean;
    allowNoMessages?: boolean;
    allowSelectedChannel?: boolean;
}

export interface MessageFacts {
    authorId: string;
    channelId: string;
    guildId: string | null;
    categoryId: string | null;
    channelKind: ChannelKind;
    authorRoleIds: string[];
    mentionedRoleIds: string[];
    mentionTypes: MentionType[];
    content: string;
}

export interface GateState {
    dnd: boolean;
    streamerMode: boolean;
    muted: boolean;
    noMessages: boolean;
    selectedChannel: boolean;
}

export const DEFAULT_PROFILE: DeliveryProfile = { name: "default", toast: true, cooldownMs: 0, cooldownKey: "channel" };
export const MAX_COOLDOWN_MS = 3_600_000;
const LIST_KEYS = ["userIds", "channelIds", "categoryIds", "guildIds", "roleIds", "mentionedRoleIds", "channelKinds", "mentionTypes", "keywords"] as const;
const GATE_KEYS = ["allowDnd", "allowStreamer", "allowMuted", "allowNoMessages", "allowSelectedChannel"] as const;
const CONDITION_KEYS = [...LIST_KEYS, "keywordMode", "caseSensitive"];
const RULE_KEYS = ["id", "name", "enabled", "profile", "conditionMode", "conditions"];
const PROFILE_KEYS = ["name", "sound", "volume", "native", "toast", "cooldownMs", "cooldownKey", ...GATE_KEYS];

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.length <= 100 && value.every(v => typeof v === "string" && v.trim().length > 0 && v.length <= 200);
}

function oneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
    return typeof value === "string" && values.some(v => v === value);
}

function nonempty(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0 && value.length <= 80;
}

export function validSound(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 2048) return false;
    if (value === "" || /^[\w-]+$/.test(value)) return true;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
    } catch {
        return false;
    }
}

function isConditions(value: unknown): value is RuleConditions {
    if (!object(value) || Object.keys(value).some(k => !CONDITION_KEYS.includes(k))) return false;
    for (const key of LIST_KEYS) {
        const list = value[key];
        if (list === undefined) continue;
        if (!stringList(list)) return false;
        if (key === "mentionTypes" && !list.every(v => oneOf(v, ["user", "role", "everyone", "here"]))) return false;
        if (key === "channelKinds" && !list.every(v => oneOf(v, ["dm", "groupDm", "guild"]))) return false;
        if (key !== "keywords" && key !== "mentionTypes" && key !== "channelKinds" && !list.every(v => /^\d{1,20}$/.test(v))) return false;
    }
    return (value.keywordMode === undefined || oneOf(value.keywordMode, ["all", "any"]))
        && (value.caseSensitive === undefined || typeof value.caseSensitive === "boolean");
}

function isRule(value: unknown): value is VipRule {
    if (!object(value) || !isConditions(value.conditions)) return false;
    const { conditions } = value;
    return Object.keys(value).every(k => RULE_KEYS.includes(k))
        && nonempty(value.id) && value.id !== "legacy-users"
        && (value.name === undefined || nonempty(value.name))
        && (value.enabled === undefined || typeof value.enabled === "boolean")
        && (value.profile === undefined || nonempty(value.profile))
        && (value.conditionMode === undefined || oneOf(value.conditionMode, ["all", "any"]))
        && LIST_KEYS.some(k => (conditions[k]?.length ?? 0) > 0);
}

function isProfile(value: unknown): value is DeliveryProfile {
    if (!object(value) || Object.keys(value).some(k => !PROFILE_KEYS.includes(k)) || !nonempty(value.name)) return false;
    if (value.sound !== undefined && !validSound(value.sound)) return false;
    for (const key of ["native", "toast", ...GATE_KEYS]) {
        if (value[key] !== undefined && typeof value[key] !== "boolean") return false;
    }
    return (value.volume === undefined || (typeof value.volume === "number" && Number.isFinite(value.volume) && value.volume >= 0 && value.volume <= 100))
        && (value.cooldownMs === undefined || (typeof value.cooldownMs === "number" && Number.isInteger(value.cooldownMs) && value.cooldownMs >= 0 && value.cooldownMs <= MAX_COOLDOWN_MS))
        && (value.cooldownKey === undefined || oneOf(value.cooldownKey, ["channel", "rule", "author", "profile"]))
        && (value.native === true || value.toast !== false || (Boolean(value.sound) && (value.volume ?? 100) > 0));
}

export type Parsed<T> = { ok: true; value: T; } | { ok: false; error: string; };

function parseList<T>(raw: unknown, name: string, limit: number, guard: (value: unknown) => value is T, schema: string): Parsed<T[]> {
    if (typeof raw !== "string") return { ok: false, error: `${name} must be JSON text.` };
    if (raw.length > 262_144) return { ok: false, error: `${name} JSON must be at most 256 KiB.` };
    if (!raw.trim()) return { ok: true, value: [] };
    let data: unknown;
    try {
        data = JSON.parse(raw);
    } catch {
        return { ok: false, error: `${name} contains invalid JSON. Fix the JSON before saving.` };
    }
    if (!Array.isArray(data) || data.length > limit) return { ok: false, error: `${name} must be an array with at most ${limit} entries.` };
    const value: T[] = [];
    for (let i = 0; i < data.length; i++) {
        if (!guard(data[i])) return { ok: false, error: `${name}[${i}] is invalid. ${schema}` };
        value.push(data[i]);
    }
    return { ok: true, value };
}

export function parseRules(raw: unknown): Parsed<VipRule[]> {
    return parseList(raw, "Rules", 100, isRule, "Use a unique id (not legacy-users), a conditions object with at least one nonempty list, numeric IDs and known fields. Lists allow 100 entries; keywords allow 200 characters. Modes are all or any.");
}

export function parseProfiles(raw: unknown): Parsed<DeliveryProfile[]> {
    return parseList(raw, "Profiles", 50, isProfile, "Use a unique name, boolean delivery/override fields, volume 0 to 100, cooldownMs 0 to 3600000 and cooldownKey channel, rule, author or profile. Enable at least one delivery. Sound must be a built-in name or HTTPS URL (normal CSP applies).");
}

export function parseConfiguration(rulesRaw: unknown, profilesRaw: unknown): Parsed<{ rules: VipRule[]; profiles: DeliveryProfile[]; }> {
    const rules = parseRules(rulesRaw);
    if (!rules.ok) return rules;
    const profiles = parseProfiles(profilesRaw);
    if (!profiles.ok) return profiles;
    const resolved = profiles.value.length ? profiles.value : [{ ...DEFAULT_PROFILE }];
    if (new Set(rules.value.map(r => r.id)).size !== rules.value.length) return { ok: false, error: "Rule IDs must be unique." };
    if (new Set(resolved.map(p => p.name)).size !== resolved.length) return { ok: false, error: "Profile names must be unique." };
    const missing = rules.value.find(r => r.profile && !resolved.some(p => p.name === r.profile));
    if (missing) return { ok: false, error: `Rule ${missing.id} refers to missing profile ${missing.profile}. Choose an existing profile or the first profile.` };
    return { ok: true, value: { rules: rules.value, profiles: resolved } };
}

export function legacyRule(users: unknown): VipRule | null {
    if (typeof users !== "string") return null;
    const userIds = users.split(",").map(id => id.trim()).filter(id => /^\d{1,20}$/.test(id));
    return userIds.length ? { id: "legacy-users", conditions: { userIds } } : null;
}

function matchesGroup(facts: MessageFacts, conditions: RuleConditions, key: typeof LIST_KEYS[number]): boolean {
    const values: readonly string[] | undefined = conditions[key];
    if (!values?.length) return true;
    switch (key) {
        case "userIds": return values.includes(facts.authorId);
        case "channelIds": return values.includes(facts.channelId);
        case "categoryIds": return facts.categoryId !== null && values.includes(facts.categoryId);
        case "guildIds": return facts.guildId !== null && values.includes(facts.guildId);
        case "roleIds": return values.some(id => facts.authorRoleIds.includes(id));
        case "mentionedRoleIds": return values.some(id => facts.mentionedRoleIds.includes(id));
        case "channelKinds": return conditions.channelKinds?.includes(facts.channelKind) ?? false;
        case "mentionTypes": return conditions.mentionTypes?.some(t => facts.mentionTypes.includes(t)) ?? false;
        case "keywords": {
            const content = conditions.caseSensitive ? facts.content : facts.content.toLowerCase();
            const matches = (keyword: string) => content.includes(conditions.caseSensitive ? keyword : keyword.toLowerCase());
            return conditions.keywordMode === "all" ? values.every(matches) : values.some(matches);
        }
    }
}

export function isRuleConfigured(rule: VipRule): boolean {
    return rule.enabled !== false && LIST_KEYS.some(key => (rule.conditions[key]?.length ?? 0) > 0);
}

/** Groups default to AND, values inside each group to OR (keywords can use ALL). */
export function matchesRule(facts: MessageFacts, rule: VipRule): boolean {
    if (!isRuleConfigured(rule)) return false;
    const groups = LIST_KEYS.filter(key => rule.conditions[key]?.length);
    return rule.conditionMode === "any"
        ? groups.some(key => matchesGroup(facts, rule.conditions, key))
        : groups.every(key => matchesGroup(facts, rule.conditions, key));
}

export function findFirstMatch(facts: MessageFacts, rules: readonly VipRule[]): VipRule | null {
    return rules.find(rule => matchesRule(facts, rule)) ?? null;
}

export function resolveProfile(profiles: readonly DeliveryProfile[], name: string | undefined): DeliveryProfile | null {
    return name ? profiles.find(p => p.name === name) ?? null : profiles[0] ?? null;
}

export function gateAllows(profile: DeliveryProfile, state: GateState): boolean {
    return !(state.dnd && !profile.allowDnd || state.streamerMode && !profile.allowStreamer
        || state.muted && !profile.allowMuted || state.noMessages && !profile.allowNoMessages
        || state.selectedChannel && !profile.allowSelectedChannel);
}

export function cooldownKeyFor(profile: DeliveryProfile, rule: VipRule, facts: MessageFacts): string {
    switch (profile.cooldownKey ?? "channel") {
        case "rule": return JSON.stringify([profile.name, "rule", rule.id]);
        case "author": return JSON.stringify([profile.name, "author", facts.authorId]);
        case "profile": return JSON.stringify([profile.name]);
        case "channel": return JSON.stringify([profile.name, "channel", facts.channelId]);
    }
}

export function channelKindOf(type: number | undefined): ChannelKind {
    return type === 1 ? "dm" : type === 3 ? "groupDm" : "guild";
}

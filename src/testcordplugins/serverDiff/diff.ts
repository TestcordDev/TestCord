/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { UserStore } from "@webpack/common";

import { Change, ChannelSnap, FieldChange, RoleSnap, Severity, Snapshot } from "./types";
import {
    bitsOf, CH_TYPE, colorHex, CONTENT_FILTER, DANGEROUS, fmtDate, NOTIFICATIONS, PERMS, permsIn, prettyPerm, rid, VERIFICATION
} from "./util";

export const sevRank = (s: Severity) => (s === "danger" ? 2 : s === "warn" ? 1 : 0);
const maxSev = (a: Severity, b: Severity): Severity => (sevRank(a) >= sevRank(b) ? a : b);

export function chTitle(c: ChannelSnap | undefined, fallback = "unknown channel") {
    if (!c) return fallback;
    if (c.type === 4) return `📁 ${c.name}`;
    if (c.type === 2 || c.type === 13) return `🔊 ${c.name}`;
    if (c.type === 15 || c.type === 16) return `💬 ${c.name}`;
    return `#${c.name}`;
}

const yn = (b: boolean) => (b ? "Yes" : "No");
const dash = (v: any) => (v === null || v === undefined || v === "" ? "-" : String(v));
const cut = (s: string | null, n = 80) => (s == null ? "-" : s.length > n ? s.slice(0, n) + "…" : s);

function mk(c: Omit<Change, "id">): Change {
    return { id: rid(), ...c };
}

function find<T>(a: Record<string, T>, b: Record<string, T>, id: string): T | undefined {
    return b[id] ?? a[id];
}

function nameOfChannel(a: Snapshot, b: Snapshot, id: string | null) {
    if (!id) return "None";
    return chTitle(find(a.channels, b.channels, id), `channel ${id}`);
}

function subjectName(a: Snapshot, b: Snapshot, id: string, type: number) {
    if (type === 0) {
        if (id === b.guildId) return "@everyone";
        const r = find(a.roles, b.roles, id);
        return r ? `@${r.name}` : `role ${id}`;
    }
    const u: any = UserStore.getUser(id);
    return u ? `${u.globalName ?? u.username}` : `user ${id}`;
}

/* ============================== guild ============================== */
function diffGuild(a: Snapshot, b: Snapshot, out: Change[]) {
    const A = a.guild, B = b.guild;
    const fields: FieldChange[] = [];
    const body: Record<string, any> = {};
    let sev: Severity = "info";

    const cmp = (label: string, x: any, y: any, fmt: (v: any) => string = dash, key?: string, bodyVal?: (v: any) => any, s?: Severity) => {
        if (x === y) return;
        fields.push({ label, from: fmt(x), to: fmt(y) });
        if (key) body[key] = bodyVal ? bodyVal(x) : x;
        if (s) sev = maxSev(sev, s);
    };
    const chFmt = (id: any) => nameOfChannel(a, b, id);

    cmp("Name", A.name, B.name, dash, "name");
    cmp("Description", A.description, B.description, v => cut(v), "description");
    cmp("Verification Level", A.verification, B.verification, v => VERIFICATION[v] ?? String(v), "verification_level", undefined, "warn");
    cmp("Explicit Content Filter", A.contentFilter, B.contentFilter, v => CONTENT_FILTER[v] ?? String(v), "explicit_content_filter", undefined, "warn");
    cmp("Default Notifications", A.notifications, B.notifications, v => NOTIFICATIONS[v] ?? String(v), "default_message_notifications");
    cmp("AFK Channel", A.afkChannelId, B.afkChannelId, chFmt, "afk_channel_id");
    cmp("AFK Timeout (s)", A.afkTimeout, B.afkTimeout, String, "afk_timeout");
    cmp("System Channel", A.systemChannelId, B.systemChannelId, chFmt, "system_channel_id");
    cmp("Rules Channel", A.rulesChannelId, B.rulesChannelId, chFmt, "rules_channel_id");
    cmp("Community Updates Channel", A.updatesChannelId, B.updatesChannelId, chFmt, "public_updates_channel_id");
    cmp("Locale", A.locale, B.locale, dash, "preferred_locale");
    cmp("Vanity URL", A.vanity, B.vanity, dash, undefined, undefined, "danger");
    cmp("Owner", A.ownerId, B.ownerId, v => {
        const u: any = v ? UserStore.getUser(v) : null;
        return u ? u.username : dash(v);
    }, undefined, undefined, "danger");
    cmp("2FA for Moderation", A.mfa, B.mfa, v => (v ? "Enabled" : "Disabled"), undefined, undefined, "warn");
    cmp("Boost Tier", A.boostTier, B.boostTier, String);
    cmp("NSFW Level", A.nsfwLevel, B.nsfwLevel, String);
    cmp("Icon", A.icon, B.icon, v => (v ? "Set" : "None"));
    cmp("Banner", A.banner, B.banner, v => (v ? "Set" : "None"));
    cmp("Invite Splash", A.splash, B.splash, v => (v ? "Set" : "None"));

    const addedF = B.features.filter(f => !A.features.includes(f));
    const removedF = A.features.filter(f => !B.features.includes(f));
    if (addedF.length) fields.push({ label: "Features +", to: addedF.join(", ") });
    if (removedF.length) fields.push({ label: "Features -", from: removedF.join(", ") });

    if (!fields.length) return;
    out.push(mk({
        kind: "guild", action: "update", targetId: b.guildId, targetName: B.name, severity: sev,
        summary: `Server settings updated: ${fields.slice(0, 3).map(f => f.label).join(", ")}${fields.length > 3 ? ` and ${fields.length - 3} more` : ""}`,
        fields,
        revert: Object.keys(body).length ? [{ t: "patchGuild", body }] : undefined
    }));
}

/* ============================== roles ============================== */
const roleName = (r: RoleSnap) => `@${r.name}`;

function permFields(oldBits: bigint, newBits: bigint) {
    const added = permsIn(newBits & ~oldBits);
    const removed = permsIn(oldBits & ~newBits);
    const fields: FieldChange[] = [
        ...added.map(k => ({ label: prettyPerm(k), from: "Off", to: "On" })),
        ...removed.map(k => ({ label: prettyPerm(k), from: "On", to: "Off" }))
    ];
    return { fields, added, removed, gainedDanger: added.some(k => DANGEROUS.has(k)) };
}

function diffRoles(a: Snapshot, b: Snapshot, out: Change[]) {
    for (const id of Object.keys(b.roles)) {
        const r = b.roles[id];
        if (!a.roles[id]) {
            const bits = permsIn(bitsOf(r.permissions));
            out.push(mk({
                kind: "role", action: "create", targetId: id, targetName: roleName(r),
                severity: bits.includes("ADMINISTRATOR") ? "danger" : "info",
                summary: `Created role ${roleName(r)}${r.managed ? " (managed)" : ""}`,
                fields: [
                    { label: "Color", to: colorHex(r.color) },
                    { label: "Permissions", to: bits.length ? String(bits.length) : "None" }
                ],
                revert: r.managed ? undefined : [{ t: "deleteRole", id }]
            }));
        }
    }
    for (const id of Object.keys(a.roles)) {
        const r = a.roles[id];
        if (!b.roles[id]) {
            out.push(mk({
                kind: "role", action: "delete", targetId: id, targetName: roleName(r), severity: "danger",
                summary: `Deleted role ${roleName(r)}`,
                fields: [{ label: "Color", from: colorHex(r.color) }, { label: "Permissions", from: String(permsIn(bitsOf(r.permissions)).length) }],
                revert: r.managed ? undefined : [{ t: "recreateRole", role: r }]
            }));
        }
    }
    for (const id of Object.keys(b.roles)) {
        const x = a.roles[id], y = b.roles[id];
        if (!x) continue;
        const fields: FieldChange[] = [];
        const body: Record<string, any> = {};
        let sev: Severity = "info";
        if (x.name !== y.name) { fields.push({ label: "Name", from: x.name, to: y.name }); body.name = x.name; }
        if (x.color !== y.color) { fields.push({ label: "Color", from: colorHex(x.color), to: colorHex(y.color) }); body.color = x.color; }
        if (x.hoist !== y.hoist) { fields.push({ label: "Display Separately", from: yn(x.hoist), to: yn(y.hoist) }); body.hoist = x.hoist; }
        if (x.mentionable !== y.mentionable) { fields.push({ label: "Mentionable", from: yn(x.mentionable), to: yn(y.mentionable) }); body.mentionable = x.mentionable; }
        if (x.icon !== y.icon) fields.push({ label: "Icon", from: x.icon ? "Set" : "None", to: y.icon ? "Set" : "None" });
        if (x.emoji !== y.emoji) fields.push({ label: "Emoji", from: dash(x.emoji), to: dash(y.emoji) });
        let permCount = 0;
        if (x.permissions !== y.permissions) {
            const p = permFields(bitsOf(x.permissions), bitsOf(y.permissions));
            fields.push(...p.fields);
            permCount = p.fields.length;
            body.permissions = x.permissions;
            sev = p.gainedDanger ? "danger" : "warn";
        }
        if (!fields.length) continue;
        out.push(mk({
            kind: "role", action: "update", targetId: id, targetName: roleName(y), severity: sev,
            summary: `Updated role ${roleName(y)}: ${fields.slice(0, 3).map(f => f.label).join(", ")}${fields.length > 3 ? ` and ${fields.length - 3} more` : ""}`
                + (permCount ? ` (permissions: ${permCount})` : ""),
            fields,
            revert: Object.keys(body).length && !y.managed ? [{ t: "patchRole", id, body }] : undefined
        }));
    }

    /* order */
    const common = Object.keys(b.roles).filter(id => a.roles[id]);
    const ord = (s: Snapshot) => [...common].sort((p, q) => s.roles[q].position - s.roles[p].position || (p < q ? -1 : 1));
    const oa = ord(a), ob = ord(b);
    if (oa.join() !== ob.join()) {
        const oldPositions = new Map(oa.map((id, i) => [id, i]));
        const newPositions = new Map(ob.map((id, i) => [id, i]));
        const moved = ob.filter((id, i) => oldPositions.get(id) !== i);
        out.push(mk({
            kind: "role", action: "update", targetId: "order", targetName: "role order", severity: "warn",
            summary: `Role order changed (${moved.length} affected)`,
            fields: moved.slice(0, 12).map(id => ({
                label: roleName(b.roles[id]), from: `#${(oldPositions.get(id) ?? 0) + 1}`, to: `#${(newPositions.get(id) ?? 0) + 1}`
            })),
            revert: [{ t: "rolePositions", items: common.map(id => ({ id, position: a.roles[id].position })) }]
        }));
    }
}

/* ============================== channels ============================== */
const CH_FIELDS: Array<{ key: keyof ChannelSnap; label: string; api?: string; fmt?: (v: any, a: Snapshot, b: Snapshot) => string; }> = [
    { key: "name", label: "Name", api: "name" },
    { key: "topic", label: "Topic", api: "topic", fmt: v => cut(v) },
    { key: "nsfw", label: "NSFW", api: "nsfw", fmt: yn },
    { key: "slowmode", label: "Slowmode (s)", api: "rate_limit_per_user", fmt: String },
    { key: "bitrate", label: "Bitrate", api: "bitrate", fmt: dash },
    { key: "userLimit", label: "User Limit", api: "user_limit", fmt: dash },
    { key: "rtcRegion", label: "Region", api: "rtc_region", fmt: v => v ?? "Automatic" },
    { key: "parentId", label: "Category", api: "parent_id", fmt: (v, a, b) => (v ? nameOfChannel(a, b, v) : "Uncategorized") },
    { key: "type", label: "Type", fmt: v => CH_TYPE[v] ?? String(v) }
];

function stateOf(allow: bigint, deny: bigint, bit: bigint) {
    return (allow & bit) === bit ? "Allowed" : (deny & bit) === bit ? "Denied" : "Inherited";
}

function diffChannels(a: Snapshot, b: Snapshot, out: Change[]) {
    const parentName = (s: Snapshot, c: ChannelSnap) => (c.parentId ? nameOfChannel(a, b, c.parentId) : "");

    for (const id of Object.keys(b.channels)) {
        const c = b.channels[id];
        if (a.channels[id]) continue;
        out.push(mk({
            kind: "channel", action: "create", targetId: id, targetName: chTitle(c), severity: "info",
            channelId: id, hidden: c.hidden,
            summary: `Created ${CH_TYPE[c.type] ?? "channel"} ${chTitle(c)}${c.parentId ? ` in "${parentName(b, c)}"` : ""}`,
            fields: [
                { label: "Type", to: CH_TYPE[c.type] ?? String(c.type) },
                ...(c.overwrites.length ? [{ label: "Permission Overwrites", to: String(c.overwrites.length) }] : [])
            ],
            revert: [{ t: "deleteChannel", id }]
        }));
    }
    for (const id of Object.keys(a.channels)) {
        const c = a.channels[id];
        if (b.channels[id]) continue;
        out.push(mk({
            kind: "channel", action: "delete", targetId: id, targetName: chTitle(c), severity: "danger",
            channelId: id, hidden: c.hidden,
            summary: `Deleted ${CH_TYPE[c.type] ?? "channel"} ${chTitle(c)}${c.parentId ? ` from "${parentName(a, c)}"` : ""}`,
            fields: [
                { label: "Type", from: CH_TYPE[c.type] ?? String(c.type) },
                ...(c.topic ? [{ label: "Topic", from: cut(c.topic) }] : []),
                ...(c.overwrites.length ? [{ label: "Permission Overwrites", from: String(c.overwrites.length) }] : [])
            ],
            revert: [{ t: "recreateChannel", channel: c }]
        }));
    }

    for (const id of Object.keys(b.channels)) {
        const x = a.channels[id], y = b.channels[id];
        if (!x) continue;

        /* property changes */
        const fields: FieldChange[] = [];
        const body: Record<string, any> = {};
        for (const f of CH_FIELDS) {
            if (x[f.key] === y[f.key]) continue;
            const fmt = f.fmt ?? dash;
            fields.push({ label: f.label, from: fmt(x[f.key], a, b), to: fmt(y[f.key], a, b) });
            if (f.api) body[f.api] = x[f.key];
        }
        if (fields.length) {
            out.push(mk({
                kind: "channel", action: "update", targetId: id, targetName: chTitle(y), severity: "info",
                channelId: id, hidden: y.hidden,
                summary: `${chTitle(y)}: ${fields.map(f => f.label.toLowerCase()).slice(0, 3).join(", ")}${fields.length > 3 ? ` and ${fields.length - 3} more` : ""}`,
                fields,
                revert: Object.keys(body).length ? [{ t: "patchChannel", id, body }] : undefined
            }));
        }

        /* permission overwrites */
        const mapA = new Map(x.overwrites.map(o => [o.id, o]));
        const mapB = new Map(y.overwrites.map(o => [o.id, o]));
        for (const tid of new Set([...mapA.keys(), ...mapB.keys()])) {
            const oa = mapA.get(tid), ob = mapB.get(tid);
            const allowA = bitsOf(oa?.allow), denyA = bitsOf(oa?.deny);
            const allowB = bitsOf(ob?.allow), denyB = bitsOf(ob?.deny);
            if (allowA === allowB && denyA === denyB) continue;

            const { type } = ((ob ?? oa)!);
            const who = subjectName(a, b, tid, type);
            const changedBits = (allowA ^ allowB) | (denyA ^ denyB);
            const keys = permsIn(changedBits);
            const pf: FieldChange[] = keys.map(k => {
                const bit = bitFor(k);
                return { label: prettyPerm(k), from: stateOf(allowA, denyA, bit), to: stateOf(allowB, denyB, bit) };
            });
            const nowAllowed = pf.filter(f => f.to === "Allowed").length;
            const nowDenied = pf.filter(f => f.to === "Denied").length;
            const reset = pf.filter(f => f.to === "Inherited").length;
            const gained = permsIn(allowB & ~allowA).some(k => DANGEROUS.has(k));
            const verb = !oa ? "overwrite added" : !ob ? "overwrite removed" : "permissions updated";
            const parts = [nowAllowed && `✓${nowAllowed}`, nowDenied && `✗${nowDenied}`, reset && `↺${reset}`].filter(Boolean).join(" ");
            out.push(mk({
                kind: "permission", action: !oa ? "create" : !ob ? "delete" : "update",
                targetId: id, targetName: chTitle(y), subjectId: tid, subjectName: who, channelId: id, hidden: y.hidden,
                severity: gained ? "danger" : "warn",
                summary: `${who} in ${chTitle(y)}: ${verb}${parts ? ` (${parts})` : ""}`,
                fields: pf,
                revert: [oa ? { t: "putOverwrite", channelId: id, ow: oa } : { t: "deleteOverwrite", channelId: id, targetId: tid }]
            }));
        }
    }

    /* order within categories */
    const common = Object.keys(b.channels).filter(id => a.channels[id] && a.channels[id].parentId === b.channels[id].parentId);
    const groups = new Map<string, string[]>();
    for (const id of common) {
        const k = b.channels[id].parentId ?? "root";
        (groups.get(k) ?? groups.set(k, []).get(k)!).push(id);
    }
    for (const [k, ids] of groups) {
        const ord = (s: Snapshot) => [...ids].sort((p, q) => s.channels[p].position - s.channels[q].position || (p < q ? -1 : 1));
        const oa = ord(a), ob = ord(b);
        if (oa.join() === ob.join()) continue;
        const oldPositions = new Map(oa.map((id, i) => [id, i]));
        const newPositions = new Map(ob.map((id, i) => [id, i]));
        const moved = ob.filter((id, i) => oldPositions.get(id) !== i);
        const where = k === "root" ? "at top level" : `in "${nameOfChannel(a, b, k)}"`;
        out.push(mk({
            kind: "channel", action: "update", targetId: `order:${k}`, targetName: "channel order", severity: "info",
            summary: `Channel order changed ${where} (${moved.length} affected)`,
            fields: moved.slice(0, 12).map(id => ({
                label: chTitle(b.channels[id]), from: `#${(oldPositions.get(id) ?? 0) + 1}`, to: `#${(newPositions.get(id) ?? 0) + 1}`
            })),
            revert: [{
                t: "channelPositions",
                items: ids.map(id => ({ id, position: a.channels[id].position, parent_id: a.channels[id].parentId }))
            }]
        }));
    }
}

function bitFor(key: string): bigint {
    return PERMS.find(([k]) => k === key)?.[1] ?? 0n;
}

/* ============================== events / emoji / stickers ============================== */
function diffEvents(a: Snapshot, b: Snapshot, out: Change[]) {
    const t = (v: string | null) => (v ? fmtDate(Date.parse(v)) : "-");
    for (const id of Object.keys(b.events)) {
        const e = b.events[id];
        if (!a.events[id]) {
            out.push(mk({
                kind: "event", action: "create", targetId: id, targetName: e.name, severity: "info",
                summary: `Created event "${e.name}" (${t(e.start)})`,
                fields: [{ label: "Starts", to: t(e.start) }, ...(e.location ? [{ label: "Location", to: e.location }] : [])],
                revert: [{ t: "deleteEvent", id }]
            }));
        }
    }
    for (const id of Object.keys(a.events)) {
        const e = a.events[id];
        if (b.events[id]) continue;
        out.push(mk({
            kind: "event", action: "delete", targetId: id, targetName: e.name, severity: "warn",
            summary: `Deleted event "${e.name}" (${t(e.start)})`,
            fields: [{ label: "Starts", from: t(e.start) }, ...(e.description ? [{ label: "Description", from: cut(e.description) }] : [])],
            revert: [{ t: "recreateEvent", event: e }]
        }));
    }
    for (const id of Object.keys(b.events)) {
        const x = a.events[id], y = b.events[id];
        if (!x) continue;
        const fields: FieldChange[] = [];
        const body: Record<string, any> = {};
        if (x.name !== y.name) { fields.push({ label: "Name", from: x.name, to: y.name }); body.name = x.name; }
        if (x.description !== y.description) { fields.push({ label: "Description", from: cut(x.description), to: cut(y.description) }); body.description = x.description ?? ""; }
        if (x.start !== y.start) { fields.push({ label: "Starts", from: t(x.start), to: t(y.start) }); if (x.start) body.scheduled_start_time = x.start; }
        if (x.end !== y.end) { fields.push({ label: "Ends", from: t(x.end), to: t(y.end) }); if (x.end) body.scheduled_end_time = x.end; }
        if (x.location !== y.location) { fields.push({ label: "Location", from: dash(x.location), to: dash(y.location) }); body.entity_metadata = { location: x.location ?? "" }; }
        if (x.channelId !== y.channelId) { fields.push({ label: "Channel", from: nameOfChannel(a, b, x.channelId), to: nameOfChannel(a, b, y.channelId) }); if (x.channelId) body.channel_id = x.channelId; }
        if (!fields.length) continue;
        out.push(mk({
            kind: "event", action: "update", targetId: id, targetName: y.name, severity: "info",
            summary: `Updated event "${y.name}": ${fields.map(f => f.label.toLowerCase()).slice(0, 3).join(", ")}`,
            fields,
            revert: Object.keys(body).length ? [{ t: "patchEvent", id, body }] : undefined
        }));
    }
}

function diffSimple<T extends { id: string; name: string; }>(
    kind: "emoji" | "sticker", noun: string, a: Record<string, T>, b: Record<string, T>, out: Change[]
) {
    for (const id of Object.keys(b)) {
        if (!a[id]) out.push(mk({ kind, action: "create", targetId: id, targetName: b[id].name, severity: "info", summary: `Added ${noun} "${b[id].name}"`, fields: [] }));
        else if (a[id].name !== b[id].name) {
            out.push(mk({
                kind, action: "update", targetId: id, targetName: b[id].name, severity: "info",
                summary: `Renamed ${noun}: "${a[id].name}" → "${b[id].name}"`,
                fields: [{ label: "Name", from: a[id].name, to: b[id].name }]
            }));
        }
    }
    for (const id of Object.keys(a)) {
        if (!b[id]) out.push(mk({ kind, action: "delete", targetId: id, targetName: a[id].name, severity: "warn", summary: `Deleted ${noun} "${a[id].name}"`, fields: [] }));
    }
}

/* ============================== entry ============================== */
export function diffSnapshots(a: Snapshot, b: Snapshot): Change[] {
    const out: Change[] = [];
    diffGuild(a, b, out);
    diffRoles(a, b, out);
    diffChannels(a, b, out);
    diffEvents(a, b, out);
    diffSimple("emoji", "emoji", a.emojis, b.emojis, out);
    diffSimple("sticker", "sticker", a.stickers, b.stickers, out);
    return out.sort((x, y) => sevRank(y.severity) - sevRank(x.severity));
}

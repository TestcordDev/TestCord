/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { SerializedMember } from "../discord";
import type { AssetResolver, ExportFormat, ExportOptions } from "../types";
import { escapeCsv, escapeHtml, escapeXml, safeUrl } from "../utils";
import { toXml, toYaml } from "./shared";

export interface MemberBuildCtx {
    title: string;
    members: SerializedMember[];
    opts: ExportOptions;
    assets: AssetResolver;
    exportedAt: Date;
}

/** Applies the include* toggles once, so every format agrees on what a member contains. */
export function plainMember(m: SerializedMember, o: ExportOptions, assets: AssetResolver) {
    return {
        id: m.id,
        username: m.username,
        globalName: m.globalName,
        displayName: m.displayName,
        nickname: m.nickname,
        discriminator: m.discriminator,
        isBot: m.bot,
        createdAt: m.createdAt,
        ...(o.memberIncludeIcons ? { avatarUrl: assets.resolve(m.avatarUrl), bannerUrl: m.bannerUrl ? assets.resolve(m.bannerUrl) : null } : {}),
        ...(o.memberIncludeDetails ? {
            accountAgeDays: m.accountAgeDays,
            joinedAt: m.joinedAt,
            serverTenureDays: m.serverTenureDays,
            status: m.status,
            customStatus: m.customStatus,
            activities: m.activities,
            badges: m.badges,
            bio: m.bio,
            pronouns: m.pronouns,
        } : {}),
        ...(o.memberIncludeRoles ? { highestRole: m.highestRole, roles: m.roles } : {}),
    };
}

const CSS = `*{box-sizing:border-box;margin:0;padding:0}:root{--bg:#111214;--card:#1e1f22;--tx:#dbdee1;--hi:#f2f3f5;--mut:#949ba4;--bd:rgba(255,255,255,.07);--brand:#5865f2;color-scheme:dark}
:root[data-theme=light]{--bg:#f2f3f5;--card:#fff;--tx:#313338;--hi:#060607;--mut:#5c5e66;--bd:rgba(0,0,0,.1);color-scheme:light}
@media(prefers-color-scheme:light){:root[data-theme=auto]{--bg:#f2f3f5;--card:#fff;--tx:#313338;--hi:#060607;--mut:#5c5e66;--bd:rgba(0,0,0,.1);color-scheme:light}}
body{background:var(--bg);color:var(--tx);font:14px/1.4 "gg sans","Segoe UI",system-ui,sans-serif;padding:24px;max-width:1280px;margin:0 auto}
h1{color:var(--hi);font-size:22px}.sub{color:var(--mut);font-size:13px;margin:4px 0 16px}
input{width:100%;max-width:420px;padding:8px 12px;margin-bottom:18px;border-radius:6px;border:1px solid var(--bd);background:var(--card);color:var(--tx);font:inherit}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
.card{background:var(--card);border:1px solid var(--bd);border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.ban{height:60px;background:#2b2d31 center/cover}.hd{display:flex;align-items:flex-end;gap:12px;padding:0 14px;margin-top:-24px}
.avw{position:relative;width:56px;height:56px;flex:none}.av{width:56px;height:56px;border-radius:50%;border:4px solid var(--card);object-fit:cover;background:var(--brand)}
.dot{position:absolute;right:0;bottom:2px;width:14px;height:14px;border-radius:50%;border:3px solid var(--card);background:#80848e}.online{background:#23a55a}.idle{background:#f0b232}.dnd{background:#f23f43}
.nm{min-width:0;padding-bottom:2px}.dn{font-weight:700;color:var(--hi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hn{font-size:11px;color:var(--mut)}
.bot{background:var(--brand);color:#fff;font-size:9px;padding:1px 4px;border-radius:3px;margin-left:4px;vertical-align:middle}
.bd{padding:10px 14px 14px;display:flex;flex-direction:column;gap:6px;font-size:12px}.cs{font-style:italic;background:rgba(127,127,127,.12);padding:4px 8px;border-radius:4px}
.bio{background:rgba(127,127,127,.08);padding:6px 8px;border-radius:6px;white-space:pre-wrap;word-break:break-word}.mt{color:var(--mut)}.mt b{color:var(--tx);font-weight:600}
.chips{display:flex;flex-wrap:wrap;gap:4px}.chip{border:1px solid;border-radius:4px;padding:1px 6px;font-size:10px;font-weight:600}.bdg{background:rgba(88,101,242,.15);color:#8c96f8;border-radius:4px;padding:2px 6px;font-size:10px;font-weight:600}
.hid{display:none}`;

const safeColor = (c: string | null | undefined) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#99aab5");

function html(ctx: MemberBuildCtx): string {
    const { opts, assets } = ctx;
    const cards = ctx.members.map(m => {
        const p = plainMember(m, opts, assets);
        const banner = p.bannerUrl && safeUrl(p.bannerUrl) ? ` style="background-image:url('${safeUrl(p.bannerUrl)}')"` : "";
        const avatar = opts.memberIncludeIcons && safeUrl(m.avatarUrl)
            ? `<img class="av" src="${safeUrl(assets.resolve(m.avatarUrl))}" alt="" loading="lazy">`
            : `<div class="av" style="display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:20px">${escapeHtml((m.displayName[0] ?? "?").toUpperCase())}</div>`;
        const roles = opts.memberIncludeRoles ? m.roles.map(r => `<span class="chip" style="color:${safeColor(r.colorHex)};border-color:${safeColor(r.colorHex)}">${escapeHtml(r.name)}</span>`).join("") : "";
        const badges = opts.memberIncludeDetails ? m.badges.map(b => `<span class="bdg">${escapeHtml(b)}</span>`).join("") : "";
        const d = opts.memberIncludeDetails;
        return `<div class="card" data-s="${escapeHtml(`${m.displayName} ${m.username} ${m.id}`.toLowerCase())}"><div class="ban"${banner}></div>
<div class="hd"><div class="avw">${avatar}${d ? `<span class="dot ${escapeHtml(m.status)}"></span>` : ""}</div><div class="nm"><div class="dn">${escapeHtml(m.displayName)}${m.bot ? '<span class="bot">BOT</span>' : ""}</div><div class="hn">@${escapeHtml(m.username)}${m.discriminator !== "0" ? `#${escapeHtml(m.discriminator)}` : ""} · ${m.id}</div></div></div>
<div class="bd">${d && m.customStatus ? `<div class="cs">${escapeHtml(m.customStatus)}</div>` : ""}${d && m.bio ? `<div class="bio">${escapeHtml(m.bio)}</div>` : ""}${d && m.pronouns ? `<div class="mt"><b>Pronouns:</b> ${escapeHtml(m.pronouns)}</div>` : ""}
<div class="mt"><b>Created:</b> ${escapeHtml(m.createdAt.slice(0, 10))}${d ? ` (${m.accountAgeDays}d ago)` : ""}</div>${m.joinedAt ? `<div class="mt"><b>Joined:</b> ${escapeHtml(m.joinedAt.slice(0, 10))}${d ? ` (${m.serverTenureDays}d ago)` : ""}</div>` : ""}
${badges ? `<div class="chips">${badges}</div>` : ""}${roles ? `<div class="chips">${roles}</div>` : ""}</div></div>`;
    }).join("");

    return `<!DOCTYPE html><html lang="en" data-theme="${opts.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Members - ${escapeHtml(ctx.title)}</title><style>${CSS}</style></head><body>
<h1>${escapeHtml(ctx.title)}</h1><p class="sub">${ctx.members.length.toLocaleString()} members · exported ${escapeHtml(ctx.exportedAt.toLocaleString())}</p>
<input id="q" type="search" placeholder="Filter members…"><div class="grid" id="g">${cards}</div>
<script>(()=>{const q=document.getElementById('q'),c=[...document.querySelectorAll('.card')];let t;q.oninput=()=>{clearTimeout(t);t=setTimeout(()=>{const v=q.value.trim().toLowerCase();c.forEach(e=>e.classList.toggle('hid',!!v&&!e.dataset.s.includes(v)))},150)}})();</script></body></html>`;
}

function txt(ctx: MemberBuildCtx): string {
    const o = ctx.opts;
    const lines = [`=== Members - ${ctx.title} ===`, `Exported: ${ctx.exportedAt.toLocaleString()}`, `Total: ${ctx.members.length}`, ""];
    for (const m of ctx.members) {
        lines.push(`${m.displayName}${m.bot ? " [BOT]" : ""} - @${m.username} - ID ${m.id}`);
        lines.push(`  Created: ${m.createdAt.slice(0, 10)}${m.joinedAt ? ` · Joined: ${m.joinedAt.slice(0, 10)}` : ""}`);
        if (o.memberIncludeDetails) {
            lines.push(`  Status: ${m.status}${m.customStatus ? ` (${m.customStatus})` : ""}`);
            if (m.badges.length) lines.push(`  Badges: ${m.badges.join(", ")}`);
            if (m.pronouns) lines.push(`  Pronouns: ${m.pronouns}`);
            if (m.bio) lines.push(`  Bio: ${m.bio.replace(/\s+/g, " ")}`);
        }
        if (o.memberIncludeRoles && m.roles.length) lines.push(`  Roles: ${m.roles.map(r => r.name).join(", ")}`);
        lines.push("");
    }
    return lines.join("\n");
}

function md(ctx: MemberBuildCtx): string {
    const o = ctx.opts;
    const lines = [`# Members - ${ctx.title}`, `*${ctx.members.length} members · exported ${ctx.exportedAt.toLocaleString()}*`, ""];
    for (const m of ctx.members) {
        lines.push(`### ${m.displayName} (@${m.username})${m.bot ? " `BOT`" : ""}`);
        lines.push(`- **ID:** \`${m.id}\``, `- **Created:** ${m.createdAt.slice(0, 10)}`);
        if (m.joinedAt) lines.push(`- **Joined:** ${m.joinedAt.slice(0, 10)}`);
        if (o.memberIncludeDetails) {
            lines.push(`- **Status:** \`${m.status}\`${m.customStatus ? ` - *${m.customStatus}*` : ""}`);
            if (m.badges.length) lines.push(`- **Badges:** ${m.badges.map(b => `\`${b}\``).join(", ")}`);
            if (m.bio) lines.push(`- **Bio:** ${m.bio.replace(/\s+/g, " ")}`);
        }
        if (o.memberIncludeRoles && m.roles.length) lines.push(`- **Roles:** ${m.roles.map(r => `\`${r.name}\``).join(", ")}`);
        if (o.memberIncludeIcons) lines.push(`- **Avatar:** ${ctx.assets.resolve(m.avatarUrl)}`);
        lines.push("");
    }
    return lines.join("\n");
}

function csv(ctx: MemberBuildCtx): string {
    const o = ctx.opts;
    const head = ["ID", "Username", "GlobalName", "DisplayName", "Nickname", "Discriminator", "Bot", "CreatedAt", "JoinedAt"];
    if (o.memberIncludeDetails) head.push("AccountAgeDays", "ServerTenureDays", "Status", "CustomStatus", "Badges", "Bio", "Pronouns");
    if (o.memberIncludeRoles) head.push("HighestRole", "Roles");
    if (o.memberIncludeIcons) head.push("AvatarUrl", "BannerUrl");

    const rows = [head.map(escapeCsv).join(",")];
    for (const m of ctx.members) {
        const row: unknown[] = [m.id, m.username, m.globalName ?? "", m.displayName, m.nickname ?? "", m.discriminator, m.bot ? "yes" : "no", m.createdAt, m.joinedAt ?? ""];
        if (o.memberIncludeDetails) row.push(m.accountAgeDays, m.serverTenureDays ?? "", m.status, m.customStatus ?? "", m.badges.join("|"), m.bio ?? "", m.pronouns ?? "");
        if (o.memberIncludeRoles) row.push(m.highestRole?.name ?? "", m.roles.map(r => r.name).join("|"));
        if (o.memberIncludeIcons) row.push(ctx.assets.resolve(m.avatarUrl), m.bannerUrl ? ctx.assets.resolve(m.bannerUrl) : "");
        rows.push(row.map(escapeCsv).join(","));
    }
    return `\uFEFF${rows.join("\r\n")}\r\n`;
}

function bbcode(ctx: MemberBuildCtx): string {
    const lines = [`[b]Members - ${ctx.title}[/b]`, `[i]${ctx.members.length} members · exported ${ctx.exportedAt.toLocaleString()}[/i]`, ""];
    for (const m of ctx.members) {
        lines.push(`[b]${m.displayName}[/b] (@${m.username})${m.bot ? " [color=#5865f2][BOT][/color]" : ""}`);
        lines.push(`ID: ${m.id}${ctx.opts.memberIncludeDetails ? ` | Status: ${m.status}` : ""}`);
        if (ctx.opts.memberIncludeRoles && m.roles.length) lines.push(`Roles: ${m.roles.map(r => r.name).join(", ")}`);
        lines.push("");
    }
    return lines.join("\n");
}

export function buildMembersFile(format: ExportFormat, ctx: MemberBuildCtx): string {
    const plain = () => ctx.members.map(m => plainMember(m, ctx.opts, ctx.assets));
    const head = { title: ctx.title, exportedAt: ctx.exportedAt.toISOString(), count: ctx.members.length };

    switch (format) {
        case "html": return html(ctx);
        case "txt": return txt(ctx);
        case "md": return md(ctx);
        case "csv": return csv(ctx);
        case "bbcode": return bbcode(ctx);
        case "jsonl": return plain().map(m => JSON.stringify(m)).join("\n");
        case "yaml": return toYaml({ ...head, members: plain() });
        case "xml": return `<?xml version="1.0" encoding="UTF-8"?>\n<export type="members" title="${escapeXml(ctx.title)}" exportedAt="${head.exportedAt}" count="${head.count}">\n${toXml(plain(), "members")}\n</export>\n`;
        case "json":
        default: return JSON.stringify({ ...head, members: plain() }, null, 2);
    }
}

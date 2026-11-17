/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { GuildRoleStore, RestAPI } from "@webpack/common";

import { ChannelSnap, RevertOp } from "./types";
import { sleep } from "./util";

type Method = "get" | "post" | "patch" | "put" | "del";

async function rest<T = unknown>(method: Method, url: string, body?: Record<string, any> | any[]): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            const r = await RestAPI[method](body !== undefined ? { url, body: body as Record<string, any> } : { url });
            return r.body as T;
        } catch (e) {
            const error = e as { status?: number; body?: { retry_after?: number; }; };
            const retry = error.body?.retry_after ?? (error.status === 429 ? 2 : 0);
            if (retry && attempt < 4) { await sleep(Math.ceil(retry * 1000) + 250); continue; }
            throw e;
        }
    }
    throw new Error("Request retry limit exceeded.");
}

const PRIORITY: Record<RevertOp["t"], number> = {
    recreateRole: 0, recreateChannel: 1, patchGuild: 2, patchRole: 2, patchChannel: 2, patchEvent: 2,
    recreateEvent: 3, putOverwrite: 4, deleteOverwrite: 4, channelPositions: 5, rolePositions: 5,
    deleteEvent: 6, deleteChannel: 6, deleteRole: 6
};

export interface RevertResult { ok: number; failed: number; errors: string[]; }

function explain(e: unknown) {
    const error = e as { body?: { message?: string; }; message?: string; status?: number; };
    return error.body?.message ?? error.message ?? `HTTP ${error.status ?? "?"}`;
}

export async function runReverts(
    guildId: string,
    ops: RevertOp[],
    onProgress?: (done: number, total: number) => void
): Promise<RevertResult> {
    const sorted = [...ops].sort((a, b) => {
        const pa = PRIORITY[a.t] + (a.t === "recreateChannel" && a.channel.type !== 4 ? 0.5 : 0);
        const pb = PRIORITY[b.t] + (b.t === "recreateChannel" && b.channel.type !== 4 ? 0.5 : 0);
        return pa - pb;
    });
    const idMap = new Map<string, string>();
    const needed = new Set(ops.flatMap(op => op.t === "recreateRole" ? [op.role.id] : op.t === "recreateChannel" ? [op.channel.id] : op.t === "recreateEvent" ? [op.event.id] : []));
    const resolveId = (id: string) => {
        const mapped = idMap.get(id);
        if (!mapped && needed.has(id)) throw new Error("A required role, channel or event could not be restored.");
        return mapped ?? id;
    };
    const res: RevertResult = { ok: 0, failed: 0, errors: [] };
    const roleExists = (id: string) => idMap.has(id) || !!GuildRoleStore.getRole(guildId, id) || id === guildId;

    let done = 0;
    for (const op of sorted) {
        try {
            await apply(guildId, op, idMap, resolveId, roleExists);
            res.ok++;
        } catch (e) {
            res.failed++;
            res.errors.push(`${op.t}: ${explain(e)}`);
        }
        onProgress?.(++done, sorted.length);
        await sleep(350);
    }
    return res;
}

function channelBody(c: ChannelSnap, resolveId: (id: string) => string, roleExists: (id: string) => boolean) {
    const body: Record<string, unknown> = { name: c.name, type: c.type, position: c.position };
    if (c.parentId) body.parent_id = resolveId(c.parentId);
    if (c.type !== 4) {
        if ([0, 5, 15, 16].includes(c.type)) {
            body.topic = c.topic ?? undefined;
            body.nsfw = c.nsfw;
            body.rate_limit_per_user = c.slowmode;
        }
        if ([2, 13].includes(c.type)) {
            if (c.bitrate) body.bitrate = c.bitrate;
            if (c.userLimit != null) body.user_limit = c.userLimit;
            if (c.rtcRegion) body.rtc_region = c.rtcRegion;
        }
    }
    body.permission_overwrites = c.overwrites.map(o => {
        if (o.type === 0 && !roleExists(o.id)) throw new Error("A role overwrite cannot be restored. No channel was created.");
        return { id: o.type === 0 ? resolveId(o.id) : o.id, type: o.type, allow: o.allow, deny: o.deny };
    });
    return body;
}

function remapBody(body: Record<string, unknown>, resolveId: (id: string) => string) {
    const result = { ...body };
    for (const key of ["parent_id", "channel_id", "afk_channel_id", "system_channel_id", "rules_channel_id", "public_updates_channel_id", "safety_alerts_channel_id"]) {
        const value = result[key];
        if (typeof value === "string") result[key] = resolveId(value);
    }
    if (Array.isArray(result.permission_overwrites)) {
        result.permission_overwrites = result.permission_overwrites.map(value => {
            if (!value || typeof value !== "object") throw new Error("Invalid permission overwrite.");
            const overwrite = value as { id: string; type: number; };
            return { ...overwrite, id: overwrite.type === 0 ? resolveId(overwrite.id) : overwrite.id };
        });
    }
    return result;
}

async function apply(gid: string, op: RevertOp, idMap: Map<string, string>, resolveId: (id: string) => string, roleExists: (id: string) => boolean) {
    switch (op.t) {
        case "recreateRole": {
            const r = op.role;
            const made = await rest<{ id: string; }>("post", `/guilds/${gid}/roles`, {
                name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions
            });
            if (typeof made.id !== "string") throw new Error("Discord did not return the new role ID.");
            idMap.set(r.id, made.id);
            try { await rest("patch", `/guilds/${gid}/roles`, [{ id: made.id, position: r.position }]); } catch { /* hierarchy */ }
            return;
        }
        case "recreateChannel": {
            const made = await rest<{ id: string; }>("post", `/guilds/${gid}/channels`, channelBody(op.channel, resolveId, roleExists));
            if (typeof made.id !== "string") throw new Error("Discord did not return the new channel ID.");
            idMap.set(op.channel.id, made.id);
            return;
        }
        case "patchChannel": return void await rest("patch", `/channels/${resolveId(op.id)}`, remapBody(op.body, resolveId));
        case "deleteChannel": return void await rest("del", `/channels/${resolveId(op.id)}`);
        case "patchRole": return void await rest("patch", `/guilds/${gid}/roles/${resolveId(op.id)}`, op.body);
        case "deleteRole": return void await rest("del", `/guilds/${gid}/roles/${resolveId(op.id)}`);
        case "putOverwrite":
            if (op.ow.type === 0 && !roleExists(op.ow.id)) throw new Error("The role for this overwrite is unavailable.");
            return void await rest("put", `/channels/${resolveId(op.channelId)}/permissions/${op.ow.type === 0 ? resolveId(op.ow.id) : op.ow.id}`, {
                allow: op.ow.allow, deny: op.ow.deny, type: op.ow.type
            });
        case "deleteOverwrite": return void await rest("del", `/channels/${resolveId(op.channelId)}/permissions/${resolveId(op.targetId)}`);
        case "recreateEvent": {
            const e = op.event;
            const external = e.entityType === 3;
            const body: Record<string, unknown> = {
                name: e.name, description: e.description ?? undefined, privacy_level: e.privacy,
                entity_type: e.entityType, scheduled_start_time: e.start
            };
            if (external) { body.entity_metadata = { location: e.location ?? "-" }; body.scheduled_end_time = e.end ?? e.start; }
            else { body.channel_id = e.channelId ? resolveId(e.channelId) : null; if (e.end) body.scheduled_end_time = e.end; }
            const made = await rest<{ id: string; }>("post", `/guilds/${gid}/scheduled-events`, body);
            if (typeof made.id !== "string") throw new Error("Discord did not return the new event ID.");
            idMap.set(e.id, made.id);
            return;
        }
        case "patchEvent": return void await rest("patch", `/guilds/${gid}/scheduled-events/${resolveId(op.id)}`, remapBody(op.body, resolveId));
        case "deleteEvent": return void await rest("del", `/guilds/${gid}/scheduled-events/${resolveId(op.id)}`);
        case "patchGuild": return void await rest("patch", `/guilds/${gid}`, remapBody(op.body, resolveId));
        case "channelPositions": return void await rest("patch", `/guilds/${gid}/channels`, op.items.map(item => ({ ...item, id: resolveId(item.id), parent_id: item.parent_id ? resolveId(item.parent_id) : null })));
        case "rolePositions": return void await rest("patch", `/guilds/${gid}/roles`, op.items.map(item => ({ ...item, id: resolveId(item.id) })));
    }
}

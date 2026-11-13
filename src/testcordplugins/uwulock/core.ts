/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { ChannelStore, GuildMemberStore, PermissionsBits, PermissionStore, RestAPI, Toasts, UserStore } from "@webpack/common";

import { DEFAULT_OPTS, uwuify, uwuName,UwuOptions } from "./engine";
import { LockEntry, settings } from "./settings";
import { addLog, onDisarm, state } from "./state";
import { dropStaged, rollbackWebhookMessages, sendViaWebhook, SentWebhookMessage, stageFiles } from "./webhook";

const logger = new Logger("uwulock", "#ffa6c9");

const queues = new Map<string, Promise<void>>();
const seen = new Set<string>();
const warned = new Set<string>();
let coreEpoch = 0;
let coreCtrl = new AbortController();

function resetCoreController() {
    coreEpoch++;
    coreCtrl.abort();
    coreCtrl = new AbortController();
    queues.clear();
}

onDisarm(resetCoreController);

export function bootCore() {
    coreEpoch++;
    coreCtrl = new AbortController();
}

export function shutdownCore() {
    resetCoreController();
}

function isCoreActive(epoch: number) {
    return state.armed && !!settings.store.enabled && epoch === coreEpoch && state.epoch >= 0;
}

const MESSAGE_TYPE_DEFAULT = 0;
const MESSAGE_TYPE_REPLY = 19;
const FLAG_VOICE_MESSAGE = 1 << 13;
const FLAG_EPHEMERAL = 1 << 6;

export function resolveOpts(entry: LockEntry): UwuOptions {
    const s = settings.store;
    return {
        ...DEFAULT_OPTS,
        style: entry.style === "default" ? (s.defaultStyle as any) ?? "uwu" : entry.style,
        intensity: (entry.intensity || (s.defaultIntensity as any) || 2) as 1 | 2 | 3,
        lang: entry.lang === "default" ? (s.defaultLang as any) ?? "auto" : entry.lang,
        emotes: s.emotes, tails: s.tails, prefixes: s.prefixes, actions: s.actions,
        stutter: s.stutter, elongate: s.elongate, punctuation: s.punctuation, lowercase: s.lowercase,
        keep: s.keepWords.split(/[\s,]+/).filter(Boolean)
    };
}

function toast(message: string, type = Toasts.Type.FAILURE) {
    Toasts.show({ message, type, id: Toasts.genId() });
}

function warnOnce(key: string, message: string) {
    if (warned.has(key)) return;
    warned.add(key);
    toast(message);
}

function chunk(s: string, max = 2000): string[] {
    const out: string[] = [];
    while (s.length > max) {
        let cut = s.lastIndexOf("\n", max);
        if (cut < max * 0.5) cut = s.lastIndexOf(" ", max);
        if (cut < max * 0.5) cut = max;
        out.push(s.slice(0, cut));
        s = s.slice(cut).replace(/^\s+/, "");
    }
    if (s) out.push(s);
    return out;
}

function sanitizeName(name: string) {
    name = name.replace(/clyde|discord/gi, m => m[0] + "\u200b" + m.slice(1)).trim();
    if (name.length > 80) name = name.slice(0, 80);
    if (name.length < 2) name = name.padEnd(2, "\u200b");
    return name;
}

function identity(user: any, guildId: string) {
    const u = UserStore.getUser(user.id) ?? user;
    const member = GuildMemberStore.getMember(guildId, u.id) as any;
    const s = settings.store;

    let name: string = member?.nick || u.globalName || (u as { global_name?: string; }).global_name || u.username || "uwu";
    if (s.nameMode === "uwu") name = uwuName(name);
    name = sanitizeName(`${s.namePrefix}${name}${s.nameSuffix}`);

    let avatar: string;
    if (s.useGuildAvatar && member?.avatar) {
        const ext = member.avatar.startsWith("a_") ? "gif" : "png";
        avatar = `https://cdn.discordapp.com/guilds/${guildId}/users/${u.id}/avatars/${member.avatar}.${ext}?size=256`;
    } else if (u.avatar) {
        const ext = String(u.avatar).startsWith("a_") ? "gif" : "png";
        avatar = `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${ext}?size=256`;
    } else {
        let idx = 0;
        try { idx = Number((BigInt(u.id) >> 22n) % 6n); } catch { idx = 0; }
        avatar = `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
    }
    return { name, avatar, displayName: member?.nick || u.globalName || u.username };
}

function canAct(channel: any) {
    const parent = channel.isThread?.() ? ChannelStore.getChannel(channel.parent_id) : channel;
    if (!parent) return false;
    if (!PermissionStore.can(PermissionsBits.MANAGE_WEBHOOKS, parent)) return false;
    if (settings.store.deleteOriginal && !PermissionStore.can(PermissionsBits.MANAGE_MESSAGES, channel)) return false;
    return true;
}

/** Called from Flux MESSAGE_CREATE */
export function onMessageCreate({ message, optimistic }: any) {
    try {
        if (optimistic || !state.armed || !settings.store.enabled) return;
        if (!message?.author?.id || message.webhook_id) return;
        const entry = settings.store.locked[message.author.id];
        if (!entry) return;
        if (message.type !== MESSAGE_TYPE_DEFAULT && message.type !== MESSAGE_TYPE_REPLY) return;
        if ((message.flags ?? 0) & (FLAG_VOICE_MESSAGE | FLAG_EPHEMERAL)) return;

        const channel: any = ChannelStore.getChannel(message.channel_id);
        if (!channel?.guild_id) return; // DMs do not support webhooks
        if (entry.guildIds?.length && !entry.guildIds.includes(channel.guild_id)) return;

        const skip = settings.store.skipPrefixes.split(/\s+/).filter(Boolean);
        if (skip.some(p => (message.content ?? "").startsWith(p))) return;

        if (seen.has(message.id)) return;
        seen.add(message.id);
        if (seen.size > 500) seen.delete(seen.values().next().value as string);

        if (!canAct(channel)) {
            warnOnce(channel.id, `uwulock: missing permissions in #${channel.name} (Manage Webhooks and Manage Messages required)`);
            return;
        }

        const epoch = coreEpoch;
        const { signal } = coreCtrl;
        const prev = queues.get(channel.id) ?? Promise.resolve();
        const next = prev.then(() => handleMessage(message, channel, entry, epoch, signal)).catch(e => logger.error("process failed", e));
        queues.set(channel.id, next);
        next.finally(() => { if (queues.get(channel.id) === next) queues.delete(channel.id); });
    } catch (e) {
        logger.error("onMessageCreate", e);
    }
}

type DeleteOutcome = "deleted" | "gone" | "failed";

async function deleteOriginal(channelId: string, messageId: string): Promise<DeleteOutcome> {
    try {
        await RestAPI.del({ url: `/channels/${channelId}/messages/${messageId}` });
        return "deleted";
    } catch (e: any) {
        // 404 means another client already deleted the message
        if (e?.status === 404) return "gone";
        if (e?.status === 403) warnOnce("del" + channelId, "uwulock: missing permission to delete messages in this channel");
        else logger.warn("delete failed", e);
        return "failed";
    }
}

async function handleMessage(msg: any, channel: any, entry: LockEntry, epoch: number, signal: AbortSignal) {
    if (!isCoreActive(epoch) || !settings.store.locked[msg.author.id]) return;
    const s = settings.store;
    const content: string = msg.content ?? "";
    const atts: any[] = s.copyAttachments ? (msg.attachments ?? []) : [];
    if (!content.trim() && !atts.length) return; // skip stickers/embeds without text

    const text = content.trim() ? uwuify(content, resolveOpts(entry)) : "";
    if (!text.trim() && !atts.length) return;

    const guildId: string = channel.guild_id;
    const who = identity(msg.author, guildId);

    // Reply header
    let header = "";
    const refId = msg.message_reference?.message_id;
    if (s.showReplyHeader && refId) {
        const refAuthor = msg.referenced_message?.author?.id;
        header = `-# ↪ ${refAuthor ? `<@${refAuthor}> ` : ""}[message](<https://discord.com/channels/${guildId}/${msg.message_reference.channel_id ?? msg.channel_id}/${refId}>)\n`;
    }

    // 1) Download and stage ALL attachments beforehand; if any download fails, leave the original untouched
    let stagedToken: string | undefined;
    if (atts.length) {
        const staged = await stageFiles(atts.map(a => ({ url: a.url, filename: a.filename })), signal);
        if (!staged || !staged.token || staged.count !== atts.length || staged.skipped > 0) {
            dropStaged(staged?.token);
            warnOnce("stage" + channel.id, "uwulock: failed to stage attachments, original message kept");
            addLog({ ok: false, user: who.displayName, channel: `#${channel.name}`, msg: "attachment staging failed (original kept)" });
            return;
        }
        stagedToken = staged.token;
    }

    if (!isCoreActive(epoch) || !settings.store.locked[msg.author.id]) {
        dropStaged(stagedToken);
        return;
    }

    // 2) Send the full replacement via webhook first (rolling back sent chunks on failure)
    const isThread = !!channel.isThread?.();
    const hookChannelId: string = isThread ? channel.parent_id : channel.id;
    const mentions = (msg.mentions ?? []).map((u: any) => u.id ?? u).slice(0, 100);
    const allowed_mentions = {
        parse: s.allowEveryone && msg.mention_everyone ? ["everyone"] : [],
        users: mentions,
        roles: s.allowRoleMentions ? (msg.mention_roles ?? []).slice(0, 100) : []
    };

    const parts = chunk(header + text);
    if (!parts.length) parts.push("\u200b");

    const sent: SentWebhookMessage[] = [];
    for (let i = 0; i < parts.length; i++) {
        if (!isCoreActive(epoch) || !settings.store.locked[msg.author.id]) {
            dropStaged(stagedToken);
            await rollbackWebhookMessages(sent);
            return;
        }
        const res = await sendViaWebhook({
            hookChannelId,
            threadId: isThread ? channel.id : undefined,
            stagedToken: i === 0 ? stagedToken : undefined,
            signal,
            payload: {
                content: parts[i],
                username: who.name,
                avatar_url: who.avatar,
                allowed_mentions
            }
        });
        if (!res.ok) {
            dropStaged(stagedToken);
            await rollbackWebhookMessages(sent);
            logger.error("webhook send failed", { status: res.status, error: res.error });
            warnOnce("send" + channel.id + res.status, `uwulock: webhook send failed (status ${res.status}${res.error ? ", " + res.error : ""}), original message kept.`);
            addLog({ ok: false, user: who.displayName, channel: `#${channel.name}`, msg: `error ${res.status} (original kept)` });
            return;
        }
        if (res.id && res.hookId && res.hookToken) {
            sent.push({ hookId: res.hookId, hookToken: res.hookToken, messageId: res.id, threadId: isThread ? channel.id : undefined });
        }
    }

    // 3) Delete original ONLY after replacement succeeds; if another client already deleted it (404), roll back our duplicate
    if (s.deleteOriginal) {
        if (!isCoreActive(epoch)) {
            await rollbackWebhookMessages(sent);
            return;
        }
        const del = await deleteOriginal(channel.id, msg.id);
        if (del === "gone" || del === "failed") {
            await rollbackWebhookMessages(sent);
            return;
        }
    }
    addLog({ ok: true, user: who.displayName, channel: `#${channel.name}`, msg: `[replaced, parts: ${parts.length}]` });
}

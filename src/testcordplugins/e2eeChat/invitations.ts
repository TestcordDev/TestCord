/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sendMessage } from "@utils/discord";
import type { Message } from "@vencord/discord-types";
import { ChannelStore, Constants, GuildMemberStore, GuildStore, PermissionStore, RestAPI, UserStore } from "@webpack/common";

import { openPublicConversation, providerAddress, providerContacts, providerHistory, providerStatus, refreshContacts, sendProviderMessage } from "./backend";
import { contactName, controllerSettings, isAccountCurrent, openContact } from "./controller";
import { buildControl, buildReceipt, isReceipt, parseControl, parseReceipt, proofDigest } from "./handshake";
import { buildInvite, canAccept, InvitePeer, isExpired, newNonce, parseInvite } from "./protocol";
import { Provider,PROVIDERS } from "./providers";
import { Pairing, saveStore, state } from "./store";

export { isReceipt };
const inFlight = new Set<string>();
function identityMatches(userId: string) { return isAccountCurrent() && UserStore.getCurrentUser()?.id === userId; }
function decoded(message: Message) { return parseInvite(message.content.trim()); }
function publishedInvite(nonce: string, peerId: string) {
    const invite = state().invites[nonce];
    const parsed = invite && parseInvite(invite.raw);
    const channel = invite && ChannelStore.getChannel(invite.channelId);
    if (!invite || !parsed?.ok || !channel || isExpired(parsed.invite) || parsed.invite.from !== UserStore.getCurrentUser()?.id) return;
    if (invite.scope === "dm") {
        if (![1, 3].includes(channel.type) || invite.target !== peerId || !channel.recipients.includes(peerId)) return;
    } else if (channel.guild_id !== invite.target || !GuildStore.getGuild(invite.target) || !GuildMemberStore.getMember(invite.target, peerId)) return;
    return invite;
}
export function inviteGate(message: Message): { ok: boolean; reason?: string; } {
    const parsed = decoded(message);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    if (!isAccountCurrent()) return { ok: false, reason: "The private-chat account is not active." };
    const { invite } = parsed;
    if (!invite.from || !invite.channelId || !invite.nonce) return { ok: false, reason: "This older invitation needs to be sent again." };
    const me = UserStore.getCurrentUser();
    const channel = ChannelStore.getChannel(message.channel_id);
    return canAccept(invite, {
        userId: me?.id ?? "", authorId: message.author.id, channelId: message.channel_id,
        guildId: channel?.guild_id, privateChannel: channel?.type === 1 || channel?.type === 3,
        recipientIds: channel?.recipients ?? [],
        member: !!(channel?.guild_id && GuildStore.getGuild(channel.guild_id) && GuildMemberStore.getMember(channel.guild_id, me?.id ?? "")),
        sentAt: Date.parse(String(message.timestamp)),
    });
}
export function compatible(message: Message): Provider[] {
    const parsed = decoded(message);
    return parsed.ok ? PROVIDERS.filter(p => parsed.invite.providers.includes(p.code) && providerStatus(p.id)?.connected && parsed.invite.peers.some(peer => peer.code === p.code)) : [];
}
export function inviteState(message: Message): string | undefined {
    const parsed = decoded(message);
    return parsed.ok && parsed.invite.nonce ? state().accepted[parsed.invite.nonce] : undefined;
}
export async function decline(message: Message): Promise<void> {
    const gate = inviteGate(message);
    const parsed = decoded(message);
    if (!gate.ok || !parsed.ok || !parsed.invite.nonce) throw new Error(gate.reason ?? "Invalid invitation.");
    state().accepted[parsed.invite.nonce] = "declined";
    await saveStore();
}

/** A public Discord receipt commits to a proof delivered only on the provider channel.
 * This binds a Discord author to a provider contact without claiming Discord is a trusted CA.
 */
export async function accept(message: Message, code: number): Promise<void> {
    const gate = inviteGate(message);
    const parsed = decoded(message);
    if (!gate.ok || !parsed.ok) throw new Error(gate.reason ?? "Invalid invitation.");
    const { invite } = parsed;
    const { nonce } = invite;
    const me = UserStore.getCurrentUser();
    const provider = compatible(message).find(p => p.code === code);
    const address = invite.peers.find(p => p.code === code)?.handle;
    if (!nonce || !me || !provider || !address) throw new Error("Connect a compatible provider first.");
    if (state().accepted[nonce] || state().pairings.some(p => p.nonce === nonce) || inFlight.has(nonce)) throw new Error("This invitation is already being handled. Use Retry pending pairing.");
    inFlight.add(nonce);
    try {
        const opened = await openPublicConversation(provider.id, address);
        if (!isAccountCurrent() || UserStore.getCurrentUser()?.id !== me.id) throw new Error("Account changed while connecting.");
        if (typeof opened.conversationId !== "string" || !opened.conversationId) throw new Error("Provider connection failed.");
        const own = await providerAddress(provider.id);
        if (!identityMatches(me.id)) throw new Error("Account changed while connecting.");
        if (typeof own.address !== "string") throw new Error("Your public provider address is unavailable.");
        const proof = newNonce();
        const digest = await proofDigest(`${message.author.id}:${me.id}:${message.channel_id}:${nonce}:${code}:${proof}`);
        if (!identityMatches(me.id)) throw new Error("Account changed while preparing the invitation.");
        const pairing: Pairing = { nonce, providerCode: code, conversationId: opened.conversationId, peerUserId: message.author.id, digest, proof, invitation: message.content.trim(), sentAt: Date.parse(String(message.timestamp)), role: "recipient", channelId: message.channel_id, autoDeleteSeconds: invite.autoDeleteSeconds };
        state().pairings.push(pairing);
        await saveStore();
        if (!identityMatches(me.id)) throw new Error("Account changed while preparing the invitation.");
        const receipt = buildReceipt({ code, nonce, inviter: message.author.id, recipient: me.id, channelId: message.channel_id, digest, address: own.address });
        await sendMessage(message.channel_id, { content: receipt }, true);
        if (!identityMatches(me.id)) throw new Error("Account changed while connecting.");
        const sent = await sendProviderMessage(provider.id, opened.conversationId, buildControl({ v: 1, kind: "proof", nonce, proof }));
        if (!identityMatches(me.id)) throw new Error("Account changed while connecting.");
        if (!sent.ok) throw new Error("Verification was queued in Discord but not confirmed by the provider. Reconnect and use Retry pairing.");
        state().accepted[nonce] = "waiting for peer verification";
        await saveStore();
        if (!identityMatches(me.id)) throw new Error("Account changed while connecting.");
    } finally { inFlight.delete(nonce); }
}

export async function handleReceipt(message: Message): Promise<boolean> {
    const receipt = parseReceipt(message.content.trim());
    if (!receipt) return false;
    const me = UserStore.getCurrentUser();
    if (!me || !isAccountCurrent() || receipt.inviter !== me.id || receipt.recipient !== message.author.id || receipt.channelId !== message.channel_id) return true;
    const published = publishedInvite(receipt.nonce, receipt.recipient);
    if (!published || published.channelId !== message.channel_id) return true;
    const parsed = parseInvite(published.raw);
    if (!parsed.ok || isExpired(parsed.invite) || !parsed.invite.providers.includes(receipt.code)) return true;
    const provider = PROVIDERS.find(p => p.code === receipt.code);
    if (!provider || !providerStatus(provider.id)?.connected) throw new Error("Reconnect the selected provider to finish pairing.");
    const key = `${receipt.nonce}:${receipt.recipient}`;
    const existing = state().receipts[key];
    if (existing) {
        if (existing.digest !== receipt.digest || existing.code !== receipt.code) throw new Error("A conflicting acceptance was already recorded.");
        return true;
    }
    state().receipts[key] = { peerUserId: receipt.recipient, code: receipt.code, digest: receipt.digest, channelId: receipt.channelId };
    await saveStore();
    if (!identityMatches(me.id)) return true;
    // Cwtch needs explicit acceptance of the incoming onion. SimpleX's dedicated public
    // address accepts provider contacts; neither step associates Discord identity yet.
    if (provider.id === "cwtch") {
        const result = await openPublicConversation(provider.id, receipt.address);
        if (!identityMatches(me.id)) return true;
        if (!result.conversationId) throw new Error("The Cwtch contact could not be accepted.");
    }
    await refreshContacts(provider.id);
    if (!identityMatches(me.id)) return true;
    await retryPairings();
    return true;
}

export async function handleControl(code: number, cid: string, text: string): Promise<void> {
    const control = parseControl(text);
    if (!control || !isAccountCurrent()) return;
    const provider = PROVIDERS.find(p => p.code === code);
    if (!provider) return;
    if (control.kind === "proof") {
        const me = UserStore.getCurrentUser();
        if (!me) return;
        let receipt: ReturnType<typeof state>["receipts"][string] | undefined;
        for (const [key, candidate] of Object.entries(state().receipts)) {
            if (!key.startsWith(control.nonce + ":") || candidate.code !== code) continue;
            const digest = await proofDigest(`${me.id}:${candidate.peerUserId}:${candidate.channelId}:${control.nonce}:${code}:${control.proof}`);
            if (candidate.digest === digest) { receipt = candidate; break; }
        }
        if (!receipt || !identityMatches(me.id)) return; // history replay recovers proofs that preceded their Discord receipt
        const invite = publishedInvite(control.nonce, receipt.peerUserId);
        const key = `${control.nonce}:${receipt.peerUserId}`;
        const lock = `${me.id}:${key}`;
        if (!invite || inFlight.has(lock) || (receipt.conversationId && receipt.conversationId !== cid) || (state().accepted[key] === "verified" && !receipt.conversationId)) return;
        inFlight.add(lock);
        try {
            // Persist the exact provider contact before acknowledging; a proof is never reusable
            // to bind this Discord account to another contact, including after a restart.
            receipt.conversationId = cid;
            await saveStore();
            if (!isAccountCurrent() || UserStore.getCurrentUser()?.id !== me.id) return;
            const sent = await sendProviderMessage(provider.id, cid, buildControl({ ...control, kind: "ack" }));
            if (!sent.ok || !isAccountCurrent() || UserStore.getCurrentUser()?.id !== me.id) return;
            if (state().accepted[key] === "verified") return;
            await openContact(code, cid, contactName(code, cid), receipt.peerUserId);
            state().accepted[key] = "verified";
            await saveStore();
        } finally { inFlight.delete(lock); }
    } else {
        const pairing = state().pairings.find(p => p.role === "recipient" && p.nonce === control.nonce && p.providerCode === code && p.conversationId === cid && p.proof === control.proof);
        if (!pairing?.invitation || !Number.isFinite(pairing.sentAt)) return;
        const invite = parseInvite(pairing.invitation);
        const channel = ChannelStore.getChannel(pairing.channelId);
        if (!invite.ok || !channel) return;
        const me = UserStore.getCurrentUser();
        if (!me) return;
        const gate = canAccept(invite.invite, {
            userId: me.id, authorId: pairing.peerUserId, channelId: pairing.channelId,
            guildId: channel.guild_id, privateChannel: channel.type === 1 || channel.type === 3,
            recipientIds: channel.recipients ?? [],
            member: !!(channel.guild_id && GuildStore.getGuild(channel.guild_id) && GuildMemberStore.getMember(channel.guild_id, me.id)),
            sentAt: pairing.sentAt!,
        });
        const lock = `ack:${me.id}:${control.nonce}:${cid}`;
        if (!gate.ok || !identityMatches(me.id) || inFlight.has(lock)) return;
        inFlight.add(lock);
        try {
            await openContact(code, cid, contactName(code, cid), pairing.peerUserId);
            if (!identityMatches(me.id)) return;
            state().accepted[control.nonce] = "verified";
            state().pairings = state().pairings.filter(p => p !== pairing);
            await saveStore();
        } finally { inFlight.delete(lock); }
    }
}

export async function retryPairings(): Promise<void> {
    if (!isAccountCurrent()) return;
    for (const provider of PROVIDERS) {
        if (!providerStatus(provider.id)?.connected) continue;
        for (const contact of providerContacts(provider.id).slice(0, 100)) {
            const response = await providerHistory(provider.id, contact.conversationId, 100);
            for (const value of Array.isArray(response.messages) ? response.messages : []) {
                if (!value || typeof value !== "object") continue;
                const row = value as Record<string, unknown>;
                if (row.outgoing === false && typeof row.text === "string" && row.text.startsWith("e2e-control:")) await handleControl(provider.code, contact.conversationId, row.text);
            }
        }
    }
    for (const pairing of state().pairings.filter(p => p.role === "recipient" && p.proof)) {
        const provider = PROVIDERS.find(p => p.code === pairing.providerCode);
        if (providerStatus(provider?.id ?? "")?.connected) await sendProviderMessage(provider!.id, pairing.conversationId, buildControl({ v: 1, kind: "proof", nonce: pairing.nonce, proof: pairing.proof! }));
    }
}

export async function publish(channelId: string, scope: "dm" | "server", target: string, codes: number[]): Promise<void> {
    const me = UserStore.getCurrentUser();
    if (!me || !isAccountCurrent()) throw new Error("Sign into Discord first.");
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || (scope === "server" ? channel.guild_id !== target : ![1, 3].includes(channel.type) || !channel.recipients.includes(target))) throw new Error("Invitation target does not match this channel.");
    if (scope === "server" && !PermissionStore.can(1n << 11n, channel)) throw new Error("You cannot send invitations in this channel.");
    const providers = PROVIDERS.filter(p => codes.includes(p.code) && providerStatus(p.id)?.connected);
    if (!providers.length) throw new Error("Connect at least one provider first.");
    const peers: InvitePeer[] = [];
    for (const provider of providers) {
        const response = await providerAddress(provider.id);
        if (!identityMatches(me.id)) throw new Error("Account changed while preparing the invitation.");
        if (typeof response.address !== "string") throw new Error(`Your ${provider.name} public address is unavailable.`);
        peers.push({ code: provider.code, handle: response.address });
    }
    const opts = controllerSettings();
    const raw = buildInvite({ providers: providers.map(p => p.code), scope, target, from: me.id, channelId, autoDeleteSeconds: Math.round(opts.autoDeleteHours * 3600), ttlMinutes: opts.invitationTtlMinutes, peers });
    const parsed = parseInvite(raw);
    if (!parsed.ok || !parsed.invite.nonce) throw new Error("Invitation validation failed.");
    if (!identityMatches(me.id)) throw new Error("Account changed while preparing the invitation.");
    const { nonce } = parsed.invite;
    state().invites[nonce] = { raw, channelId, target, scope, expiresAt: parsed.invite.expiresAt, autoDeleteSeconds: parsed.invite.autoDeleteSeconds };
    await saveStore();
    if (!identityMatches(me.id)) return;
    try {
        const result = await sendMessage(channelId, { content: raw }, true) as { body?: { id?: string; }; id?: string; } | undefined;
        if (!identityMatches(me.id)) return;
        const messageId = result?.body?.id ?? result?.id;
        if (parsed.invite.autoDeleteSeconds && messageId) {
            Object.assign(state().invites[nonce], { messageId, deleteAt: Date.now() + parsed.invite.autoDeleteSeconds * 1000 });
            await saveStore();
        }
    } catch (error) {
        if (identityMatches(me.id)) { delete state().invites[nonce]; await saveStore(); }
        throw error;
    }
}

export async function recordPublishedInvitation(message: Message): Promise<void> {
    if (!isAccountCurrent() || message.author.id !== UserStore.getCurrentUser()?.id) return;
    const parsed = decoded(message);
    if (!parsed.ok || !parsed.invite.nonce) return;
    const { nonce } = parsed.invite;
    const invite = state().invites[nonce];
    if (!invite || invite.raw !== message.content.trim() || invite.channelId !== message.channel_id || invite.messageId) return;
    const timestamp = Date.parse(String(message.timestamp));
    if (!Number.isFinite(timestamp)) return;
    invite.messageId = message.id;
    if (invite.autoDeleteSeconds > 0) invite.deleteAt = timestamp + invite.autoDeleteSeconds * 1000;
    await saveStore();
}

/** Only our Discord invitation is deleted. Provider databases and peer copies are not erased. */
export async function deleteDueInvitations(now = Date.now()): Promise<void> {
    if (!isAccountCurrent()) return;
    const owner = UserStore.getCurrentUser()?.id;
    for (const invite of Object.values(state().invites).filter(i => i.messageId && i.deleteAt && i.deleteAt <= now).slice(0, 4)) {
        if (!isAccountCurrent() || UserStore.getCurrentUser()?.id !== owner) return;
        try {
            await RestAPI.del({ url: Constants.Endpoints.MESSAGE(invite.channelId, invite.messageId!) });
            delete invite.messageId; delete invite.deleteAt;
            await saveStore();
        } catch { invite.deleteAt = now + 60_000; await saveStore(); }
    }
}

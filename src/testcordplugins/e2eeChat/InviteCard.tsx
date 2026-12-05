/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { AddonCard } from "@components/settings";
import type { Message } from "@vencord/discord-types";
import { Button, React, Select, UserStore } from "@webpack/common";

import { subscribeBackend } from "./backend";
import { preferredProvider } from "./controller";
import { accept, compatible, decline, handleReceipt, inviteGate, inviteState, isReceipt } from "./invitations";
import { parseInvite } from "./protocol";
import { PROVIDERS } from "./providers";

const hidden = new Set<HTMLElement>();
export function restoreInvitationPayloads() { for (const element of hidden) element.classList.remove("e2ee-raw-hidden"); hidden.clear(); }
export function InviteCard({ message }: { message: Message; }) {
    const [, force] = React.useReducer(n => n + 1, 0);
    const [selected, setSelected] = React.useState(preferredProvider());
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState("");
    React.useEffect(() => subscribeBackend(force), []);
    const raw = message.content.trim();
    const receipt = isReceipt(raw);
    const parsed = parseInvite(raw);
    const exact = !/\s/.test(raw) && (receipt || raw.startsWith("e2einv:"));
    React.useEffect(() => {
        if (!exact) return;
        const element = document.getElementById(`message-content-${message.id}`);
        if (!element) return;
        element.classList.add("e2ee-raw-hidden"); hidden.add(element);
        return () => { element.classList.remove("e2ee-raw-hidden"); hidden.delete(element); };
    }, [exact, message.id]);
    if (!exact) return null;
    const run = async (operation: () => Promise<unknown>) => {
        setBusy(true); setError("");
        try { await operation(); force(); }
        catch (e) { setError(e instanceof Error ? e.message : "Private-chat action failed."); }
        finally { setBusy(false); }
    };
    if (receipt) return <div className="e2ee-card"><AddonCard name="Private chat acceptance" description="A provider contact is ready for identity pairing. No private message was sent through Discord."
        enabled={false} setEnabled={() => {}} disabled footer={<div>
            <Button size={Button.Sizes.SMALL} disabled={busy || message.author.id === UserStore.getCurrentUser()?.id} onClick={() => void run(() => handleReceipt(message))}>Finish pairing</Button>
            {error && <p role="alert" className="e2ee-error">{error}</p>}
        </div>} /></div>;
    if (!parsed.ok) return <div className="e2ee-card"><AddonCard name="Invalid private chat invitation" description={parsed.reason} enabled={false} setEnabled={() => {}} disabled /></div>;
    const { invite } = parsed;
    const gate = inviteGate(message);
    const providers = compatible(message);
    const provider = providers.find(p => p.id === selected) ?? providers[0];
    const status = inviteState(message);
    const inviter = message.author.globalName || message.author.username;
    return <div className="e2ee-card"><AddonCard
        name={<span>🔒 Private chat invitation</span>}
        author={inviter}
        description={<div className="e2ee-card-description">
            <p>{inviter} invited you to an external end-to-end encrypted conversation.</p>
            <p>{invite.scope === "server" ? "Server-wide: each acceptance creates an independent private connection." : "Only the named Discord recipient can accept in this DM."}</p>
            <div className="e2ee-provider-chips">{invite.providers.map(code => <span className="e2ee-chip" key={code}>{PROVIDERS.find(p => p.code === code)?.name ?? `Unknown provider ${code}`}</span>)}</div>
            <small>{invite.expiresAt ? `Expires ${new Date(invite.expiresAt).toLocaleString()}.` : "No automatic expiry."}</small>
            {invite.autoDeleteSeconds > 0 && <small>Discord invitation autodeletion: after {Math.round(invite.autoDeleteSeconds / 36) / 100} hours while the inviter has Testcord open. Does not delete private messages.</small>}
        </div>}
        enabled={false} setEnabled={() => {}} disabled
        footer={<div className="e2ee-card-actions">
            {providers.length > 1 && <Select options={providers.map(p => ({ label: p.name, value: p.id }))} serialize={String} isSelected={value => value === provider?.id} select={setSelected} />}
            <Button size={Button.Sizes.SMALL} disabled={busy || !gate.ok || !provider || !!status} onClick={() => provider && void run(() => accept(message, provider.code))}>{busy ? "Connecting…" : "Accept"}</Button>
            <Button size={Button.Sizes.SMALL} disabled={busy || !gate.ok || !!status} onClick={() => void run(() => decline(message))}>Decline</Button>
            <small>{status ?? (!gate.ok ? gate.reason : !providers.length ? "Connect a shared provider in Private chat providers." : "Pairing binds this Discord account to the encrypted provider contact.")}</small>
            {error && <p role="alert" className="e2ee-error">{error}</p>}
        </div>} /></div>;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { Button, React } from "@webpack/common";

import { BackendOptions, chooseProviderPath, detectProvider, installedTelegramClients, openPublicConversation, providerAddress, providerContacts, providerStatus, refreshContacts, startProvider, stopProvider, subscribeBackend } from "./backend";
import { listConversations, openContact, showConversation } from "./controller";
import { retryPairings } from "./invitations";
import { Provider,PROVIDER_LIMITS, PROVIDERS } from "./providers";

function Body({ options: initial }: { options: BackendOptions; }) {
    const [options, setOptions] = React.useState(initial);
    const [, force] = React.useReducer(n => n + 1, 0);
    const [busy, setBusy] = React.useState("");
    const [error, setError] = React.useState("");
    const [addresses, setAddresses] = React.useState<Record<string, string>>({});
    const [drafts, setDrafts] = React.useState<Record<string, string>>({});
    const [telegram, setTelegram] = React.useState<{ name: string; path: string; supported: false; }[]>([]);
    React.useEffect(() => subscribeBackend(force), []);
    React.useEffect(() => {
        PROVIDERS.forEach(p => { void detectProvider(p.id, options); });
        installedTelegramClients().then(setTelegram, () => {});
    }, [options.simplexBinary, options.cwtchLibrary]);
    const run = async (id: string, operation: () => Promise<unknown>) => {
        setBusy(id); setError("");
        try { await operation(); }
        catch (e) { setError(e instanceof Error ? e.message : "Provider operation failed."); }
        finally { setBusy(""); force(); }
    };
    const choose = async (kind: string, key: keyof BackendOptions) => {
        const result = await chooseProviderPath(kind);
        if (typeof result.path === "string") setOptions(current => ({ ...current, [key]: result.path }));
        if (result.error) throw new Error(String(result.error));
    };
    const row = (provider: Provider) => {
        const status = providerStatus(provider.id);
        return <section className="e2ee-provider" key={provider.id}>
            <header><strong>{provider.name}</strong> <small>{status?.connected ? "Connected" : status?.detected ? "Installed, not connected" : "Unavailable"}</small></header>
            {status?.detail && <p>{status.detail}</p>}
            {provider.id === "simplex" && <label className="e2ee-warning"><input type="checkbox" checked={!!options.allowSimplexWs} onChange={event => setOptions(current => ({ ...current, allowSimplexWs: event.target.checked }))} />
                I accept SimpleX CLI's unauthenticated localhost control port. Other local software can access this dedicated profile while it runs. Leave off on an untrusted machine.
            </label>}
            <div className="e2ee-actions">
                <Button size={Button.Sizes.SMALL} disabled={!!busy || (provider.id === "simplex" && !options.allowSimplexWs && !status?.connected)} onClick={() => void run(provider.id, async () => {
                    if (status?.connected) { await stopProvider(provider.id); return; }
                    const result = await startProvider(provider.id, options);
                    if (!result.connected) throw new Error(result.detail ?? "Could not connect.");
                    const address = await providerAddress(provider.id);
                    if (typeof address.address === "string") setAddresses(current => ({ ...current, [provider.id]: address.address as string }));
                    await refreshContacts(provider.id);
                })}>{busy === provider.id ? "Working…" : status?.connected ? "Disconnect" : "Connect dedicated profile"}</Button>
                <Button size={Button.Sizes.SMALL} disabled={!!busy || !!status?.connected} onClick={() => void run("choose", () => choose(provider.id, provider.id === "simplex" ? "simplexBinary" : "cwtchLibrary"))}>Choose trusted {provider.id === "simplex" ? "executable" : "library"}</Button>
                <Button size={Button.Sizes.SMALL} disabled={!!busy || !status?.connected} onClick={() => void run("refresh", () => refreshContacts(provider.id))}>Refresh contacts</Button>
            </div>
            {addresses[provider.id] && <label>Public address <input readOnly value={addresses[provider.id]} onFocus={event => event.target.select()} /></label>}
            <label>Add provider contact<input value={drafts[provider.id] ?? ""} placeholder={`${provider.name} public address`} onChange={event => setDrafts(current => ({ ...current, [provider.id]: event.target.value }))} /></label>
            <Button size={Button.Sizes.SMALL} disabled={!!busy || !status?.connected || !drafts[provider.id]?.trim()} onClick={() => void run("contact", async () => {
                const result = await openPublicConversation(provider.id, drafts[provider.id].trim());
                if (typeof result.conversationId !== "string") throw new Error("This provider address could not connect.");
                await refreshContacts(provider.id);
                const contact = providerContacts(provider.id).find(c => c.conversationId === result.conversationId);
                await openContact(provider.code, result.conversationId, contact?.name ?? "Private contact");
            })}>Add contact</Button>
            <div className="e2ee-contacts">{providerContacts(provider.id).map(contact => <div key={contact.conversationId}>
                <span>{contact.name} {provider.id === "cwtch" ? (contact.connected ? "· online" : "· offline") : ""}</span>
                <Button size={Button.Sizes.SMALL} disabled={!!busy} onClick={() => void run("open", () => openContact(provider.code, contact.conversationId, contact.name))}>Open</Button>
            </div>)}</div>
        </section>;
    };
    return <div className="e2ee-manager">
        <p>These are dedicated Testcord-owned profiles, separate from your existing messenger accounts. No provider GUI is opened. Connecting does not grant permission to associate any contact with a Discord identity.</p>
        <label>Provider profile display name<input value={options.simplexName} onChange={event => setOptions(current => ({ ...current, simplexName: event.target.value }))} /></label>
        {PROVIDERS.map(row)}
        <Button size={Button.Sizes.SMALL} disabled={!!busy} onClick={() => void run("pair", retryPairings)}>Retry pending pairing</Button>
        <div className="e2ee-actions"><Button size={Button.Sizes.SMALL} onClick={() => void run("python", () => choose("python", "pythonPath"))}>Choose Python</Button><Button size={Button.Sizes.SMALL} onClick={() => void run("tor", () => choose("tor", "torPath"))}>Choose Tor</Button></div>
        {error && <p className="e2ee-error" role="alert">{error}</p>}
        {!!listConversations().length && <section><h3>Private conversations</h3>{listConversations().map(c => <Button size={Button.Sizes.SMALL} key={c.channelId} onClick={() => void run("show", () => showConversation(c.channelId))}>{c.peerName}</Button>)}</section>}
        <section><h3>Investigated but not integrated</h3>{PROVIDER_LIMITS.map(text => <p key={text}>{text}</p>)}
            <h4>Detected Telegram installations</h4>{telegram.length ? telegram.map(client => <p key={client.path}><strong>{client.name}</strong> · {client.path}<br />No supported Secret Chat interface. This installation cannot be selected as an E2EE transport.</p>) : <p>No known Telegram client launcher found.</p>}
        </section>
    </div>;
}
export function openManager(options: BackendOptions) {
    openModal(props => <ModalRoot {...props} size={ModalSize.MEDIUM}>
        <ModalHeader><strong className="e2ee-modal-title">Private chat providers</strong><ModalCloseButton onClick={props.onClose} /></ModalHeader>
        <ModalContent><Body options={options} /></ModalContent>
    </ModalRoot>);
}

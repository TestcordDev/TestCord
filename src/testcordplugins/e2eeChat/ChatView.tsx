/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { closeModal, ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { Button, createRoot, React, UserStore } from "@webpack/common";

import { clearLocalHistory, closeAndForget, history, isAccountCurrent, listConversations, refreshHistory, sendFromComposer, subscribeUi } from "./controller";
import { providerByCode } from "./providers";

let sidebar: HTMLElement | undefined;
let root: ReturnType<typeof createRoot> | undefined;
let observer: MutationObserver | undefined;
let scheduled = false;
let active = false;
let modalKey: string | undefined;
let selected = "";
const drafts = new Map<string, string>();

function Sidebar() {
    const [, force] = React.useReducer(n => n + 1, 0);
    React.useEffect(() => subscribeUi(force), []);
    const conversations = listConversations();
    return <section className="e2ee-sidebar" aria-label="External private conversations">
        <h2>Private chats <span>External E2EE</span></h2>
        {conversations.length ? conversations.map(c => <button type="button" className="e2ee-sidebar-row" key={c.channelId} onClick={() => showChat(c.channelId)}>
            <span className="e2ee-peer-icon" aria-hidden>{c.peerName.slice(0, 1)}</span>
            <span><strong>{c.peerName}</strong><small>{providerByCode(c.providerCode)?.name}</small></span>
        </button>) : <p>No private conversations yet.</p>}
    </section>;
}
function Chat({ modalProps, id }: { modalProps: RenderModalProps; id: string; }) {
    const [, force] = React.useReducer(n => n + 1, 0);
    const [value, setValue] = React.useState(drafts.get(id) ?? "");
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState("");
    const [limit, setLimit] = React.useState(200);
    const end = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => subscribeUi(force), []);
    const conversation = listConversations().find(c => c.channelId === id);
    const messages = history(id);
    React.useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [messages.length]);
    React.useEffect(() => {
        refreshHistory(id, limit).catch(e => setError(e instanceof Error ? e.message : "History unavailable."));
    }, [id, limit]);
    const submit = async () => {
        if (busy || !value.trim() || !isAccountCurrent()) return;
        setBusy(true); setError("");
        const draft = value;
        try {
            await sendFromComposer(id, draft);
            setValue(current => current === draft ? "" : current);
            drafts.delete(id);
        } catch (e) { setError(e instanceof Error ? e.message : "Send not confirmed. Your draft was kept."); }
        finally { setBusy(false); }
    };
    return <ModalRoot {...modalProps} size={ModalSize.LARGE}>
        <ModalHeader>
            <div className="e2ee-chat-heading"><strong>{conversation?.peerName ?? "Private chat"}</strong><small>{providerByCode(conversation?.providerCode ?? 0)?.name} · External end-to-end encryption</small></div>
            <ModalCloseButton onClick={modalProps.onClose} />
        </ModalHeader>
        <ModalContent>
            {!isAccountCurrent() ? <p>This Discord account is no longer active.</p> : <div className="e2ee-chat">
                <p className="e2ee-chat-warning">Discord carried the invitation, not these messages. Verify the provider identity over an independent channel before sending sensitive information.</p>
                <div className="e2ee-chat-tools">
                    <Button size={Button.Sizes.SMALL} disabled={limit >= 1000} onClick={() => setLimit(Math.min(limit + 200, 1000))}>Load more history</Button>
                    <Button size={Button.Sizes.SMALL} onClick={() => { void clearLocalHistory(id).catch(e => setError(String(e))); }}>Clear local view</Button>
                    <Button size={Button.Sizes.SMALL} onClick={() => { void closeAndForget(id).then(modalProps.onClose, e => setError(String(e))); }}>Close conversation</Button>
                </div>
                <div className="e2ee-private-history" role="log" aria-label="Private messages" aria-live="polite">
                    {messages.length ? messages.map(m => <article key={m.id} className="e2ee-private-message">
                        <header><strong>{m.outgoing ? (UserStore.getCurrentUser()?.globalName || "You") : conversation?.peerName}</strong> <time dateTime={new Date(m.timestamp).toISOString()}>{new Date(m.timestamp).toLocaleString()}</time></header>
                        <div>{m.content}</div>
                    </article>) : <p>No messages in the local view.</p>}
                    <div ref={end} />
                </div>
                {error && <p className="e2ee-error" role="alert">{error}</p>}
                <label htmlFor="e2ee-private-draft">Private message</label>
                <textarea id="e2ee-private-draft" className="e2ee-private-draft" value={value} disabled={busy}
                    placeholder="Message through your encrypted provider" rows={3}
                    onChange={event => { setValue(event.target.value); drafts.set(id, event.target.value); }}
                    onKeyDown={event => { event.stopPropagation(); if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
                <Button disabled={busy || !value.trim()} onClick={() => void submit()}>{busy ? "Sending…" : "Send privately"}</Button>
                <small>Text only. History is kept by the external provider; clearing this view does not erase provider or peer copies.</small>
            </div>}
        </ModalContent>
    </ModalRoot>;
}
export function showChat(id: string) {
    if (!active || !isAccountCurrent()) throw new Error("Private chat is disabled for this account.");
    if (modalKey && selected === id) return;
    hideChat(); selected = id;
    modalKey = openModal(props => <Chat modalProps={{ ...props, onClose: () => { modalKey = undefined; selected = ""; props.onClose(); } }} id={id} />);
}
export function hideChat() {
    if (modalKey) closeModal(modalKey);
    modalKey = undefined; selected = "";
}
function locateSidebar() {
    scheduled = false;
    if (!active) return;
    const list = document.querySelector<HTMLElement>('[data-list-id^="private-channels"]');
    const host = list?.closest<HTMLElement>("nav") ?? document.querySelector<HTMLElement>('nav[class*="privateChannels"]');
    if (sidebar?.isConnected && sidebar.parentElement === host) return;
    root?.unmount(); root = undefined; sidebar?.remove(); sidebar = undefined;
    if (!host) return;
    sidebar = document.createElement("div");
    sidebar.dataset.e2eeSidebar = "true";
    host.append(sidebar);
    root = createRoot(sidebar); root.render(<Sidebar />);
}
export function startChatView() {
    if (active) return;
    active = true; locateSidebar();
    observer = new MutationObserver(() => {
        if (scheduled || (sidebar?.isConnected && document.querySelector('[data-list-id^="private-channels"]'))) return;
        scheduled = true; queueMicrotask(locateSidebar);
    });
    const host = document.querySelector("#app-mount");
    if (host) observer.observe(host, { childList: true, subtree: true });
}
export function stopChatView() {
    active = false; observer?.disconnect(); observer = undefined; hideChat();
    root?.unmount(); root = undefined; sidebar?.remove(); sidebar = undefined; drafts.clear();
}

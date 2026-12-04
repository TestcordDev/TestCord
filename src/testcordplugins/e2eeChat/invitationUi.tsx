/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { Button, React } from "@webpack/common";

import { providerStatus } from "./backend";
import { preferredProvider } from "./controller";
import { publish } from "./invitations";
import { PROVIDERS } from "./providers";

export function openSendInvitation(channelId: string, scope: "dm" | "server", target: string) {
    function Send({ props }: { props: Parameters<Parameters<typeof openModal>[0]>[0]; }) {
        const offered = PROVIDERS.filter(p => providerStatus(p.id)?.connected);
        const [codes, setCodes] = React.useState(offered.sort((a, b) => Number(b.id === preferredProvider()) - Number(a.id === preferredProvider())).map(p => p.code));
        const [busy, setBusy] = React.useState(false);
        const [error, setError] = React.useState("");
        return <ModalRoot {...props} size={ModalSize.SMALL}>
            <ModalHeader><strong className="e2ee-modal-title">Send private chat invitation</strong><ModalCloseButton onClick={props.onClose} /></ModalHeader>
            <ModalContent><div className="e2ee-manager">
                <p>{scope === "dm" ? "Only the selected Discord recipient may accept this invitation." : "Each eligible member can establish a separate private connection."}</p>
                <fieldset><legend>Advertise connected providers</legend>{offered.map(p => <label key={p.code}>
                    <input type="checkbox" checked={codes.includes(p.code)} onChange={event => setCodes(event.target.checked ? [...codes, p.code] : codes.filter(c => c !== p.code))} /> {p.name}
                </label>)}</fieldset>
                {!offered.length && <p>Connect a provider in Private chat providers first.</p>}
                <p className="e2ee-warning">This publishes your reusable public contact address in Discord. It contains no private keys or login credentials. Your dedicated provider profile may receive contact requests from anyone who can read the address. Discord still sees the invitation, accounts, provider choices and timing.</p>
                <p>Verify the provider identity independently before sharing sensitive information. A compromised Discord account or server can substitute invitations.</p>
                {error && <p className="e2ee-error" role="alert">{error}</p>}
                <Button disabled={busy || !codes.length} onClick={async () => {
                    setBusy(true); setError("");
                    try { await publish(channelId, scope, target, codes); props.onClose(); }
                    catch (e) { setError(e instanceof Error ? e.message : "Invitation could not be sent."); }
                    finally { setBusy(false); }
                }}>{busy ? "Sending…" : "Publish invitation"}</Button>
            </div></ModalContent>
        </ModalRoot>;
    }
    openModal(props => <Send props={props} />);
}

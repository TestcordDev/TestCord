/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./badgeLayout.css";

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Logger } from "@utils/Logger";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { OAuth2AuthorizeModal, useState } from "@webpack/common";

import { refreshBadgeLayoutsForUser } from "./encryptedBadges";
import { applyBadgeOrder, moveLayoutBadge, type PersonalBadgeLayout, safeCosmeticIcon, type SharedCosmeticBadge } from "./layoutModel";
import { deleteSharedBadgeLayout, finishLayoutAuthorization, getLayoutOwnerId, getSyncedBadgeLayout, hasLayoutAuthorization, type LayoutOAuthStart,publishBadgeLayout, resetLocalBadgeLayout, saveLocalBadgeLayout, sendPersonalLayoutRequest } from "./personalLayouts";

export interface BadgeLayoutCandidate {
    layoutKey: string;
    name: string;
    iconSrc?: string;
    shareIconSrc?: string;
    largeIconSrc?: string;
    detail?: string;
    description?: string;
    obtainedAt?: string;
    cosmetic?: boolean;
}

const logger = new Logger("BadgeAPI#LayoutEditor");

async function authorize(userId: string) {
    if (hasLayoutAuthorization(userId)) return;
    const start = await sendPersonalLayoutRequest<LayoutOAuthStart>("/v1/badges/layouts/auth/start", {});
    await new Promise<void>((resolve, reject) => {
        let completed = false;
        openModal(props => <OAuth2AuthorizeModal {...props} clientId={start.clientId} redirectUri={start.redirectUri} state={start.state} responseType="code" scopes={["identify"]} permissions={0n} cancelCompletesFlow={false}
            onClose={() => { props.onClose(); if (!completed) reject(new Error("Discord authorization was cancelled.")); }}
            callback={async (result: { location?: string }) => {
                completed = true;
                if (!result.location) { reject(new Error("Discord authorization was cancelled.")); return; }
                try { await finishLayoutAuthorization(userId, start, result.location); resolve(); }
                catch (error) { reject(error); }
            }} />);
    });
}

function BadgeLayoutEditor({ modalProps, userId, getCandidates }: { modalProps: RenderModalProps; userId: string; getCandidates: () => BadgeLayoutCandidate[] }) {
    const [badges, setBadges] = useState(getCandidates);
    const [shareCosmetics, setShareCosmetics] = useState((getSyncedBadgeLayout(userId)?.layout.cosmetics.length ?? 0) > 0);
    const [revision, setRevision] = useState(getSyncedBadgeLayout(userId)?.revision ?? 0);
    const [draggedKey, setDraggedKey] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);

    async function run(operation: () => Promise<void>, message: string) {
        if (busy) return;
        setBusy(true);
        setStatus(null);
        try {
            if (userId !== getLayoutOwnerId()) throw new Error("Your real account changed. Reopen the badge editor.");
            await operation();
            setStatus({ error: false, text: message });
        } catch (error) { setStatus({ error: true, text: error instanceof Error ? error.message : "Could not save your badges. Try again." }); }
        finally { setBusy(false); }
    }

    function move(from: number, to: number) {
        if (busy) return;
        setBadges(current => moveLayoutBadge(current, from, to));
        setStatus(null);
    }

    function publishedLayout(): PersonalBadgeLayout {
        const selected = badges.filter(badge => !badge.cosmetic || shareCosmetics);
        const cosmetics: SharedCosmeticBadge[] = [];
        for (const badge of selected.filter(b => b.cosmetic)) {
            const iconSrc = badge.shareIconSrc ?? badge.iconSrc;
            if (!safeCosmeticIcon(iconSrc)) throw new Error(`The image for ${badge.name} cannot be shared. Use a supported HTTPS badge host, or disable cosmetic sharing.`);
            cosmetics.push({ key: badge.layoutKey, name: badge.name.slice(0, 128), iconSrc,
                ...(safeCosmeticIcon(badge.largeIconSrc) ? { largeIconSrc: badge.largeIconSrc } : {}),
                ...(badge.detail ? { detail: badge.detail.slice(0, 500) } : {}),
                ...(badge.description ? { description: badge.description.slice(0, 500) } : {}),
                ...(badge.obtainedAt ? { obtainedAt: badge.obtainedAt.slice(0, 40) } : {}) });
        }
        return { version: 1, order: selected.map(b => b.layoutKey), cosmetics };
    }

    return <ModalRoot {...modalProps} className="vc-badge-layout-modal">
        <ModalHeader><Heading tag="h2">Arrange Your Badges</Heading><ModalCloseButton onClick={modalProps.onClose} /></ModalHeader>
        <ModalContent>
            <Paragraph>Drag badges or use the arrows. This order applies to your profile and badge directory. New badges appear after your saved choices.</Paragraph>
            <div className="vc-badge-layout-preview" aria-label="Badge order preview">{badges.map(badge => <span key={badge.layoutKey} title={badge.name}>{badge.iconSrc && <img src={badge.iconSrc} alt={badge.name} draggable={false} />}</span>)}</div>
            <div className="vc-badge-layout-list">{badges.map((badge, index) => <div key={badge.layoutKey} className="vc-badge-layout-row"
                onDragOver={event => { if (draggedKey !== null && !busy) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }}
                onDrop={event => { event.preventDefault(); if (draggedKey !== null) move(badges.findIndex(b => b.layoutKey === draggedKey), index); setDraggedKey(null); }}>
                <Button size="iconOnly" variant="secondary" draggable={!busy} disabled={busy} aria-label={`Drag ${badge.name} to reorder`} title="Drag to reorder"
                    onDragStart={event => { setDraggedKey(badge.layoutKey); event.dataTransfer.setData("text/plain", badge.layoutKey); event.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setDraggedKey(null)}>⠿</Button>
                <span>{index + 1}</span>{badge.iconSrc && <img src={badge.iconSrc} alt="" draggable={false} />}
                <div className="vc-badge-layout-name"><strong>{badge.name}</strong>{badge.cosmetic && <span>Cosmetic, not verified</span>}</div>
                <Button size="small" variant="secondary" disabled={busy || index === 0} aria-label={`Move ${badge.name} earlier`} onClick={() => move(index, index - 1)}>↑</Button>
                <Button size="small" variant="secondary" disabled={busy || index === badges.length - 1} aria-label={`Move ${badge.name} later`} onClick={() => move(index, index + 1)}>↓</Button>
            </div>)}</div>
            {!badges.length && <Paragraph>No badges are loaded yet. Open your profile or badge directory and try again.</Paragraph>}
            <FormSwitch title="Share my cosmetic badges" description="Include a snapshot of locally spoofed badges, such as FakeUserSwitcher badges. Other Testcord users will see these labelled as shared cosmetics, not verified badges. Nothing is uploaded until you choose Save and Share." value={shareCosmetics} onChange={setShareCosmetics} disabled={busy} />
            {status && <Paragraph role={status.error ? "alert" : "status"}>{status.text}</Paragraph>}
            <Paragraph>Only badge layout data is shared. Your Discord account token, fake username, avatar and other profile settings are never uploaded.</Paragraph>
        </ModalContent>
        <ModalFooter className="vc-badge-layout-actions">
            <Button disabled={busy || !badges.length} onClick={() => void run(async () => {
                await authorize(userId);
                setRevision(await publishBadgeLayout(userId, publishedLayout(), revision));
            }, "Your layout is shared. Other Testcord clients will refresh it within about a minute.")}>Save and Share</Button>
            <Button variant="secondary" disabled={busy || !badges.length} onClick={() => void run(() => saveLocalBadgeLayout(userId, {
                version: 1, order: badges.map(b => b.layoutKey),
                cosmetics: (getSyncedBadgeLayout(userId)?.layout.cosmetics ?? []).filter(b => badges.some(current => current.layoutKey === b.key)),
            }), "Saved on this client only. Nothing was uploaded.")}>Save Locally</Button>
            <Button variant="secondary" disabled={busy} onClick={() => void run(async () => {
                await resetLocalBadgeLayout(userId);
                await refreshBadgeLayoutsForUser(userId);
                const synced = getSyncedBadgeLayout(userId);
                setBadges(applyBadgeOrder(getCandidates(), synced?.layout.order ?? []));
                setRevision(synced?.revision ?? 0);
            }, "Loaded the current synced layout, or the default order if none is shared.")}>Use Synced Order</Button>
            <Button variant="dangerSecondary" disabled={busy || revision === 0} onClick={() => void run(async () => {
                await authorize(userId);
                await deleteSharedBadgeLayout(userId, revision);
                setRevision(0);
            }, "Your shared layout and cosmetic snapshots have been removed.")}>Stop Sharing</Button>
        </ModalFooter>
    </ModalRoot>;
}

const SafeBadgeLayoutEditor = ErrorBoundary.wrap(BadgeLayoutEditor, { noop: true });

function BadgeEditorChoice({ modalProps, openDiscord, openTestcord }: { modalProps: RenderModalProps; openDiscord: () => void; openTestcord: () => void }) {
    function choose(openEditor: () => void) {
        modalProps.onClose();
        openEditor();
    }

    return <ModalRoot {...modalProps} aria-label="Choose Badge Editor">
        <ModalHeader><Heading tag="h2">Choose Badge Editor</Heading><ModalCloseButton onClick={modalProps.onClose} /></ModalHeader>
        <ModalContent>
            <Paragraph>Which badge editor would you like to open?</Paragraph>
            <Paragraph>Discord uses its native editor and normal Nitro requirements. Testcord lets you arrange your current badges locally or share their order.</Paragraph>
        </ModalContent>
        <ModalFooter className="vc-badge-layout-actions">
            <Button onClick={() => choose(openTestcord)}>Testcord Editor</Button>
            <Button variant="secondary" onClick={() => choose(openDiscord)}>Discord Editor</Button>
            <Button variant="secondary" onClick={modalProps.onClose}>Cancel</Button>
        </ModalFooter>
    </ModalRoot>;
}

const SafeBadgeEditorChoice = ErrorBoundary.wrap(BadgeEditorChoice, { noop: true });

export function openBadgeEditorChoice(openDiscord: () => void, openTestcord: () => void) {
    openModal(modalProps => <SafeBadgeEditorChoice modalProps={modalProps} openDiscord={openDiscord} openTestcord={openTestcord} />);
}

export async function openPersonalBadgeEditor(getCandidates: () => BadgeLayoutCandidate[]) {
    const userId = getLayoutOwnerId();
    if (!userId) return;
    try { await refreshBadgeLayoutsForUser(userId); }
    catch { logger.debug("Opening the local badge editor while sharing is unavailable."); }
    if (userId !== getLayoutOwnerId()) return;
    openModal(modalProps => <SafeBadgeLayoutEditor modalProps={modalProps} userId={userId} getCandidates={getCandidates} />);
}

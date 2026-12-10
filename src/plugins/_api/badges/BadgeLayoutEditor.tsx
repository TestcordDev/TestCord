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
import { classes } from "@utils/misc";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { OAuth2AuthorizeModal, useEffect, useRef, useState } from "@webpack/common";

import { refreshBadgeLayoutsForUser } from "./encryptedBadges";
import { applyBadgeOrder, moveLayoutBadge, type PersonalBadgeLayout, safeCosmeticIcon, type SharedCosmeticBadge } from "./layoutModel";
import { restoreOwnerSessions } from "./ownerSessions";
import { deleteSharedBadgeLayout, finishLayoutAuthorization, getLayoutOwnerId, getSyncedBadgeLayout, hasLayoutAuthorization, type LayoutOAuthStart, publishBadgeLayout, resetLocalBadgeLayout, saveLocalBadgeLayout, sendPersonalLayoutRequest } from "./personalLayouts";

export interface BadgeLayoutCandidate {
    layoutKey: string;
    name: string;
    iconSrc?: string;
    shareIconSrc?: string;
    largeIconSrc?: string;
    detail?: string;
    description?: string;
    infoLabel?: string;
    rarity?: number;
    currentTier?: string;
    nextTier?: string;
    obtainedAt?: string;
    cosmetic?: boolean;
}

const logger = new Logger("BadgeAPI#LayoutEditor");

function GripIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="5.5" cy="3.5" r="1.35" fill="currentColor" />
            <circle cx="10.5" cy="3.5" r="1.35" fill="currentColor" />
            <circle cx="5.5" cy="8" r="1.35" fill="currentColor" />
            <circle cx="10.5" cy="8" r="1.35" fill="currentColor" />
            <circle cx="5.5" cy="12.5" r="1.35" fill="currentColor" />
            <circle cx="10.5" cy="12.5" r="1.35" fill="currentColor" />
        </svg>
    );
}

function ChevronUpIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M6 14.5L12 8.5L18 14.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function ChevronDownIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M6 9.5L12 15.5L18 9.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function BadgePlaceholderIcon() {
    return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 3L14.8 8.6L21 9.5L16.5 13.9L17.6 20L12 17.1L6.4 20L7.5 13.9L3 9.5L9.2 8.6L12 3Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
    );
}

export async function authorizeLayoutOwner(userId: string) {
    await restoreOwnerSessions(userId);
    if (userId !== getLayoutOwnerId()) throw new Error("Your account changed. Reopen the badge editor.");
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
    const [dropTarget, setDropTarget] = useState<{ key: string; position: "before" | "after" } | null>(null);
    const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);
    const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => {
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
    }, []);

    function focusBadgeRow(layoutKey: string) {
        rowRefs.current.get(layoutKey)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        setHighlightedKey(layoutKey);
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightedKey(null), 1100);
    }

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

    function clearDragState() {
        setDraggedKey(null);
        setDropTarget(null);
    }

    function handleDrop(targetIndex: number, targetKey: string) {
        if (draggedKey === null || busy) {
            clearDragState();
            return;
        }
        const fromIndex = badges.findIndex(b => b.layoutKey === draggedKey);
        const position = dropTarget?.key === targetKey ? dropTarget.position : "before";
        const rawTarget = position === "after" ? targetIndex + 1 : targetIndex;
        const toIndex = fromIndex < rawTarget ? rawTarget - 1 : rawTarget;
        if (fromIndex !== -1 && fromIndex !== toIndex) move(fromIndex, toIndex);
        clearDragState();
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
                ...(badge.infoLabel ? { infoLabel: badge.infoLabel.slice(0, 128) } : {}),
                ...(typeof badge.rarity === "number" && Number.isInteger(badge.rarity) && badge.rarity >= 0 && badge.rarity <= 10 ? { rarity: badge.rarity } : {}),
                ...(badge.currentTier ? { currentTier: badge.currentTier.slice(0, 128) } : {}),
                ...(badge.nextTier ? { nextTier: badge.nextTier.slice(0, 128) } : {}),
                ...(badge.obtainedAt ? { obtainedAt: badge.obtainedAt.slice(0, 40) } : {}) });
        }
        return { version: 1, order: selected.map(b => b.layoutKey), cosmetics };
    }

    return <ModalRoot {...modalProps} className="vc-badge-layout-modal">
        <ModalHeader className="vc-badge-layout-header">
            <div className="vc-badge-layout-headerText">
                <Heading tag="h2" className="vc-badge-layout-title">Arrange Your Badges</Heading>
                <Paragraph className="vc-badge-layout-subtitle">Drag badges or use the arrows to set how they appear on your profile and badge directory.</Paragraph>
            </div>
            <ModalCloseButton onClick={modalProps.onClose} className="vc-badge-layout-close" />
        </ModalHeader>
        <ModalContent className="vc-badge-layout-content">
            {badges.length > 0 && (
                <div className="vc-badge-layout-previewCard">
                    <div className="vc-badge-layout-sectionHeader">
                        <span className="vc-badge-layout-sectionLabel">Live Preview</span>
                        <div className="vc-badge-layout-metaPills">
                            {revision > 0 && <span className="vc-badge-layout-pill vc-badge-layout-pill-shared">Shared</span>}
                            <span className="vc-badge-layout-pill">{badges.length} {badges.length === 1 ? "badge" : "badges"}</span>
                        </div>
                    </div>
                    <div className="vc-badge-layout-preview" aria-label="Badge order preview">
                        {badges.map((badge, index) => (
                            <button
                                key={badge.layoutKey}
                                type="button"
                                className="vc-badge-layout-previewItem"
                                title={`#${index + 1} ${badge.name}`}
                                aria-label={`Jump to ${badge.name}`}
                                onClick={() => focusBadgeRow(badge.layoutKey)}
                            >
                                {badge.iconSrc ? <img src={badge.iconSrc} alt={badge.name} draggable={false} /> : <BadgePlaceholderIcon />}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className="vc-badge-layout-listWrap">
                {badges.length > 0 ? (
                    <div className="vc-badge-layout-list">
                        {badges.map((badge, index) => {
                            const isDragging = draggedKey === badge.layoutKey;
                            const dropPos = dropTarget?.key === badge.layoutKey && !isDragging ? dropTarget.position : null;
                            return (
                                <div
                                    key={badge.layoutKey}
                                    ref={node => {
                                        if (node) rowRefs.current.set(badge.layoutKey, node);
                                        else rowRefs.current.delete(badge.layoutKey);
                                    }}
                                    draggable={!busy}
                                    className={classes(
                                        "vc-badge-layout-row",
                                        isDragging && "vc-badge-layout-row-dragging",
                                        dropPos === "before" && "vc-badge-layout-row-dropBefore",
                                        dropPos === "after" && "vc-badge-layout-row-dropAfter",
                                        highlightedKey === badge.layoutKey && "vc-badge-layout-row-highlight"
                                    )}
                                    onDragStart={event => {
                                        if (busy) { event.preventDefault(); return; }
                                        setDraggedKey(badge.layoutKey);
                                        event.dataTransfer.setData("text/plain", badge.layoutKey);
                                        event.dataTransfer.effectAllowed = "move";
                                    }}
                                    onDragEnd={clearDragState}
                                    onDragOver={event => {
                                        if (draggedKey === null || busy || draggedKey === badge.layoutKey) return;
                                        event.preventDefault();
                                        event.dataTransfer.dropEffect = "move";
                                        const rect = event.currentTarget.getBoundingClientRect();
                                        const position: "before" | "after" = event.clientY >= rect.top + rect.height / 2 ? "after" : "before";
                                        setDropTarget(prev => prev?.key === badge.layoutKey && prev.position === position ? prev : { key: badge.layoutKey, position });
                                    }}
                                    onDragLeave={event => {
                                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                            setDropTarget(prev => prev?.key === badge.layoutKey ? null : prev);
                                        }
                                    }}
                                    onDrop={event => {
                                        event.preventDefault();
                                        handleDrop(index, badge.layoutKey);
                                    }}
                                >
                                    <button
                                        type="button"
                                        className="vc-badge-layout-drag"
                                        disabled={busy}
                                        aria-label={`Drag ${badge.name} to reorder`}
                                        title="Drag to reorder"
                                    >
                                        <GripIcon />
                                    </button>
                                    <span className="vc-badge-layout-rank">{index + 1}</span>
                                    <div className="vc-badge-layout-iconWrap">
                                        {badge.iconSrc ? <img src={badge.iconSrc} alt="" draggable={false} /> : <BadgePlaceholderIcon />}
                                    </div>
                                    <div className="vc-badge-layout-info">
                                        <div className="vc-badge-layout-nameRow">
                                            <span className="vc-badge-layout-name" title={badge.name}>{badge.name}</span>
                                            {badge.cosmetic && (
                                                <span className="vc-badge-layout-tag" title="Locally spoofed badge — shared as cosmetic, not verified">
                                                    Cosmetic · Not verified
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <div className="vc-badge-layout-controls">
                                        <button
                                            type="button"
                                            className="vc-badge-layout-moveBtn"
                                            disabled={busy || index === 0}
                                            aria-label={`Move ${badge.name} earlier`}
                                            title="Move up"
                                            onClick={() => move(index, index - 1)}
                                        >
                                            <ChevronUpIcon />
                                        </button>
                                        <button
                                            type="button"
                                            className="vc-badge-layout-moveBtn"
                                            disabled={busy || index === badges.length - 1}
                                            aria-label={`Move ${badge.name} later`}
                                            title="Move down"
                                            onClick={() => move(index, index + 1)}
                                        >
                                            <ChevronDownIcon />
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="vc-badge-layout-empty">
                        No badges are loaded yet. Open your profile or badge directory and try again.
                    </div>
                )}
            </div>

            <div className="vc-badge-layout-settingCard">
                <FormSwitch
                    hideBorder
                    title="Share my cosmetic badges"
                    description="Include a snapshot of locally spoofed badges, such as FakeUserSwitcher badges. Other Testcord users will see these labelled as shared cosmetics, not verified badges. Nothing is uploaded until you choose Save and Share."
                    value={shareCosmetics}
                    onChange={setShareCosmetics}
                    disabled={busy}
                />
            </div>

            {status && (
                <div
                    role={status.error ? "alert" : "status"}
                    className={classes("vc-badge-layout-status", status.error ? "vc-badge-layout-status-error" : "vc-badge-layout-status-success")}
                >
                    {status.text}
                </div>
            )}
        </ModalContent>
        <ModalFooter className="vc-badge-layout-footer">
            <div className="vc-badge-layout-footerGroup">
                <button
                    type="button"
                    className="vc-badge-layout-btn vc-badge-layout-btn-danger"
                    disabled={busy || revision === 0}
                    onClick={() => void run(async () => {
                        await authorizeLayoutOwner(userId);
                        await deleteSharedBadgeLayout(userId, revision);
                        setRevision(0);
                    }, "Your shared layout and cosmetic snapshots have been removed.")}
                >
                    Stop Sharing
                </button>
                <button
                    type="button"
                    className="vc-badge-layout-btn vc-badge-layout-btn-ghost"
                    disabled={busy}
                    onClick={() => void run(async () => {
                        await resetLocalBadgeLayout(userId);
                        await refreshBadgeLayoutsForUser(userId);
                        const synced = getSyncedBadgeLayout(userId);
                        setBadges(applyBadgeOrder(getCandidates(), synced?.layout.order ?? []));
                        setShareCosmetics((synced?.layout.cosmetics.length ?? 0) > 0);
                        setRevision(synced?.revision ?? 0);
                    }, "Loaded the current synced layout, or the default order if none is shared.")}
                >
                    Use Synced Order
                </button>
            </div>
            <div className="vc-badge-layout-footerGroup">
                <button
                    type="button"
                    className="vc-badge-layout-btn vc-badge-layout-btn-secondary"
                    disabled={busy || !badges.length}
                    onClick={() => void run(() => saveLocalBadgeLayout(userId, {
                        version: 1, order: badges.map(b => b.layoutKey),
                        cosmetics: (getSyncedBadgeLayout(userId)?.layout.cosmetics ?? []).filter(b => badges.some(current => current.layoutKey === b.key)),
                    }), "Saved on this client only. Nothing was uploaded.")}
                >
                    Save Locally
                </button>
                <button
                    type="button"
                    className="vc-badge-layout-btn vc-badge-layout-btn-primary"
                    disabled={busy || !badges.length}
                    onClick={() => void run(async () => {
                        await authorizeLayoutOwner(userId);
                        setRevision(await publishBadgeLayout(userId, publishedLayout(), revision));
                    }, "Your layout is shared. Other Testcord clients will refresh it within about a minute.")}
                >
                    Save and Share
                </button>
            </div>
        </ModalFooter>
    </ModalRoot>;
}

const SafeBadgeLayoutEditor = ErrorBoundary.wrap(BadgeLayoutEditor, { noop: true });

function BadgeEditorChoice({ modalProps, openDiscord, openTestcord }: { modalProps: RenderModalProps; openDiscord: () => void; openTestcord: () => void }) {
    function choose(openEditor: () => void) {
        modalProps.onClose();
        openEditor();
    }

    return <ModalRoot {...modalProps} className="vc-badge-layout-choiceModal" aria-label="Choose Badge Editor">
        <ModalHeader className="vc-badge-layout-header">
            <div className="vc-badge-layout-headerText">
                <Heading tag="h2" className="vc-badge-layout-title">Choose Badge Editor</Heading>
            </div>
            <ModalCloseButton onClick={modalProps.onClose} className="vc-badge-layout-close" />
        </ModalHeader>
        <ModalContent className="vc-badge-layout-content">
            <div className="vc-badge-layout-choiceBody">
                <Paragraph className="vc-badge-layout-choiceLead">Which badge editor would you like to open?</Paragraph>
                <Paragraph className="vc-badge-layout-choiceNote">Discord uses its native editor and normal Nitro requirements. Testcord lets you arrange your current badges locally or share their order.</Paragraph>
            </div>
        </ModalContent>
        <ModalFooter className="vc-badge-layout-footer vc-badge-layout-footer-end">
            <div className="vc-badge-layout-footerGroup">
                <Button variant="secondary" className="vc-badge-layout-btn vc-badge-layout-btn-ghost" onClick={modalProps.onClose}>Cancel</Button>
                <Button variant="secondary" className="vc-badge-layout-btn vc-badge-layout-btn-secondary" onClick={() => choose(openDiscord)}>Discord Editor</Button>
                <Button className="vc-badge-layout-btn vc-badge-layout-btn-primary" onClick={() => choose(openTestcord)}>Testcord Editor</Button>
            </div>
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

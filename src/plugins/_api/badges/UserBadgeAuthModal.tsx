/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { Margins } from "@utils/margins";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, openModal } from "@utils/modal";
import type { RenderModalProps } from "@vencord/discord-types";
import { OAuth2AuthorizeModal, useEffect, UserStore,useState } from "@webpack/common";

import { restoreOwnerSessions } from "./ownerSessions";
import {
    finishUserBadgeAuthorization,
    getRealAccountId,
    getVerifiedUserBadgeAuth,
    hasUserBadgeAuthOwnerToken,
    lookupVerifiedTestcordUser,
    revokeUserBadgeAuthorization,
    startUserBadgeOAuth,
    subscribeUserBadgeAuth
} from "./userBadgeAuth";

export async function runDiscordBotOAuth(userId: string) {
    const start = await startUserBadgeOAuth();
    return await new Promise<Awaited<ReturnType<typeof finishUserBadgeAuthorization>>>((resolve, reject) => {
        let completed = false;
        openModal(props => (
            <OAuth2AuthorizeModal
                {...props}
                clientId={start.clientId}
                redirectUri={start.redirectUri}
                state={start.state}
                responseType="code"
                scopes={start.scopes?.length ? start.scopes : ["identify"]}
                permissions={0n}
                cancelCompletesFlow={false}
                onClose={() => {
                    props.onClose();
                    if (!completed) reject(new Error("Authorization cancelled."));
                }}
                callback={async (result: { location?: string }) => {
                    completed = true;
                    if (!result.location) {
                        reject(new Error("Authorization cancelled."));
                        return;
                    }
                    try {
                        const record = await finishUserBadgeAuthorization(userId, start, result.location);
                        resolve(record);
                    } catch (error) {
                        reject(error);
                    }
                }}
            />
        ));
    });
}

function formatAuthDate(iso: string): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    try {
        return new Date(ms).toLocaleDateString(undefined, {
            year: "numeric",
            month: "short",
            day: "numeric"
        });
    } catch {
        return iso;
    }
}

export function UserBadgeAuthPanel({ inModal }: { inModal?: boolean }) {
    const realAccountId = getRealAccountId();
    const visibleUserId = UserStore.getCurrentUser()?.id ?? "";
    const isSwitchedAccount = Boolean(realAccountId && visibleUserId && realAccountId !== visibleUserId);

    const [record, setRecord] = useState(() => (realAccountId ? getVerifiedUserBadgeAuth(realAccountId) : undefined));
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);

    useEffect(() => {
        if (!realAccountId) return;
        setRecord(getVerifiedUserBadgeAuth(realAccountId));
        const unsub = subscribeUserBadgeAuth(() => {
            setRecord(getVerifiedUserBadgeAuth(realAccountId));
        });
        if (!getVerifiedUserBadgeAuth(realAccountId)) {
            void lookupVerifiedTestcordUser(realAccountId, false).catch(() => undefined);
        }
        return unsub;
    }, [realAccountId]);

    async function handleAuthorize() {
        if (busy || !realAccountId) return;
        setBusy(true);
        setStatus(null);
        try {
            const verified = await runDiscordBotOAuth(realAccountId);
            setRecord(verified);
            setStatus({
                error: false,
                text: verified.og
                    ? "Linked! Your Testcord User and OG badges are active."
                    : "Linked! Your Testcord User badge is active."
            });
        } catch (error) {
            setStatus({
                error: true,
                text: error instanceof Error ? error.message : "Couldn't link your account."
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleRevoke() {
        if (busy || !realAccountId) return;
        setBusy(true);
        setStatus(null);
        try {
            await restoreOwnerSessions(realAccountId);
            if (!hasUserBadgeAuthOwnerToken(realAccountId)) {
                await runDiscordBotOAuth(realAccountId);
            }
            await revokeUserBadgeAuthorization(realAccountId);
            setRecord(undefined);
            setStatus({
                error: false,
                text: "Badges removed. Your original link date is kept if you link again later."
            });
        } catch (error) {
            setStatus({
                error: true,
                text: error instanceof Error ? error.message : "Couldn't remove your badges."
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleRefresh() {
        if (busy || !realAccountId) return;
        setBusy(true);
        setStatus(null);
        try {
            const latest = await lookupVerifiedTestcordUser(realAccountId, true);
            setRecord(latest ?? undefined);
            setStatus({
                error: false,
                text: latest?.testcordUser
                    ? "Status updated."
                    : "Status updated. This account isn't linked right now."
            });
        } catch (error) {
            setStatus({
                error: true,
                text: error instanceof Error ? error.message : "Couldn't refresh badge status."
            });
        } finally {
            setBusy(false);
        }
    }

    return (
        <div>
            <Paragraph className={Margins.bottom16}>
                Link your account with the Testcord bot to get the <strong>Testcord User</strong> badge.
                Accounts linked before 2027 also get the <strong>OG</strong> badge and chat icon.
                This only uses Discord's identify scope and never touches your pronouns or messages.
            </Paragraph>

            {isSwitchedAccount && (
                <Notice.Warning className={Margins.bottom16} style={{ width: "100%" }}>
                    This always applies to your real signed-in account, not a spoofed profile.
                </Notice.Warning>
            )}

            {!realAccountId ? (
                <Notice.Info className={Margins.bottom16} style={{ width: "100%" }}>
                    Sign in to Discord to manage your badges.
                </Notice.Info>
            ) : record?.testcordUser ? (
                <Notice.Positive className={Margins.bottom16} style={{ width: "100%" }}>
                    <strong>Linked</strong> since {formatAuthDate(record.authorizedAt)}.{" "}
                    {record.og
                        ? "Testcord User and OG badges are active."
                        : "Testcord User badge is active."}
                </Notice.Positive>
            ) : (
                <Notice.Info className={Margins.bottom16} style={{ width: "100%" }}>
                    <strong>Not linked yet.</strong> Authorize with the Testcord bot to get your Testcord User badge
                    (and OG badge if you link before 2027).
                </Notice.Info>
            )}

            {status && (
                status.error ? (
                    <Notice.Danger className={Margins.bottom16} style={{ width: "100%" }}>
                        {status.text}
                    </Notice.Danger>
                ) : (
                    <Notice.Positive className={Margins.bottom16} style={{ width: "100%" }}>
                        {status.text}
                    </Notice.Positive>
                )
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {!record?.testcordUser ? (
                    <Button
                        variant="primary"
                        size={inModal ? "medium" : "small"}
                        disabled={busy || !realAccountId}
                        onClick={() => void handleAuthorize()}
                    >
                        {busy ? "Authorizing..." : "Authorize with Bot"}
                    </Button>
                ) : (
                    <Button
                        variant="dangerPrimary"
                        size={inModal ? "medium" : "small"}
                        disabled={busy || !realAccountId}
                        onClick={() => void handleRevoke()}
                    >
                        {busy ? "Working..." : "Remove Badges"}
                    </Button>
                )}
                <Button
                    variant="secondary"
                    size={inModal ? "medium" : "small"}
                    disabled={busy || !realAccountId}
                    onClick={() => void handleRefresh()}
                >
                    Refresh
                </Button>
            </div>
        </div>
    );
}

function UserBadgeAuthModal({ modalProps }: { modalProps: RenderModalProps }) {
    return (
        <ModalRoot {...modalProps}>
            <ModalHeader separator={false}>
                <Heading tag="h2" style={{ flexGrow: 1, margin: 0 }}>
                    Testcord Badges
                </Heading>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent className={Margins.bottom16}>
                <UserBadgeAuthPanel inModal />
            </ModalContent>
            <ModalFooter>
                <Button variant="secondary" onClick={modalProps.onClose}>
                    Close
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

export function openUserBadgeAuthModal() {
    openModal(modalProps => (
        <ErrorBoundary>
            <UserBadgeAuthModal modalProps={modalProps} />
        </ErrorBoundary>
    ));
}

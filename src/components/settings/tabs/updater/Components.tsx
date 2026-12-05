/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { Link } from "@components/Link";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Span } from "@components/Span";
import { getRepoCommitUrl } from "@shared/repo";
import { relaunch } from "@utils/native";
import { changes, checkForUpdates, forceUpdate, hasDiverged, isNewer, update, updateError, UpdateLogger } from "@utils/updater";
import { ToastPosition } from "@vencord/discord-types/enums";
import { ConfirmModal, openModal, React, showToast, useState } from "@webpack/common";

import { getErrorMessage, runWithDispatch } from "./runWithDispatch";

export interface CommonProps {
    repo: string;
    repoPending: boolean;
}

export function HashLink({ repo, hash, disabled = false }: { repo: string, hash: string, disabled?: boolean; }) {
    return (
        <Link href={getRepoCommitUrl(hash, repo)} disabled={disabled}>
            {hash.slice(0, 7)}
        </Link>
    );
}

export function Changes({ updates, repo, repoPending }: CommonProps & { updates: typeof changes; }) {
    return (
        <Card className={Margins.top16} style={{ padding: 0 }} defaultPadding={false}>
            {updates.map(({ hash, author, message }, i) => (
                <div
                    key={hash}
                    style={{
                        padding: "12px 16px",
                        borderBottom: i < updates.length - 1 ? "1px solid var(--border-subtle)" : undefined
                    }}
                >
                    <Flex style={{ alignItems: "center", gap: 8 }}>
                        <code style={{ color: "var(--text-link)" }}>
                            <HashLink {...{ repo, hash }} disabled={repoPending} />
                        </code>
                        <Span size="sm" color="text-default">
                            {message}
                        </Span>
                        <Span size="sm" color="text-subtle">
                            — {author}
                        </Span>
                    </Flex>
                </div>
            ))}
        </Card>
    );
}

export function Newer(props: CommonProps) {
    const [isUpdating, setIsUpdating] = useState(false);
    const [isChecking, setIsChecking] = useState(false);

    function confirmDiscardLocalChanges() {
        return new Promise<boolean>(resolve => {
            openModal(modalProps => (
                <ConfirmModal
                    {...modalProps}
                    title="Discard local changes?"
                    subtitle="This resets your local Testcord files to the selected remote branch and removes untracked files before updating."
                    confirmText="Discard and Update"
                    cancelText="Cancel"
                    variant="primary"
                    onConfirm={() => resolve(true)}
                    onCancel={() => resolve(false)}
                />
            ), { onCloseCallback: () => resolve(false) });
        });
    }

    return (
        <>
            <Paragraph>
                Your local copy has more recent commits than the remote repository. This usually happens when you've made local changes. Please stash or reset them before updating.
            </Paragraph>
            <Flex className={`${Margins.top8} ${Margins.bottom8}`} gap="8px">
                <Button
                    disabled={isUpdating || isChecking}
                    onClick={runWithDispatch(setIsChecking, async () => {
                        await checkForUpdates();
                        showToast("Checked for updates!", "message", {
                            position: ToastPosition.BOTTOM
                        });
                    })}
                >
                    Check for Updates
                </Button>
                <Button
                    size="small"
                    variant="secondary"
                    disabled={isUpdating || isChecking}
                    onClick={runWithDispatch(setIsUpdating, async () => {
                        if (!await confirmDiscardLocalChanges()) return;

                        if (await forceUpdate()) {
                            await new Promise<void>(r => {
                                openModal(modalProps => (
                                    <ConfirmModal
                                        {...modalProps}
                                        title="Update Success!"
                                        subtitle="Successfully updated. Restart now to apply the changes?"
                                        confirmText="Restart"
                                        cancelText="Not now!"
                                        variant="primary"
                                        onConfirm={() => {
                                            relaunch();
                                            r();
                                        }}
                                        onCancel={r}
                                    />
                                ), { onCloseCallback: r });
                            });
                        }
                    })}
                >
                    Discard Local Changes & Reset
                </Button>
            </Flex>
            <Changes {...props} updates={changes} />
        </>
    );
}

export function Updatable(props: CommonProps) {
    const [updates, setUpdates] = useState<typeof changes>([]);
    const [isChecking, setIsChecking] = useState(true);
    const [isUpdating, setIsUpdating] = useState(false);
    const [showDiscardLocalChanges, setShowDiscardLocalChanges] = useState(false);
    // mirrors the module-level divergence flag so re-renders pick it up
    const [diverged, setDiverged] = useState(false);

    React.useEffect(() => {
        let cancelled = false;
        checkForUpdates()
            .then(outdated => {
                if (cancelled) return;
                setUpdates(outdated ? changes : []);
                setDiverged(isNewer);
            })
            .catch(error => UpdateLogger.error("Failed to check for updates", error))
            .finally(() => {
                if (!cancelled) setIsChecking(false);
            });
        return () => { cancelled = true; };
    }, []);

    const isOutdated = (updates?.length ?? 0) > 0;

    function showDiscardForError() {
        if (hasDiverged())
            setShowDiscardLocalChanges(true);
    }

    function confirmDiscardLocalChanges() {
        return new Promise<boolean>(resolve => {
            openModal(modalProps => (
                <ConfirmModal
                    {...modalProps}
                    title="Discard local changes?"
                    subtitle="This resets your local Testcord files to the selected remote branch and removes untracked files before updating."
                    confirmText="Discard and Update"
                    cancelText="Cancel"
                    variant="primary"
                    onConfirm={() => resolve(true)}
                    onCancel={() => resolve(false)}
                />
            ), { onCloseCallback: () => resolve(false) });
        });
    }

    return (
        <>
            <Flex className={Margins.bottom8} gap="8px">
                <Button
                    disabled={isUpdating || isChecking}
                    onClick={runWithDispatch(setIsChecking, async () => {
                        const outdated = await checkForUpdates();
                        setDiverged(hasDiverged());

                        if (outdated) {
                            setShowDiscardLocalChanges(false);
                            setUpdates(changes);
                        } else {
                            setShowDiscardLocalChanges(false);
                            setUpdates([]);

                            showToast(
                                hasDiverged() ? "Local copy has diverged from remote!" : "No updates found!",
                                "message",
                                { position: ToastPosition.BOTTOM }
                            );
                        }
                    })}
                >
                    Check for Updates
                </Button>
                {isOutdated && (
                    <Button
                        size="small"
                        variant="primary"
                        disabled={isUpdating || isChecking}
                        onClick={runWithDispatch(setIsUpdating, async () => {
                            const success = await update();

                            if (success) {
                                setShowDiscardLocalChanges(false);
                                setDiverged(false);
                                setUpdates([]);

                                await new Promise<void>(r => {
                                    openModal(modalProps => (
                                        <ConfirmModal
                                            {...modalProps}
                                            title="Update Success!"
                                            subtitle="Successfully updated. Restart now to apply the changes?"
                                            confirmText="Restart"
                                            cancelText="Not now!"
                                            variant="primary"
                                            onConfirm={() => {
                                                relaunch();
                                                r();
                                            }}
                                            onCancel={r}
                                        />
                                    ), { onCloseCallback: r });
                                });
                                return;
                            }

                            // update() declined to touch the working tree
                            // because it would have destroyed local work
                            if (hasDiverged()) {
                                setDiverged(true);
                                setShowDiscardLocalChanges(true);
                            }
                        }, showDiscardForError)}
                    >
                        Update Now
                    </Button>
                )}
                {(showDiscardLocalChanges || diverged) && (
                    <Button
                        size="small"
                        variant="secondary"
                        disabled={isUpdating || isChecking}
                        onClick={runWithDispatch(setIsUpdating, async () => {
                            if (!await confirmDiscardLocalChanges()) return;

                            if (await forceUpdate()) {
                                setShowDiscardLocalChanges(false);
                                setDiverged(false);
                                setUpdates([]);

                                await new Promise<void>(r => {
                                    openModal(modalProps => (
                                        <ConfirmModal
                                            {...modalProps}
                                            title="Update Success!"
                                            subtitle="Successfully updated. Restart now to apply the changes?"
                                            confirmText="Restart"
                                            cancelText="Not now!"
                                            variant="primary"
                                            onConfirm={() => {
                                                relaunch();
                                                r();
                                            }}
                                            onCancel={r}
                                        />
                                    ), { onCloseCallback: r });

                                });
                            }
                        })}
                    >
                        Discard Local Changes
                    </Button>
                )}
            </Flex>
            {isChecking ? (
                <Paragraph>Checking for updates...</Paragraph>
            ) : updateError ? (
                <>
                    <Span size="md" weight="medium" color="text-strong">Update failed</Span>
                    <ErrorCard className={Margins.top8} style={{ padding: "1em" }}>
                        <p>{getErrorMessage(updateError)}</p>
                    </ErrorCard>
                </>
            ) : isOutdated ? (
                <>
                    <Paragraph>
                        There {updates.length === 1 ? "is 1 update" : `are ${updates.length} updates`} available. Click the button above to download and install.
                    </Paragraph>
                    <Changes updates={updates} {...props} />
                </>
            ) : diverged ? (
                <Paragraph>
                    Your local copy has more recent commits or changes that aren't on the remote repository. Stash or reset them, or click Discard Local Changes above to reset to the remote branch.
                </Paragraph>
            ) : (
                <Paragraph>
                    You're running the latest version of Testcord.
                </Paragraph>
            )}
        </>
    );
}

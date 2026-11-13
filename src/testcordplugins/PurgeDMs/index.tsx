/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal, RenderModalProps } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { User } from "@vencord/discord-types";
import { Button, ChannelActionCreators, ChannelStore, Constants, Menu, React, RestAPI, Text, useEffect, UserStore, useState } from "@webpack/common";

import managedStyle from "./style.css?managed";

const cl = classNameFactory("vc-purgedms-");
const logger = new Logger("PurgeDMs");
const activePurgeAborters = new Set<() => void>();
let pluginRunning = false;

// message types the API will actually let you delete (default + reply)
const DELETABLE_TYPES = new Set([0, 19]);

const settings = definePluginSettings({
    deleteDelayMs: {
        type: OptionType.SLIDER,
        description: "Delay between each deletion in ms. Lower is faster but more likely to hit rate limits.",
        markers: [50, 100, 200, 350, 500, 750, 1000],
        default: 200,
        stickToMarkers: false
    },
    confirmBeforeRun: {
        type: OptionType.BOOLEAN,
        description: "Ask for confirmation before a purge starts.",
        default: true
    }
});

async function getDMChannelId(userId: string): Promise<string | null> {
    const existing = ChannelStore.getDMFromUserId?.(userId);
    if (existing) return existing;
    try {
        return await ChannelActionCreators.getOrEnsurePrivateChannel(userId);
    } catch (e) {
        logger.error("Could not resolve DM channel", e);
        return null;
    }
}

interface RawMessage {
    id: string;
    type: number;
    content?: string;
    author?: { id: string; };
    attachments?: unknown[];
}

function getRetryDelayMs(e: any): number {
    const retryAfter = Number(e?.body?.retry_after);
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
        return Math.ceil(retryAfter * 1000) + 100;
    }
    return 1000;
}

async function fetchBatch(channelId: string, before: string | undefined, alive: () => boolean): Promise<RawMessage[]> {
    const base = Constants.Endpoints.MESSAGES(channelId);
    const url = `${base}?limit=100${before ? `&before=${before}` : ""}`;
    for (let attempt = 0; attempt < 6; attempt++) {
        if (!alive()) return [];
        try {
            const res = await RestAPI.get({ url });
            return res.body ?? [];
        } catch (e: any) {
            if (!alive()) return [];
            if (e?.status === 429) { await sleep(getRetryDelayMs(e)); continue; }
            logger.error("fetchBatch failed", e);
            return [];
        }
    }
    return [];
}

async function deleteOne(channelId: string, id: string, alive: () => boolean): Promise<boolean> {
    const url = Constants.Endpoints.MESSAGE(channelId, id);
    for (let attempt = 0; attempt < 6; attempt++) {
        if (!alive()) return false;
        try {
            await RestAPI.del({ url });
            return true;
        } catch (e: any) {
            if (!alive()) return false;
            if (e?.status === 429) { await sleep(getRetryDelayMs(e)); continue; }
            if (e?.status === 404) return false; // already gone
            logger.error("delete failed", id, e);
            return false;
        }
    }
    return false;
}

type PurgeState = "running" | "done" | "stopped" | "error";

interface PurgeCallbacks {
    alive: () => boolean;
    onStatus: (s: PurgeState) => void;
    onScan: (n: number) => void;
    onKill: (msg: RawMessage, ok: boolean) => void;
}

async function runPurge(userId: string, cb: PurgeCallbacks) {
    const me = UserStore.getCurrentUser();
    if (!me?.id) { cb.onStatus("error"); return; }

    const channelId = await getDMChannelId(userId);
    if (!channelId) { cb.onStatus("error"); return; }
    if (!cb.alive()) { cb.onStatus("stopped"); return; }

    let before: string | undefined;
    cb.onStatus("running");

    // walk newest to oldest. snowflake cursor is stable even as we delete.
    while (cb.alive()) {
        const batch = await fetchBatch(channelId, before, cb.alive);
        if (!batch.length) break;
        before = batch[batch.length - 1].id;
        cb.onScan(batch.length);

        const mine = batch.filter(m => m.author?.id === me.id && DELETABLE_TYPES.has(m.type));
        for (const m of mine) {
            if (!cb.alive()) break;
            const ok = await deleteOne(channelId, m.id, cb.alive);
            cb.onKill(m, ok);
            if (!cb.alive()) break;
            await sleep(Math.max(50, settings.store.deleteDelayMs));
        }
    }

    cb.onStatus(cb.alive() ? "done" : "stopped");
}

interface FeedLine {
    id: string;
    content: string;
    ok: boolean;
}

function PurgeModal({ rootProps, user }: { rootProps: RenderModalProps; user: User; }) {
    const [armed, setArmed] = useState(!settings.store.confirmBeforeRun);
    const [state, setState] = useState<PurgeState>("running");
    const [scanned, setScanned] = useState(0);
    const [deleted, setDeleted] = useState(0);
    const [lines, setLines] = useState<FeedLine[]>([]);
    const aliveRef = React.useRef(true);

    useEffect(() => {
        if (!armed) return;
        aliveRef.current = true;
        const abort = () => {
            aliveRef.current = false;
            setState("stopped");
        };
        activePurgeAborters.add(abort);
        void runPurge(user.id, {
            alive: () => aliveRef.current && pluginRunning,
            onStatus: setState,
            onScan: n => setScanned(s => s + n),
            onKill: (m, ok) => {
                if (ok) setDeleted(d => d + 1);
                const content = (m.content || "").replace(/\n/g, " ").trim()
                    || (m.attachments?.length ? `[${m.attachments.length} attachment(s)]` : "[embed / empty]");
                setLines(prev => [{ id: m.id, content, ok }, ...prev].slice(0, 250));
            }
        }).finally(() => {
            activePurgeAborters.delete(abort);
        });
        return () => {
            aliveRef.current = false;
            activePurgeAborters.delete(abort);
        };
    }, [armed, user.id]);

    const stop = () => { aliveRef.current = false; setState("stopped"); };

    const username = user.globalName || user.username || "user";

    return (
        <ModalRoot {...rootProps} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>
                    Purge DMs — @{username}
                </Text>
            </ModalHeader>

            <ModalContent>
                <div className={cl("modal")}>
                    {!armed ? (
                        <Text variant="text-md/normal">
                            This will permanently delete <b>every message you sent</b> in your DM with{" "}
                            <b>@{username}</b>. This cannot be undone.
                        </Text>
                    ) : (
                        <>
                            <div className={cl("stats")}>
                                <div className={cl("stat")}>
                                    <span className={cl("stat-num")}>{deleted}</span>
                                    <span className={cl("stat-label")}>Deleted</span>
                                </div>
                                <div className={cl("stat")}>
                                    <span className={cl("stat-num")}>{scanned}</span>
                                    <span className={cl("stat-label")}>Scanned</span>
                                </div>
                                <span className={cl("status")} data-state={state}>
                                    {state === "running" && "Purging…"}
                                    {state === "done" && "Done. DM cleared."}
                                    {state === "stopped" && "Stopped."}
                                    {state === "error" && "No DM channel found."}
                                </span>
                            </div>

                            <div className={cl("feed")}>
                                {lines.length === 0 && state === "running" && (
                                    <Text variant="text-sm/normal" style={{ color: "var(--text-muted)" }}>
                                        scanning history…
                                    </Text>
                                )}
                                {lines.map(line => (
                                    <div
                                        key={line.id}
                                        className={cl("line") + " " + cl(line.ok ? "line-killed" : "line-failed")}
                                    >
                                        <span className={cl("tag")}>{line.ok ? "DEL" : "FAIL"}</span>
                                        <span className={cl("content")}>{line.content}</span>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                </div>
            </ModalContent>

            <ModalFooter>
                {!armed ? (
                    <>
                        <Button color={Button.Colors.RED} onClick={() => setArmed(true)}>
                            Purge everything
                        </Button>
                        <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={rootProps.onClose}>
                            Cancel
                        </Button>
                    </>
                ) : state === "running" ? (
                    <Button color={Button.Colors.RED} onClick={stop}>
                        Stop
                    </Button>
                ) : (
                    <Button color={Button.Colors.BRAND} onClick={rootProps.onClose}>
                        Close
                    </Button>
                )}
            </ModalFooter>
        </ModalRoot>
    );
}

function openPurgeModal(user: User) {
    openModal(props => (
        <ErrorBoundary>
            <PurgeModal rootProps={props} user={user} />
        </ErrorBoundary>
    ));
}

const userContextPatch: NavContextMenuPatchCallback = (children, props: { user?: User; }) => {
    const user = props?.user;
    if (!user) return;
    if (user.id === UserStore.getCurrentUser()?.id) return;

    children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="vc-purgedms"
                label="Purge DMs"
                color="danger"
                action={() => openPurgeModal(user)}
            />
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    id: "PurgeDMs",
    name: "PurgeDMs",
    description: "Right-click a user and delete every message you ever sent them, with a live feed of each deletion.",
    authors: [TestcordDevs.x2b],
    tags: ["Chat", "Utility", "Privacy"],
    managedStyle,
    settings,
    contextMenus: {
        "user-context": userContextPatch
    },
    start() {
        pluginRunning = true;
    },
    stop() {
        pluginRunning = false;
        for (const abort of activePurgeAborters) abort();
        activePurgeAborters.clear();
    }
});

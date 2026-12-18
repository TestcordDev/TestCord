/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { ChatBarButton } from "@api/ChatButtons";
import { ChannelToolbarButton } from "@api/HeaderBar";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import { openModal } from "@utils/modal";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { Channel, RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Modal, showToast, TabBar, Toasts, useState } from "@webpack/common";
import type { SVGProps } from "react";

import { forgetAll, forgetGroup, kickStranger, log, nameOf, notify, readdTarget, syncGroup, trackGroup } from "./actions";
import { getGroupName, isGroup, selfId } from "./api";
import DashboardTab from "./components/DashboardTab";
import LogTab from "./components/LogTab";
import NewTab from "./components/NewTab";
import { settings } from "./settings";
import { GctrapStore } from "./store";
import { roleOf } from "./types";
import { cl } from "./utils";

type Tab = "new" | "dashboard" | "log";
type CreatedGroup = Channel & { creator_id?: string; };
const BUTTON_LOCATION: ["buttonLocation"] = ["buttonLocation"];

/** Group DM system messages, MessageType.RECIPIENT_ADD and RECIPIENT_REMOVE. */
const RECIPIENT_ADD = 1;
const RECIPIENT_REMOVE = 2;
let cancelDeferredLoad: (() => void) | null = null;

interface SystemMessagePayload {
    message?: {
        type?: number;
        author?: { id?: string; };
        mentions?: unknown[];
    };
    channelId?: string;
    optimistic?: boolean;
}

const unwatched = new Set<string>();

/**
 * Group DM recipient mentions arrive as user objects, not ID strings, so pull
 * the id out of whichever shape Discord sent and never compare an object
 * against the roster lists.
 */
function mentionId(mention: unknown): string | undefined {
    if (typeof mention === "string") return mention;
    if (mention && typeof mention === "object") {
        const { id } = (mention as { id?: unknown; });
        if (typeof id === "string") return id;
    }
    return undefined;
}

/** Once per group, so a group missing from the dashboard explains itself */
function logUnwatched(channelId: string): void {
    if (unwatched.has(channelId)) return;
    unwatched.add(channelId);
    log(
        { id: channelId, label: getGroupName(ChannelStore.getChannel(channelId)) },
        "gctrap is not watching this group, so it left the roster alone. Add it to the dashboard to make it act.",
        "warn"
    );
}

function GctrapIcon(props: SVGProps<SVGSVGElement>) {
    return (
        <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor" {...props}>
            <path d="M12 3a3 3 0 110 6 3 3 0 010-6zm-7 4a2.5 2.5 0 110 5 2.5 2.5 0 010-5zm14 0a2.5 2.5 0 110 5 2.5 2.5 0 010-5zM12 11c3.31 0 6 2.01 6 4.5V18H6v-2.5C6 13.01 8.69 11 12 11zM3 14c1.93 0 3.5 1.34 3.5 3v2h-5v-2c0-1.66 1.57-3 3.5-3zm18 0c1.93 0 3.5 1.34 3.5 3v2h-5v-2c0-1.66 1.57-3 3.5-3z" />
        </svg>
    );
}

function openGctrapModal(tab: Tab = "new") {
    openModal(props => (
        <ErrorBoundary message="gctrap could not draw its window.">
            <GctrapModal initialTab={tab} {...props} />
        </ErrorBoundary>
    ));
}

function GctrapModal({ initialTab, ...modalProps }: RenderModalProps & { initialTab: Tab; }) {
    const [tab, setTab] = useState<Tab>(initialTab);

    return (
        <Modal {...modalProps} size="xl" title="gctrap" subtitle="Keep the group exactly the way you left it">
            <TabBar
                type="top"
                look="brand"
                className={cl("tabs")}
                selectedItem={tab}
                onItemSelect={(id: Tab) => setTab(id)}
            >
                <TabBar.Item className={cl("tab")} id="new">New</TabBar.Item>
                <TabBar.Item className={cl("tab")} id="dashboard">Dashboard</TabBar.Item>
                <TabBar.Item className={cl("tab")} id="log">Activity</TabBar.Item>
            </TabBar>
            {tab === "new" && (
                <NewTab
                    onTrack={(channelId, members, name) => {
                        trackGroup(channelId, members, name);
                        setTab("dashboard");
                    }}
                />
            )}
            {tab === "dashboard" && (
                <DashboardTab
                    onCreate={() => setTab("new")}
                    onTrack={channelId => {
                        trackGroup(channelId);
                        showToast("Added that group to the dashboard", Toasts.Type.SUCCESS);
                    }}
                />
            )}
            {tab === "log" && <LogTab />}
        </Modal>
    );
}

function GctrapChatButton() {
    const { buttonLocation } = settings.use(BUTTON_LOCATION);
    if (!["chatbar", "both"].includes(buttonLocation)) return null;

    return (
        <ChatBarButton tooltip="gctrap" onClick={() => openGctrapModal("dashboard")}>
            <GctrapIcon />
        </ChatBarButton>
    );
}

function GctrapHeaderButton() {
    const { buttonLocation } = settings.use(BUTTON_LOCATION);
    if (!["headerbar", "both"].includes(buttonLocation)) return null;

    return (
        <ChannelToolbarButton
            icon={GctrapIcon}
            tooltip="gctrap"
            onClick={() => openGctrapModal("dashboard")}
        />
    );
}

export default definePlugin({
    id: "gctrap",
    name: "GCTrap",
    description: "Builds group chats in waves and keeps them exactly the way you set them up.",
    authors: [TestcordDevs.x2b],
    tags: ["Friends", "Utility"],
    settings,

    start() {
        cancelDeferredLoad?.();
        cancelDeferredLoad = runAfterFirstRender(() => {
            cancelDeferredLoad = null;
            void GctrapStore.getState().load();
        }, { delayMs: 50 });
    },

    stop() {
        cancelDeferredLoad?.();
        cancelDeferredLoad = null;
        forgetAll();
    },

    chatBarButton: {
        icon: GctrapIcon,
        render: GctrapChatButton
    },

    headerBarButton: {
        icon: GctrapIcon,
        render: GctrapHeaderButton,
        location: "channeltoolbar"
    },

    flux: {
        CHANNEL_CREATE({ channel }: { channel?: CreatedGroup; }) {
            if (!settings.store.autoTrack || !channel || !isGroup(channel)) return;
            if (channel.creator_id !== selfId()) return;
            trackGroup(channel.id);
        },

        /**
         * The recipient events carry no actor, but the system message Discord posts
         * alongside them does: the author is whoever did it and mentions[0] is who it
         * happened to. That is what lets a target be told off for dragging people in
         * while a member is left alone.
         *
         * Discord does not always fill both in, so a bare system message falls back to
         * a roster diff, which reaches the same outcome without needing the payload.
         */
        async MESSAGE_CREATE({ message, channelId, optimistic }: SystemMessagePayload) {
            if (optimistic || !message || !channelId) return;
            if (message.type !== RECIPIENT_ADD && message.type !== RECIPIENT_REMOVE) return;

            const group = GctrapStore.getState().getGroup(channelId);
            if (!group) {
                logUnwatched(channelId);
                return;
            }
            unwatched.delete(channelId);

            const actor = message.author?.id;
            const subject = mentionId(message.mentions?.[0]);
            if (!actor || !subject) {
                await syncGroup(group);
                return;
            }

            if (actor === selfId()) {
                if (subject === selfId()) {
                    notify("You are out of the group", "gctrap stopped tracking it because you are no longer in there.");
                    forgetGroup(group.id);
                }
                return;
            }

            // Members are trusted, so whatever they do to the roster is their call.
            if (roleOf(group, actor) === "member") {
                if (message.type !== RECIPIENT_ADD) return;
                if (roleOf(group, subject)) {
                    log(group, `${nameOf(actor)} added ${nameOf(subject)}, who is already on a list`, "info");
                    return;
                }
                // Record the guest as a member so a later sync does not undo the call
                // the member just made.
                const current = GctrapStore.getState().getGroup(group.id);
                if (current) GctrapStore.getState().upsertGroup({ ...current, members: [...current.members, subject] });
                log(group, `${nameOf(actor)} added ${nameOf(subject)}, added them as a member`, "action");
                return;
            }

            if (message.type === RECIPIENT_ADD) {
                if (roleOf(group, subject)) {
                    log(group, `${nameOf(actor)} added ${nameOf(subject)}, who is already on a list`, "info");
                    return;
                }
                await kickStranger(group, subject, `was added by ${nameOf(actor)}`);
                return;
            }

            // A target walked out, or a target threw somebody else out.
            if (subject === actor) await readdTarget(group, subject, "left the group");
            else await readdTarget(group, subject, `was removed by ${nameOf(actor)}`);
        }
    }
});

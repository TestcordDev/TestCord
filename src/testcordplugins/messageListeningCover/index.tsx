/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ActivityType } from "@vencord/discord-types/enums";
import { findComponentByCodeLazy } from "@webpack";
import { Popout, PresenceStore, useRef, UserStore, useStateFromStores } from "@webpack/common";

import type { MessageDecorationProps } from "../../api/MessageDecorations";

const settings = definePluginSettings({
    sources: {
        description: "Which listening activities to show covers for",
        type: OptionType.SELECT,
        options: [
            { label: "Everything", value: "all", default: true },
            { label: "Spotify only", value: "spotify" }
        ]
    }
});

const ActivityCard = findComponentByCodeLazy(".USER_PROFILE_LIVE_ACTIVITY_CARD),{themeType:");

function coverUrl(image: string, applicationId?: string): string | null {
    let raw = image;
    if (image.startsWith("spotify:")) {
        const id = encodeURIComponent(image.slice("spotify:".length));
        if (!id) return null;
        raw = `https://i.scdn.co/image/${id}`;
    } else if (image.startsWith("mp:")) {
        raw = `https://media.discordapp.net/${image.slice("mp:".length).replace(/^\/+/, "")}`;
    } else if (/^\d+$/.test(image) && applicationId && /^\d+$/.test(applicationId)) {
        raw = `https://cdn.discordapp.com/app-assets/${applicationId}/${image}.png`;
    }

    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:") return null;
        return parsed.href;
    } catch {
        return null;
    }
}

function ListeningCover({ message }: MessageDecorationProps) {
    const ref = useRef<HTMLDivElement>(null);
    const authorId = message?.author?.id;
    // find, not filter: getActivities keeps the same objects until that user's presence
    // changes, so this stays reference-stable and the default identity check holds. A fresh
    // array never compared equal, so every row re-rendered on every presence emit.
    const activity = useStateFromStores(
        [PresenceStore],
        () => authorId
            ? PresenceStore.getActivities(authorId).find(a =>
                a.type === ActivityType.LISTENING && !!a.assets?.large_image
            ) ?? null
            : null,
        [authorId]
    );

    const image = activity?.assets?.large_image;
    if (!authorId || !activity || !image) return null;
    if (settings.plain.sources === "spotify" && !image.startsWith("spotify:")) return null;

    const url = coverUrl(image, activity.application_id);
    if (!url) return null;

    return (
        <Popout
            position="top"
            renderPopout={() => (
                <div style={{ width: 267, height: 110 }}>
                    <ActivityCard activity={activity} currentUser={UserStore.getCurrentUser()} user={message.author} />
                </div>
            )}
            targetElementRef={ref}
        >
            {popoutProps => (
                <div ref={ref} style={{ width: 20, height: 20 }} {...popoutProps}>
                    <img
                        src={url}
                        alt=""
                        style={{ width: 20, height: 20, borderRadius: 3 }}
                        onError={e => { e.currentTarget.style.display = "none"; }}
                    />
                </div>
            )}
        </Popout>
    );
}

const Decorated = ErrorBoundary.wrap(ListeningCover, { noop: true });

export default definePlugin({
    id: "MessageListeningCover",
    name: "MessageListeningCover",
    description: "Shows the album cover of what an author is listening to",
    tags: ["Chat", "Privacy"],
    authors: [TestcordDevs.x2b],
    dependencies: ["MessageDecorationsAPI"],
    settings,
    renderMessageDecoration: props => {
        if (!props.message?.author?.id || props.message.author.id === UserStore.getCurrentUser()?.id) return null;
        return <Decorated {...props} />;
    }
});

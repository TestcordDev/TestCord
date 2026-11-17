/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import { parseUrl } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { ApplicationStreamingStore, FluxDispatcher, SelectedChannelStore } from "@webpack/common";

const logger = new Logger("StreamingStatus");
const SOCKET_ID = "StreamingStatus";
const DEFAULT_URL = "https://www.twitch.tv/discord";

function streamUrl(value: string) {
    const url = parseUrl(value.trim());
    return url?.protocol === "https:" && !url.username && !url.password && !url.port
        && ["twitch.tv", "youtube.com", "youtu.be"].includes(url.hostname.replace(/^www\./, ""))
        ? url.href : null;
}

const settings = definePluginSettings({
    activityName: {
        type: OptionType.STRING,
        description: "Name shown next to Streaming.",
        default: "Streaming",
        onChange: () => update(true)
    },
    details: {
        type: OptionType.STRING,
        description: "Optional second line. Leave empty for none.",
        default: "",
        onChange: () => update(true)
    },
    streamUrl: {
        type: OptionType.STRING,
        description: "Twitch or YouTube link used for the purple Streaming status.",
        default: DEFAULT_URL,
        isValid: value => typeof value === "string" && !!streamUrl(value) || "Enter an HTTPS Twitch or YouTube link.",
        onChange: () => update(true)
    }
});

let running = false;
let active = false;
let startedAt = 0;

function update(force = false) {
    if (!running) return;
    FluxDispatcher.wait(() => {
        if (!running) return;
        const streaming = !!ApplicationStreamingStore.getCurrentUserActiveStream() && !!SelectedChannelStore.getVoiceChannelId();
        if (streaming === active && !force) return;
        if (streaming !== active) {
            startedAt = streaming ? Date.now() : 0;
            logger.info(streaming ? "Showing the Streaming activity." : "Removed the Streaming activity.");
        }
        active = streaming;
        const { activityName, details, streamUrl: url } = settings.store;
        const detail = details.trim().slice(0, 128);
        FluxDispatcher.dispatch({
            type: "LOCAL_ACTIVITY_UPDATE",
            socketId: SOCKET_ID,
            activity: streaming ? {
                application_id: "0",
                name: activityName.trim().slice(0, 128) || "Streaming",
                type: 1,
                url: streamUrl(url) ?? DEFAULT_URL,
                flags: 1,
                timestamps: { start: startedAt },
                ...(detail ? { details: detail } : {})
            } : null
        });
    });
}

function onStoreChange() {
    update();
}

export default definePlugin({
    id: "streamingStatus",
    name: "StreamingStatus",
    description: "Shows a Streaming activity while you share your screen or a game in a voice call.",
    authors: [TestcordDevs.Maltsoup],
    tags: ["Activity", "Voice"],
    settings,

    flux: {
        CONNECTION_OPEN: () => update(true)
    },

    start() {
        running = true;
        ApplicationStreamingStore.addChangeListener(onStoreChange);
        SelectedChannelStore.addChangeListener(onStoreChange);
        update();
    },

    stop() {
        running = false;
        ApplicationStreamingStore.removeChangeListener(onStoreChange);
        SelectedChannelStore.removeChangeListener(onStoreChange);
        active = false;
        startedAt = 0;
        FluxDispatcher.wait(() => {
            if (!running) FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", activity: null, socketId: SOCKET_ID });
        });
    }
});

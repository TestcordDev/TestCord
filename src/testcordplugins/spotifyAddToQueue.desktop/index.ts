/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { closeModal, showToast, Toasts } from "@webpack/common";

const EMBED_ORIGIN = "https://open.spotify.com";
const MESSAGE_PREFIX = "vc-spotifyaddtoqueue__";
const TRACK_ID = /^[A-Za-z0-9]{1,64}$/;

const SpotifySocket = findByPropsLazy("getActiveSocketAndDevice");
const SpotifyAPI = findByPropsLazy("vcSpotifyMarker");

const settings = definePluginSettings({
    cooldown: {
        description: "Ignore repeat clicks for this many milliseconds",
        type: OptionType.NUMBER,
        default: 750
    },
    notifyOnSuccess: {
        description: "Show a toast when a track lands in the queue",
        type: OptionType.BOOLEAN,
        default: false
    }
});

let lastQueued = 0;
let searching = false;
let lifecycle = 0;
const searchModals = new Set<string>();

async function queue(trackId: string) {
    const now = Date.now();
    if (now - lastQueued < settings.plain.cooldown) return;
    lastQueued = now;

    const { socket } = SpotifySocket.getActiveSocketAndDevice();
    if (!socket) {
        showToast("Open Spotify on this device first", Toasts.Type.FAILURE);
        return;
    }

    try {
        await SpotifyAPI.post(socket.accountId, socket.accessToken, {
            url: "https://api.spotify.com/v1/me/player/queue",
            query: { uri: `spotify:track:${trackId}` }
        });

        if (settings.plain.notifyOnSuccess) showToast("Added to your Spotify queue", Toasts.Type.SUCCESS);
    } catch {
        // Spotify rejects this for local files, podcasts and when premium is missing, so the
        // API message is not worth surfacing verbatim
        showToast("Spotify would not accept that track", Toasts.Type.FAILURE);
    }
}

/**
 * The embed is cross origin, so the only thing tying a message to Spotify is its origin.
 * Without that check any framed page could drive this listener.
 */
function onMessage(event: MessageEvent) {
    if (event.origin !== EMBED_ORIGIN) return;
    if (typeof event.data !== "string" || !event.data.startsWith(MESSAGE_PREFIX)) return;

    const trackId = event.data.slice(MESSAGE_PREFIX.length);
    if (!TRACK_ID.test(trackId)) return;

    void queue(trackId);
}

export default definePlugin({
    id: "SpotifyAddToQueue",
    name: "SpotifyAddToQueue",
    description: "Search Spotify with /spotify, share a track link, and queue tracks from embeds.",
    tags: ["Media", "Utility", "Commands"],
    searchTerms: ["SpotifySearch"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],
    settings,

    commands: [{
        name: "spotify",
        description: "Search Spotify and pick a track link to send",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [{
            name: "query",
            description: "Track name, artist or keywords",
            type: ApplicationCommandOptionType.STRING,
            required: true
        }],
        async execute(args, { channel }) {
            const query = findOption<string>(args, "query", "").trim().slice(0, 200);
            if (query.length < 2) {
                sendBotMessage(channel.id, { content: "Please provide a Spotify search query of at least 2 characters." });
                return;
            }
            if (searching) {
                showToast("A Spotify search is already running.", Toasts.Type.MESSAGE);
                return;
            }

            searching = true;
            const currentLifecycle = lifecycle;
            try {
                const { socket } = SpotifySocket.getActiveSocketAndDevice();
                if (!socket) {
                    sendBotMessage(channel.id, { content: "Connect Spotify to Discord and open Spotify on this device first." });
                    return;
                }

                showToast("Searching Spotify…", Toasts.Type.MESSAGE);
                const { body } = await SpotifyAPI.get(socket.accountId, socket.accessToken, {
                    url: "https://api.spotify.com/v1/search",
                    query: { q: query, type: "track", limit: 5 }
                });
                if (currentLifecycle !== lifecycle) return;
                const { parseTracks, openTrackPicker } = await import("./search");
                if (currentLifecycle !== lifecycle) return;
                const tracks = parseTracks(body);
                if (!tracks.length) {
                    sendBotMessage(channel.id, { content: "No Spotify tracks found. Try another search." });
                    return;
                }
                const key = openTrackPicker(channel.id, tracks, () => currentLifecycle === lifecycle, () => searchModals.delete(key));
                searchModals.add(key);
            } catch {
                if (currentLifecycle === lifecycle)
                    sendBotMessage(channel.id, { content: "Spotify search failed. Check your Spotify connection and try again." });
            } finally {
                if (currentLifecycle === lifecycle) searching = false;
            }
        }
    }],

    start() {
        window.addEventListener("message", onMessage);
    },

    stop() {
        window.removeEventListener("message", onMessage);
        lifecycle++;
        searching = false;
        for (const key of searchModals) closeModal(key);
        searchModals.clear();
    },

    patches: [
        {
            find: ".PLAYER_DEVICES",
            replacement: [
                {
                    match: /get:(\i)\.bind\(null,(\i\.\i)\.get\)/,
                    replace: "post:$1.bind(null,$2.post),vcSpotifyMarker:1,$&",
                    // the music controls module adds the same marker, and whichever patch runs
                    // second simply finds nothing left to match
                    noWarn: true
                }
            ]
        }
    ]
});

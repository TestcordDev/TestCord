/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

const logger = new Logger("WebRTCLeakPrevent");

interface RTCPeerConnectionWithWebKit {
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
}

type RtcGlobalName = "RTCPeerConnection" | "webkitRTCPeerConnection";

const getRTCPeerConnections = (): Array<{ name: RtcGlobalName; ctor: typeof RTCPeerConnection; }> => {
    const connections: Array<{ name: RtcGlobalName; ctor: typeof RTCPeerConnection; }> = [];

    if (typeof RTCPeerConnection !== "undefined") {
        connections.push({ name: "RTCPeerConnection", ctor: RTCPeerConnection });
    }

    const win = window as Window & RTCPeerConnectionWithWebKit;
    if (typeof win.webkitRTCPeerConnection !== "undefined") {
        connections.push({ name: "webkitRTCPeerConnection", ctor: win.webkitRTCPeerConnection! });
    }

    return connections;
};

let active = false;
let patchedConnections: Array<{
    name: RtcGlobalName;
    original: typeof RTCPeerConnection;
    patched: typeof RTCPeerConnection;
}> = [];

function applyIcePolicy(configuration?: RTCConfiguration): RTCConfiguration | undefined {
    if (!active || settings.store.icePolicy !== "relay") return configuration;
    return {
        ...configuration,
        iceTransportPolicy: "relay",
    };
}

function createPatchedConnection(
    OriginalConnection: typeof RTCPeerConnection
): typeof RTCPeerConnection {
    return class extends OriginalConnection {
        constructor(configuration?: RTCConfiguration) {
            super(applyIcePolicy(configuration));

            if (active && settings.store.enableLogs) {
                const actualConfig = this.getConfiguration();
                logger.info(
                    `RTCPeerConnection created - ICE policy: ${actualConfig.iceTransportPolicy}`,
                    `ICE servers: ${actualConfig.iceServers?.length ?? 0}`,
                    `Bundle policy: ${actualConfig.bundlePolicy}`
                );
            }
        }

        setConfiguration(configuration: RTCConfiguration): void {
            const { icePolicy } = settings.store;
            if (active && settings.store.enableLogs && icePolicy === "relay" && configuration?.iceTransportPolicy !== "relay") {
                logger.warn(
                    "Discord attempted to change ICE policy to:",
                    configuration?.iceTransportPolicy,
                    "- forcing back to:",
                    icePolicy
                );
            }

            super.setConfiguration(applyIcePolicy(configuration) ?? configuration);
        }
    };
}

export const settings = definePluginSettings({
    icePolicy: {
        type: OptionType.SELECT,
        default: "relay",
        description: "ICE transport policy. Relay forces TURN relay only (best privacy), public allows public IP discovery.",
        options: [
            { label: "Relay Only (Best Privacy)", value: "relay", default: true },
            { label: "Public (Default Discord)", value: "all" },
        ],
    },
    enableLogs: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Enable debug logging to console.",
    },
});

export default definePlugin({
    id: "WebRTCLeakPrevent",
    name: "WebRTCLeakPrevent",
    description: "Prevents WebRTC IP leaks by forcing ICE policy to relay-only mode. Blocks Discord from exposing your real IP address during voice calls.",
    tags: ["Privacy", "Voice"],
    authors: [{ name: "Irritably", id: 928787166916640838n }],
    settings,

    start() {
        active = true;
        if (patchedConnections.length > 0) return;

        const connections = getRTCPeerConnections();
        if (connections.length === 0) {
            logger.warn("No RTCPeerConnection APIs available");
            return;
        }

        if (settings.store.enableLogs) {
            logger.info(`Patching ${connections.length} RTCPeerConnection API(s)`);
            logger.info(`Configured ICE policy: ${settings.store.icePolicy}`);
        }

        const win = window as Window & RTCPeerConnectionWithWebKit;
        for (const { name, ctor } of connections) {
            const PatchedConnection = createPatchedConnection(ctor);
            patchedConnections.push({ name, original: ctor, patched: PatchedConnection });

            if (name === "webkitRTCPeerConnection") {
                win.webkitRTCPeerConnection = PatchedConnection;
            } else {
                window.RTCPeerConnection = PatchedConnection;
            }

            if (settings.store.enableLogs) {
                logger.info(`✓ ${name} patched successfully`);
            }
        }

        if (settings.store.enableLogs) {
            logger.info("WebRTC leak prevention active - IP address protected");
        }
    },

    stop() {
        active = false;
        if (patchedConnections.length === 0) return;

        const win = window as Window & RTCPeerConnectionWithWebKit;
        for (const { name, original, patched } of patchedConnections) {
            if (name === "webkitRTCPeerConnection") {
                if (win.webkitRTCPeerConnection === patched) {
                    win.webkitRTCPeerConnection = original;
                }
            } else if (window.RTCPeerConnection === patched) {
                window.RTCPeerConnection = original;
            }
        }

        patchedConnections = [];

        if (settings.store.enableLogs) {
            logger.info("WebRTC leak prevention disabled");
        }
    },
});

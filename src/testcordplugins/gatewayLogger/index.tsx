/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";

const logger = new Logger("GatewayLogger");
let lastUnpacked: unknown;

export default definePlugin({
    id: "GatewayLogger",
    name: "GatewayLogger",
    description: "logs gateway events to the console",
    tags: ["Developers", "Utility"],
    authors: [
        { id: 253302259696271360n, name: "zastix" },
        { id: 1003477997728313405n, name: "Death" }
    ],
    patches: [
        {
            find: "[FAST CONNECT] successfully took over websocket",
            replacement: [{
                match: /((?:\i\.)*\i)\.unpack\((\i)\)(.{0,700}?)case (\i)\.DISPATCH:/,
                replace: "$self.capture($1.unpack($2))$3case $4.DISPATCH:$self.logCaptured();"
            }]
        }
    ],
    capture(packet: unknown) {
        lastUnpacked = packet;
        return packet;
    },
    logCaptured() {
        logger.log(lastUnpacked);
    },
    stop() {
        lastUnpacked = undefined;
    },
    log: logger.log.bind(logger)
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Cooper/coopeeo, Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import { Connection } from "./connection-types";

const DISABLED_SUFFIX = " (Disabled)";

export default definePlugin({
    id: "AllConnectionsEnabled",
    name: "AllConnectionsEnabled",
    description: "Enables all connections",
    tags: ["Utility", "Customisation"],
    authors: [TestcordDevs.x2b],
    patches: [
        {
            find: "getPlatformUserUrl:",
            replacement: {
                match: /(let \i=)(\[\{(?:type|name):.{0,30000}?\])(,\i=\i.{0,40}?,\i=.{0,30}?;)/,
                replace: "$1$self.changeConnections($2)$3"
            }
        }
    ],
    changeConnections(connections: Connection[]) {
        return connections.map(connection =>
            connection.enabled === false
                ? {
                    ...connection,
                    enabled: true,
                    name: connection.name.endsWith(DISABLED_SUFFIX)
                        ? connection.name
                        : `${connection.name}${DISABLED_SUFFIX}`
                }
                : connection
        );
    }
});

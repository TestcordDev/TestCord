/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs, TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    id: "HyprTilesPremium",
    name: "HyprTilesPremium",
    description: "Legacy settings migration shim for HyprTiles.",
    authors: [Devs.Ven, TestcordDevs.x2b],
    hidden: true
});

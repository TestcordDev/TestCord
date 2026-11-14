/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import classic from "./classic";
import dm from "./dm";
import current from "./implementation";

export default definePlugin({
    ...mergePluginFeatures("ExporterEnhanced", [
        { key: "current", plugin: current },
        { key: "classic", plugin: classic },
        { key: "dm", plugin: dm }
    ]),
    id: "ExporterEnhanced",
    name: "ExporterEnhanced",
    description: "Export chats, threads and member lists with enhanced, original Exporter and DM-only ExportDM interfaces and formats."
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin, { OptionType } from "@utils/types";

import Labels from "./labels";
import Rows from "./rows";

const merged = mergePluginFeatures("DisplayServersAsChannels", [
    { key: "current", plugin: Rows },
    { key: "labels", plugin: Labels }
]);
const settings = merged.settings!;
const selection = settings.def.mergeBehavior;
if (selection.type === OptionType.SELECT) {
    selection.description = "Choose channel-style server rows or labels beside the original icons. Only one renderer runs.";
    selection.options = [
        { label: "Channel-style server rows", value: "current", default: true },
        { label: "Labels beside server icons", value: "labels" }
    ];
}
if (settings.plain.mergeBehavior === "custom") {
    settings.store.mergeBehavior = settings.plain.mergeFeature_current === false && settings.plain.mergeFeature_labels === true ? "labels" : "current";
}

export default definePlugin({
    ...merged,
    name: "DisplayServersAsChannels",
    description: "Choose named server rows or configurable labels beside server and folder icons.",
    enabledByDefault: false,
});

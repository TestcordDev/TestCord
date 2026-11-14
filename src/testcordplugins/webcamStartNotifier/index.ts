/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { mergePluginFeatures } from "@utils/mergedPlugins";
import definePlugin from "@utils/types";

import webcam from "./implementation";
import video from "./video";

export default definePlugin({
    ...mergePluginFeatures("WebcamStartNotifier", [
        { key: "current", plugin: webcam },
        { key: "video", plugin: video }
    ]),
    id: "WebcamStartNotifier",
    name: "WebcamStartNotifier",
    description: "Play voice camera notifications with the original WebcamStartNotifier or VideoStartNotifier settings."
});

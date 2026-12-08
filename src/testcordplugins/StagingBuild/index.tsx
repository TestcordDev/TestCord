/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const settings = definePluginSettings({
    notice: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => (
            <Paragraph>
                This changes the client-side release-channel label to staging. It does not download a staging build or guarantee access to experiments.
            </Paragraph>
        )
    }
});

export default definePlugin({
    name: "StagingBuild",
    description: "Use the staging release-channel label locally and restore it when disabled.",
    authors: [Devs.HappyEnderman],
    tags: ["Developers", "Utility"],
    enabledByDefault: false,

    settings,

    patches: [],

    previousChannel: undefined as string | undefined,

    start() {
        if (!window.GLOBAL_ENV || this.previousChannel !== undefined) return;
        this.previousChannel = window.GLOBAL_ENV.RELEASE_CHANNEL;
        window.GLOBAL_ENV.RELEASE_CHANNEL = "staging";
    },

    stop() {
        if (this.previousChannel !== undefined && window.GLOBAL_ENV?.RELEASE_CHANNEL === "staging") window.GLOBAL_ENV.RELEASE_CHANNEL = this.previousChannel;
        this.previousChannel = undefined;
    }
});

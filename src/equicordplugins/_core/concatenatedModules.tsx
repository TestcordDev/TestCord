/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IconsDef } from "@equicordplugins/iconViewer/types";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { findModuleId, wreq } from "@webpack";

export let iconsModule: IconsDef;

const listeners = new Set<() => void>();

/** Subscribe to icon-module availability so the settings tab can re-render once the async load lands. */
export function subscribeIcons(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

export default definePlugin({
    id: "ConcatenatedModules",
    name: "ConcatenatedModules",
    description: "Extract modules that have been concatenated by the bundler",
    authors: [Devs.thororen],
    required: true,

    // Nothing to patch: find the icon context module (the one whose webpack
    // map keys are "./<Name>.web.tsx") and load every icon through it on startup.
    start() {
        // `findModuleId` stringifies every webpack factory (15k+) looking for the
        // anchor, which measured 114-135ms on the boot path. Run it once the client
        // is idle instead: icons are only consumed by folder icons, forwards,
        // IconViewer and the marketplace tab, all of which already handle
        // `iconsModule` being absent.
        const load = () => {
            let id: string | null = null;
            try {
                id = findModuleId('.web.tsx":');
            } catch { /* anchor moved; leave icons empty rather than crash */ }
            if (id == null) return;
            void this.loadIcons(wreq(Number(id)));
        };

        if (typeof requestIdleCallback === "function") requestIdleCallback(load, { timeout: 3000 });
        else setTimeout(load, 1000);
    },
    async loadIcons(load: ((path: string) => Promise<IconsDef>) & { keys(): string[]; }) {
        const icons = await Promise.all(load.keys().map(load));
        this.setIconsModule(Object.assign({}, ...icons));
    },
    setIconsModule(value: IconsDef) {
        iconsModule = value;

        // incase you dont want to use iconviewer you can do
        // Vencord.Plugins.plugins.ConcatenatedModules.iconsModule instead for icons and viewing paths
        this.iconsModule = value;
        for (const listener of listeners) listener();
    },
});

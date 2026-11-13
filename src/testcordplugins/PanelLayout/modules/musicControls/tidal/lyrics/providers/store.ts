/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { settings } from "@testcordplugins/PanelLayout/modules/musicControls/settings";
import { getLyrics } from "@testcordplugins/PanelLayout/modules/musicControls/tidal/lyrics/api";
import { EnhancedLyric } from "@testcordplugins/PanelLayout/modules/musicControls/tidal/lyrics/types";
import { TidalStore } from "@testcordplugins/PanelLayout/modules/musicControls/tidal/TidalStore";
import { proxyLazyWebpack } from "@webpack";
import { Flux, FluxDispatcher } from "@webpack/common";

function showNotif(title: string, body: string) {
    if (settings.store.showFailedToasts) {
        showNotification({
            color: "#ee2902",
            title,
            body,
            noPersist: true
        });
    }
}

let tidalStoreChangeListener: (() => void) | undefined;

export const TidalLrcStore = proxyLazyWebpack(() => {
    let lyrics: EnhancedLyric[] | null = null;
    let lastTrackId: string | null = null;

    class TidalLrcStore extends Flux.Store {
        init() {
            if (!tidalStoreChangeListener) {
                TidalStore.addChangeListener(handleTidalStoreChange);
                tidalStoreChangeListener = handleTidalStoreChange;
            }
        }
        get lyrics() {
            return lyrics;
        }
    }

    const store = new TidalLrcStore(FluxDispatcher);
    function handleTidalStoreChange() {
        const { track } = TidalStore;
        if (!track?.id) {
            lastTrackId = null;
            if (lyrics !== null) {
                lyrics = null;
                store.emitChange();
            }
            return;
        }
        if (lastTrackId === track.id) return;
        lastTrackId = track.id;
        getLyrics(track)
            .then(l => { lyrics = l; store.emitChange(); })
            .catch(() => {
                lyrics = null;
                showNotif("Tidal Lyrics", "Failed to fetch lyrics");
                store.emitChange();
            });
    }

    store.init();

    return store;
});

export function stopTidalLrcStore() {
    if (tidalStoreChangeListener) {
        TidalStore.removeChangeListener(tidalStoreChangeListener);
        tidalStoreChangeListener = undefined;
    }
}

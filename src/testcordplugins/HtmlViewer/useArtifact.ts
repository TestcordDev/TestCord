/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useState } from "@webpack/common";

import { fetchArtifact } from "./fetchArtifact";

const htmlCache = new Map<string, string>();
const MAX_CACHED = 8;

export function dropCached(id: string) {
    for (const key of htmlCache.keys()) if (key.startsWith(`${id}\0`)) htmlCache.delete(key);
}

export interface ArtifactFetch {
    loading: boolean;
    html?: string;
    error?: string;
}

export function useArtifactHtml(id: string, url: string, enabled: boolean): ArtifactFetch {
    const key = `${id}\0${url}`;
    const [state, setState] = useState<ArtifactFetch>({ loading: false });
    useEffect(() => {
        if (!enabled) {
            setState({ loading: false });
            return;
        }
        if (htmlCache.has(key)) {
            setState({ loading: false, html: htmlCache.get(key) });
            return;
        }
        const controller = new AbortController();
        setState({ loading: true });
        void fetchArtifact(url, controller.signal).then(html => {
            if (controller.signal.aborted) return;
            if (htmlCache.size >= MAX_CACHED) htmlCache.delete(htmlCache.keys().next().value!);
            htmlCache.set(key, html);
            setState({ loading: false, html });
        }).catch(error => {
            if (!controller.signal.aborted) setState({ loading: false, error: String(error?.message ?? error) });
        });
        return () => controller.abort();
    }, [enabled, key, url]);
    return state;
}

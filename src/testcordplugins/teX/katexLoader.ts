/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { makeLazy } from "@utils/lazy";
import { useEffect, useState } from "@webpack/common";

const SCRIPT_URL = "https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.mjs";
const STYLE_URL = "https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css";

let theKatex: undefined | any = undefined;
let style: HTMLLinkElement | undefined;

function ensureStyle() {
    if (style?.isConnected) return;
    style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = STYLE_URL;
    document.head.appendChild(style);
}

export const loadKatex = makeLazy(async () => {
    ensureStyle();
    return theKatex = (await import(SCRIPT_URL)).default;
});

export function removeKatexStyle() {
    style?.remove();
    style = undefined;
}

export function useKatex() {
    const [katex, setKatex] = useState(theKatex);
    useEffect(() => {
        ensureStyle();
        if (theKatex === undefined)
            loadKatex().then(setKatex).catch(() => { });
    }, []);
    return katex;
}

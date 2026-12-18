/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import definePlugin from "@utils/types";

const STYLE_ID = "testcord-open-optimizer-style";

// Applying CSS style containment to secondary member/channel list metadata
// avoids breaking React's synchronous appendChild/removeChild DOM invariants
// (which previously caused NotFoundError crashes and returned setTimeout IDs
// instead of the mutated Node).
const OPTIMIZER_CSS = `
[class^="activity_"], [class*=" activity_"],
[class^="subText_"], [class*=" subText_"],
[class^="botText_"], [class*=" botText_"],
[class^="clanTag_"], [class*=" clanTag_"] {
    contain: style;
}
`;

export default definePlugin({
    id: "OpenOptimizer",
    name: "OpenOptimizer",
    description: "Ports OpenAsar's optimizer code.",
    tags: ["Developers", "Utility"],
    experimental: true,
    authors: [{ name: "Sⱥth", id: 1273447359417942128n }],
    styleEl: null as HTMLStyleElement | null,

    start() {
        if (typeof document === "undefined") return;
        document.getElementById(STYLE_ID)?.remove();
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = OPTIMIZER_CSS;
        (document.head ?? document.documentElement).appendChild(style);
        this.styleEl = style;
    },

    stop() {
        this.styleEl?.remove();
        this.styleEl = null;
        if (typeof document !== "undefined") {
            document.getElementById(STYLE_ID)?.remove();
        }
    },
});

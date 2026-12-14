/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readFile } from "fs/promises";
import { join } from "path";

export async function getAceScripts() {
    const dir = join(__dirname, "assets", "ace");
    const [ace, theme, highlighter] = await Promise.all([
        readFile(join(dir, "ace.js"), "utf-8"),
        readFile(join(dir, "theme.js"), "utf-8"),
        readFile(join(dir, "highlighter.js"), "utf-8"),
    ]);
    return { ace, theme, highlighter };
}

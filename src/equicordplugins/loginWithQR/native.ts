/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readFile } from "fs/promises";
import { join } from "path";

export async function getJsQrScript() {
    return readFile(join(__dirname, "assets", "jsqr", "jsQR.js"), "utf-8");
}

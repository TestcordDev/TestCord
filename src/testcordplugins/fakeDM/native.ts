/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DATA_DIR } from "@main/utils/constants";
import { IpcMainInvokeEvent } from "electron";
import { mkdir, readFile, writeFile } from "fs/promises";
import { join } from "path";

const FAKE_DM_FILE = join(DATA_DIR, "fakeDM.json");

export async function loadFakes(_: IpcMainInvokeEvent): Promise<string> {
    try {
        return await readFile(FAKE_DM_FILE, "utf-8");
    } catch {
        return "[]";
    }
}

export async function saveFakes(_: IpcMainInvokeEvent, data: string): Promise<boolean> {
    if (typeof data !== "string") return false;
    try {
        await mkdir(DATA_DIR, { recursive: true });
        await writeFile(FAKE_DM_FILE, data, "utf-8");
        return true;
    } catch {
        return false;
    }
}

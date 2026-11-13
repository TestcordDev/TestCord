/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RendererSettings } from "@main/settings";
import { execFile } from "child_process";
import { arch, homedir, hostname, platform, release, totalmem, type as osType, userInfo } from "os";

function isSentFromMyUnameEnabled(): boolean {
    return RendererSettings.store.plugins?.SentFromMyUname?.enabled === true;
}

async function ensureSentFromMyUnameEnabled(): Promise<boolean> {
    if (isSentFromMyUnameEnabled()) return true;
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    return isSentFromMyUnameEnabled();
}

function gitBranch(cwd: string): Promise<string | null> {
    return new Promise(resolve => {
        execFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeout: 2000 }, (error, stdout) => {
            resolve(error || !stdout ? null : stdout.trim() || null);
        });
    });
}

export async function getUname(): Promise<string> {
    if (!await ensureSentFromMyUnameEnabled()) {
        throw new Error("SentFromMyUname plugin is disabled.");
    }

    const branch = await gitBranch(homedir());

    const parts = [`${userInfo().username}@${hostname()}`];
    if (branch) parts.push(`(${branch})`);

    const gib = Math.round(totalmem() / 1024 ** 3);
    return `${parts.join(" ")} ${platform()} ${release()} ${arch()} ${osType()} ${gib}GB`;
}

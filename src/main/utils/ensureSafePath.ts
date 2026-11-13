/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { existsSync, lstatSync, realpathSync } from "fs";
import { dirname, join, resolve, sep } from "path";

export function ensureSafePath(basePath: string, path: string) {
    if (typeof path !== "string" || !path || path.includes("\0")) return null;

    const resolvedBase = resolve(basePath);
    const normalizedBasePrefix = resolvedBase.endsWith(sep) ? resolvedBase : resolvedBase + sep;
    const normalizedPath = resolve(join(resolvedBase, path));
    if (normalizedPath === resolvedBase || !normalizedPath.startsWith(normalizedBasePrefix)) {
        return null;
    }

    if (existsSync(resolvedBase)) {
        let realBase: string;
        try {
            realBase = realpathSync(resolvedBase);
        } catch {
            return null;
        }
        const realBasePrefix = realBase.endsWith(sep) ? realBase : realBase + sep;

        let cur = normalizedPath;
        while (cur.startsWith(normalizedBasePrefix)) {
            try {
                lstatSync(cur);
            } catch (err: any) {
                if (err?.code === "ENOENT") {
                    cur = dirname(cur);
                    continue;
                }
                return null;
            }
            try {
                const realCur = realpathSync(cur);
                if (realCur !== realBase && !realCur.startsWith(realBasePrefix)) {
                    return null;
                }
            } catch {
                return null;
            }
            break;
        }
    }

    return normalizedPath;
}

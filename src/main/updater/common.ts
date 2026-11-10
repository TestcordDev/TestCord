/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

export const ASAR_FILE = IS_VESKTOP ? "vesktop.asar" : IS_EQUIBOP ? "equibop.asar" : "desktop.asar";

/**
 * outcome of an update attempt.
 *
 * - `updated`: the update has been built and installed, ready for a restart.
 * - `upToDate`: already on the remote commit, nothing to pull.
 * - `diverged`: the local copy has commits the remote doesn't (or the working
 *   tree is dirty in a way that blocks switching branches). updating would
 *   destroy local work, so the caller must ask the user first.
 */
export type UpdateOutcome = "updated" | "upToDate" | "diverged";

/** a single commit, as shown in the updater's changelog list */
export interface UpdateCommit {
    hash: string;
    author: string;
    message: string;
}

/**
 * result of an update check.
 *
 * `diverged` means the local copy has commits or uncommitted changes the
 * remote doesn't, so a plain update would destroy them.
 */
export interface UpdateCheckResult {
    changes: UpdateCommit[];
    diverged: boolean;
}

let updateQueue: Promise<unknown> = Promise.resolve();

/**
 * serialise every git/build operation.
 *
 * these all mutate the same working tree and the same `dist/` output, and they
 * are triggered from five independent places (startup check, a 30 minute
 * interval, the updater tab, the tray menu, and the crash handler). running
 * them concurrently produces `index.lock` contention, and worse, a `git reset`
 * landing in the middle of an esbuild run so the client compiles a
 * half-updated tree straight into the asar it is running from.
 */
export function withUpdateLock<T>(action: () => Promise<T>): Promise<T> {
    const result = updateQueue.then(action);
    updateQueue = result.catch(() => undefined);
    return result;
}

export function serializeErrors(func: (...args: any[]) => any) {
    return async function () {
        try {
            return {
                ok: true,
                value: await func(...arguments)
            };
        } catch (e: any) {
            return {
                ok: false,
                error: e instanceof Error ? {
                    // prototypes get lost, so turn error into plain object
                    ...e,
                    message: e.message,
                    name: e.name,
                    stack: e.stack
                } : e
            };
        }
    };
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Settings } from "@api/Settings";
import type { UpdateCommit } from "@main/updater/common";

import { Logger } from "./Logger";
import { relaunch } from "./native";
import { IpcRes } from "./types";

export const UpdateLogger = /* #__PURE__*/ new Logger("Updater", "white");
export let isOutdated = false;
export let isNewer = false;
export let updateError: unknown;
export let changes: UpdateCommit[] = [];

let updateQueue: Promise<unknown> = Promise.resolve();

function runUpdateTask<T>(action: () => Promise<T>): Promise<T> {
    const result = updateQueue.then(async () => {
        try {
            const value = await action();
            // only a fresh failure should surface. updateError used to be
            // write-only, so a single transient failure (offline, a git lock) left
            // the error card on screen for the rest of the session.
            updateError = undefined;
            return value;
        } catch (error) {
            updateError = error;
            throw error;
        }
    });
    updateQueue = result.catch(() => undefined);
    return result;
}

async function Unwrap<T>(p: Promise<IpcRes<T>>) {
    const res = await p;

    if (res.ok) {
        return res.value;
    }

    throw res.error;
}

export async function checkForUpdates(branch?: string) {
    const targetBranch = branch ?? Settings.updaterBranch;
    return runUpdateTask(async () => {
        const result = await Unwrap(VencordNative.updater.getUpdates(targetBranch));
        const outdated = result.changes.length > 0;
        if (targetBranch === Settings.updaterBranch) {
            changes = result.changes;
            isNewer = result.diverged;
            isOutdated = outdated;
            if (IS_DISCORD_DESKTOP) VencordNative.tray.setUpdateState(outdated);
        }
        return outdated;
    });
}

/** true when a plain update would destroy local commits or uncommitted work. */
export function hasDiverged() {
    return isNewer;
}

async function finishUpdate(branch: string) {
    // only clear isOutdated once the new code has actually been built. the
    // old order cleared it *before* rebuilding, so any build failure left the
    // working tree on the new commit with stale dist output and the updater
    // reporting "you're on the latest version" forever.
    if (!await Unwrap(VencordNative.updater.rebuild()))
        throw new Error("The update could not be built. Please try updating again.");

    if (branch === Settings.updaterBranch) {
        isOutdated = false;
        isNewer = false;
        if (IS_DISCORD_DESKTOP) VencordNative.tray.setUpdateState(false);
    }
    return true;
}

export async function update(branch?: string) {
    const targetBranch = branch ?? Settings.updaterBranch;
    return runUpdateTask(async () => {
        const outcome = await Unwrap(VencordNative.updater.update(targetBranch));

        if (outcome === "diverged") {
            // local commits or uncommitted changes. the main process deliberately
            // did not touch the working tree, so route the user through the
            // explicit discard flow instead of silently resetting.
            if (targetBranch === Settings.updaterBranch) isNewer = true;
            return false;
        }

        return finishUpdate(targetBranch);
    });
}

export async function forceUpdate(branch?: string) {
    const targetBranch = branch ?? Settings.updaterBranch;
    return runUpdateTask(async () => {
        await Unwrap(VencordNative.updater.forceUpdate(targetBranch));
        return finishUpdate(targetBranch);
    });
}

export const getRepo = () => Unwrap(VencordNative.updater.getRepo());

export async function maybePromptToUpdate(confirmMessage: string, checkForDev = false) {
    if (IS_WEB || IS_UPDATER_DISABLED) return;
    if (checkForDev && IS_DEV) return;

    try {
        if (!await checkForUpdates()) return;

        if (!confirm(confirmMessage)) return;

        if (isNewer) {
            alert("Your local copy has changes that aren't on the remote. Stash or reset them before updating, or use the Discard Local Changes button in the updater settings.");
            return;
        }

        // don't relaunch when the update bailed out (diverged or build failed)
        if (await update()) relaunch();
    } catch (err) {
        UpdateLogger.error(err);
        alert("That also failed :( Try updating or re-installing with the installer!");
    }
}

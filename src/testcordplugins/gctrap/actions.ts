/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { sleep } from "@utils/misc";
import { ChannelStore, UserStore } from "@webpack/common";

import { addMembers, getGroupName, recipientIds, removeMembers, selfId } from "./api";
import { settings } from "./settings";
import { GctrapStore } from "./store";
import { GroupConfig, isGroupMode, isTarget, LogKind, roleOf } from "./types";

export function log(group: Pick<GroupConfig, "id" | "label">, text: string, kind: LogKind = "info"): void {
    GctrapStore.getState().addLog(group.label ?? getGroupName(ChannelStore.getChannel(group.id)), kind, text);
}

export function notify(title: string, body: string): void {
    if (settings.store.notify) showNotification({ title, body });
}

function labelOf(group: Pick<GroupConfig, "id" | "label">): string {
    return group.label ?? getGroupName(ChannelStore.getChannel(group.id));
}

/** Start watching a group, or leave the existing config alone if it is tracked */
export function trackGroup(channelId: string, targets?: readonly string[], name?: string): void {
    const store = GctrapStore.getState();
    if (store.getGroup(channelId)) return;

    const recipients = recipientIds(ChannelStore.getChannel(channelId)).filter(id => id !== selfId());
    const { defaultMode } = settings.store;
    store.upsertGroup({
        id: channelId,
        label: name?.trim() || undefined,
        mode: isGroupMode(defaultMode) ? defaultMode : "strict",
        targets: [...new Set(targets ?? recipients)],
        members: [],
        readdLimit: settings.store.readdLimit,
        readdDelay: settings.store.readdDelay,
        readds: {}
    });
    store.addLog(name?.trim() || getGroupName(ChannelStore.getChannel(channelId)), "info", "Started tracking this group");
}

/** Members that hit the re-add limit, so leaving the group is their last word */
const givenUp = new Map<string, Set<string>>();

export function isGivenUp(channelId: string, userId: string): boolean {
    return givenUp.get(channelId)?.has(userId) ?? false;
}

export function forgetGroup(channelId: string): void {
    givenUp.delete(channelId);
}

/** Clear the given-up flag for a user so a manual re-add attempt can try again */
export function forgive(channelId: string, userId: string): void {
    givenUp.get(channelId)?.delete(userId);
}

export function forgetAll(): void {
    givenUp.clear();
}

function giveUp(channelId: string, userId: string): void {
    const list = givenUp.get(channelId) ?? new Set<string>();
    list.add(userId);
    givenUp.set(channelId, list);
}

export function nameOf(userId: string): string {
    const user = UserStore.getUser(userId);
    const name = user?.globalName ?? user?.username;
    return typeof name === "string" && name ? name : String(userId ?? "");
}

/**
 * Take a stranger out. Members and targets are never touched, so this only ever
 * fires for someone who is on neither list. That is the case when a target drags
 * a friend in, and when a member brings in someone gctrap has not met yet.
 */
export async function kickStranger(group: GroupConfig, userId: string, reason: string): Promise<boolean> {
    if (group.mode === "addonly" || group.mode === "off") return false;
    if (roleOf(group, userId)) return false;

    const { removed } = await removeMembers(group.id, [userId], settings.store.memberSize, settings.store.addDelay);
    if (!removed) {
        log(group, `${reason}, but Discord would not take ${nameOf(userId)} out`, "error");
        return false;
    }

    log(group, `${reason}: kicked ${nameOf(userId)}`, "action");
    notify(`${labelOf(group)} lost a member`, `${nameOf(userId)} ${reason} and was kicked.`);
    return true;
}

/**
 * Put a target back in. Members are left alone, so a member walking out is their
 * own business. Returns false when the group only kicks, the target is already
 * back, or the re-add limit is reached.
 */
export async function readdTarget(group: GroupConfig, userId: string, reason: string): Promise<boolean> {
    if (group.mode === "kickonly" || group.mode === "off") return false;
    if (!isTarget(group, userId)) return false;
    if (isGivenUp(group.id, userId)) return false;
    if (group.readdDelay > 0) await sleep(group.readdDelay);

    if (recipientIds(ChannelStore.getChannel(group.id)).includes(userId)) {
        log(group, `${nameOf(userId)} ${reason}: still seen in the channel store, doing nothing`, "warn");
        return false;
    }

    const current = GctrapStore.getState().getGroup(group.id);
    if (!current || current.mode === "kickonly" || current.mode === "off") {
        log(group, `${nameOf(userId)} ${reason}: group config gone or mode is ${current?.mode}`, "warn");
        return false;
    }
    if (!isTarget(current, userId)) {
        log(group, `${nameOf(userId)} ${reason}: no longer on the target list`, "warn");
        return false;
    }
    if (current.readdLimit > 0 && (current.readds?.[userId] ?? 0) >= current.readdLimit) {
        giveUp(group.id, userId);
        log(group, `${nameOf(userId)} ${reason} and hit the re-add limit, leaving them out`, "warn");
        return false;
    }

    const { added, failed } = await addMembers(group.id, [userId], settings.store.memberSize, settings.store.addDelay);
    if (!added) {
        log(group, `${nameOf(userId)} ${reason}: add request failed${failed.length ? ` (${failed.join(", ")})` : ""}`, "error");
        return false;
    }

    const count = bumpReaddCount(group.id, userId);
    if (current.readdLimit > 0 && count >= current.readdLimit) {
        giveUp(group.id, userId);
    }

    log(group, `${reason}: put ${nameOf(userId)} back in`, "action");
    return true;
}

function bumpReaddCount(groupId: string, userId: string): number {
    const latest = GctrapStore.getState().getGroup(groupId);
    if (!latest) return 0;
    const readds = { ...latest.readds, [userId]: (latest.readds?.[userId] ?? 0) + 1 };
    GctrapStore.getState().upsertGroup({ ...latest, readds });
    return readds[userId];
}

/**
 * Bring a group in line with its two lists in one pass. Targets that walked out
 * go back in, strangers get kicked, and members are never readded or removed.
 */
export async function syncGroup(group: GroupConfig): Promise<string> {
    const present = recipientIds(ChannelStore.getChannel(group.id));
    const known = new Set([...group.targets, ...group.members, selfId()]);

    const missing = group.targets.filter(id => !present.includes(id) && !isGivenUp(group.id, id));
    const strangers = present.filter(id => !known.has(id));

    const parts: string[] = [];

    if (missing.length && group.mode !== "kickonly" && group.mode !== "off") {
        const res = await addMembers(group.id, missing, settings.store.memberSize, settings.store.addDelay);
        parts.push(`${res.added} of ${missing.length} targets put back in`);
    }
    if (strangers.length && group.mode !== "addonly" && group.mode !== "off") {
        const res = await removeMembers(group.id, strangers, settings.store.memberSize, settings.store.addDelay);
        parts.push(`${res.removed} of ${strangers.length} strangers kicked out`);
    }

    log(group, `Synced: ${parts.length ? parts.join(", ") : "nothing to do"}`, "action");
    return parts.length ? parts.join(", ") : "Already in order";
}

export function resetReaddCounts(group: GroupConfig, userIds?: readonly string[]): void {
    if (!userIds?.length) {
        GctrapStore.getState().upsertGroup({ ...group, readds: {} });
        givenUp.delete(group.id);
        return;
    }

    const readds = { ...group.readds };
    for (const id of userIds) {
        delete readds[id];
        forgive(group.id, id);
    }
    GctrapStore.getState().upsertGroup({ ...group, readds });

    const list = givenUp.get(group.id);
    if (list) for (const id of userIds) list.delete(id);
}

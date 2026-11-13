/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { ApplicationCommandIndexStore, AuthenticationStore, ChannelStore, FluxDispatcher, RestAPI, SnowflakeUtils } from "@webpack/common";

const DISBOARD_APP_ID = "302050872383242240";
const BUMP_COMMAND_NAME = "bump";
const BUMP_INTERVAL_MS = 120 * 60 * 1000;
const MIN_BETWEEN_SENDS_MS = 2_000;
const MAX_BETWEEN_SENDS_MS = 5_000;
const SCAN_INTERVAL_MS = 15_000;

const logger = new Logger("AutoBump");

const settings = definePluginSettings({
    channelIds: {
        type: OptionType.STRING,
        description: "Channel IDs to auto bump in (comma, space, or newline separated).",
        default: "",
        placeholder: "123456789012345678, 987654321098765432"
    }
});

let running = false;
let scanTimer: NodeJS.Timeout | null = null;
let sendQueue: string[] = [];
let queuedChannels = new Set<string>();
let nextAllowedAt = new Map<string, number>();
let quarantinedChannels = new Set<string>();
let failureCounts = new Map<string, number>();
let queueWorkerPromise: Promise<void> | null = null;

function randomInt(min: number, max: number) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function wait(ms: number) {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

function requestCommandIndexRefresh(channelId: string) {
    FluxDispatcher.dispatch({
        type: "APPLICATION_COMMAND_INDEX_FETCH_REQUEST",
        target: { type: "channel", channelId }
    });

    const guildId = ChannelStore.getChannel(channelId)?.guild_id;
    if (guildId) {
        FluxDispatcher.dispatch({
            type: "APPLICATION_COMMAND_INDEX_FETCH_REQUEST",
            target: { type: "guild", guildId }
        });
    }

    FluxDispatcher.dispatch({
        type: "APPLICATION_COMMAND_INDEX_FETCH_REQUEST",
        target: { type: "application", applicationId: DISBOARD_APP_ID }
    });
}

function parseChannelIds(raw: string): string[] {
    if (!raw?.trim()) return [];

    const unique = new Set<string>();
    for (const token of raw.split(/[\s,]+/g)) {
        const id = token.trim();
        if (!id) continue;
        if (!/^\d{17,20}$/.test(id)) continue;
        unique.add(id);
    }

    return [...unique];
}

function cleanupStateForRemovedChannels(validIds: Set<string>) {
    for (const channelId of [...nextAllowedAt.keys()]) {
        if (!validIds.has(channelId)) {
            nextAllowedAt.delete(channelId);
        }
    }
    for (const channelId of [...quarantinedChannels]) {
        if (!validIds.has(channelId)) {
            quarantinedChannels.delete(channelId);
        }
    }
    for (const channelId of [...failureCounts.keys()]) {
        if (!validIds.has(channelId)) {
            failureCounts.delete(channelId);
        }
    }

    sendQueue = sendQueue.filter(id => validIds.has(id) && !quarantinedChannels.has(id));
    queuedChannels = new Set(sendQueue);
}

function enqueueChannel(channelId: string) {
    if (queuedChannels.has(channelId) || quarantinedChannels.has(channelId)) return;
    sendQueue.push(channelId);
    queuedChannels.add(channelId);
}

async function processQueue() {
    if (queueWorkerPromise) return;

    queueWorkerPromise = (async () => {
        while (running && sendQueue.length > 0) {
            const channelId = sendQueue.shift();
            if (!channelId) continue;
            queuedChannels.delete(channelId);
            if (quarantinedChannels.has(channelId)) continue;

            const channel = ChannelStore.getChannel(channelId);
            if (!channel) {
                const misses = (failureCounts.get(channelId) ?? 0) + 1;
                failureCounts.set(channelId, misses);
                if (misses >= 5) {
                    quarantinedChannels.add(channelId);
                    nextAllowedAt.delete(channelId);
                    logger.warn(`Quarantining unknown/inaccessible channel ${channelId} after ${misses} checks`);
                } else {
                    const backoffMs = Math.min(BUMP_INTERVAL_MS, 60_000 * Math.pow(2, misses - 1));
                    logger.warn(`Skipping unknown channel ${channelId} (retrying in ${Math.round(backoffMs / 1000)}s)`);
                    nextAllowedAt.set(channelId, Date.now() + backoffMs);
                }
                continue;
            }

            try {
                const sent = await executeBumpCommand(channelId);
                if (!running) break;
                if (sent) {
                    failureCounts.delete(channelId);
                    nextAllowedAt.set(channelId, Date.now() + BUMP_INTERVAL_MS);
                    logger.info(`Sent /${BUMP_COMMAND_NAME} in #${channel.name ?? channelId}`);
                }
            } catch (error: any) {
                if (!running) break;
                const status = error?.status ?? error?.httpStatus;
                const failures = (failureCounts.get(channelId) ?? 0) + 1;
                failureCounts.set(channelId, failures);

                if (status === 403 || status === 404 || error?.quarantine) {
                    quarantinedChannels.add(channelId);
                    nextAllowedAt.delete(channelId);
                    logger.warn(`Quarantining channel ${channelId} (${status ? `HTTP ${status}` : error?.message})`);
                } else if (status === 429) {
                    const retryAfterSec = Number(error?.body?.retry_after);
                    const retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 5_000;
                    const expBackoffMs = Math.min(BUMP_INTERVAL_MS, Math.max(retryAfterMs, 5_000) * Math.pow(2, failures - 1));
                    nextAllowedAt.set(channelId, Date.now() + expBackoffMs);
                    logger.warn(`Rate limited (429) in ${channelId}; backing off for ${Math.round(expBackoffMs / 1000)}s`);
                    await wait(Math.min(retryAfterMs + 250, 30_000));
                    continue;
                } else {
                    const backoffMs = Math.min(BUMP_INTERVAL_MS, 60_000 * Math.pow(2, failures - 1));
                    logger.error(`Failed to send /${BUMP_COMMAND_NAME} in ${channelId}; retrying in ${Math.round(backoffMs / 1000)}s`, error);
                    nextAllowedAt.set(channelId, Date.now() + backoffMs);
                }
            }

            if (!running || sendQueue.length <= 0) continue;
            await wait(randomInt(MIN_BETWEEN_SENDS_MS, MAX_BETWEEN_SENDS_MS));
        }
    })().finally(() => {
        queueWorkerPromise = null;
    });
}

function scheduleDueChannels() {
    const channels = parseChannelIds(settings.store.channelIds);
    const validIds = new Set(channels);

    cleanupStateForRemovedChannels(validIds);

    const now = Date.now();
    for (const channelId of channels) {
        if (quarantinedChannels.has(channelId)) continue;
        const dueAt = nextAllowedAt.get(channelId) ?? 0;
        if (dueAt <= now) {
            enqueueChannel(channelId);
        }
    }

    void processQueue();
}

function findBumpCommand(channelId: string) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return null;

    const result = ApplicationCommandIndexStore.query(
        { type: "channel", channel },
        {
            commandTypes: [1],
            text: BUMP_COMMAND_NAME,
            builtIns: "deny",
            applicationCommands: true
        },
        {
            allowFetch: true,
            allowApplicationState: true
        }
    );

    if (!result?.commands?.length) return null;

    return result.commands.find(cmd =>
        cmd.applicationId === DISBOARD_APP_ID
        && (cmd.untranslatedName?.toLowerCase?.() === BUMP_COMMAND_NAME || cmd.displayName?.toLowerCase?.() === BUMP_COMMAND_NAME)
    ) ?? null;
}

async function executeBumpCommand(channelId: string): Promise<boolean> {
    if (!running) return false;

    let command = findBumpCommand(channelId);
    if (!command) {
        requestCommandIndexRefresh(channelId);

        // Discord can take a moment to populate command indexes.
        for (let attempt = 0; attempt < 4 && !command && running; attempt++) {
            await wait(750);
            if (!running) return false;
            command = findBumpCommand(channelId);
        }
    }

    if (!running) return false;

    if (!command) {
        const err = new Error(`Could not find DISBOARD /bump command (${DISBOARD_APP_ID}) after refreshing command index.`);
        (err as any).quarantine = true;
        throw err;
    }

    const appCommandId = command.rootCommand?.id ?? command.id;
    const appCommandVersion = command.rootCommand?.version ?? command.version;
    if (!appCommandId || !appCommandVersion) {
        const err = new Error("Missing command id/version for /bump.");
        (err as any).quarantine = true;
        throw err;
    }

    const subCommandPath = command.subCommandPath?.map(opt => ({ type: opt.type, name: opt.name })) ?? [];
    const options = subCommandPath.length ? [{ type: 1, name: subCommandPath[0].name, options: [] }] : [];

    const sessionId = AuthenticationStore.getSessionId?.();
    if (!sessionId) throw new Error("Missing Discord session id for interaction.");

    const payload = {
        type: 2,
        application_id: command.applicationId,
        guild_id: ChannelStore.getChannel(channelId)?.guild_id ?? null,
        channel_id: channelId,
        session_id: sessionId,
        nonce: SnowflakeUtils.fromTimestamp(Date.now()),
        data: {
            version: appCommandVersion,
            id: appCommandId,
            name: command.rootCommand?.name ?? command.untranslatedName ?? BUMP_COMMAND_NAME,
            type: 1,
            options,
            application_command: {
                id: appCommandId,
                type: 1,
                application_id: command.applicationId,
                version: appCommandVersion,
                name: command.rootCommand?.name ?? command.untranslatedName ?? BUMP_COMMAND_NAME,
                description: command.rootCommand?.description ?? command.untranslatedDescription ?? ""
            }
        }
    };

    if (!running) return false;

    await RestAPI.post({
        url: "/interactions",
        body: payload
    });
    return true;
}

export default definePlugin({
    id: "AutoBump",
    name: "AutoBump",
    aliases: ["AutoBumpSelf"],
    description: "Automatically sends DISBOARD /bump on a timer. This is considered selfbot behavior and can get you banned.",
    tags: ["Servers", "Utility"],
    authors: [TestcordDevs.x2b],
    settings,

    start() {
        running = true;
        sendQueue = [];
        queuedChannels = new Set();
        nextAllowedAt = new Map();
        quarantinedChannels = new Set();
        failureCounts = new Map();

        scheduleDueChannels();
        scanTimer = setInterval(scheduleDueChannels, SCAN_INTERVAL_MS);
        logger.info("AutoBump started");
    },

    stop() {
        running = false;

        if (scanTimer) {
            clearInterval(scanTimer);
            scanTimer = null;
        }

        sendQueue = [];
        queuedChannels.clear();
        nextAllowedAt.clear();
        quarantinedChannels.clear();
        failureCounts.clear();
        logger.info("AutoBump stopped");
    }
});

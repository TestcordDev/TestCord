/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

const repo = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, repo), "utf8");

function load<T>(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const module = { exports: {} };
    vm.runInNewContext(transformSync(source(path), { loader: path.endsWith(".tsx") ? "tsx" : "ts", format: "cjs" }).code, {
        ...globals, module, exports: module.exports,
        setTimeout, clearTimeout, setInterval, clearInterval,
        require(id: string) {
            assert.ok(id in imports, `Unexpected import ${id}`);
            return imports[id];
        }
    });
    return module.exports as T;
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function stripUncloneable(value: any, seen = new WeakSet<object>()) {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) {
            if (typeof value[i] === "function" || typeof value[i] === "symbol") value.splice(i, 1);
            else stripUncloneable(value[i], seen);
        }
        return;
    }
    for (const key of Object.keys(value)) {
        const item = value[key];
        if (typeof item === "function" || typeof item === "symbol") delete value[key];
        else stripUncloneable(item, seen);
    }
}

function loggerHarness() {
    const records: any[] = [];
    const settingsStore: Record<string, any> = {
        saveEdits: true,
        saveDeletes: true,
        saveImages: false,
        preserveRemovedEmbeds: true,
        preserveRemovedAttachments: true,
        saveGhostPings: true,
        notifyGhostPings: false,
        memoryCacheLimit: 500,
        maxEditHistory: 50,
        batchDelayMs: 250,
        whitelistedIds: "",
        blacklistedIds: "",
        ignoreBots: false,
        ignoreWebhooks: false,
        ignoreSelf: false,
        alwaysLogDirectMessages: true,
        alwaysLogCurrentChannel: false,
        ignoreMutedGuilds: false,
        ignoreMutedCategories: false,
        ignoreMutedChannels: false,
        cacheMessagesFromServers: true,
        maintenanceIntervalMinutes: 60
    };
    const utils = load<any>("src/testcordplugins/messageLoggerTestcord/utils.ts", {
        "@utils/css": { classNameFactory: () => () => "" }
    });
    const types = load<any>("src/testcordplugins/messageLoggerTestcord/types.ts", {});
    const mirrorIndex = load<any>("src/testcordplugins/messageLoggerTestcord/mirrorIndex.ts", {});
    const engine = load<any>("src/testcordplugins/messageLoggerTestcord/engine.ts", {
        "@api/DataStore": { get: async () => undefined, set: async () => undefined },
        "@api/Notifications": { showNotification() { } },
        "@utils/Logger": { Logger: class { info() { } warn() { } error() { } debug() { } } },
        "@utils/startup": { runAfterFirstRender: () => () => { } },
        "@webpack/common": {
            ChannelStore: { getChannel: () => ({ guild_id: "g1", isDM: () => false, isGroupDM: () => false }) },
            FluxDispatcher: { dispatch() { }, subscribe() { }, unsubscribe() { } },
            MessageStore: { getMessage: () => undefined },
            SelectedChannelStore: { getChannelId: () => undefined },
            UserGuildSettingsStore: { isMuted: () => false, isCategoryMuted: () => false, isChannelMuted: () => false },
            UserStore: { getCurrentUser: () => ({ id: "me" }) }
        },
        "./db": {
            applyBatch: async (batch: any[], deleted: string[]) => { records.push({ batch, deleted }); },
            clearLogs: async () => { },
            clearUnprotectedLogs: async () => { },
            getAllHistoryForChannel: async () => [],
            getChannelLogsAfter: async () => [],
            getDatabase: async () => ({}),
            getGuildLogs: async () => [],
            getLogById: async () => undefined,
            repairEditedRecords: async () => 0,
            runMaintenance: async () => { },
            stripUncloneable
        },
        "./mirrorIndex": mirrorIndex,
        "./render": { invalidateMessageClassCache() { } },
        "./saveImage": { ensureAttachmentSaved: async () => { }, pruneSavedAttachments: async () => { } },
        "./settings": { settings: { store: settingsStore } },
        "./types": types,
        "./utils": utils
    }, { IS_WEB: false });
    return { engine, records, settingsStore };
}

test("MESSAGE_UPDATE preserves edit data and reuses immutable history revisions", async () => {
    const { engine, records } = loggerHarness();
    engine.startEngine();
    try {
        const id = "123456789012345678";
        const channelId = "987654321098765432";
        const legacyRevision = {
            content: "v0",
            timestamp: "2026-01-01T00:00:00.000Z",
            embeds: [{ title: "legacy", description: "kept", helper() { } }],
            id,
            channel_id: channelId
        };
        const seeded = {
            id,
            channel_id: channelId,
            guild_id: "g1",
            content: "v1",
            timestamp: "2026-01-01T00:00:01.000Z",
            edited_timestamp: "2026-01-01T00:00:05.000Z",
            embeds: [{ title: "embed1", description: "one" }],
            attachments: [],
            mentions: [],
            author: { id: "author1", username: "bot" },
            flags: 0,
            editHistory: [legacyRevision]
        };
        engine.cacheChannelMessages([{ message_id: id, channel_id: channelId, status: "EDITED", message: seeded }]);

        await engine.handleMessageUpdate({
            guildId: "g1",
            message: {
                id,
                channel_id: channelId,
                content: "v2",
                edited_timestamp: "2026-01-01T00:00:10.000Z",
                embeds: [{ title: "embed2", description: "two" }],
                attachments: [],
                components: [{ type: 1, components: [{ type: 2, label: "button" }] }]
            }
        });

        const first = engine.getCachedLoggedMessage(id);
        assert.equal(first.content, "v2");
        assert.deepEqual(plain(first.embeds), [{ title: "embed2", description: "two" }]);
        assert.notEqual(first.embeds[0], undefined);
        assert.equal(first.editHistory.length, 2);

        const cleanedLegacy = first.editHistory[0];
        assert.notEqual(cleanedLegacy, legacyRevision, "legacy revision is cloned once before storing");
        assert.equal(cleanedLegacy.content, "v0");
        assert.equal(cleanedLegacy.embeds[0].title, "legacy");
        assert.equal("helper" in cleanedLegacy.embeds[0], false, "uncloneable nested function is stripped");
        assert.equal(legacyRevision.embeds[0].title, "legacy");

        const revisionOfV1 = first.editHistory[1];
        assert.equal(revisionOfV1.content, "v1");
        assert.deepEqual(plain(revisionOfV1.embeds), [{ title: "embed1", description: "one" }]);
        assert.notEqual(revisionOfV1.embeds[0], seeded.embeds[0], "revision owns its embed copy");

        await engine.flushQueuedLogs();
        assert.equal(records.length, 1);
        assert.equal(records[0].batch.length, 1);
        assert.equal(records[0].batch[0].status, "EDITED");
        assert.equal(records[0].batch[0].message.content, "v2");
        assert.deepEqual(plain(records[0].batch[0].message.editHistory.map((r: any) => r.content)), ["v0", "v1"]);

        await engine.handleMessageUpdate({
            guildId: "g1",
            message: {
                id,
                channel_id: channelId,
                content: "v3",
                edited_timestamp: "2026-01-01T00:00:20.000Z",
                embeds: [{ title: "embed3" }],
                attachments: []
            }
        });

        const second = engine.getCachedLoggedMessage(id);
        assert.equal(second.content, "v3");
        assert.equal(second.editHistory.length, 3);
        assert.equal(second.editHistory[0], cleanedLegacy, "clean legacy revision is reused on later edits");
        assert.equal(second.editHistory[1], revisionOfV1, "previous revision is not deep-cloned again");
        assert.equal(second.editHistory[2].content, "v2");
        assert.deepEqual(plain(second.editHistory[2].embeds), [{ title: "embed2", description: "two" }]);
        assert.equal(second.components?.[0]?.components?.[0]?.label, "button", "incoming components are kept");

        await engine.flushQueuedLogs();
        assert.equal(records.length, 2);
        const latest = records[1].batch[0].message;
        assert.equal(latest.content, "v3");
        assert.deepEqual(plain(latest.editHistory.map((r: any) => r.content)), ["v0", "v1", "v2"]);
        assert.equal(latest.editHistory[1].embeds[0].description, "one");
    } finally {
        engine.stopEngine();
    }
});

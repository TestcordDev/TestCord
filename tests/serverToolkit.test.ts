/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import type { CopyOptions } from "../src/testcordplugins/ServerToolkit/copy/engine";
import { clearImported, FileResolver, listImported, parseExportFile, putImported } from "../src/testcordplugins/ServerToolkit/messages/importer";

function load<T>(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(`../src/testcordplugins/ServerToolkit/${file}.ts`, import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: "ts", format: "cjs" });
    const module = { exports: {} };
    runInNewContext(code, {
        ...globals,
        module,
        exports: module.exports,
        require(key: string) {
            if (!(key in dependencies)) throw new Error(`Unexpected dependency: ${key}`);
            return dependencies[key];
        },
    });
    return module.exports as T;
}

interface Request {
    url: string;
    body?: object;
    query?: Record<string, string>;
    rejectWithError?: boolean;
}

const endpoint = {
    GUILDS: "/guilds",
    GUILD: (id: string) => `/guilds/${id}`,
    GUILD_ROLES: (id: string) => `/guilds/${id}/roles`,
    GUILD_ROLE: (id: string, role: string) => `/guilds/${id}/roles/${role}`,
    GUILD_CHANNELS: (id: string) => `/guilds/${id}/channels`,
    CHANNEL: (id: string) => `/channels/${id}`,
    MESSAGES: (id: string) => `/channels/${id}/messages`,
};

function setupCopy({ icon = false, succeed = true }: { icon?: boolean; succeed?: boolean; } = {}) {
    const requests: Array<{ method: string; url: string; body?: object; }> = [];
    const downloads: string[] = [];
    function request(method: string, response: (request: Request) => unknown = () => ({})) {
        return async (req: Request) => {
            assert.equal(req.rejectWithError, true);
            requests.push({ method, url: req.url, body: req.body && JSON.parse(JSON.stringify(req.body)) });
            return { body: response(req) };
        };
    }
    const RestAPI = {
        get: request("get", () => [{ id: "default-channel", type: 0 }]),
        post: request("post", ({ url }) => {
            if (url === "/guilds") return { id: "new", name: "Destination" };
            if (url === "/guilds/new/roles") return { id: "new-role" };
            if (!succeed) throw new Error("Channel creation rejected");
            return { id: "new-channel" };
        }),
        patch: request("patch"),
        del: request("del"),
    };
    const { discordRest } = load<typeof import("../src/testcordplugins/ServerToolkit/requests")>("requests", { "@webpack/common": { RestAPI } });
    const source = { id: "src", name: "Source", ownerId: "me", features: new Set(), preferredLocale: "en-US" } as CopyOptions["source"];
    const channel = { id: "source-channel", name: "general", type: 0, permissionOverwrites: {
        src: { id: "src", type: 0, allow: 1n, deny: 0n },
        role: { id: "role", type: 0, allow: 0n, deny: 2n },
    } };
    const { runCopy } = load<typeof import("../src/testcordplugins/ServerToolkit/copy/engine")>("copy/engine", {
        "@plugins/expressionManager/stickers": {},
        "@utils/misc": { sleep: async () => {} },
        "@vencord/discord-types/enums": {
            ChannelType: { GUILD_TEXT: 0, GUILD_CATEGORY: 4 },
            PermissionOverwriteType: { ROLE: 0, MEMBER: 1 },
        },
        "@webpack/common": {
            ChannelStore: { getMutableGuildChannelsForGuild: () => ({ channel }) },
            Constants: { Endpoints: endpoint },
            GuildRoleStore: { getSortedRoles: () => [{ id: "src", permissions: 17n }, { id: "role", name: "Role", position: 1, permissions: 8193n }] },
            GuildStore: { getGuild: (id: string) => id === "src" ? source : { id, name: "Destination", ownerId: "me", features: new Set() } },
            IconUtils: { getGuildIconURL: () => icon ? "https://cdn.discordapp.com/icon.webp?size=128&animated=true" : null },
            PermissionsBits: { VIEW_CHANNEL: 1n },
            PermissionStore: { can: () => true },
            UserStore: { getCurrentUser: () => ({ id: "me" }) },
        },
        "../download": {},
        "../requests": { discordRest },
    }, { URL, fetch: async (url: string) => { downloads.push(url); return new Response(null, { status: 404 }); } });
    const logs: Array<{ text: string; level?: string; }> = [];
    const opts: CopyOptions = {
        source,
        target: { kind: "new", name: "Destination" },
        include: { roles: true, channels: true, serverSettings: false, emojis: false, stickers: false, webhooks: false, ownNickname: false, otherNicknames: false, bots: false },
        wipe: { roles: false, channels: false, emojis: false, stickers: false },
        limits: { emojis: 0, stickers: 0, nicknames: 5 },
        signal: new AbortController().signal,
        onLog: (text, level) => logs.push({ text, level }),
    };
    return { runCopy, opts, requests, logs, downloads };
}

test("duplication serializes Discord permission bits and maps role overrides before replacing defaults", async () => {
    const { runCopy, opts, requests } = setupCopy();
    await runCopy(opts);
    assert.deepEqual(requests.find(r => r.url === "/guilds/new/roles/new" && r.method === "patch")?.body, { permissions: "17" });
    assert.deepEqual(requests.find(r => r.url === "/guilds/new/roles" && r.method === "post")?.body, { name: "Role", permissions: "8193" });
    const create = requests.findIndex(r => r.url === "/guilds/new/channels" && r.method === "post");
    assert.deepEqual(requests[create].body, {
        name: "general", type: 0, permission_overwrites: [
            { id: "new", type: 0, allow: "1", deny: "0" }, { id: "new-role", type: 0, allow: "0", deny: "2" },
        ],
    });
    assert.ok(requests.findIndex(r => r.method === "del") > create);
});

test("duplication leaves a new server's default channels if replacement channels fail or their roles were not copied", async () => {
    const failed = setupCopy({ succeed: false });
    await failed.runCopy(failed.opts);
    assert.equal(failed.requests.some(r => r.method === "del"), false);
    assert.match(failed.logs.at(-1)?.text ?? "", /finished with 1 warning/);
    const noRoles = setupCopy();
    noRoles.opts.include.roles = false;
    await noRoles.runCopy(noRoles.opts);
    assert.equal(noRoles.requests.some(r => r.method === "post" && r.url.endsWith("/channels")), false);
    assert.match(noRoles.logs.find(line => line.level === "warning")?.text ?? "", /required for its permission overrides/);
});

test("duplication rejects its source as a destination and does not clear an existing icon after a failed download", async () => {
    const { runCopy, opts, requests, logs, downloads } = setupCopy({ icon: true });
    await assert.rejects(runCopy({ ...opts, target: { kind: "existing", guildId: "src" }, wipe: { ...opts.wipe, channels: true } }), /different server/);
    assert.equal(requests.length, 0);
    await runCopy({ ...opts, target: { kind: "existing", guildId: "tgt", name: "Renamed" }, include: { ...opts.include, channels: false, roles: false, serverSettings: true } });
    assert.deepEqual(downloads, ["https://cdn.discordapp.com/icon.png?size=128"]);
    assert.deepEqual(requests[0].body, { name: "Renamed" });
    assert.match(logs.find(line => line.level === "warning")?.text ?? "", /server icon/);
});

function setupMessages() {
    const data = new Map<string, unknown>();
    const sent: unknown[] = [];
    const sourceMessages = ["one", "two", "three"].map((content, index) => ({ id: String(index + 1), content, author: { username: "Source user" } }));
    const behaviour: { fail?: string; afterPost?: () => void; } = {};
    const engine = load<typeof import("../src/testcordplugins/ServerToolkit/messages/engine")>("messages/engine", {
        "@api/DataStore": {
            get: async (key: string) => structuredClone(data.get(key)),
            set: async (key: string, value: unknown) => data.set(key, structuredClone(value)),
            del: async (key: string) => data.delete(key),
        },
        "@plugins/expressionManager/stickers": {},
        "@utils/misc": { sleep: async () => {} },
        "@vencord/discord-types/enums": { StickerFormatType: {} },
        "@webpack/common": {
            ChannelStore: { getChannel: (id: string) => ({ id, type: 0, guild_id: id === "from" ? "src" : "tgt" }) },
            Constants: { Endpoints: endpoint },
            GuildRoleStore: { getRolesSnapshot: () => ({}) },
            GuildStore: { getGuild: (id: string) => ({ name: id }) },
            PermissionsBits: { VIEW_CHANNEL: 1n, READ_MESSAGE_HISTORY: 2n, SEND_MESSAGES: 4n },
            PermissionStore: { can: () => true },
            Toasts: { Type: {}, show() {}, genId() {} },
        },
        "../download": {},
        "../requests": { discordRest: {
            get: async ({ query }: Request) => ({ body: sourceMessages.filter(m => Number(m.id) > Number(query?.after)) }),
            post: async ({ body }: { body: { content: string; }; }) => {
                const content = body.content.split("\n").at(-1);
                if (content === behaviour.fail) throw new Error("Message rejected");
                sent.push(content);
                behaviour.afterPost?.();
                return { body: { id: String(10 + sent.length), channel_id: "to" } };
            },
        } },
        "../settings": { settings: { store: { sendMode: "plain", delayMs: 250 } }, getMirrorPairs: () => [], logger: {} },
        "./importer": {},
    }, { AbortController, Date: class extends Date { static now = (() => { let time = 0; return () => time += 1000; })(); } });
    const config = { srcGuildId: "src", tgtGuildId: "tgt", rows: [{ id: "from", targetId: "to", name: "General", type: 0, include: true }] };
    return { engine, config, behaviour, sent, data, sourceMessages };
}

test("cloning stops at the failed message, then resumes without skipping or duplicating the successful prefix", async () => {
    const { engine, config, behaviour, sent } = setupMessages();
    behaviour.fail = "two";
    await engine.runner.start(config);
    assert.deepEqual(sent, ["one"]);
    assert.equal((await engine.loadProgress("src", "tgt")).channels.from.lastId, "1");
    behaviour.fail = undefined;
    await engine.runner.start(config);
    assert.deepEqual(sent, ["one", "two", "three"]);
    assert.equal((await engine.loadProgress("src", "tgt")).channels.from.done, true);
});

test("stopping just after a successful post still saves its checkpoint", async () => {
    const { engine, config, behaviour, sent } = setupMessages();
    behaviour.afterPost = () => engine.runner.stop();
    await engine.runner.start(config);
    assert.deepEqual(sent, ["one"]);
    assert.equal((await engine.loadProgress("src", "tgt")).channels.from.lastId, "1");
    behaviour.afterPost = undefined;
    await engine.runner.start(config);
    assert.deepEqual(sent, ["one", "two", "three"]);
});

test("resuming a split message only sends the missing parts", async () => {
    const { engine, config, behaviour, sent, sourceMessages } = setupMessages();
    const content = "x".repeat(2100);
    sourceMessages.splice(1);
    sourceMessages[0].content = content;
    behaviour.afterPost = () => engine.runner.stop();
    await engine.runner.start(config);
    assert.equal(sent.length, 1);
    assert.equal((await engine.loadProgress("src", "tgt")).channels.from.pending?.next, 1);
    behaviour.afterPost = undefined;
    await engine.runner.start(config);
    assert.equal(sent.length, 2);
    assert.equal(sent.join(""), content);
    const progress = (await engine.loadProgress("src", "tgt")).channels.from;
    assert.equal(progress.pending, undefined);
    assert.equal(progress.lastId, "1");
});

test("resetting selected import files preserves other files and live clone progress, and strips stored webhook tokens", async () => {
    const { engine, data } = setupMessages();
    const channel = { targetId: "to", lastId: "1", sent: 1, done: true, webhook: { id: "shared", token: "old-token" }, threads: {} };
    data.set(engine.progressKey("src", "tgt"), { channels: { from: channel } });
    data.set(engine.progressKey("import:src", "tgt"), { channels: { from: channel, other: channel } });
    await engine.runner.reset("import:src", "tgt", new Set(["from"]));
    assert.deepEqual(Object.keys((await engine.loadProgress("import:src", "tgt")).channels), ["other"]);
    assert.equal((await engine.loadProgress("src", "tgt")).channels.from.lastId, "1");
    assert.deepEqual((await engine.loadProgress("src", "tgt")).channels.from.webhook, { id: "shared" });
    assert.doesNotMatch(JSON.stringify([...data]), /old-token/);
});

test("Live Clone rejects cycles in new and saved pairings", () => {
    const { settings, setMirrorPair, getMirrorPairs } = load<typeof import("../src/testcordplugins/ServerToolkit/settings")>("settings", {
        "@api/Settings": { definePluginSettings: () => ({ store: { mirrorPairs: "[]" } }) },
        "@utils/Logger": { Logger: class {} },
        "@utils/types": { OptionType: {} },
    });
    assert.equal(setMirrorPair("A", "B", true), true);
    assert.equal(setMirrorPair("B", "C", true), true);
    assert.equal(setMirrorPair("C", "A", true), false);
    assert.equal(setMirrorPair("C", "C", true), false);
    const pairs = [{ src: "A", tgt: "B" }, { src: "B", tgt: "C" }];
    assert.equal(JSON.stringify(getMirrorPairs()), JSON.stringify(pairs));
    settings.store.mirrorPairs = JSON.stringify([...pairs, { src: "C", tgt: "A" }]);
    assert.equal(JSON.stringify(getMirrorPairs()), JSON.stringify(pairs));
});

test("partitioned JSON imports retain existing emoji markup, attachments and cross-file replies", async () => {
    clearImported();
    const parse = (messages: object[]) => parseExportFile(new File([JSON.stringify({
        guild: { id: "123" }, channel: { id: "456", type: 11, parentName: "posts" }, messages,
    })], "part.json"), new FileResolver([]));
    const first = { id: "1", type: 0, content: "<:test:998> :test:", inlineEmojis: [{ id: "998", name: "test" }],
        attachments: [{ fileName: "demo.txt", sizeBytes: 42 }], stickers: [{ id: "55", name: "Wave", formatType: 4 }] };
    putImported(await parse([{ id: "2", type: "Reply", reference: { messageId: "1" } }]));
    putImported(await parse([first, first]));
    const [result] = listImported();
    assert.equal(result.categoryName, "posts");
    assert.equal(result.isThread, true);
    assert.deepEqual(result.messages.map(m => m.id), ["1", "2"]);
    assert.equal(result.messages[0].content, "<:test:998> <:test:998>");
    assert.equal(result.messages[0].attachments[0].size, 42);
    assert.equal(result.messages[0].sticker_items[0].format_type, 4);
    assert.equal(result.messages[1].referenced_message, result.messages[0]);
    clearImported();
});

test("import only uses an unambiguous local attachment and accepts literal percent signs in CSV filenames", async () => {
    const file = (relativePath: string) => Object.assign(new File(["demo"], "demo.txt"), { webkitRelativePath: relativePath });
    const a = file("export/first_Files/demo.txt");
    const b = file("export/second_Files/demo.txt");
    const resolver = new FileResolver([a, b]);
    assert.equal(resolver.resolve("demo.txt"), null);
    assert.equal(resolver.resolve("./second_Files/demo.txt"), b);
    assert.equal(resolver.resolve("//example.org/second_Files/demo.txt"), null);
    const csv = new File(["AuthorID,Author,Date,Content,Attachments,Reactions\n1,User,2026-01-10T12:00:00.000Z,hello,https://example.org/100%.png,"], "sample.csv");
    const imported = await parseExportFile(csv, resolver);
    assert.equal(imported.messages[0].attachments[0].filename, "100%.png");
});

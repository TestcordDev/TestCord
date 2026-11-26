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

interface TestUser {
    username: string;
    getAvatarURL(): string;
}

interface TestNotification {
    body: string;
    icon?: string;
    onClick(): void;
}

interface TestReaction {
    type: string;
    userId: string;
    messageId: string;
    channelId: string;
    guildId?: string;
    emoji: { name: string; };
}

interface TestPlugin {
    flux: { MESSAGE_REACTION_ADD(event: TestReaction): void; };
    stop(): void;
}

function harness() {
    const notifications: TestNotification[] = [];
    const timers = new Map<number, () => void>();
    const users = new Map<string, TestUser>();
    const routes: string[] = [];
    let timerId = 0;
    const mocks: Record<string, unknown> = {
        "@api/Notifications": { showNotification: (notification: TestNotification) => notifications.push(notification) },
        "@api/Settings": { definePluginSettings: () => ({ store: { delay: 15, ignoreSelf: true } }) },
        "@utils/constants": { TestcordDevs: { x2b: {} } },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {} },
        "@webpack/common": {
            UserStore: { getCurrentUser: () => ({ id: "self" }), getUser: (id: string) => users.get(id) },
            MessageStore: { getMessage: () => ({ author: { id: "self" } }) },
            ChannelStore: { hasChannel: () => true },
            NavigationRouter: { transitionTo: (route: string) => routes.push(route) }
        }
    };
    const module = { exports: {} as { default: TestPlugin; } };
    const source = readFileSync(new URL("../src/testcordplugins/ReactionTracker/notifications.tsx", import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports,
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        },
        setTimeout(callback: () => void) { timers.set(++timerId, callback); return timerId; },
        clearTimeout(id: number) { timers.delete(id); }
    });
    return {
        notifications, timers, users, routes, plugin: module.exports.default,
        react(userId = "uncached", name = "wave") {
            module.exports.default.flux.MESSAGE_REACTION_ADD({ type: "MESSAGE_REACTION_ADD", userId, messageId: "message", channelId: "channel", emoji: { name } });
        },
        flush() {
            for (const [id, callback] of timers) {
                timers.delete(id);
                callback();
            }
        }
    };
}

test("an uncached reactor produces a notification without crashing", () => {
    const h = harness();
    h.react();
    assert.doesNotThrow(h.flush);
    assert.equal(h.notifications[0].body, "Someone reacted with wave to your message");
    assert.equal(h.notifications[0].icon, undefined);
    h.notifications[0].onClick();
    assert.deepEqual(h.routes, ["/channels/@me/channel"]);
    h.react();
    h.flush();
    assert.equal(h.notifications[1].body, h.notifications[0].body);
});

test("batched reactions still count uncached users and do not dereference their avatars", () => {
    const h = harness();
    h.react("first");
    h.react("second");
    assert.equal(h.timers.size, 1);
    assert.doesNotThrow(h.flush);
    assert.equal(h.notifications[0].body, "You received 2 reactions of wave");
    assert.equal(h.notifications[0].icon, undefined);
});

test("the notification reads the latest user from the store when the timer fires", () => {
    const h = harness();
    h.react("reactor");
    h.users.set("reactor", { username: "Hydrated", getAvatarURL: () => "avatar" });
    h.flush();
    assert.equal(h.notifications[0].body, "Hydrated reacted with wave to your message");
    assert.equal(h.notifications[0].icon, "avatar");
    h.react("reactor");
    h.users.delete("reactor");
    assert.doesNotThrow(h.flush);
    assert.equal(h.notifications[1].icon, undefined);
});

test("stopping clears the timer and pending reactions, and self reactions are ignored", () => {
    const h = harness();
    h.react("self");
    assert.equal(h.timers.size, 0);
    h.react();
    h.plugin.stop();
    assert.equal(h.timers.size, 0);
    h.flush();
    assert.equal(h.notifications.length, 0);
    h.react();
    h.flush();
    assert.equal(h.notifications[0].body, "Someone reacted with wave to your message");
});

test("custom emoji names cannot collide with object prototype properties", () => {
    const h = harness();
    h.react("uncached", "__proto__");
    h.flush();
    assert.equal(h.notifications[0].body, "Someone reacted with __proto__ to your message");
});

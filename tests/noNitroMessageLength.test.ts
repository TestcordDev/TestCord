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

import { splitMessage } from "../src/equicordplugins/splitLargeMessages/splitMessage";
import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";

interface TestUser {
    id: string;
    premiumType: number;
}

interface Replacement {
    match: RegExp;
    replace: string;
}

interface TestPlugin {
    patches: Array<{ find: string; replacement: Replacement | Replacement[]; }>;
    canUseIncreasedMessageLength(user: TestUser | null | undefined, original: boolean): boolean;
}

interface SplitPlugin {
    onBeforeMessageSend(channelId: string, message: { content: string; }): Promise<{ cancel: boolean; } | undefined>;
}

function evaluate<T>(path: string, mocks: Record<string, unknown>): T {
    const module = { exports: {} as { default: T; } };
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "ts", format: "cjs" }).code, {
        module, exports: module.exports,
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        }
    });
    return module.exports.default;
}

function harness(actualPremiumType: number | null, premiumType = 2, override = true) {
    const user = { id: "self", premiumType };
    const sent: string[] = [];
    const common = {
        UserStore: { getCurrentUser: () => user },
        OverridePremiumTypeStore: {
            hasPremiumTypeOverride: (candidate: TestUser | null | undefined) => override && candidate?.id === user.id,
            getPremiumTypeActual: () => actualPremiumType
        },
        ChannelStore: { getChannel: () => ({ rateLimitPerUser: 0 }) },
        PermissionStore: { can: () => true },
        PermissionsBits: {},
        ComponentDispatch: { dispatchToLastSubscribed() {} }
    };
    const mocks: Record<string, unknown> = {
        "@utils/constants": { Devs: { thororen: {} }, EquicordDevs: { Reycko: {}, justjxke: {} } },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: {}, makeRange: () => [] },
        "@webpack/common": common,
        "@api/Settings": { definePluginSettings: () => ({ store: { sendDelay: 1, splitMode: "characters" } }) },
        "@utils/discord": { sendMessage: async (_channelId: string, message: { content: string; }) => { sent.push(message.content); } },
        "@utils/Logger": { Logger: class { error() {} } },
        "@utils/misc": { sleep: async () => {} },
        "./splitMessage": { splitMessage }
    };
    return {
        user, sent,
        plugin: evaluate<TestPlugin>("../src/equicordplugins/noNitroUpsell/index.ts", mocks),
        splitter: evaluate<SplitPlugin>("../src/equicordplugins/splitLargeMessages/index.ts", mocks)
    };
}

function applyPatch(plugin: TestPlugin, find: string, source: string) {
    const patch = plugin.patches.find(patch => patch.find === find);
    assert.ok(patch);
    assert.ok(source.includes(canonicalizeMatch(find)));
    assert.ok(!Array.isArray(patch.replacement));
    const match = canonicalizeMatch(patch.replacement.match);
    assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1);
    return source.replace(match, canonicalizeReplace(patch.replacement.replace, "plugin"));
}

test("Nitro spoofing does not grant increased message length to free, Classic or Basic accounts", () => {
    for (const actual of [null, 0, 1, 3]) {
        const h = harness(actual);
        assert.equal(h.plugin.canUseIncreasedMessageLength(h.user, true), false);
    }
    const fullNitro = harness(2);
    assert.equal(fullNitro.plugin.canUseIncreasedMessageLength(fullNitro.user, true), true);
});

test("unmodified accounts, other users and absent users keep Discord's original entitlement result", () => {
    const h = harness(3);
    for (const user of [undefined, null, { id: "other", premiumType: 2 }]) {
        for (const original of [false, true]) assert.equal(h.plugin.canUseIncreasedMessageLength(user, original), original);
    }
    const unmodified = harness(2, 2, false);
    assert.equal(unmodified.plugin.canUseIncreasedMessageLength(unmodified.user, false), false);
    assert.equal(unmodified.plugin.canUseIncreasedMessageLength(unmodified.user, true), true);
});

test("the ProductCatalog patch corrects only increased message length and preserves other perks", () => {
    const h = harness(3);
    const source = "function b(e){return f(r.bb.INCREASED_MESSAGE_LENGTH,e)}function v(e){return f(r.bb.INCREASED_GUILD_LIMIT,e)}";
    const patched = applyPatch(h.plugin, ".INCREASED_MESSAGE_LENGTH,", source);
    const result = runInNewContext(`${patched}; [b(user),v(user)]`, {
        plugin: h.plugin, user: h.user, f: () => true,
        r: { bb: { INCREASED_MESSAGE_LENGTH: "message", INCREASED_GUILD_LIMIT: "guild" } }
    });
    assert.equal(result[0], false);
    assert.equal(result[1], true);
});

test("oversized messages show a normal length error instead of a Nitro upsell", () => {
    const h = harness(3);
    const source = 'function validate(s,f,u){let g=f?4e3:2e3;if(s.length>g){if(f||null==u){alert(g)}else dispatch({type:"MESSAGE_LENGTH_UPSELL"});return false}return true}';
    const patched = applyPatch(h.plugin, 'type:"MESSAGE_LENGTH_UPSELL"', source);
    const alerts: number[] = [];
    let upsells = 0;
    const validate = runInNewContext(`${patched}; validate`, {
        alert: (limit: number) => alerts.push(limit), dispatch: () => upsells++
    }) as (content: string, nitro: boolean, channel: object | null) => boolean;
    assert.equal(validate("a".repeat(2000), false, {}), true);
    assert.equal(validate("a".repeat(2001), false, {}), false);
    assert.equal(validate("a".repeat(4000), true, {}), true);
    assert.equal(validate("a".repeat(4001), true, {}), false);
    assert.deepEqual(alerts, [2000, 4000]);
    assert.equal(upsells, 0);
});

test("restoring the real message limit does not restore the inline Nitro upsell", () => {
    const h = harness(3);
    const source = "function j(e){let x=f(m.A.PREMIUM_UPSELL);return i.useEffect(()=>{v.default.track(N.HAw.PREMIUM_UPSELL_VIEWED)}),T.intl.format(T.t.BNAIBU,{})}";
    const patched = applyPatch(h.plugin, "#{intl::PREMIUM_MESSAGE_LENGTH_UPSELL_TOOLTIP}", source);
    const result = runInNewContext(`${patched}; j({})`, {
        f: () => 0, m: { A: { PREMIUM_UPSELL: "upsell" } },
        i: { useEffect: () => assert.fail("Hidden upsells must not register analytics effects.") }
    });
    assert.equal(result, null);
});

test("splitting uses the real 2000 character limit even when the user is spoofed as full Nitro", async () => {
    for (const actual of [null, 0, 1, 3]) {
        const h = harness(actual);
        const content = "a".repeat(4001);
        const result = await h.splitter.onBeforeMessageSend("channel", { content });
        assert.equal(result?.cancel, true);
        assert.deepEqual(h.sent.map(part => part.length), [2000, 2000, 1]);
        assert.equal(h.sent.join(""), content);
    }
});

test("genuine full Nitro retains its 4000 character split boundary", async () => {
    const h = harness(2, 2, false);
    assert.equal(await h.splitter.onBeforeMessageSend("channel", { content: "a".repeat(4000) }), undefined);
    assert.equal(h.sent.length, 0);
    const content = "a".repeat(4001);
    await h.splitter.onBeforeMessageSend("channel", { content });
    assert.deepEqual(h.sent.map(part => part.length), [4000, 1]);
    assert.equal(h.sent.join(""), content);
});

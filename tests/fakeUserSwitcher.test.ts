/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ProfileBadge } from "@api/Badges";
import type { Activity } from "@vencord/discord-types";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";
import ts from "typescript";

import { parseFlexibleColorInt } from "../src/plugins/_api/cosmetics/cosmeticsModel";
import { cloneWithDescriptors } from "../src/utils/cloneWithDescriptors";

type Data = typeof import("../src/testcordplugins/FakeUserSwitcher/data");
type Badges = typeof import("../src/testcordplugins/FakeUserSwitcher/badges");
type Status = typeof import("../src/testcordplugins/FakeUserSwitcher/status");
type Cosmetics = typeof import("../src/testcordplugins/FakeUserSwitcher/cosmetics");
type Lazy = typeof import("../src/utils/lazy");
type UserSettingsApi = typeof import("../src/api/UserSettings");

interface TestPlugin {
    dependencies: string[];
    patches: Array<{ find: string; replacement: { match: RegExp; replace: string; } | Array<{ match: RegExp; replace: string; }>; }>;
    start(): Promise<void>;
    stop(): void;
    profileHook(id: string, profile: Record<string, unknown>): Record<string, unknown>;
    bannerHook(args: { displayProfile: { userId: string; }; }): string | undefined;
    getUsername(user: { id: string; }): string | undefined;
    handleSwitch(fn: (id: string, ...args: unknown[]) => void, id: string, ...args: unknown[]): void;
    shouldSwitchAccount(id: string, currentId?: string): boolean;
    injectFakes(users: Array<{ id: string; }>): Array<{ id: string; }>;
    wrapAvatar(fn: (user: { id: string; avatar: string; }) => string): (user: { id: string; avatar: string; }) => string;
    getAvatarDecorationURL(props: { user: { id: string; }; }): string | undefined;
    useUserAvatarDecoration(user: { id: string; }): unknown;
    onBeforeMessageSend(channelId: string, msg: { content: string; }, options: object): { cancel: boolean; } | undefined;
}

function evaluate<T>(path: string, mocks: Record<string, unknown>, globals: Record<string, unknown> = {}): T {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const module = { exports: {} as unknown };
    runInNewContext(transformSync(source, { loader: path.endsWith("tsx") ? "tsx" : "ts", format: "cjs", target: "es2023" }).code, {
        module, exports: module.exports, Date, queueMicrotask,
        setTimeout: () => 0, setInterval: () => 0, clearInterval: () => {},
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        },
        ...globals,
    });
    return module.exports as T;
}

function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

function createHarness() {
    const firstId = "100000000000000001";
    const secondId = "100000000000000002";
    const me = { id: "100000000000000000", username: "real", globalName: "Real", avatar: "real-avatar", createdAt: new Date("2018-01-01"), premiumType: 0, isUnclaimed: () => false };
    let currentUser = me;
    const users = new Map([[me.id, me], [firstId, { ...me, id: firstId, username: "first", globalName: "First" }], [secondId, { ...me, id: secondId, username: "second", globalName: "Second" }]]);
    let fetchProfile: (id: string) => Promise<Record<string, unknown>> = async () => ({ badges: [] });
    const dispatched: Array<{ type: string; }> = [];
    const registered: ProfileBadge[] = [];
    const pendingWebpack: Array<{ props: string[]; callback: (module: unknown) => void; }> = [];
    const scheduled: Array<() => void> = [];
    let guildId: string | undefined;
    let restBody: Record<string, unknown> = { categories: [] };
    const activityLists = new Map<string, Activity[]>();
    const getActivities = (id: string, _guildId?: string) => activityLists.get(id) ?? [];
    const common = {
        React: {},
        UserStore: { getCurrentUser: () => currentUser, getUser: (id: string) => users.get(id), findByTag: () => null, forEach: () => {}, emitChange() {} },
        UserProfileStore: { getUserProfile: () => ({ badges: [] }), emitChange() {} },
        UserUtils: { getUser: async (id: string) => users.get(id) },
        SelectedGuildStore: { getGuildId: () => guildId },
        GuildMemberStore: { getMember: () => undefined, getNick: () => "Real", emitChange() {} },
        ChannelStore: { getChannel: () => ({ guild_id: guildId }) },
        IconUtils: { getUserAvatarURL: (user: typeof me) => `avatar:${user.id}:${user.avatar}`, getUserBannerURL: () => "real-banner", getDefaultAvatarURL: () => "default-avatar" },
        UsernameUtils: { getName: (u: typeof me) => u.globalName, getGlobalName: (u: typeof me) => u.globalName, getFormattedName: (u: typeof me) => u.globalName, getUserTag: (u: typeof me) => u.username },
        PresenceStore: {
            getStatus: (_id: string) => "online", getClientStatus: () => ({ desktop: "online" }),
            getActivities, getUnfilteredActivities: getActivities,
            getPrimaryActivity: (id: string) => getActivities(id)[0] ?? null,
            findActivity: (id: string, predicate: (a: Activity) => boolean) => getActivities(id).find(predicate),
            getApplicationActivity: (id: string, appId: string) => getActivities(id).find(a => a.application_id === appId) ?? null,
            emitChange() {},
        },
        FluxDispatcher: { dispatch: (event: { type: string; }) => dispatched.push(event), subscribe() {}, unsubscribe() {} },
        SnowflakeUtils: { extractTimestamp: () => new Date("2018-01-01").getTime() },
        RestAPI: { get: async (_options?: object) => ({ body: restBody }) },
        Constants: { Endpoints: { COLLECTIBLES_CATEGORIES_V2: "/collectibles" } },
        ApplicationAssetUtils: { fetchAssetIds: async (_id: string, images: string[]) => images },
        Menu: {}, showToast() {}, Toasts: { Type: { SUCCESS: 1, FAILURE: 2, MESSAGE: 3 } },
    };
    const settingsMock = {
        definePluginSettings(def: Record<string, { default?: unknown; }>) {
            const store = Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default]));
            return { store, plain: store, def };
        },
    };
    const baseMocks: Record<string, unknown> = {
        "@api/Settings": settingsMock,
        "@plugins/_api/cosmetics/cosmeticsModel": { parseFlexibleColorInt },
        "@utils/discord": { fetchUserProfile: (id: string) => fetchProfile(id) },
        "@utils/cloneWithDescriptors": { cloneWithDescriptors },
        "@utils/Logger": { Logger: class { info() {} log() {} warn() {} error() {} debug() {} } },
        "@utils/misc": { isObject: (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value) },
        "@utils/types": { __esModule: true, default: (plugin: unknown) => plugin, OptionType: { BOOLEAN: 1, STRING: 2, SELECT: 3, NUMBER: 4 } },
        "@webpack/common": common,
    };
    baseMocks["@api/nativeBadgeIds"] = evaluate<typeof import("../src/api/nativeBadgeIds")>("../src/api/nativeBadgeIds.ts", {});
    const cosmetics = evaluate<Cosmetics>("../src/testcordplugins/FakeUserSwitcher/cosmetics.ts", baseMocks);
    baseMocks["./cosmetics"] = cosmetics;
    const data = evaluate<Data>("../src/testcordplugins/FakeUserSwitcher/data.ts", baseMocks);
    const originalData = evaluate<Record<string, unknown>>("../src/testcordplugins/fakeUserProfile/data.ts", { ...baseMocks, "@api/index": {} });
    const badgeApi = { addProfileBadge: (badge: ProfileBadge) => registered.push(badge), removeProfileBadge: () => registered.splice(0), BadgePosition: { START: 0, END: 1 } };
    const badges = evaluate<Badges>("../src/testcordplugins/FakeUserSwitcher/badges.ts", { ...baseMocks, "@api/Badges": badgeApi, "@testcordplugins/fakeUserProfile/data": originalData, "./data": data });
    const status = evaluate<Status>("../src/testcordplugins/FakeUserSwitcher/status.ts", {});
    const nativeStatus = {
        userSettingsAPIGroup: "status", userSettingsAPIName: "customStatus",
        getSetting: () => ({ text: "Real status", emojiId: "0", emojiName: "" }),
        useSetting: () => ({ text: "Real status", emojiId: "0", emojiName: "" }),
    };
    const lazy = evaluate<Lazy>("../src/utils/lazy.ts", {});
    let settingAvailable = true;
    const userSettingsApi = evaluate<UserSettingsApi>("../src/api/UserSettings.ts", {
        "@utils/lazy": lazy,
        "@utils/Logger": baseMocks["@utils/Logger"],
        "@webpack": {
            proxyLazyWebpack: lazy.proxyLazy,
            findModuleId: () => 1,
            wreq: () => settingAvailable ? { customStatus: nativeStatus } : {},
        },
        "./PluginManager": { isPluginEnabled: () => true },
    });
    const plugin = evaluate<{ default: TestPlugin; }>("../src/testcordplugins/FakeUserSwitcher/index.tsx", {
        ...baseMocks,
        "@api/Badges": badgeApi,
        "@api/ContextMenu": { addContextMenuPatch() {}, removeContextMenuPatch() {} },
        "@api/UserArea": { buttons: { set() {} } },
        "@api/UserSettings": userSettingsApi,
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: (component: unknown) => component } },
        "@plugins/_api/badges": { __esModule: true, default: { getTestCordCustomBadges: () => [], getDirectoryBadges: () => [] } },
        "@utils/constants": { TestcordDevs: { x2b: {}, SirPhantom89: {} } },
        "@utils/modal": {},
        "@webpack": { findByProps() {}, findByPropsLazy: () => ({}), waitFor: (props: string[], callback: (module: unknown) => void) => pendingWebpack.push({ props, callback }) },
        "./badges": badges, "./data": data, "./status": status, "./legacyModal": {}, "./modal": {},
    }, { setTimeout: (callback: () => void) => scheduled.push(callback) }).default;
    return { data, badges, status, cosmetics, plugin, common, nativeStatus, registered, dispatched, pendingWebpack, firstId, secondId, me, activityLists,
        setGuild: (id?: string) => { guildId = id; }, setRestBody: (body: Record<string, unknown>) => { restBody = body; },
        setCurrent: (id: string) => { currentUser = { ...me, id }; },
        setFetch: (fn: typeof fetchProfile) => { fetchProfile = fn; },
        setSettingAvailable: (available: boolean) => { settingAvailable = available; },
        flushTimers: () => { for (const callback of scheduled.splice(0)) callback(); },
    };
}

test("Manual presets round-trip every new field and clear fields missing from older presets", () => {
    const { data } = createHarness();
    const s = data.settings.store;
    s.manualUsername = "Preset";
    s.manualStatusText = "Hello";
    s.manualGameTimeHours = 5000;
    s.manualStatusEmojiName = "🎮";
    s.manualGiftingBadgeIds = '["gifting-legend"]';
    s.manualProfileFrameConfig = '{"skuId":"frame","layers":[{}]}';
    s.manualProfileEffectConfig = '{"skuId":"effect","effects":[{}]}';
    const saved = { ...data.getManualSettings(), id: "manual_1", name: "Preset", avatar: null, isManual: true };
    const before = JSON.stringify(saved);
    data.applySavedManualIdentity(saved);
    assert.equal(s.manualStatusText, "Hello");
    assert.equal(s.manualGameTimeHours, 5000);
    assert.equal(s.manualStatusEmojiName, "🎮");
    assert.equal(s.manualGiftingBadgeIds, '["gifting-legend"]');
    assert.equal(JSON.stringify(saved), before);
    data.applySavedManualIdentity({ id: "manual_2", name: "Old", avatar: null });
    assert.equal(s.manualGameTimeHours, -1);
    assert.equal(s.manualProfileFrameConfig, "null");
    assert.equal(s.manualStatusText, "");
    assert.equal(s.manualGiftingBadgeIds, "[]");
});

test("Disabled spoof and newer targets cannot be replaced by stale profile requests", async () => {
    const h = createHarness();
    const first = deferred<Record<string, unknown>>();
    const second = deferred<Record<string, unknown>>();
    h.setFetch(id => id === h.firstId ? first.promise : second.promise);
    const old = h.data.loadTarget(h.firstId);
    const current = h.data.loadTarget(h.secondId);
    second.resolve({ badges: [] });
    await current;
    first.resolve({ badges: [] });
    await assert.rejects(old, /selected identity changed/);
    assert.equal(h.data.getCachedTarget()?.id, h.secondId);
    const pending = deferred<Record<string, unknown>>();
    h.setFetch(() => pending.promise);
    const cancelled = h.data.loadTarget(h.firstId);
    h.data.clearTarget();
    pending.resolve({});
    await assert.rejects(cancelled, /selected identity changed/);
    assert.equal(h.data.getCachedTarget(), null);
    assert.equal(h.data.settings.store.spoofActive, false);
});

test("The original account ID follows a real account switch", () => {
    const h = createHarness();
    h.data._setOriginalGetCurrentUser(h.common.UserStore.getCurrentUser);
    assert.equal(h.data.getOriginalMeId(), h.me.id);
    h.setCurrent(h.secondId);
    assert.equal(h.data.getOriginalMeId(), h.secondId);
});

test("New achievement badges use all current tiers and show only the highest gifting tier", () => {
    const { badges } = createHarness();
    assert.deepEqual(Array.from(badges.NITRO_LEVELS, level => level.months), [0, 1, 3, 6, 12, 24, 36, 60, 72]);
    const result = badges.getAchievementBadges({ manualGameTimeHours: 5000, manualStreamHours: 5000, manualGameVarietyCount: 100, manualGiftingBadgeIds: badges.GIFTING_BADGES.map(b => b.id), manualCustomBadgeIds: ["quest", "orbs", "oldname"], manualOldName: "Old#1234" }, new Date());
    assert.deepEqual(Array.from(result, b => b.id), ["game_time", "streaming", "game_variety", "gifting", "quest_completed", "orb_profile_badge", "legacy_username"]);
    assert.match(result[0].description ?? "", /Eternal/);
    assert.match(result[1].description ?? "", /Phenomenon/);
    assert.match(result[2].description ?? "", /Universalist/);
    assert.equal(result[3].description, "Legend (20 gifts)");
    assert.equal(badges.getAchievementBadges({ manualGameTimeHours: NaN, manualStreamHours: -1 }, new Date()).length, 0);
});

test("Native directory badges use the selected Nitro assets without mutating the catalog", () => {
    const { badges } = createHarness();
    const base = { badge_id: 1, tiers: badges.NITRO_LEVELS.map(l => ({ key: l.key, owned: false })) };
    const before = JSON.stringify(base);
    const result = badges.buildDirectoryBadge({ id: "premium", description: "Nitro", infoLabel: "Subscriber since 2020", obtainedAt: "2020-01-01" }, base, 8);
    assert.equal(result.current_tier, "opal");
    assert.equal(result.simple_icon_url, badges.NITRO_LEVELS[8].menuIcon);
    assert.equal(result.simple_icon_raster_url, badges.NITRO_LEVELS[8].icon);
    assert.equal(JSON.stringify(base), before);
});

test("Custom status is local, preserves games, and does not duplicate the previous status", () => {
    const { status } = createHarness();
    const original = [{ type: 0 as const, name: "Game", flags: 0 }, { type: 4 as const, name: "Custom Status", state: "real", flags: 0 }];
    const manual = { manualStatusText: "Fake", manualStatusEmojiName: "🎮" };
    const result = status.injectManualStatus(original, manual);
    assert.equal(result.length, 2);
    assert.equal(result[0].state, "Fake");
    assert.equal(result[0].emoji?.name, "🎮");
    assert.equal(result[1], original[0]);
    assert.equal(status.injectManualStatus(result, manual).length, 2);
    assert.equal(status.injectManualStatus(original, {}), original);
    assert.equal(status.getManualCustomStatus({}), undefined);
});

test("A presence override or manual identity keeps the account's status beneath its name", async () => {
    const h = createHarness();
    const presence = h.common.PresenceStore;
    const id = h.me.id;
    const real: Activity = { type: 4, name: "Custom Status", state: "On a break", flags: 0 as Activity["flags"] };
    const game: Activity = { type: 0, name: "Real game", application_id: "game", flags: 1 };
    h.activityLists.set(id, [real, game]);
    const unfiltered = [real, game, { ...game, name: "Hidden game" }];
    presence.getUnfilteredActivities = () => unfiltered;
    await h.plugin.start();
    const s = h.data.settings.store;
    s.spoofedStatus = "idle";
    assert.equal(presence.getStatus(id), "idle");
    assert.equal(presence.getPrimaryActivity(id), real);
    assert.equal(presence.getApplicationActivity(id, "game"), game);

    s.manualMode = true;
    h.data.setEnabled(true);
    assert.equal(presence.getActivities(id, "guild"), h.activityLists.get(id));
    assert.equal(presence.getUnfilteredActivities(id, "guild"), unfiltered);
    s.customRpcEnabled = true;
    s.manualActivityName = "Local game";
    h.data.notify();
    assert.deepEqual(Array.from(presence.getActivities(id), a => a.name), ["Custom Status", "Local game"]);
    assert.equal(presence.findActivity(id, a => a.type === 4), real);

    s.manualStatusText = "Local override";
    h.data.notify();
    assert.deepEqual(Array.from(presence.getActivities(id), a => a.state ?? a.name), ["Local override", "Local game"]);
    s.spoofStatus = false;
    assert.equal(presence.getPrimaryActivity(id), real);
    h.plugin.stop();
});

test("Mirrored activities inherit a missing custom status without changing the cloned user's row", async () => {
    const h = createHarness();
    const real: Activity = { type: 4, name: "Custom Status", state: "Here", flags: 0 as Activity["flags"] };
    const game: Activity = { type: 0, name: "Target game", flags: 1 };
    const targetActivities = [game];
    h.activityLists.set(h.me.id, [real]);
    h.activityLists.set(h.firstId, targetActivities);
    await h.plugin.start();
    h.data.setTarget(await h.data.loadTarget(h.firstId));
    const presence = h.common.PresenceStore;
    assert.deepEqual(Array.from(presence.getActivities(h.me.id, "guild")), [real, game]);
    assert.equal(presence.getPrimaryActivity(h.me.id), real);
    assert.equal(presence.getActivities(h.firstId), targetActivities);
    assert.equal(presence.findActivity(h.firstId, a => a.type === 4), undefined);
    const targetStatus = { ...real, state: "Target status" };
    h.activityLists.set(h.firstId, [targetStatus, game]);
    assert.deepEqual(Array.from(presence.getActivities(h.me.id)), [targetStatus, game]);
    h.plugin.stop();
});

test("Nitro spoofing and custom-status reads never recurse through fresh lazy proxies", async () => {
    const h = createHarness();
    const originalGetter = h.nativeStatus.getSetting;
    const originalHook = h.nativeStatus.useSetting;
    await h.plugin.start();
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    assert.equal(h.nativeStatus.useSetting().text, "Real status");
    h.data.settings.store.manualMode = true;
    h.data.settings.store.manualNitroLevel = 8;
    h.data.settings.store.manualPremiumType = 2;
    h.data.setEnabled(true);
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    assert.equal(h.nativeStatus.useSetting().text, "Real status");
    h.data.settings.store.manualStatusText = "Spoofed status";
    h.data.settings.store.manualStatusEmojiName = "🎮";
    h.data.notify();
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    assert.equal(h.nativeStatus.useSetting().emojiName, "🎮");
    h.data.settings.store.spoofStatus = false;
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    assert.equal(h.nativeStatus.useSetting().text, "Real status");
    h.plugin.stop();
    assert.equal(h.nativeStatus.getSetting, originalGetter);
    assert.equal(h.nativeStatus.useSetting, originalHook);
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    await h.plugin.start();
    assert.equal(h.nativeStatus.useSetting().text, "Real status");
    h.plugin.stop();
    assert.equal(h.nativeStatus.getSetting, originalGetter);
    assert.equal(h.nativeStatus.useSetting, originalHook);
});

test("Unavailable custom-status definitions do not install broken hooks", async () => {
    const h = createHarness();
    h.setSettingAvailable(false);
    const originalGetter = h.nativeStatus.getSetting;
    const originalHook = h.nativeStatus.useSetting;
    await h.plugin.start();
    h.data.settings.store.fakeNitroMonths = 72;
    h.data.notify();
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    assert.equal(h.nativeStatus.useSetting().text, "Real status");
    h.plugin.stop();
    assert.equal(h.nativeStatus.getSetting, originalGetter);
    assert.equal(h.nativeStatus.useSetting, originalHook);
    assert.ok(h.plugin.dependencies.includes("UserSettingsAPI"));
});

test("Overlay preserves identity, banner, creation date and normal message sending", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.overlaySelf = true;
    h.data.settings.store.manualCreatedAt = "2020-01-01";
    h.data.settings.store.manualUsername = "Not me";
    h.data.setEnabled(true);
    assert.equal(h.common.UserStore.getCurrentUser().id, h.me.id);
    assert.equal(h.common.UserStore.getCurrentUser().username, h.me.username);
    assert.equal(h.plugin.getUsername(h.me), undefined);
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), undefined);
    assert.equal(h.common.SnowflakeUtils.extractTimestamp(), new Date("2018-01-01").getTime());
    assert.equal(h.plugin.onBeforeMessageSend("channel", { content: "hello" }, {}), undefined);
    h.plugin.stop();
});

test("Badge toggles preserve real badges and enabled manual badges do not duplicate Nitro", async () => {
    const h = createHarness();
    await h.plugin.start();
    const s = h.data.settings.store;
    s.manualMode = true;
    s.manualNitroLevel = 8;
    s.manualPremiumType = 2;
    h.data.setEnabled(true);
    const original = { badges: [{ id: "premium" }], userProfile: { bio: "real" } };
    assert.equal((h.plugin.profileHook(h.me.id, original).badges as unknown[]).length, 0);
    assert.equal(h.registered[0].getBadges?.({ userId: h.me.id, guildId: "" }).filter(b => b.id === "premium").length, 1);
    s.spoofBadges = false;
    assert.equal(h.plugin.profileHook(h.me.id, original).badges, original.badges);
    h.plugin.stop();
});

test("Stopping restores hooks and prevents late webpack callbacks from patching stores", async () => {
    const h = createHarness();
    h.data.settings.store.patchInternalAccountSwitcher = true;
    const originalUser = h.common.UserStore.getUser;
    const originalStatus = h.nativeStatus.useSetting;
    await h.plugin.start();
    h.plugin.stop();
    assert.equal(h.common.UserStore.getUser, originalUser);
    assert.equal(h.nativeStatus.useSetting, originalStatus);
    assert.equal(h.registered.length, 0);
    const store = { getUsers: () => [], getValidUsers: () => [], getHasLoggedInAccounts: () => false };
    const getter = store.getUsers;
    for (const pending of h.pendingWebpack.filter(p => p.props.includes("getUsers"))) pending.callback(store);
    assert.equal(store.getUsers, getter);
});

test("Per-server manual identities and profile content are selected without contaminating real target users", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.setSavedUsers([{ id: "manual_legacy", name: "Guild identity", avatar: null, manualBio: "Guild bio" }]);
    h.data.settings.store.guildIdentities = '{"guild":"manual_legacy"}';
    h.setGuild("guild");
    h.data.setEnabled(true);
    const active = h.data.getActiveTargetForGuild("guild");
    assert.equal(active?.isManual, true);
    assert.equal(active?.user.username, "Guild identity");
    const result = h.plugin.profileHook(h.me.id, {});
    assert.equal(result.bio, "Guild bio");
    assert.equal((result.user as { id: string; }).id, h.me.id);
    assert.equal(h.common.UserStore.getUser(h.firstId)?.username, "first");
    h.plugin.stop();
});

test("Cosmetic toggles leave native decorations and profile effects untouched", async () => {
    const h = createHarness();
    await h.plugin.start();
    const s = h.data.settings.store;
    s.manualMode = true;
    s.manualAvatarDecoration = "a_fake";
    s.manualProfileEffectId = "fake";
    s.manualProfileFrameConfig = '{"skuId":"fake-frame","layers":[{}]}';
    s.spoofAvatarDecoration = false;
    s.spoofProfileEffect = false;
    s.spoofProfileFrame = false;
    h.data.setEnabled(true);
    const original = { avatarDecorationData: { asset: "real" }, profileEffect: { skuId: "real" }, profileFrame: { skuId: "real-frame" } };
    const result = h.plugin.profileHook(h.me.id, original);
    assert.equal(result.avatarDecorationData, original.avatarDecorationData);
    assert.equal(result.profileEffect, original.profileEffect);
    assert.equal(result.profileFrame, original.profileFrame);
    h.plugin.stop();
});

test("Native switcher activation restores the entire preset and real switching preserves extra arguments", async () => {
    const h = createHarness();
    h.data.settings.store.patchInternalAccountSwitcher = true;
    await h.plugin.start();
    h.data.setSavedUsers([{ id: "manual_native", name: "Native", avatar: null, isManual: true, manualBio: "Full preset", manualStatusText: "Local status", manualGameTimeHours: 5000 }]);
    h.plugin.handleSwitch(() => assert.fail("Fake identities must not authenticate"), "manual_native");
    assert.equal(h.data.settings.store.manualBio, "Full preset");
    assert.equal(h.data.settings.store.manualStatusText, "Local status");
    assert.equal(h.data.settings.store.manualGameTimeHours, 5000);
    assert.equal(h.plugin.shouldSwitchAccount(h.me.id, h.me.id), true);
    let calls = 0;
    h.plugin.handleSwitch(() => { calls++; }, h.me.id);
    assert.equal(h.data.settings.store.spoofActive, false);
    assert.equal(calls, 0);
    let args: unknown[] = [];
    h.plugin.handleSwitch((...values) => { args = values; }, h.secondId, undefined, "native-location");
    assert.deepEqual(args, [h.secondId, undefined, "native-location"]);
    const patch = h.plugin.patches.find(p => p.find === "multiAccountUsers");
    assert.ok(patch && Array.isArray(patch.replacement));
    const original = '(n=s.id)!==t?.id&&(nH.default.track(Z.HAw.MULTI_ACCOUNT_SWITCH_ATTEMPT,{location:{section:Z.JJy.USER_PROFILE}}),nj.Mx(n,void 0,n$.WX.MULTI_ACCOUNT_MENU))';
    let output = original;
    for (const replacement of patch.replacement) {
        const regex = new RegExp(replacement.match.source.replace(/\\i/g, "[A-Za-z_$][\\w$]*"));
        assert.ok(regex.test(output));
        output = output.replace(regex, replacement.replace);
    }
    assert.match(output, /handleSwitch\(.+?,n,void 0,n\$\.WX\.MULTI_ACCOUNT_MENU/);
    assert.ok(new Function("plugin", `return (${output.replaceAll("$self", "plugin")})`));
    h.plugin.stop();
});

test("Fake outgoing messages remain local by default and get unique snowflakes", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.manualMode = true;
    h.data.setEnabled(true);
    assert.equal(h.plugin.onBeforeMessageSend("channel", { content: "one" }, {})?.cancel, true);
    assert.equal(h.plugin.onBeforeMessageSend("channel", { content: "two" }, {})?.cancel, true);
    const messages = h.dispatched.filter(event => event.type === "MESSAGE_CREATE") as Array<{ type: string; message: { id: string; }; }>;
    assert.equal(messages.length, 2);
    assert.notEqual(messages[0].message.id, messages[1].message.id);
    h.data.settings.store.sendRealToo = true;
    assert.equal(h.plugin.onBeforeMessageSend("channel", { content: "three" }, {}), undefined);
    h.plugin.stop();
});

test("Uploaded avatars and profile cosmetics work on dated synthetic message authors", async () => {
    const h = createHarness();
    await h.plugin.start();
    const s = h.data.settings.store;
    s.manualMode = true;
    s.manualCreatedAt = "2020-01-01";
    s.manualAvatarDataUrl = "data:image/png;base64,avatar";
    s.manualBio = "Synthetic bio";
    s.manualNitroLevel = 8;
    s.manualPremiumType = 2;
    h.data.setEnabled(true);
    const id = h.data.getActiveTargetForGuild(undefined)?.user.id;
    assert.ok(id && id !== "0" && id !== h.me.id);
    const user = h.common.UserStore.getUser(id);
    assert.ok(user);
    assert.equal(h.common.IconUtils.getUserAvatarURL(user), s.manualAvatarDataUrl);
    const profile = h.plugin.profileHook(id, {});
    assert.equal(profile.bio, "Synthetic bio");
    assert.equal((profile.user as { id: string; }).id, id);
    assert.equal(h.registered[0].shouldShow?.({ userId: id, guildId: "" }), true);
    h.plugin.stop();
});

test("Profile REST responses never commit spoofed identity fields into the real account", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.manualMode = true;
    h.data.settings.store.manualUsername = "Fake";
    h.data.setEnabled(true);
    const body = { user: h.me, user_profile: { bio: "Real bio" } };
    h.setRestBody(body);
    const response = await h.common.RestAPI.get({ url: `/users/${h.me.id}/profile` });
    assert.equal(response.body, body);
    assert.equal((response.body.user as { username: string; }).username, "real");
    h.plugin.stop();
    assert.equal(h.common.UserStore.getCurrentUser().username, "real");
});

test("Live cosmetics retain real asset and SKU IDs and full effect/frame configurations", async () => {
    const h = createHarness();
    h.setRestBody({ categories: [{ products: [
        { type: 0, sku_id: "deco-sku", name: "Deco", items: [{ asset: "a_deco" }] },
        { type: 1, sku_id: "effect-sku", name: "Effect", items: [{ effects: [{ src: "animation" }] }] },
        { type: 2, sku_id: "plate-sku", name: "Plate", items: [{ asset: "real-plate-asset", palette: "violet" }] },
        { type: 3, sku_id: "frame-sku", name: "Frame", items: [{ layers: [{}], inner_width: 300, overflow_top: 12 }] },
    ] }] });
    const result = await h.cosmetics.loadCosmetics();
    assert.equal(result.decorations[0].skuId, "deco-sku");
    assert.equal(result.nameplates[0].asset, "real-plate-asset");
    assert.equal(result.nameplates[0].skuId, "plate-sku");
    assert.equal(result.effects[0].config.skuId, "effect-sku");
    assert.equal(result.frames[0].config.innerWidth, 300);
    assert.equal(result.frames[0].config.overflowTop, 12);
});

test("Disabled plugin source hooks leave profiles, avatars, switching and sending untouched", async () => {
    const h = createHarness();
    h.data.settings.store.patchInternalAccountSwitcher = true;
    await h.plugin.start();
    const s = h.data.settings.store;
    s.manualMode = true;
    s.manualUsername = "Fake";
    s.manualAvatar = "https://example.com/fake.png";
    s.manualAvatarDecoration = "a_decoration";
    h.data.setEnabled(true);
    const avatar = h.plugin.wrapAvatar(user => `real:${user.avatar}`);
    assert.equal(avatar(h.me), s.manualAvatar);
    h.plugin.stop();
    const original = { bio: "Real bio", badges: [{ id: "real" }] };
    assert.equal(h.plugin.profileHook(h.me.id, original), original);
    assert.equal(avatar(h.me), `real:${h.me.avatar}`);
    assert.equal(h.plugin.getUsername(h.me), undefined);
    assert.equal(h.plugin.getAvatarDecorationURL({ user: h.me }), undefined);
    assert.equal(h.plugin.useUserAvatarDecoration(h.me), undefined);
    const accounts = [{ id: h.me.id }];
    assert.equal(h.plugin.injectFakes(accounts), accounts);
    assert.equal(h.plugin.onBeforeMessageSend("channel", { content: "hello" }, {}), undefined);
    let switched = false;
    h.plugin.handleSwitch(() => { switched = true; }, h.secondId);
    assert.equal(switched, true);
    assert.equal(s.spoofActive, true);
});

test("Malformed saved identities cannot crash guild profiles or badge renderers", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.savedUsers = JSON.stringify([null, 17,
        { id: "manual_invalid", name: { invalid: true } },
        { id: "manual_valid", name: "Good", avatar: { invalid: true }, manualUsername: 42, manualClanTag: {}, manualCreatedAt: 42, manualAvatarDecoration: 42,
            manualCustomBadgeIds: {}, manualGiftingBadgeIds: {}, manualPremiumType: 99, manualNitroLevel: 1.5, manualBoostMonths: 1.5,
            manualProfileEffectConfig: { skuId: "bad" }, manualProfileFrameConfig: { skuId: "bad" } },
    ]);
    const saved = h.data.getSavedUsers();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].avatar, null);
    h.data.settings.store.guildIdentities = '{"guild":"manual_valid"}';
    h.setGuild("guild");
    h.data.setEnabled(true);
    const active = h.data.getActiveTargetForGuild("guild");
    assert.equal(active?.user.username, "Good");
    assert.equal(active?.user.avatarDecorationData, undefined);
    assert.equal(active?.profile.profileFrame, undefined);
    const profile = h.plugin.profileHook(h.me.id, {});
    assert.equal(profile.profileFrame, null);
    assert.doesNotThrow(() => h.registered[0].getBadges?.({ userId: h.me.id, guildId: "guild" }));
    h.plugin.stop();
});

test("Cached target corruption and malformed badge arrays cannot escape into profiles", async () => {
    const h = createHarness();
    h.data.settings.store.cachedProfiles = JSON.stringify([[h.firstId, null], ["bad", { id: "bad", user: null }],
        [h.secondId, { id: h.secondId, user: { id: h.secondId, username: "second" }, profile: { badges: { not: "an array" } }, fetchedAt: 0 }],
    ]);
    await h.plugin.start();
    assert.equal(h.data.targetsCache.has(h.firstId), false);
    const target = h.data.targetsCache.get(h.secondId);
    assert.ok(target);
    h.data.setTarget(target);
    assert.ok(Array.isArray(h.plugin.profileHook(h.me.id, {}).badges));
    h.data.clearTarget();
    h.data.settings.store.fakeNitroMonths = 72;
    const original = { badges: [null, { badge_id: 1 }, { id: 14 }, { id: "premium" }, { id: "premium_tenure_1" }, { id: "custom" }] };
    assert.doesNotThrow(() => h.plugin.profileHook(h.me.id, original));
    const badges = h.plugin.profileHook(h.me.id, original).badges as Array<{ id: string; }>;
    assert.deepEqual(Array.from(badges, badge => badge.id), ["custom", "premium"]);
    h.plugin.stop();
});

test("Malformed effect and frame configurations are discarded before native rendering", () => {
    const h = createHarness();
    h.data.settings.store.manualProfileEffectConfig = '{"skuId":"broken","effects":{}}';
    h.data.settings.store.manualProfileFrameConfig = '{"skuId":"broken","layers":[null]}';
    const fields = h.data.getManualSettings();
    assert.equal(fields.manualProfileEffectConfig, undefined);
    assert.equal(fields.manualProfileFrameConfig, undefined);
    h.data.settings.store.manualAccentColor = "Infinity";
    h.data.settings.store.manualAccentColor2 = "-1";
    const target = h.data.buildManualActiveTarget(h.data.getManualSettings());
    assert.equal(target.user.accentColor, null);
    assert.equal(target.profile.themeColors, undefined);
});

test("Typed hex and decimal profile colors are applied in overlay mode", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.overlaySelf = true;
    h.data.settings.store.manualAccentColor = "#000";
    h.data.settings.store.manualAccentColor2 = "1122867";
    h.data.setEnabled(true);

    const profile = h.plugin.profileHook(h.me.id, {});
    assert.equal(profile.accentColor, 0);
    assert.deepEqual(Array.from(profile.themeColors as number[]), [0, 0x112233]);
    h.plugin.stop();
});

test("Partially populated cosmetic catalog products do not break the picker", async () => {
    const h = createHarness();
    h.setRestBody({ categories: [null, {}, { products: [null,
        { type: 0, sku_id: "broken", name: "Bad", items: null },
        { type: 0, sku_id: "number-asset", name: "Bad", items: [{ asset: 42 }] },
        { type: 1, sku_id: "broken-effect", name: "Bad", items: [{}] },
        { type: 3, sku_id: "broken-frame", name: "Bad", items: [{ layers: [null] }] },
        { type: 0, sku_id: "valid", name: "Good", items: [{ asset: "a_valid" }] },
    ] }] });
    const result = await h.cosmetics.loadCosmetics();
    assert.equal(result.decorations.length, 1);
    assert.equal(result.decorations[0].skuId, "valid");
    assert.equal(result.effects.length, 0);
    assert.equal(result.frames.length, 0);
});

test("Queued updates from a previous plugin run are ignored after restart", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.settings.store.manualMode = true;
    h.data.setEnabled(true);
    h.data.notify();
    await Promise.resolve();
    h.plugin.stop();
    await h.plugin.start();
    await Promise.resolve();
    h.flushTimers();
    assert.equal(h.dispatched.filter(event => event.type === "USER_UPDATE").length, 1);
    h.plugin.stop();
});

test("Synchronous RPC asset failures do not create unhandled rejections", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.common.ApplicationAssetUtils.fetchAssetIds = () => { throw new Error("Asset resolution failed"); };
    h.data.settings.store.manualMode = true;
    h.data.settings.store.customRpcEnabled = true;
    h.data.settings.store.manualActivityLargeImage = "https://example.com/image.png";
    h.data.setEnabled(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    h.plugin.stop();
});

test("Manual guild selectors keep a stable user snapshot until the preset changes", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.data.setSavedUsers([{ id: "manual_stable", name: "Stable", avatar: null, manualBio: "First" }]);
    h.data.settings.store.guildIdentities = '{"guild":"manual_stable"}';
    h.setGuild("guild");
    h.data.setEnabled(true);
    const first = h.common.UserStore.getCurrentUser();
    assert.equal(h.common.UserStore.getCurrentUser(), first);
    assert.equal(h.data.getActiveTargetForGuild("guild"), h.data.getActiveTargetForGuild("guild"));
    h.data.setSavedUsers([{ id: "manual_stable", name: "Changed", avatar: null, manualBio: "Second" }]);
    const changed = h.common.UserStore.getCurrentUser();
    assert.notEqual(changed, first);
    assert.equal(changed.username, "Changed");
    assert.equal(h.common.UserStore.getCurrentUser(), changed);
    h.plugin.stop();
});

test("Custom-status hook snapshots are stable and never replace the gateway getter", async () => {
    const h = createHarness();
    const getter = h.nativeStatus.getSetting;
    await h.plugin.start();
    h.data.settings.store.manualMode = true;
    h.data.settings.store.manualStatusText = "Local only";
    h.data.setEnabled(true);
    assert.equal(h.nativeStatus.getSetting, getter);
    assert.equal(h.nativeStatus.getSetting().text, "Real status");
    const first = h.nativeStatus.useSetting();
    assert.equal(first.text, "Local only");
    assert.equal(h.nativeStatus.useSetting(), first);
    h.data.settings.store.manualBio = "Unrelated edit";
    h.data.notify();
    assert.equal(h.nativeStatus.useSetting(), first);
    h.data.settings.store.manualStatusText = "New local status";
    h.data.notify();
    assert.notEqual(h.nativeStatus.useSetting(), first);
    assert.equal(h.nativeStatus.getSetting, getter);
    h.plugin.stop();
});

test("Out-of-range custom Nitro months never create an invalid premium date", async () => {
    const h = createHarness();
    await h.plugin.start();
    for (const months of [1e12, Infinity, NaN]) {
        h.data.settings.store.fakeNitroMonths = months;
        h.data.notify();
        assert.doesNotThrow(() => {
            const user = h.common.UserStore.getCurrentUser() as { premiumSince?: Date; };
            user.premiumSince?.toISOString();
        });
        assert.equal(h.common.UserStore.getCurrentUser(), h.me);
        const original = { bio: "Original" };
        assert.equal(h.plugin.profileHook(h.me.id, original), original);
    }
    h.data.settings.store.fakeNitroMonths = 72;
    h.data.notify();
    const user = h.common.UserStore.getCurrentUser() as { premiumSince?: Date; premiumType: number; };
    assert.equal(user.premiumType, 2);
    assert.ok(user.premiumSince && Number.isFinite(user.premiumSince.getTime()));
    h.plugin.stop();
});

test("Cached creation dates are restored as Date objects instead of strings", async () => {
    const h = createHarness();
    h.data.settings.store.cachedProfiles = JSON.stringify([[h.secondId, {
        id: h.secondId, user: { id: h.secondId, username: "second", createdAt: new Date("2020-01-01") }, profile: {}, fetchedAt: 0,
    }]]);
    await h.plugin.start();
    const target = h.data.targetsCache.get(h.secondId);
    assert.ok(target);
    h.data.setTarget(target);
    const user = h.common.UserStore.getCurrentUser();
    assert.ok(user.createdAt instanceof Date);
    assert.equal(user.createdAt.toISOString(), "2020-01-01T00:00:00.000Z");
    h.plugin.stop();
});

test("Malformed cloned decoration descriptors and badge metadata never reach renderers", async () => {
    const h = createHarness();
    await h.plugin.start();
    h.setFetch(async () => ({ badges: [null, { id: "bad", description: {} }, { id: "bad-icon", icon: {} }, { id: "valid", description: "Good", icon: "valid" }] }));
    const target = await h.data.loadTarget(h.secondId);
    Reflect.set(target.user, "avatarDecorationData", { asset: 42 });
    h.data.setTarget(target);
    assert.doesNotThrow(() => h.plugin.useUserAvatarDecoration(h.me));
    assert.equal(h.plugin.useUserAvatarDecoration(h.me), undefined);
    assert.equal(h.plugin.getAvatarDecorationURL({ user: h.me }), undefined);
    const profile = h.plugin.profileHook(h.me.id, {});
    assert.deepEqual(Array.from(profile.badges as Array<{ id: string; }>, badge => badge.id), ["valid"]);
    h.plugin.stop();
});

test("The age badge date overrides the old year without changing the account or profile date", async () => {
    const h = createHarness();
    await h.plugin.start();
    const s = h.data.settings.store;
    s.overlaySelf = true;
    s.manualCreatedAt = "2020-01-01";
    s.manualShowAccountAgeBadge = true;
    s.manualAccountAgeYear = "2015";
    s.manualAccountAgeDate = "2017-06-15";
    h.data.setEnabled(true);
    const badge = h.registered[0].getBadges?.({ userId: h.me.id, guildId: "" }).find(b => b.id === "account_age");
    assert.ok(badge?.obtainedAt);
    assert.equal(badge.obtainedAt, "2017-06-15T00:00:00.000Z");
    const original = { createdAt: h.me.createdAt };
    const profile = h.plugin.profileHook(h.me.id, original);
    assert.equal(profile.createdAt, original.createdAt);
    assert.equal(h.common.UserStore.getCurrentUser().createdAt, h.me.createdAt);
    assert.equal(s.manualCreatedAt, "2020-01-01");
    s.manualAccountAgeYear = "";
    s.manualAccountAgeDate = "";
    h.data.notify();
    const restored = h.registered[0].getBadges?.({ userId: h.me.id, guildId: "" }).find(b => b.id === "account_age");
    assert.equal(restored?.obtainedAt, h.me.createdAt.toISOString());
    h.plugin.stop();
});

test("The badge year is saved with manual presets and older presets clear it", () => {
    const h = createHarness();
    h.data.settings.store.manualAccountAgeYear = "2015";
    const saved = { ...h.data.getManualSettings(), id: "manual_age", name: "Age", avatar: null, isManual: true };
    h.data.setSavedUsers([saved]);
    h.data.settings.store.manualAccountAgeYear = "2020";
    h.data.applySavedManualIdentity(h.data.getSavedUsers()[0]);
    assert.equal(h.data.settings.store.manualAccountAgeYear, "2015");
    h.data.applySavedManualIdentity({ id: "manual_old", name: "Old", avatar: null });
    assert.equal(h.data.settings.store.manualAccountAgeYear, "");
});

test("Full badge dates round-trip through presets and older presets clear them", () => {
    const h = createHarness();
    h.data.settings.store.manualAccountAgeDate = "2000-02-29";
    const saved = { ...h.data.getManualSettings(), id: "manual_date", name: "Date", avatar: null, isManual: true };
    h.data.setSavedUsers([saved]);
    h.data.settings.store.manualAccountAgeDate = "2020-01-01";
    h.data.applySavedManualIdentity(h.data.getSavedUsers()[0]);
    assert.equal(h.data.settings.store.manualAccountAgeDate, "2000-02-29");
    h.data.applySavedManualIdentity({ id: "manual_old", name: "Old", avatar: null });
    assert.equal(h.data.settings.store.manualAccountAgeDate, "");
});

test("Badge dates accept arbitrary past dates and reject incomplete, impossible or future dates", () => {
    const h = createHarness();
    const createdAt = new Date("2020-01-01T12:00:00Z");
    for (const date of ["", "2", "2015", "2015-01-", "2023-02-29", "2020-02-31", "0000-01-01", "9999-01-01", "Infinity"]) {
        assert.equal(h.data.parseAccountAgeDate(date), null);
        h.data.settings.store.manualAccountAgeDate = date;
        assert.equal(h.data.getManualSettings().manualAccountAgeDate, "");
        assert.equal(h.data.settings.store.manualAccountAgeDate, date);
        const badge = h.badges.getAchievementBadges({ manualShowAccountAgeBadge: true, manualAccountAgeDate: date }, createdAt)[0];
        assert.equal(badge.obtainedAt, createdAt.toISOString());
    }
    for (const date of ["0001-01-01", "2000-02-29", "2015-06-15", new Date().toISOString().slice(0, 10)]) {
        assert.equal(h.data.parseAccountAgeDate(date)?.toISOString(), `${date}T00:00:00.000Z`);
    }
});

test("The native age badge replaces real account progress and clears conflicting tier dates", () => {
    const h = createHarness();
    const now = new Date();
    const date = `${now.getUTCFullYear() - 3}-01-01`;
    const badge = h.badges.getAchievementBadges({ manualShowAccountAgeBadge: true, manualAccountAgeDate: date }, new Date())[0];
    const base = {
        badge_id: 18, current_tier: "two_years", next_tier: "three_years",
        tier_obtained_at: { two_years: "2024-01-01" },
        progress: [{ progress_type: 1, current: 300, floor: 0, threshold: 365, unit: "days", window: null, progress_helper_text: "2 more months" }],
        tiers: ["Seed", "Sprout", "Sapling", "Bud", "Blossom", "Redwood", "Sequoia", "Bristlecone", "Stromatolite", "Primordial"].map((name, i) => ({ name, key: ["one_year", "two_years", "three_years", "four_years", "five_years", "six_years", "seven_years", "eight_years", "nine_years", "ten_years"][i], owned: false })),
    } satisfies Parameters<Badges["buildDirectoryBadge"]>[1];
    const before = JSON.stringify(base);
    const native = h.badges.buildDirectoryBadge(badge, base);
    assert.equal(native.current_tier, "three_years");
    assert.equal(native.next_tier, "four_years");
    assert.equal(Object.keys(native.tier_obtained_at ?? {}).length, 0);
    assert.equal(native.obtained_at, `${date}T00:00:00.000Z`);
    assert.equal(native.progress?.[0].current, Math.floor((Date.now() - Date.UTC(now.getUTCFullYear(), 0, 1)) / 86_400_000));
    assert.match(native.progress?.[0].progress_helper_text ?? "", /days until year 4/);
    assert.equal(JSON.stringify(base), before);
    const oldest = h.badges.getAchievementBadges({ manualShowAccountAgeBadge: true, manualAccountAgeDate: "2000-01-01" }, new Date())[0];
    const maximum = h.badges.buildDirectoryBadge(oldest, base);
    assert.equal(maximum.current_tier, "ten_years");
    assert.equal(maximum.next_tier, undefined);
    assert.equal(Object.keys(maximum.tier_obtained_at ?? {}).length, 0);
    assert.equal(maximum.obtained_at, "2000-01-01T00:00:00.000Z");
    assert.equal(maximum.progress?.length, 0);
});

test("Unlocked uses the entered 2016 creation date instead of the ten-year anniversary in 2026", () => {
    const h = createHarness();
    const date = "2016-04-08";
    const badge = h.badges.getAchievementBadges({ manualShowAccountAgeBadge: true, manualAccountAgeDate: date }, new Date())[0];
    const base = {
        badge_id: 18,
        tiers: ["Seed", "Sprout", "Sapling", "Bud", "Blossom", "Redwood", "Sequoia", "Bristlecone", "Stromatolite", "Primordial"].map((name, i) => ({ name, key: i === 9 ? "ten_years" : `year_${i + 1}` })),
        tier_obtained_at: { ten_years: "2026-04-08T00:00:00.000Z" },
    };
    const native = h.badges.buildDirectoryBadge(badge, base);
    assert.equal(native.current_tier, "ten_years");
    const unlocked = (native.current_tier ? native.tier_obtained_at?.[native.current_tier] : undefined) ?? native.obtained_at;
    assert.equal(unlocked, `${date}T00:00:00.000Z`);
    assert.equal(base.tier_obtained_at.ten_years, "2026-04-08T00:00:00.000Z");
});

test("Invalid or incomplete badge years safely fall back to the profile creation date", () => {
    const h = createHarness();
    const createdAt = new Date("2020-01-01T12:00:00Z");
    for (const year of ["", "2", "2014", "Infinity", String(new Date().getFullYear() + 1)]) {
        assert.equal(h.data.parseAccountAgeYear(year), null);
        h.data.settings.store.manualAccountAgeYear = year;
        const badge = h.badges.getAchievementBadges({ manualShowAccountAgeBadge: true, manualAccountAgeYear: year }, createdAt)[0];
        assert.equal(badge.obtainedAt, createdAt.toISOString());
    }
    assert.equal(h.data.parseAccountAgeYear("2015"), 2015);
});

interface UiNode {
    type: unknown;
    props: Record<string, unknown>;
    children: unknown[];
}

function uiNodes(value: unknown): UiNode[] {
    if (Array.isArray(value)) return value.flatMap(uiNodes);
    if (!value || typeof value !== "object" || !("children" in value) || !Array.isArray(value.children)) return [];
    const node = value as UiNode;
    return [node, ...node.children.flatMap(uiNodes)];
}

test("Badge controls allow full date typing, display saved years and reset both overrides", () => {
    const h = createHarness();
    const Button = Object.assign(() => null, { Sizes: { SMALL: "small" }, Colors: { PRIMARY: "primary" } });
    const fields = evaluate<typeof import("../src/testcordplugins/FakeUserSwitcher/ProfileExtras")>("../src/testcordplugins/FakeUserSwitcher/ProfileExtras.tsx", {
        "@components/ErrorBoundary": { __esModule: true, default: "ErrorBoundary" },
        "@components/FormSwitch": { FormSwitch: "FormSwitch" },
        "@webpack": { findComponentByCodeLazy: () => Object.assign(() => null, { $$vencordGetWrappedComponent: () => "NativeFrame" }) },
        "@webpack/common": { Button, Select: "Select", Text: "Text", TextInput: "TextInput", React: {
            Fragment: "Fragment", createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
        } },
        "./badges": h.badges, "./data": h.data,
    });
    let nodes = uiNodes(fields.BadgeFields());
    const date = nodes.find(node => node.props.name === "manualAccountAgeDate");
    const toggle = nodes.find(node => node.props.title === "Account Age badge");
    assert.ok(date && toggle);
    assert.equal(date.props.type, "text");
    assert.ok(!date.props.disabled);
    h.data.settings.store.manualAccountAgeYear = "2015";
    nodes = uiNodes(fields.BadgeFields());
    assert.equal(nodes.find(node => node.props.name === "manualAccountAgeDate")?.props.value, "2015-01-01");
    (toggle.props.onChange as (value: boolean) => void)(true);
    for (const value of ["2", "2015", "2015-", "2015-06-", "2015-06-15"]) {
        (date.props.onChange as (value: string) => void)(value);
        nodes = uiNodes(fields.BadgeFields());
        assert.equal(nodes.find(node => node.props.name === "manualAccountAgeDate")?.props.value, value);
    }
    assert.equal(h.data.settings.store.manualAccountAgeDate, "2015-06-15");
    assert.equal(h.data.settings.store.manualAccountAgeYear, "");
    nodes = uiNodes(fields.BadgeFields());
    const reset = nodes.find(node => node.type === Button);
    assert.ok(reset);
    (reset.props.onClick as () => void)();
    assert.equal(h.data.settings.store.manualAccountAgeYear, "");
    assert.equal(h.data.settings.store.manualAccountAgeDate, "");
    assert.ok(!nodes.some(node => node.props.title === "Spoof profile frame" || node.props.title === "Spoof custom status"));
});

test("Profile frame picker renders visual previews with fallback and toggles selection", () => {
    const h = createHarness();
    const NativeFrame = () => null;
    let wrappedComponent: unknown = NativeFrame;
    const findCodes: unknown[] = [];
    const fields = evaluate<typeof import("../src/testcordplugins/FakeUserSwitcher/ProfileExtras")>("../src/testcordplugins/FakeUserSwitcher/ProfileExtras.tsx", {
        "@components/ErrorBoundary": { __esModule: true, default: "ErrorBoundary" },
        "@components/FormSwitch": { FormSwitch: "FormSwitch" },
        "@webpack": {
            findComponentByCodeLazy: (...codes: unknown[]) => {
                findCodes.push(...codes);
                return Object.assign(() => null, { $$vencordGetWrappedComponent: () => wrappedComponent });
            },
        },
        "@webpack/common": { Button: "Button", Select: "Select", Text: "Text", TextInput: "TextInput", React: {
            Fragment: "Fragment", createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
        } },
        "./badges": h.badges, "./data": h.data,
    });
    assert.deepEqual(findCodes, ["DT/PwH"]);

    const frames = [
        { skuId: "frame-1", name: "Always Watching", config: { skuId: "frame-1", layers: [{ id: "l1" }], innerWidth: 300 } },
        { skuId: "frame-2", name: "Starlight", config: { skuId: "frame-2", layers: [{ id: "l2" }], innerWidth: 300 } },
    ];

    function expand(value: unknown): UiNode[] {
        return uiNodes(value).flatMap(node => typeof node.type === "function"
            ? [node, ...expand((node.type as (props: Record<string, unknown>) => unknown)(node.props))]
            : [node]);
    }

    let nodes = expand(fields.ProfileFrameFields({ frames }));
    assert.ok(nodes.some(node => node.props.className === "fus-mf-effect-grid fus-mf-grid-scroll"));
    assert.ok(nodes.some(node => node.type === NativeFrame && node.props.frame === frames[0].config));
    assert.ok(nodes.some(node => node.type === NativeFrame && node.props.frame === frames[1].config));

    const firstTile = nodes.find(node => node.props.title === "Always Watching");
    assert.ok(firstTile);
    (firstTile.props.onClick as () => void)();
    assert.equal(JSON.parse(h.data.settings.store.manualProfileFrameConfig).skuId, "frame-1");

    nodes = expand(fields.ProfileFrameFields({ frames }));
    const selectedTile = nodes.find(node => node.props.title === "Always Watching");
    assert.match(String(selectedTile?.props.className), /fus-mf-effect-item--selected/);

    // Clicking the already selected frame clears it.
    (selectedTile?.props.onClick as () => void)();
    assert.equal(h.data.settings.store.manualProfileFrameConfig, "null");

    // When Discord's native preview component is unavailable, fall back to the static collectible image.
    wrappedComponent = undefined;
    nodes = expand(fields.ProfileFrameFields({ frames }));
    const fallbackImg = nodes.find(node => node.type === "img" && node.props.alt === "Always Watching");
    assert.equal(fallbackImg?.props.src, "https://cdn.discordapp.com/media/v1/collectibles-shop/frame-1/static");
});

test("Cosmetic dropdowns mount on demand, retain closing content and disable hidden inputs", () => {
    const source = readFileSync(new URL("../src/testcordplugins/FakeUserSwitcher/modal.tsx", import.meta.url), "utf8");
    const ast = ts.createSourceFile("modal.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const collapse = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "MfCollapse");
    assert.ok(collapse);
    let wasOpened = false;
    let effect = () => {};
    const settings = { store: { disableAnimations: false } };
    const module = { exports: (_props: { open: boolean; label: string; onToggle: () => void; children: string; }) => null as unknown };
    runInNewContext(transformSync(`${collapse.getText(ast)}; module.exports = MfCollapse;`, { loader: "tsx", format: "cjs" }).code, {
        module, settings, React: {
            createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
            useState: () => [wasOpened, (value: boolean) => { wasOpened = value; }],
            useEffect: (callback: () => void) => { effect = callback; },
        },
    });
    const props = { open: false, label: "Badges", onToggle() {}, children: "badge inputs" };
    let nodes = uiNodes(module.exports(props));
    assert.ok(!nodes.some(node => node.props.className === "fus-mf-collapse-body"));
    nodes = uiNodes(module.exports({ ...props, open: true }));
    assert.ok(nodes.some(node => node.props.className === "fus-mf-collapse-body"));
    assert.equal(nodes.find(node => node.props.className === "vc-fus-collapse-panel")?.props.inert, false);
    effect();
    settings.store.disableAnimations = true;
    nodes = uiNodes(module.exports(props));
    assert.ok(nodes.some(node => node.props.className === "fus-mf-collapse-body"));
    assert.equal(nodes[0].props["data-open"], false);
    assert.equal(nodes[0].props["data-animations-disabled"], true);
    const panel = nodes.find(node => node.props.className === "vc-fus-collapse-panel");
    assert.equal(panel?.props.inert, true);
    assert.equal(panel?.props["aria-hidden"], true);
});

test("Cosmetic headers use current theme colors and panels slide with reduced-motion support", () => {
    const css = readFileSync(new URL("../src/testcordplugins/FakeUserSwitcher/manualFields.css", import.meta.url), "utf8");
    assert.match(css, /\.vc-fus-cosmetics \.fus-mf-collapse-header\s*\{[^}]*color: var\(--text-default, var\(--text-normal, #dbdee1\)\)/);
    assert.match(css, /transition: grid-template-rows 0\.35s cubic-bezier\(0\.4, 0, 0\.2, 1\), opacity 0\.35s/);
    assert.match(css, /data-animations-disabled="true"/);
    assert.match(css, /prefers-reduced-motion: reduce/);
});

test("Every cosmetic group owns its related controls and pickers", () => {
    const source = readFileSync(new URL("../src/testcordplugins/FakeUserSwitcher/modal.tsx", import.meta.url), "utf8");
    const ast = ts.createSourceFile("modal.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const groups = new Map<string, string>();
    function visit(node: ts.Node) {
        if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === "MfCollapse") {
            for (const attribute of node.openingElement.attributes.properties) {
                if (ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === "label" && attribute.initializer && ts.isStringLiteral(attribute.initializer)) {
                    groups.set(attribute.initializer.text, node.getText(ast));
                }
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.deepEqual([...groups.keys()], ["Badges", "Profile banner", "Profile colors", "Avatar decoration", "Nameplate", "Profile effect", "Profile frame", "Custom status", "Name tag"]);
    const badges = groups.get("Badges") ?? "";
    for (const control of ["BadgeFields", "manualPublicFlags", "manualNitroLevel", "manualBoostMonths", "manualCustomBadgeIds", "manualOldName"]) assert.ok(badges.includes(control));
    assert.ok(!badges.includes("manualNameplate") && !badges.includes("StatusFields"));
    const banner = groups.get("Profile banner") ?? "";
    for (const control of ["manualOverlayBanner", "manualOverlayBannerDataUrl", "uploadManualImage"]) assert.ok(banner.includes(control));
    const nameplate = groups.get("Nameplate") ?? "";
    for (const control of ["manualNameplateAsset", "manualNameplateSkuId", "manualNameplatePalette", "manualNameplateLabel", "spoofNameplate"]) assert.ok(nameplate.includes(control));
    assert.ok((groups.get("Avatar decoration") ?? "").includes("manualDecorationAsset"));
    assert.ok((groups.get("Profile effect") ?? "").includes("manualProfileEffectAsset"));
    assert.ok((groups.get("Profile frame") ?? "").includes("ProfileFrameFields"));
    assert.ok((groups.get("Custom status") ?? "").includes("StatusFields"));
    assert.ok((groups.get("Name tag") ?? "").includes("NameTagFields"));
});

test("Overlay custom banner supports image URLs, uploaded data URLs, hex colors, and restoring the real banner", async () => {
    const h = createHarness();
    Reflect.set(h.me, "banner", "real_banner_hash");
    await h.plugin.start();
    const s = h.data.settings.store;
    s.overlaySelf = true;
    s.manualBanner = "https://example.com/manual-only.png";
    h.data.setEnabled(true);

    // Blank overlay banner preserves real banner and does not leak manualBanner.
    assert.equal((h.common.UserStore.getCurrentUser() as { banner?: string | null; }).banner, "real_banner_hash");
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), undefined);
    assert.equal(h.common.IconUtils.getUserBannerURL({ id: h.me.id, banner: "real_banner_hash" }), "real-banner");
    assert.equal(h.plugin.profileHook(h.me.id, { banner: "real_banner_hash" }).banner, "real_banner_hash");

    // Custom image/GIF URL overrides banner across user, profile, bannerHook, and IconUtils.
    s.manualOverlayBanner = "https://example.com/overlay.gif";
    h.data.notify();
    assert.equal((h.common.UserStore.getCurrentUser() as { banner?: string | null; }).banner, "https://example.com/overlay.gif");
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), "https://example.com/overlay.gif");
    assert.equal(h.common.IconUtils.getUserBannerURL({ id: h.me.id, banner: "real_banner_hash" }), "https://example.com/overlay.gif");
    assert.equal(h.plugin.profileHook(h.me.id, { banner: "real_banner_hash" }).banner, "https://example.com/overlay.gif");

    // Uploaded data URL takes precedence over manualOverlayBanner.
    s.manualOverlayBannerDataUrl = "data:image/png;base64,abc123";
    h.data.notify();
    assert.equal((h.common.UserStore.getCurrentUser() as { banner?: string | null; }).banner, "data:image/png;base64,abc123");
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), "data:image/png;base64,abc123");
    assert.equal(h.common.IconUtils.getUserBannerURL({ id: h.me.id, banner: "real_banner_hash" }), "data:image/png;base64,abc123");
    assert.equal(h.plugin.profileHook(h.me.id, { banner: "real_banner_hash" }).banner, "data:image/png;base64,abc123");

    // 3-digit and 6-digit #hex colors suppress the real image banner and set accentColor.
    s.manualOverlayBannerDataUrl = "";
    s.manualOverlayBanner = "#f07";
    h.data.notify();
    assert.equal((h.common.UserStore.getCurrentUser() as { banner?: string | null; accentColor?: number | null; }).banner, null);
    assert.equal((h.common.UserStore.getCurrentUser() as { accentColor?: number | null; }).accentColor, 0xff0077);
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), "");
    assert.equal(h.common.IconUtils.getUserBannerURL({ id: h.me.id, banner: "real_banner_hash" }), undefined);
    const hexProfile = h.plugin.profileHook(h.me.id, { banner: "real_banner_hash" });
    assert.equal(hexProfile.banner, null);
    assert.equal(hexProfile.accentColor, 0xff0077);

    // Clearing restores the real account banner.
    s.manualOverlayBanner = "";
    h.data.notify();
    assert.equal((h.common.UserStore.getCurrentUser() as { banner?: string | null; }).banner, "real_banner_hash");
    assert.equal(h.plugin.bannerHook({ displayProfile: { userId: h.me.id } }), undefined);
    assert.equal(h.common.IconUtils.getUserBannerURL({ id: h.me.id, banner: "real_banner_hash" }), "real-banner");
    assert.equal(h.plugin.profileHook(h.me.id, { banner: "real_banner_hash" }).banner, "real_banner_hash");
    h.plugin.stop();
});

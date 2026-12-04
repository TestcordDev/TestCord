/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run from the repository root: node src/equicordplugins/voiceChannelLog/recovery.assert.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import ts from "typescript";

const repo = resolve(import.meta.dirname, "../../..");
const selfId = "100000000000000001";
const otherId = "100000000000000002";
const channelId = "200000000000000001";
const outsideId = "200000000000000002";
const soundId = "300000000000000001";
const guildId = "400000000000000001";
const jsx = (type, props, key) => ({ type, props, key });

function loader(mocks = {}, globals = {}) {
    const cache = new Map();
    const shared = {
        "@api/Settings": { definePluginSettings(def) {
            const store = Object.fromEntries(Object.entries(def).map(([key, value]) => [key, value.default ?? value.options?.find(option => option.default)?.value]));
            return { def, store, use: () => store };
        } },
        "@api/DataStore": {},
        "@utils/types": { __esModule: true, default: plugin => plugin, OptionType: {} },
        "@utils/constants": { Devs: {}, EquicordDevs: {} },
        "@utils/css": { classNameFactory: () => name => `vc-voice-channel-log-${name}` },
        "@components/ErrorBoundary": { __esModule: true, default: { wrap: component => props => jsx(component, props) } },
        "@components/Button": { Button: "Button" },
        "@components/Paragraph": { Paragraph: "Paragraph" },
        "@plugins/showMeYourName": { __esModule: true, default: { name: "ShowMeYourName" } },
        "@api/PluginManager": { isPluginEnabled: () => true },
        "@webpack": { findByPropsLazy: () => ({}), findCssClassesLazy: () => ({}), findComponentByCodeLazy: () => "BlobMask" },
        "@vencord/discord-types/enums": { ChannelType: {} },
        "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" }
    };
    function load(file) {
        file = resolve(repo, file);
        if (cache.has(file)) return cache.get(file).exports;
        const module = { exports: {} };
        cache.set(file, module);
        const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
        });
        runInNewContext(outputText, {
            module, exports: module.exports, URL, AbortController, AbortSignal, DOMException, Uint8Array, Date, Error,
            console, btoa, IS_DEV: false, IS_DISCORD_DESKTOP: false,
            require(name) {
                if (name in mocks) return mocks[name];
                if (name.endsWith(".css")) return {};
                if (name.startsWith(".")) {
                    for (const suffix of ["", ".ts", ".tsx"]) {
                        const path = resolve(file, "..", name + suffix);
                        try { readFileSync(path); } catch { continue; }
                        return load(path);
                    }
                    throw new Error(`Missing fixture dependency ${name}`);
                }
                if (name in shared) return shared[name];
                throw new Error(`Unmocked dependency ${name}`);
            },
            ...globals
        }, { filename: file });
        return module.exports;
    }
    return load;
}

function expand(node) {
    if (Array.isArray(node)) return node.flatMap(expand);
    if (!node || typeof node !== "object") return [];
    if (typeof node.type === "function") return expand(node.type(node.props));
    return [node, ...expand(node.props?.children)];
}

function voiceFixture() {
    const state = { now: 100000, voiceChannelId: channelId, notifications: [], logs: [], blocked: new Set(), pendingApplication: undefined, stoppedActions: 0, accountId: selfId, historyResolve: undefined, historyOpened: 0, toasts: [], signal: undefined };
    const baseState = (userId = otherId, extra = {}) => ({ userId, channelId, oldChannelId: channelId, mute: false, deaf: false, selfVideo: false, selfStream: false, ...extra });
    state.seed = { [otherId]: baseState(), [selfId]: baseState(selfId) };
    const ClockDate = class extends Date { static now() { return state.now; } };
    const load = loader({
        "@api/Notifications": { showNotification: async notification => state.notifications.push(notification) },
        "@webpack": { findByPropsLazy: () => ({ fetchApplication: () => new Promise(resolve => { state.pendingApplication = resolve; }) }) },
        "@webpack/common": {
            SelectedChannelStore: { getVoiceChannelId: () => state.voiceChannelId },
            UserStore: { getCurrentUser: () => state.accountId ? { id: state.accountId } : undefined, getUser: id => ({ username: id, getAvatarURL: () => "avatar" }) },
            showToast: message => state.toasts.push(message), Toasts: { Type: { FAILURE: "failure" } },
            ChannelStore: { getChannel: () => ({ name: "Voice", guild_id: guildId }) },
            ChannelRouter: { transitionToChannel: id => { state.clicked = id; } },
            RelationshipStore: { isBlocked: id => state.blocked.has(id) },
            VoiceStateStore: { getVoiceStatesForChannel: () => state.seed, getAllVoiceStates: () => ({ [guildId]: state.seed }) },
            ApplicationStore: { getApplication: () => undefined }
        },
        "./components/LogsButton": {},
        "./components/CloneSoundModal": {},
        "./components/VoiceChannelLogEntryComponent": { openSoundboardHistoryModal: () => { state.historyOpened++; } },
        "./components/VoiceChannelLogModal": {},
        "./logs": { addLogEntry: entry => state.logs.push(entry), setCallStartTime() {} },
        "./utils": { startSoundActions: () => { state.signal = new AbortController(); }, stopSoundActions: () => { state.stoppedActions++; state.signal?.abort(); }, soundActionSignal: () => state.signal.signal },
        "./soundHistory": { recordSoundPlay: async play => { state.play = play; }, getSoundPlayHistory: () => new Promise(resolve => { state.historyResolve = resolve; }), shouldNotifyVoiceAlert: (last, now, cooldown) => last === undefined || now - last >= cooldown }
    }, { Date: ClockDate });
    const plugin = load("src/equicordplugins/voiceChannelLog/index.tsx").default;
    plugin.start();
    return { plugin, state, baseState, send: (...states) => plugin.flux.VOICE_STATE_UPDATES({ voiceStates: states }) };
}

test("subscribed voice transitions honor settings, actor/channel filters and independent cooldowns", () => {
    const { plugin, state, baseState, send } = voiceFixture();
    Object.assign(plugin.settings.store, { notifyStream: true, notifyCamera: true, logStream: false, logVideo: false });
    send(baseState(otherId, { selfStream: true }));
    assert.equal(state.notifications.length, 1, "the subscribed Flux handler must reach the alert helper even when logging is off");
    state.notifications[0].onClick();
    assert.equal(state.clicked, channelId);
    send(baseState(otherId, { selfStream: true, selfVideo: true }));
    assert.equal(state.notifications.length, 2, "camera cooldown must be independent of screenshare cooldown");
    send(baseState());
    send(baseState(otherId, { selfStream: true }));
    assert.equal(state.notifications.length, 2);
    state.now += 30000;
    send(baseState());
    send(baseState(otherId, { selfStream: true }));
    assert.equal(state.notifications.length, 3);
    send(baseState(selfId, { selfStream: true }));
    assert.equal(state.notifications.length, 3, "ignoreSelf defaults on");
    plugin.settings.store.ignoreSelf = false;
    send(baseState(selfId));
    send(baseState(selfId, { selfStream: true }));
    assert.equal(state.notifications.length, 4);
    plugin.settings.store.ignoreBlockedUsers = true;
    state.blocked.add(otherId);
    send(baseState());
    send(baseState(otherId, { selfVideo: true }));
    assert.equal(state.notifications.length, 4);
    state.blocked.clear();
    state.now += 30000;
    send(baseState(otherId, { channelId: outsideId, oldChannelId: channelId }));
    send(baseState(otherId, { channelId: outsideId, oldChannelId: outsideId, selfStream: true }));
    assert.equal(state.notifications.length, 4, "moving out must not alert for another channel");
    plugin.settings.store.onlyCurrentChannel = false;
    plugin.settings.store.permanent = true;
    send(baseState(otherId, { channelId: outsideId, oldChannelId: outsideId }));
    send(baseState(otherId, { channelId: outsideId, oldChannelId: outsideId, selfStream: true }));
    assert.equal(state.notifications.length, 5);
    assert.equal(state.notifications.at(-1).permanent, true);
    plugin.settings.store.notifyStream = false;
    state.now += 30000;
    send(baseState());
    send(baseState(otherId, { selfStream: true }));
    assert.equal(state.notifications.length, 5);
    plugin.stop();
    assert.equal(state.stoppedActions, 1);
    plugin.start();
    plugin.settings.store.notifyStream = true;
    send(baseState(otherId, { selfStream: true }));
    assert.equal(state.notifications.length, 6, "stop clears cooldown and old state");
});

test("late activity lookups cannot log after stop or a channel switch", async () => {
    const { plugin, state } = voiceFixture();
    const event = { applicationId: "500000000000000001", location: { channel_id: channelId }, participants: [{ user_id: otherId }] };
    plugin.flux.EMBEDDED_ACTIVITY_UPDATE_V2(event);
    assert.equal(typeof state.pendingApplication, "function");
    plugin.stop();
    state.pendingApplication({ name: "Late game" });
    await Promise.resolve();
    assert.equal(state.logs.some(log => log.activityName === "Late game"), false);
});

test("logout aborts history reads, late effects and state until connection reinitializes", async () => {
    const { plugin, state, baseState, send } = voiceFixture();
    plugin.settings.store.notifyStream = true;
    const pending = plugin.openSoundboardHistoryModal(soundId);
    const logCount = state.logs.length;
    state.accountId = undefined;
    plugin.flux.LOGOUT();
    state.historyResolve([]);
    await pending;
    assert.equal(state.signal.signal.aborted, true);
    assert.equal(state.historyOpened, 0);
    assert.equal(state.toasts.length, 0);
    send(baseState(otherId, { selfStream: true }));
    await plugin.flux.VOICE_CHANNEL_EFFECT_SEND({ userId: otherId, channelId, soundId });
    assert.equal(state.logs.length, logCount);
    assert.equal(state.notifications.length, 0);
    state.accountId = otherId;
    plugin.flux.CONNECTION_OPEN();
    assert.equal(state.logs.length, logCount, "reconnect seeds state without a synthetic join");
    assert.equal(state.signal.signal.aborted, false);
    send(baseState(selfId, { selfStream: true }));
    assert.equal(state.notifications.length, 1);
});

test("sound history is atomic, account-scoped, bounded and survives a fresh module", async () => {
    const saved = new Map([["VoiceChannelLog_soundHistory", [{ soundId, userId: otherId, channelId, timestamp: 1 }]]]);
    let accountId = selfId;
    let writes = Promise.resolve();
    let atomicCalls = 0;
    let deferredRead;
    let holdRead = false;
    const mocks = {
        "@api/DataStore": {
            get: key => holdRead ? new Promise(resolve => { deferredRead = () => resolve(structuredClone(saved.get(key))); }) : Promise.resolve(structuredClone(saved.get(key))),
            update(key, update) {
                atomicCalls++;
                writes = writes.then(() => saved.set(key, structuredClone(update(saved.get(key)))));
                return writes;
            },
            set() { throw new Error("Non-atomic write is forbidden"); }
        },
        "@webpack/common": { UserStore: { getCurrentUser: () => accountId ? { id: accountId } : undefined } }
    };
    const history = loader(mocks)("src/equicordplugins/voiceChannelLog/soundHistory.ts");
    await Promise.all(Array.from({ length: 50 }, (_, timestamp) => history.recordSoundPlay({ soundId, userId: timestamp % 2 ? selfId : otherId, channelId, timestamp })));
    assert.equal(atomicCalls, 50);
    assert.equal((await history.getSoundPlayHistory(soundId)).length, 50);
    assert.equal(history.getSoundPlaySummary(await history.getSoundPlayHistory(soundId)).users.length, 2);
    accountId = otherId;
    assert.equal((await history.getSoundPlayHistory(soundId)).length, 0, "another account must not inherit history");
    await history.recordSoundPlay({ soundId, userId: selfId, channelId, timestamp: 100 });
    assert.equal((await history.getSoundPlayHistory(soundId)).length, 1);
    accountId = selfId;
    const reloaded = loader(mocks)("src/equicordplugins/voiceChannelLog/soundHistory.ts");
    assert.equal((await reloaded.getSoundPlayHistory(soundId)).length, 50);
    holdRead = true;
    const pendingRead = reloaded.getSoundPlayHistory(soundId);
    accountId = otherId;
    deferredRead();
    await assert.rejects(() => pendingRead, /Account changed/);
    holdRead = false;
    accountId = selfId;
    const many = Array.from({ length: 6000 }, (_, timestamp) => ({ soundId: String(1000 + timestamp), userId: selfId, channelId, timestamp }));
    assert.equal(history.addSoundPlayToHistory(many, { soundId, userId: selfId, channelId, timestamp: 6001 }).length, 5000);
    const repeated = many.map(play => ({ ...play, soundId }));
    assert.equal(history.addSoundPlayToHistory(repeated, { soundId, userId: selfId, channelId, timestamp: 6001 }).length, 1000);
    assert.throws(() => history.addSoundPlayToHistory([], { soundId: "../bad", userId: selfId, channelId, timestamp: 1 }), /Invalid/);
    accountId = undefined;
    await assert.rejects(async () => history.recordSoundPlay({ soundId, userId: selfId, channelId, timestamp: 1 }), /account/i);
    assert.equal(saved.get("VoiceChannelLog_soundHistory").length, 1, "unscoped interrupted data must be preserved, not guessed or reassigned");
});

test("sound actions use normal permission-checked upload, visible failures and stop cancellation", async () => {
    const state = { accountId: selfId, canCreate: true, fetches: 0, uploads: [], toasts: [], responseStatus: 200, resolveFetch: undefined, delayed: false, playing: [], saved: [] };
    const guild = { id: guildId, ownerId: otherId, name: "Test server" };
    const load = loader({
        "@api/AudioPlayer": { playAudio(_url, options) {
            const player = { options, stopped: false, deleted: false, stop() { this.stopped = true; }, delete() { this.deleted = true; } };
            state.playing.push(player);
            return player;
        } },
        "@utils/web": { saveFile: file => state.saved.push(file) },
        "@webpack": { findByPropsLazy: (...keys) => keys.includes("uploadSound") ? { uploadSound: async sound => { state.uploads.push(sound); } } : {} },
        "@webpack/common": {
            UserStore: { getCurrentUser: () => ({ id: state.accountId }) },
            GuildStore: { getGuild: id => id === guildId ? guild : undefined, getGuilds: () => ({ [guildId]: guild }) },
            PermissionStore: { getGuildPermissions: () => state.canCreate ? 1n : 0n },
            PermissionsBits: { CREATE_GUILD_EXPRESSIONS: 1n },
            SoundboardStore: { getSoundById: () => ({ name: "Beep", volume: 0.5, emojiName: "🔔" }) },
            showToast: (message, type) => state.toasts.push({ message, type }),
            Toasts: { Type: { FAILURE: "failure", SUCCESS: "success" } }
        }
    }, {
        File,
        fetch: async (_url, options) => {
            state.fetches++;
            if (state.delayed) await new Promise(resolve => { state.resolveFetch = resolve; });
            options.signal.throwIfAborted();
            return { ok: state.responseStatus === 200, status: state.responseStatus, arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer };
        }
    });
    const utils = load("src/equicordplugins/voiceChannelLog/utils.ts");
    const { cloneSound } = load("src/equicordplugins/voiceChannelLog/components/CloneSoundModal.tsx");
    utils.startSoundActions();
    await cloneSound(soundId, guildId, utils.soundActionSignal());
    assert.equal(state.uploads.length, 1);
    assert.equal(state.uploads[0].sound, "data:audio/ogg;base64,AQIDBA==", "all bytes must be read before normal upload");
    assert.equal(state.uploads[0].volume, 0.5);
    state.canCreate = false;
    await assert.rejects(() => cloneSound(soundId, guildId, utils.soundActionSignal()), /permission/i);
    assert.equal(state.fetches, 1, "missing permission must not fetch or upload");
    state.canCreate = true;
    state.delayed = true;
    let pending = cloneSound(soundId, guildId, utils.soundActionSignal());
    state.canCreate = false;
    state.resolveFetch();
    await assert.rejects(() => pending, /permissions changed/i);
    assert.equal(state.uploads.length, 1);
    state.canCreate = true;
    pending = cloneSound(soundId, guildId, utils.soundActionSignal());
    state.accountId = otherId;
    state.resolveFetch();
    await assert.rejects(() => pending, /account.*changed/i);
    assert.equal(state.uploads.length, 1);
    state.accountId = selfId;
    pending = cloneSound(soundId, guildId, utils.soundActionSignal());
    utils.stopSoundActions();
    state.resolveFetch();
    await assert.rejects(() => pending, { name: "AbortError" });
    assert.equal(state.uploads.length, 1, "stopping during fetch must never upload");
    utils.startSoundActions();
    state.delayed = false;
    state.responseStatus = 403;
    await utils.downloadSound(soundId);
    assert.match(state.toasts.at(-1).message, /403/);
    assert.equal(state.toasts.at(-1).type, "failure");
    assert.equal(state.saved.length, 0);
    utils.playSound(soundId);
    state.playing[0].options.onError(new Error("decode"));
    assert.match(state.toasts.at(-1).message, /Could not play/);
    utils.playSound(soundId);
    utils.stopSoundActions();
    assert.equal(state.playing.at(-1).stopped, true);
    assert.equal(state.playing.at(-1).deleted, true);
    assert.throws(() => utils.soundActionSignal(), /stopped/);
});

test("soundboard subscriber saves eligible actors only and ignores late completion after stop", async () => {
    const { plugin, state } = voiceFixture();
    const event = { userId: otherId, channelId, soundId };
    await plugin.flux.VOICE_CHANNEL_EFFECT_SEND(event);
    assert.equal(state.play.userId, otherId);
    assert.equal(state.logs.filter(log => log.type === "soundboard").length, 1);
    state.blocked.add(otherId);
    plugin.settings.store.ignoreBlockedUsers = true;
    await plugin.flux.VOICE_CHANNEL_EFFECT_SEND(event);
    assert.equal(state.logs.filter(log => log.type === "soundboard").length, 1);
    state.blocked.clear();
    await plugin.flux.VOICE_CHANNEL_EFFECT_SEND({ ...event, channelId: outsideId });
    assert.equal(state.logs.filter(log => log.type === "soundboard").length, 1);
    plugin.settings.store.logSoundboard = false;
    await plugin.flux.VOICE_CHANNEL_EFFECT_SEND(event);
    assert.equal(state.logs.filter(log => log.type === "soundboard").length, 1);
    plugin.settings.store.logSoundboard = true;
    const pending = plugin.flux.VOICE_CHANNEL_EFFECT_SEND(event);
    plugin.stop();
    await pending;
    assert.equal(state.logs.filter(log => log.type === "soundboard").length, 1);
});

test("existing log actions open fresh account history and display read failures", async () => {
    const effects = [];
    const states = [];
    let failRead = false;
    let modal;
    const toast = [];
    const load = loader({
        "./CloneSoundModal": { openCloneSoundModal() {} },
        "./VoiceChannelLogEntryIcons": { __esModule: true, default: () => null },
        "../logs": { getCallStartTime: () => null },
        "../soundHistory": {
            getSoundPlayHistory: async () => { if (failRead) throw new Error("read failed"); return [{ soundId, userId: otherId, channelId, timestamp: 1 }]; },
            getSoundPlaySummary: () => ({ plays: 0, users: [] }), formatSoundPlaySummary: () => "No saved plays"
        },
        "../utils": { cl: name => name, getSoundName: () => "Beep", formatElapsedTime: () => "", soundActionSignal: () => new AbortController().signal },
        "@utils/discord": { openUserProfile() {} },
        "@webpack/common": {
            UserStore: { getCurrentUser: () => ({ id: selfId }), getUser: id => ({ username: id, getAvatarURL: () => "avatar" }) },
            useStateFromStores: (_stores, select) => select(),
            useEffect: effect => effects.push(effect),
            useState: value => [value, next => states.push(next)],
            openModal: render => { modal = render({}); },
            Modal: "Modal", Tooltip: ({ children }) => children({}), Clickable: "Clickable",
            showToast: message => toast.push(message), Toasts: { Type: { FAILURE: "failure" } }
        }
    });
    const component = load("src/equicordplugins/voiceChannelLog/components/VoiceChannelLogEntryComponent.tsx");
    const nodes = expand(component.VoiceChannelLogEntryComponent({ logEntry: { type: "soundboard", soundId, userId: otherId, channelId, timestamp: new Date(0) }, channel: { getGuildId: () => guildId } }));
    const history = nodes.find(node => node.props?.["aria-label"] === "View play history");
    assert.ok(history, "history action must be reachable from real log entries");
    for (const label of ["Play sound", "Save sound", "Clone to server"]) assert.ok(nodes.some(node => node.props?.["aria-label"] === label), label);
    await history.props.onClick();
    assert.ok(modal);
    failRead = true;
    await history.props.onClick();
    assert.match(toast.at(-1), /Could not load sound history/);
    effects[0]();
    await Promise.resolve();
    await Promise.resolve();
    assert.ok(states.includes("Could not load sound history."));
});

test("sessions command reports real sessions locally with proper newlines and activity state", () => {
    const sent = [];
    const session = (sessionId, extra = {}) => ({ sessionId, status: "online", clientInfo: { client: "desktop", os: "linux" }, activities: [], ...extra });
    let sessions = { all: session("all"), a: session("a", { activities: [{ name: "Custom Status", type: 4, state: "Working" }] }), b: session("b", { status: "idle", clientInfo: { client: "mobile", os: "android" } }) };
    const plugin = loader({
        "@api/Commands": { ApplicationCommandInputType: { BUILT_IN: 1 }, sendBotMessage: (channel, message) => sent.push({ channel, ...message }) },
        "@api/Notifications": {},
        "@webpack/common": { SessionsStore: { getSessions: () => sessions, getSession: () => sessions.a } },
        "./components/RenameButton": {},
        "./utils": {}
    })("src/plugins/betterSessions/index.tsx").default;
    const command = plugin.commands.find(command => command.name === "sessions");
    assert.equal(command.inputType, 1);
    command.execute([], { channel: { id: channelId } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, channelId);
    assert.match(sent[0].content, /^Active sessions \(2\)\n/);
    assert.equal(sent[0].content.includes("\\n"), false);
    for (const detail of ["desktop", "linux", "mobile", "android", "idle", "[current session]", "Working"]) assert.ok(sent[0].content.includes(detail), detail);
    sessions = {};
    sent.length = 0;
    command.execute([], { channel: { id: channelId } });
    assert.match(sent[0].content, /Active sessions \(0\)/);
    sessions = { a: session("a", { activities: [{ name: "x".repeat(5000) + "END", type: 0 }] }) };
    sent.length = 0;
    command.execute([], { channel: { id: channelId } });
    assert.ok(sent.every(message => message.content.length <= 1900));
    assert.ok(sent.map(message => message.content).join("").includes("END"), "pagination must not discard activities");
});

test("inline header/reply avatars keep name wrappers, source guild and validated size", () => {
    const avatarCalls = [];
    const props = { message: { author: { id: otherId }, channel_id: channelId }, withMentionPrefix: false };
    const plugin = loader({
        "@webpack/common": {
            useState: () => [false, () => {}],
            ChannelStore: { getChannel: () => ({ guild_id: guildId }) },
            SelectedGuildStore: { getGuildId: () => "wrong-guild" },
            UserStore: {}, GuildRoleStore: {}
        },
        "@plugins/editUsers/images": { useUserAvatarURL: (...args) => { avatarCalls.push(args); return "avatar"; } }
    })("src/plugins/mentionAvatars/index.tsx").default;
    let image = expand(plugin.UsernameAvatar(props)).find(node => node.type === "img");
    assert.equal(image.props.width, 16);
    assert.equal(avatarCalls.at(-1)[1], guildId);
    assert.equal(plugin.renderHeaderAvatar(props).type, plugin.UsernameAvatar, "patches must return a keyed React boundary, never directly call a hook-using component");
    plugin.settings.store.replyAvatarSize = 20;
    plugin.settings.store.headerAvatarShape = "rounded";
    image = expand(plugin.UsernameAvatar({ ...props, withMentionPrefix: true })).find(node => node.type === "img");
    assert.equal(image.props.width, 20);
    assert.equal(image.props.style.borderRadius, "4px");
    plugin.settings.store.headerAvatarSize = Number.NaN;
    image = expand(plugin.UsernameAvatar(props)).find(node => node.type === "img");
    assert.equal(image.props.width, 16);
    assert.doesNotThrow(() => expand(plugin.UsernameAvatar({ message: undefined })));
    const customName = jsx("b", { children: "Nickname" });
    const mention = expand(plugin.renderUsername({ user: props.message.author, username: "original", showMeYourNameMention: customName }));
    assert.ok(mention.some(node => node === customName), "existing ShowMeYourName mention takes precedence");
    const patch = plugin.patches.find(patch => patch.find === '="SYSTEM_TAG"').replacement;
    const re = new RegExp(patch.match.source.replaceAll("\\i", "(?:[A-Za-z_$][\\w$]*)"), patch.match.flags);
    const fixture = 'function header(p){return h("span",{onClick:n,onContextMenu:o,children:smynName??originalName,"data-text":plainName})}';
    const result = fixture.replace(re, patch.replace.replaceAll("$self", "avatarPlugin"));
    assert.notEqual(result, fixture);
    assert.match(result, /avatarPlugin\.renderHeaderAvatar\(arguments\[0\]\)/);
    assert.match(result, /smynName\?\?originalName/);
    assert.match(result, /"data-text":plainName/);
    assert.doesNotThrow(() => new Function(`return ${result}`));
});

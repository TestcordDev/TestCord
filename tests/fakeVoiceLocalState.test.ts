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

const source = readFileSync(new URL("../src/testcordplugins/FakeVoicePremium/index.tsx", import.meta.url), "utf8")
    .replace(/^import .*;\r?\n/gm, "")
    .replace("export let faked", "let faked")
    .replace("export default definePlugin(", "globalThis.plugin = definePlugin(");
const keys = ["fakeMute", "fakeDeafen", "fakeStream", "fakeGame", "fakeCam", "cutMicTransmission"] as const;
type Config = Record<typeof keys[number], boolean>;
interface LocalState {
    selfMute?: boolean;
    selfDeaf?: boolean;
    mute?: boolean;
    deaf?: boolean;
    selfVideo?: boolean;
    sessionId?: string;
}
interface Plugin {
    patches: Array<{ find: string; replacement: { match: RegExp; replace: string; }; }>;
    start(): void;
    stop(): void;
    useLocalVoiceState<T extends LocalState>(state: T): T;
    toggle(value: boolean, key: keyof Config): boolean;
}

function createHarness() {
    const listeners = new Map<string, () => void>();
    const cleanups: Array<() => void> = [];
    let renders = 0;
    let audioChanges = 0;
    const store = new Proxy<Config>({ fakeMute: true, fakeDeafen: true, fakeStream: false, fakeGame: false, fakeCam: false, cutMicTransmission: false }, {
        set(target, key: keyof Config, value: boolean) {
            target[key] = value;
            listeners.get(`plugins.FakeVoicePremium.${key}`)?.();
            return true;
        }
    });
    const sandbox = {
        definePlugin: (plugin: unknown) => plugin,
        settings: { store, pluginName: "FakeVoicePremium" },
        PRESET_KEYS: keys,
        EquicordDevs: { omaw: {} },
        TestcordDevs: { x2b: {}, dot: {}, sirphantom89: {}, hyyven: {} },
        ErrorBoundary: { wrap: (component: unknown) => component },
        ApplicationCommandInputType: { BUILT_IN: 1 },
        findStoreLazy: () => ({}),
        findByCodeLazy: () => () => {},
        SelectedChannelStore: { getVoiceChannelId: () => null },
        MediaEngineStore: { isSelfMute: () => false, isSelfDeaf: () => false },
        VoiceActions: { setSelfMute: () => { audioChanges++; } },
        SettingsStore: {
            addChangeListener: (key: string, listener: () => void) => listeners.set(key, listener),
            removeChangeListener: (key: string) => listeners.delete(key)
        },
        React: {
            useReducer: () => [0, () => { renders++; }],
            useEffect: (effect: () => () => void) => cleanups.push(effect())
        },
        document: { addEventListener() {}, removeEventListener() {} },
        plugin: undefined as Plugin | undefined,
        controls: undefined as { setFakeVoiceEnabled(enabled: boolean): void; applyCustomConfig(config: Config): void; } | undefined
    };
    vm.createContext(sandbox);
    vm.runInContext(transformSync(`${source}\nglobalThis.controls = { setFakeVoiceEnabled, applyCustomConfig };`, { loader: "tsx", format: "cjs" }).code, sandbox);
    const { plugin, controls } = sandbox;
    assert.ok(plugin);
    assert.ok(controls);
    plugin.start();
    return { plugin, controls, store, cleanups, listeners, getRenders: () => renders, getAudioChanges: () => audioChanges, sandbox };
}

test("Local indicators mirror the transmitted fake flags without changing audio", () => {
    const { plugin, controls, store, getAudioChanges, sandbox } = createHarness();
    const state = { sessionId: "self", selfMute: false, selfDeaf: false, mute: true, deaf: true, selfVideo: true };
    assert.deepEqual({ ...plugin.useLocalVoiceState(state) }, state);
    controls.setFakeVoiceEnabled(true);
    const displayed = plugin.useLocalVoiceState(state);
    assert.equal(displayed.selfMute, plugin.toggle(state.selfMute, "fakeMute"));
    assert.equal(displayed.selfDeaf, plugin.toggle(state.selfDeaf, "fakeDeafen"));
    assert.equal(displayed.selfMute, true);
    assert.equal(displayed.selfDeaf, true);
    assert.equal(displayed.mute, true);
    assert.equal(displayed.deaf, true);
    assert.equal(displayed.selfVideo, true);
    assert.equal(sandbox.MediaEngineStore.isSelfMute(), false);
    assert.equal(sandbox.MediaEngineStore.isSelfDeaf(), false);
    assert.equal(getAudioChanges(), 0);
    assert.equal(state.selfMute, false);
    store.fakeMute = false;
    assert.equal(plugin.useLocalVoiceState({ selfMute: true }).selfMute, false);
    controls.setFakeVoiceEnabled(false);
    assert.equal(plugin.useLocalVoiceState({ selfMute: true }).selfMute, true);
});

test("Indicators refresh on settings, presets and toggles and unsubscribe on unmount", () => {
    const { plugin, controls, store, cleanups, listeners, getRenders } = createHarness();
    plugin.useLocalVoiceState({ selfMute: false, selfDeaf: false });
    controls.setFakeVoiceEnabled(true);
    assert.equal(getRenders(), 1);
    store.fakeDeafen = false;
    assert.equal(getRenders(), 2);
    const preset = { ...store, fakeMute: false, fakeDeafen: true };
    controls.applyCustomConfig(preset);
    assert.equal(plugin.useLocalVoiceState({ selfMute: true }).selfMute, false);
    assert.equal(plugin.useLocalVoiceState({ selfDeaf: false }).selfDeaf, true);
    store.fakeMute = true;
    assert.equal(plugin.useLocalVoiceState({ selfMute: false }).selfMute, true);
    assert.equal(plugin.useLocalVoiceState({ selfDeaf: true }).selfDeaf, false);
    for (const cleanup of cleanups) cleanup();
    const previousRenders = getRenders();
    controls.setFakeVoiceEnabled(false);
    assert.equal(getRenders(), previousRenders);
    plugin.stop();
    assert.equal(listeners.size, 0);
});

test("Display patches wrap only the React hook and leave the underlying selectors intact", () => {
    const { plugin } = createHarness();
    const fixtures = [
        [".merge({selfMute:", "function merge(e,n){let{sessionId:t,selfMute:u,selfDeaf:l}=n;return null!=e&&null!=t&&e.sessionId===t?e.merge({selfMute:u,selfDeaf:l}):e}const exported={oN:function(){return(0,u.cf)([l.default,r.Ay],s)}};"],
        ["impersonateStore:", "function c(e){let{impersonateStore:i}=e;return{selfMute:false,suppress:false,mute:false}}const exported={A:function(e){return(0,i.cf)([a.default,o.A,s.Ay,l.A,r.A],()=>c({channel:e,authenticationStore:a.default,voiceStateStore:o.A,mediaEngineStore:s.Ay,permissionStore:l.A,impersonateStore:r.A}))},k:c};"],
        [".isSelfDeaf(),deaf:", "function a(e){return{selfDeaf:n.isSelfDeaf(),deaf:false}}const exported={A:function(e){return(0,i.cf)([s.A,l.Ay,r.default],()=>a(e,s.A,l.Ay,r.default),[e])},N:a};"]
    ];
    for (const [find, code] of fixtures) {
        const patch = plugin.patches.find(patch => patch.find === find);
        assert.ok(patch);
        const match = new RegExp(patch.replacement.match.source.replaceAll("\\i", "(?:[A-Za-z_$][\\w$]*)"));
        assert.equal(Array.from(code.matchAll(new RegExp(match, "g"))).length, 1);
        const patched = code.replace(match, patch.replacement.replace);
        assert.equal(patched.slice(0, patched.indexOf("const exported")), code.slice(0, code.indexOf("const exported")));
        assert.equal(patched.includes("return $self.useLocalVoiceState((0,"), true);
        assert.doesNotThrow(() => new vm.Script(patched));
    }
});

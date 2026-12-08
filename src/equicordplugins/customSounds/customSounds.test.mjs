/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test src/equicordplugins/customSounds/customSounds.test.mjs
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

function harness() {
    const storage = new Map();
    const settings = { soundpack: "" };
    const writes = [];
    const errors = [];
    const audio = { created: 0, gains: [], closed: 0, previews: [] };
    let failWrites = false;
    const dataStore = {
        get: async key => structuredClone(storage.get(key)),
        set: async (key, value) => {
            if (failWrites) throw new Error("Fixture storage is full");
            writes.push(key);
            storage.set(key, structuredClone(value));
        }
    };
    class MockAudioContext {
        state = "suspended";
        destination = {};
        resume() { this.state = "running"; return Promise.resolve(); }
        close() { audio.closed++; return Promise.resolve(); }
        createMediaElementSource(element) {
            assert.equal(element.attached, undefined, "An element can only have one media source");
            element.attached = true;
            audio.created++;
            return { connect() {}, disconnect() { element.sourceDisconnected = true; } };
        }
        createGain() {
            const gain = { gain: { value: 1 }, connect() {}, disconnect() { gain.disconnected = true; } };
            audio.gains.push(gain);
            return gain;
        }
    }
    class MockFileReader {
        readAsDataURL(blob) {
            blob.arrayBuffer().then(buffer => {
                this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
                this.onloadend();
            });
        }
    }
    const context = vm.createContext({
        console: { log() {}, error: (...args) => errors.push(args) },
        crypto: webcrypto, atob, btoa, Blob, Uint8Array, ArrayBuffer, Map, Set, structuredClone,
        AudioContext: MockAudioContext, FileReader: MockFileReader
    });
    const apiUtils = { identifyAudioType: audio => audio.startsWith("data:") ? "data-uri" : "discord", audioProcessorFunctions: {}, registerSounds() {}, AudioType: { DISCORD: "discord" } };
    const common = {
        __esModule: true,
        React: {
            createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
            useRef: value => ({ current: value }), useState: value => [value, () => {}], useEffect() {}
        },
        useForceUpdater: () => () => {},
        makeRange: () => [],
        playAudio: (id, options) => {
            const preview = { id, options, volume: 100, stop() {} };
            audio.previews.push(preview);
            return preview;
        },
        showToast() {}, SoundpackStore: { getSoundpack: () => "" },
        SoundOverrideComponent() {},
        definePlugin: value => value,
        default: value => value,
        definePluginSettings: definition => {
            for (const [key, value] of Object.entries(definition)) if (value.default !== undefined) settings[key] = value.default;
            return { store: settings };
        },
        classNameFactory: prefix => suffix => prefix + suffix,
        findLazy: () => ({}),
        mapMangledModuleLazy: () => ({ getSoundpackMap: () => ({}) }),
        OptionType: {}, StartAt: {}, Devs: {}, EquicordDevs: {}, Margins: {}
    };
    Object.assign(apiUtils, { playAudio: common.playAudio });
    const modules = new Map();
    function load(file) {
        if (modules.has(file)) return modules.get(file);
        const source = readFileSync(new URL(file, import.meta.url), "utf8");
        const compiled = ts.transpileModule(source, { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.React } }).outputText;
        const module = { exports: {} };
        modules.set(file, module.exports);
        const require = path => {
            if (path.endsWith(".css")) return {};
            if (path === "@api/DataStore") return dataStore;
            if (path === "@api/AudioPlayer") return apiUtils;
            if (path === "@equicordplugins/_api/audioPlayer") return load("../_api/audioPlayer.ts");
            if (path === "./SoundOverrideComponent") return common;
            if (path === "./index") return load("./index.tsx");
            if (path.startsWith("./")) return load(path + ".ts");
            return common;
        };
        vm.runInContext(`(function(exports, require, module) { ${compiled}\n})`, context, { filename: file })(module.exports, require, module);
        return module.exports;
    }
    const plugin = load("./index.tsx");
    const api = load("../_api/audioPlayer.ts").default;
    apiUtils.audioProcessorFunctions.CustomSounds = plugin.getCustomSoundURL;
    return {
        ...plugin, plugin: plugin.default, api, settings, storage, writes, audio, errors,
        store: load("./audioStore.ts"), boost: load("./volumeBoost.ts"), component: load("./SoundOverrideComponent.tsx").SoundOverrideComponent,
        setFailWrites: value => { failWrites = value; },
        override: id => JSON.parse(settings[id]),
        process: id => { const data = { audio: id, volume: 100, type: "discord", speed: 1 }; plugin.getCustomSoundURL(data); return data; }
    };
}

const uri = "data:audio/wav;base64,AQIDBA==";
const file = { id: "old-upload-id", name: "old.wav", type: "audio/wav", dataUri: uri };
const custom = { id: "message1", enabled: true, selectedSound: "custom", selectedFileId: file.id, volume: 350 };
const backup = { overrides: [custom], files: [file] };
const hash = createHash("sha256").update(Buffer.from([1, 2, 3, 4])).digest("hex");

async function seeded() {
    const h = harness();
    await h.importSettings(JSON.stringify(backup));
    return h;
}

test("malformed JSON, invalid settings and files leave settings, audio and cache untouched", async () => {
    const h = await seeded();
    const previousSettings = structuredClone(h.settings);
    const previousStorage = structuredClone(h.storage);
    const writes = h.writes.length;
    for (const input of [
        "{", "null", "{}", '{"overrides":{}}', '{"overrides":[],"files":{}}',
        { overrides: [{ id: "enabled", enabled: true }] },
        { overrides: [{ ...custom, volume: 501 }] },
        { overrides: [{ ...custom, enabled: "true" }] },
        { overrides: [{ ...custom, selectedFileId: {} }] },
        { overrides: [{ ...custom, selectedFileId: "missing-upload" }] },
        { overrides: [custom, custom] },
        { ...backup, files: [file, { ...file, id: "broken", dataUri: "data:audio/wav;base64,???" }] },
        { ...backup, files: [file, file] }
    ]) {
        await assert.rejects(h.importSettings(typeof input === "string" ? input : JSON.stringify(input)));
        assert.deepEqual(h.settings, previousSettings);
        assert.deepEqual(h.storage, previousStorage);
        assert.equal(h.writes.length, writes);
        assert.equal(h.process("message1").audio, uri);
    }
});

test("legacy bundled audio is decoded, remapped, cached and survives an export/import round trip", async () => {
    const h = harness();
    h.storage.set("ScattrdCustomSounds", { untouched: { id: "untouched", name: "keep.wav", type: "audio/wav", buffer: new ArrayBuffer(1), dataUri: "data:audio/wav;base64,AA==" } });
    await h.importSettings(JSON.stringify(backup));
    assert.equal(h.override("message1").selectedFileId, hash);
    assert.equal(h.override("message1").volume, 350);
    assert.equal(h.process("message1").audio, uri);
    assert.equal(h.process("message1").volume, 350);
    assert.equal(h.writes[0], "ScattrdCustomSounds");
    assert.ok(h.storage.get("ScattrdCustomSounds").untouched);
    assert.deepEqual([...new Uint8Array(h.storage.get("ScattrdCustomSounds")[hash].buffer)], [1, 2, 3, 4]);
    h.settings.mute = JSON.stringify({ enabled: false, selectedSound: "default", volume: 500, useFile: false });
    h.settings.unmute = JSON.stringify({ enabled: false, selectedSound: "custom", selectedFileId: hash, volume: 350, useFile: false });
    const exported = await h.exportSettings();
    assert.equal(exported.files.length, 1, "Referenced files are deduplicated and unreferenced uploads excluded");
    assert.equal(exported.files[0].id, hash);
    assert.equal(exported.files[0].dataUri, uri);
    assert.ok(exported.overrides.some(o => o.id === "mute" && o.volume === 500));
    const restored = harness();
    await restored.importSettings(JSON.stringify(exported));
    assert.equal(restored.process("message1").audio, uri);
    assert.equal(restored.override("message1").volume, 350);
    assert.equal(restored.override("mute").volume, 500);
});

test("settings-only backups reuse existing uploads and regenerate missing data URIs on export", async () => {
    const h = harness();
    h.storage.set("ScattrdCustomSounds", { [file.id]: { id: file.id, name: file.name, type: file.type, buffer: Uint8Array.from([1, 2, 3, 4]).buffer } });
    await h.importSettings(JSON.stringify({ overrides: [custom] }));
    assert.equal(h.override("message1").selectedFileId, file.id);
    assert.equal(h.process("message1").audio, uri);
    const stored = h.storage.get("ScattrdCustomSounds");
    delete stored[file.id].dataUri;
    const exported = await h.exportSettings();
    assert.equal(exported.files[0].dataUri, uri);
    delete h.storage.get("ScattrdCustomSounds")[file.id];
    await assert.rejects(h.exportSettings(), /referenced audio file is missing/);
});

test("storage failures do not reset existing overrides or their cache", async () => {
    const h = await seeded();
    const previousSettings = structuredClone(h.settings);
    const previousStorage = structuredClone(h.storage);
    h.setFailWrites(true);
    await assert.rejects(h.importSettings(JSON.stringify({ overrides: [], files: [file] })), /storage is full/);
    assert.deepEqual(h.settings, previousSettings);
    assert.deepEqual(h.storage, previousStorage);
    assert.equal(h.process("message1").audio, uri);
});

test("shared AudioPlayer processing preserves 0-500% volume with gain reuse, live updates and cleanup", async () => {
    const h = harness();
    await h.importSettings(JSON.stringify({ overrides: [{ id: "message1", enabled: true, volume: 500 }] }));
    const originalProcess = h.api.processAudio;
    await h.plugin.start();
    const element = { volume: 1 };
    const player = {
        preprocessDataOriginal: { audio: "message1", volume: 1, speed: 1 },
        preprocessDataCurrent: { audio: "message1", volume: 5, speed: 1 },
        _audio: Promise.resolve(element), destroyAudio() { assert.fail("Volume changes must reuse the element"); }
    };
    h.api.processAudio(player);
    await Promise.resolve();
    assert.equal(element.volume, 1, "HTMLMediaElement stays in its valid range");
    assert.equal(h.audio.gains[0].gain.value, 5);
    h.plugin.applyBoost(player, element);
    assert.equal(h.audio.created, 1, "The loaded-data hook reuses the existing source");
    for (const volume of [350, 50, 0, 100, 500]) {
        h.settings.message1 = JSON.stringify({ enabled: true, selectedSound: "default", volume });
        h.api.processAudio(player);
        await Promise.resolve();
        assert.equal(element.volume, Math.min(1, volume / 100));
        assert.equal(h.audio.gains[0].gain.value, Math.max(1, volume / 100));
    }
    h.plugin.stop();
    assert.equal(h.api.processAudio, originalProcess);
    assert.equal(h.audio.gains[0].gain.value, 1);
    h.plugin.applyBoost(player, element);
    assert.equal(h.audio.gains[0].gain.value, 1, "Stopped plugins cannot reapply gain");
    h.plugin.cleanupBoost(element);
    assert.equal(element.sourceDisconnected, true);
    assert.equal(h.audio.gains[0].disconnected, true);
    assert.equal(h.audio.closed, 1);
    assert.equal(h.audio.created, 1);
    assert.equal(h.errors.length, 0);
});

test("preview uses the override ID and the 500% slider saves before reprocessing", async () => {
    const h = await seeded();
    const override = h.override("message1");
    let saves = 0;
    const tree = h.component({ type: { id: "message1", name: "Message 1" }, override, onChange: async () => { saves++; h.settings.message1 = JSON.stringify(override); } });
    const nodes = [];
    function walk(node) {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== "object") return;
        nodes.push(node);
        walk(node.props?.children);
    }
    walk(tree);
    const preview = nodes.find(node => node.props?.children?.includes("Preview"));
    await preview.props.onClick();
    assert.equal(h.audio.previews[0].id, "message1", "The shared processor resolves custom and seasonal audio with saved volume");
    const slider = nodes.find(node => node.props?.maxValue === 500);
    assert.equal(slider.props.initialValue, 350);
    await slider.props.onValueChange(500);
    assert.equal(saves, 1);
    assert.equal(h.override("message1").volume, 500);
    assert.equal(h.audio.previews[0].volume, 500);
});

test("later audio-processing wrappers still call the shared processor after CustomSounds stops", async () => {
    const h = harness();
    h.boost.startVolumeBoost();
    const customProcess = h.api.processAudio;
    h.api.processAudio = player => customProcess(player);
    h.boost.stopVolumeBoost();
    const player = {
        preprocessDataOriginal: { audio: "message1", volume: 0.5, speed: 1 },
        preprocessDataCurrent: { audio: "message1", volume: 0.5, speed: 1 },
        _audio: null,
        destroyAudio() { assert.fail("Unchanged audio must not be destroyed"); }
    };
    h.api.processAudio(player);
    assert.equal(player._volume, 0.5);
    assert.equal(player.preprocessDataCurrent.volume, 0.5);
});

test("boost hooks compose with AudioPlayerAPI patches in either order", () => {
    const h = harness();
    const fixture = 'class P{constructor(a,b,c,d){this.name=a;this._volume=c}ensureAudio(){let e=new Audio;e.src=r(123)(`./${this.name}.mp3`);e.onloadeddata=()=>{e.play()};return e}destroyAudio(){let e=this.element;e.pause(),e.src="",this._audio=null}stop(){this.destroyAudio()}other(){let x="could not play audio";let e={onerror:()=>{let x=1},onended:()=>this.destroyAudio(),a:1};e.onerror=()=>{let x=1};e.onended=()=>this.destroyAudio(),e.a=1;let y=new Audio((0,n.a)(e));y.play()}}';
    const customPatches = h.plugin.patches[0].replacement;
    const apiPatches = h.api.patches[0].replacement;
    function apply(source, replacements, name) {
        for (const { match, replace } of replacements) {
            const pattern = new RegExp(match.source.replaceAll("\\i", "(?:[A-Za-z_$][\\w$]*)"), match.flags);
            assert.equal([...source.matchAll(new RegExp(pattern.source, "g"))].length, 1, String(match));
            source = source.replace(pattern, replace.replaceAll("$self", name));
        }
        return source;
    }
    for (const order of [false, true]) {
        const source = order
            ? apply(apply(fixture, apiPatches, "api"), customPatches, "custom")
            : apply(apply(fixture, customPatches, "custom"), apiPatches, "api");
        new vm.Script(source);
        assert.ok(source.includes("custom.applyBoost(this,e)"));
        assert.ok(source.includes("custom.cleanupBoost(e)"));
        assert.ok(source.includes("api.registerSounds(123)"));
    }
});

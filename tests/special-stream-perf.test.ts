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

function load<T>(path: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}, select = (source: string) => source): T {
    const source = select(readFileSync(new URL(`../src/testcordplugins/${path}`, import.meta.url), "utf8"));
    const module = { exports: {} };
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module, exports: module.exports,
        require: (name: string) => { assert.ok(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name]; },
        ...globals
    });
    return module.exports as T;
}

function timers() {
    let next = 0;
    const pending = new Map<number, { callback: () => unknown; delay: number; }>();
    return {
        pending,
        setTimeout(callback: () => unknown, delay: number) { pending.set(++next, { callback, delay }); return next; },
        clearTimeout(id: number) { pending.delete(id); },
        fire() {
            const entry = pending.entries().next().value;
            assert.ok(entry, "Expected a pending timer");
            pending.delete(entry[0]);
            return entry[1].callback();
        }
    };
}

function deferred<T>() {
    let resolve: (value: T) => void = () => { throw new Error("Promise not initialized"); };
    let reject: (reason: unknown) => void = () => { throw new Error("Promise not initialized"); };
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const Logger = class { info() { } warn() { } error() { } };

function previewSender() {
    const clock = timers();
    const events = new Map<string, (event: { streamKey: string; }) => void>();
    const posts: ReturnType<typeof deferred<void>>[] = [];
    const sender = load<typeof import("../src/testcordplugins/StreamEnhancer/previewSender")>("StreamEnhancer/previewSender.ts", {
        "@utils/Logger": { Logger },
        "@webpack/common": {
            UserStore: { getCurrentUser: () => ({ id: "me" }) },
            FluxDispatcher: {
                subscribe: (event: string, handler: (event: { streamKey: string; }) => void) => events.set(event, handler),
                unsubscribe: (event: string) => events.delete(event)
            },
            RestAPI: { post() { const request = deferred<void>(); posts.push(request); return request.promise; } }
        }
    }, { ...clock, Date: { now: () => 100_000 } });
    sender.startPreviewSender({ isEnabled: () => true, getThumbnail: () => "cover", getIntervalMs: () => 60_000 });
    const emit = (event: string, streamKey = "call:channel:me") => events.get(event)?.({ streamKey });
    return { sender, clock, posts, events, emit };
}

test("preview cover changes cannot overlap a pending upload", async () => {
    const h = previewSender();
    h.emit("STREAM_CREATE");
    h.clock.fire();
    assert.equal(h.posts.length, 1);
    h.sender.previewCoverChanged();
    assert.equal(h.clock.pending.size, 0);
    assert.equal(h.posts.length, 1);
    h.posts[0].resolve();
    await flush();
    assert.equal(h.clock.pending.size, 1);
    assert.equal([...h.clock.pending.values()][0].delay, 5000);
    h.sender.stopPreviewSender();
    assert.equal(h.clock.pending.size, 0);
    assert.equal(h.events.size, 0);
});

for (const outcome of ["resolve", "reject"] as const) {
    test(`a ${outcome} from a stopped preview sender cannot schedule or back off its replacement`, async () => {
        const h = previewSender();
        h.emit("STREAM_CREATE");
        h.clock.fire();
        h.sender.stopPreviewSender();
        h.sender.startPreviewSender({ isEnabled: () => true, getThumbnail: () => "new cover", getIntervalMs: () => 60_000 });
        h.emit("STREAM_CREATE");
        if (outcome === "resolve") h.posts[0].resolve();
        else h.posts[0].reject({ body: { retry_after: 900 } });
        await flush();
        assert.equal(h.clock.pending.size, 1);
        assert.equal([...h.clock.pending.values()][0].delay, 1000);
        h.clock.fire();
        assert.equal(h.posts.length, 2);
        h.sender.stopPreviewSender();
        h.posts[1].resolve();
        await flush();
        assert.equal(h.clock.pending.size, 0);
    });
}

test("deleting an older own stream does not cancel the new stream's preview", () => {
    const h = previewSender();
    h.emit("STREAM_CREATE", "call:old:me");
    h.emit("STREAM_CREATE", "call:new:me");
    h.emit("STREAM_DELETE", "call:old:me");
    assert.equal(h.clock.pending.size, 1);
    h.sender.stopPreviewSender();
});

test("preview uploads remain serialized across stream restarts", async () => {
    for (const stopPlugin of [false, true]) {
        const h = previewSender();
        h.emit("STREAM_CREATE");
        h.clock.fire();
        if (stopPlugin) {
            h.sender.stopPreviewSender();
            h.sender.startPreviewSender({ isEnabled: () => true, getThumbnail: () => "new cover", getIntervalMs: () => 60_000 });
        } else h.emit("STREAM_DELETE");
        h.emit("STREAM_CREATE");
        h.clock.fire();
        assert.equal(h.posts.length, 1, "the old request must settle before a replacement uploads");
        h.posts[0].resolve();
        await flush();
        h.clock.fire();
        assert.equal(h.posts.length, 2);
        h.sender.stopPreviewSender();
        h.posts[1].resolve();
        await flush();
        assert.equal(h.clock.pending.size, 0);
    }
});

function previewLoader() {
    const clock = timers();
    const images: Array<{ src: string; crossOrigin: string; onload: (() => void) | null; onerror: (() => void) | null; removeAttribute(name: string): void; }> = [];
    const config = { previewTweaksEnabled: true, customPreviewUrl: "https://image.example/cover", previewFlipX: false, previewFlipY: false };
    let uploads = 0;
    let draws = 0;
    const loader = load<{
        refreshCustomPreview(): void;
        stopCustomPreviewLoader(): void;
        setPreviewUploadTrigger(trigger: () => void): void;
    }>("StreamEnhancer/settings.tsx", {}, {
        ...clock, logger: new Logger(),
        Image: class {
            src = ""; crossOrigin = ""; onload: (() => void) | null = null; onerror: (() => void) | null = null;
            constructor() { images.push(this); }
            removeAttribute(name: string) { if (name === "src") this.src = ""; }
        },
        document: { createElement: () => ({
            width: 0, height: 0,
            getContext: () => ({ translate() { }, scale() { }, drawImage() { draws++; } }),
            toDataURL: () => "data:image/jpeg;base64,YQ=="
        }) },
        getConfig: () => config,
        getCustomPreviewSource: () => config.customPreviewUrl,
        getPreviewUploadWidth: () => 1920,
        getPreviewUploadHeight: () => 1080,
        shouldSpoofStreamPanelPreview: () => true,
        previewCoverChanged() { },
        Toasts: { show() { }, genId: () => "toast", Type: { FAILURE: 0 } }
    }, source => source.slice(source.indexOf("const customPreviewCache:"), source.indexOf("const previewReloadKeys")));
    loader.setPreviewUploadTrigger(() => { uploads++; });
    return { loader, clock, images, config, uploads: () => uploads, draws: () => draws };
}

test("stopped cover loads cannot recreate canvas or retry timers", () => {
    for (const event of ["onload", "onerror"] as const) {
        const h = previewLoader();
        h.loader.refreshCustomPreview();
        const callback = h.images[0][event];
        h.loader.stopCustomPreviewLoader();
        callback?.();
        assert.equal(h.images[0].onload, null);
        assert.equal(h.images[0].onerror, null);
        assert.equal(h.images[0].src, "");
        assert.equal(h.clock.pending.size, 0);
        assert.equal(h.draws(), 0);
        assert.equal(h.uploads(), 0);
    }
});

test("cover retry backoff survives reads and is canceled when preview tweaks are disabled", () => {
    const h = previewLoader();
    h.loader.refreshCustomPreview();
    h.images[0].onerror?.();
    h.loader.refreshCustomPreview();
    assert.equal(h.images.length, 1);
    assert.equal(h.clock.pending.size, 1);
    h.config.previewTweaksEnabled = false;
    h.loader.refreshCustomPreview();
    assert.equal(h.clock.pending.size, 0);
});

test("changing cover transforms cancels the old image and keeps successful loading behavior", () => {
    const h = previewLoader();
    h.loader.refreshCustomPreview();
    const stale = h.images[0].onload;
    h.config.previewFlipX = true;
    h.loader.refreshCustomPreview();
    stale?.();
    assert.equal(h.images[0].src, "");
    assert.equal(h.uploads(), 0);
    h.images[1].onload?.();
    assert.equal(h.draws(), 1);
    assert.equal(h.uploads(), 1);
    h.loader.refreshCustomPreview();
    assert.equal(h.images.length, 2);
    h.loader.stopCustomPreviewLoader();
});

function localPreview() {
    const reads: ReturnType<typeof deferred<Blob | undefined>>[] = [];
    const urls = new Set<string>();
    let notifications = 0;
    const preview = load<typeof import("../src/testcordplugins/StreamEnhancer/customPreviewImage")>("StreamEnhancer/customPreviewImage.ts", {
        "@api/DataStore": {
            get: () => { const read = deferred<Blob | undefined>(); reads.push(read); return read.promise; },
            set: async () => { }, del: async () => { }
        }
    }, { URL: {
        createObjectURL: () => { const url = `blob:${urls.size + 1}`; urls.add(url); return url; },
        revokeObjectURL: (url: string) => urls.delete(url)
    } });
    preview.setLocalPreviewChangeListener(() => { notifications++; });
    return { preview, reads, urls, notifications: () => notifications };
}

test("clearing a file invalidates its pending read without restoring an obsolete object URL", async () => {
    const h = localPreview();
    h.preview.requestLocalPreview();
    await h.preview.clearLocalPreview();
    h.reads[0].resolve(new Blob(["image"]));
    await flush();
    assert.equal(h.preview.getLocalPreviewUrl(), null);
    assert.equal(h.urls.size, 0);
    assert.equal(h.notifications(), 0);
});

test("a missing preview file is loaded once rather than on every render", async () => {
    const h = localPreview();
    h.preview.requestLocalPreview();
    h.reads[0].resolve(undefined);
    await flush();
    h.preview.requestLocalPreview();
    assert.equal(h.reads.length, 1);
});

test("local preview teardown revokes URLs and invalidates late reads", async () => {
    const h = localPreview();
    const first = h.preview.loadLocalPreview();
    h.reads[0].resolve(new Blob(["image"]));
    await first;
    assert.equal(h.urls.size, 1);
    const late = h.preview.loadLocalPreview();
    h.preview.releaseLocalPreview();
    assert.equal(h.urls.size, 0);
    h.reads[1].resolve(new Blob(["old image"]));
    await late;
    assert.equal(h.urls.size, 0);
    assert.equal(h.preview.getLocalPreviewUrl(), null);
    assert.equal(h.notifications(), 1);
});

function autoWatch() {
    const clock = timers();
    const reads: ReturnType<typeof deferred<void>>[] = [];
    const events = new Map<string, (payload?: unknown) => void>();
    let now = 100_000;
    let watches = 0;
    const watcher = load<{
        startAutoWatch(): void; stopAutoWatch(): void; pollAutoWatchConfiguredStreams(): void;
    }>("StreamEnhancer/state.ts", {}, {
        ...clock, Date: { now: () => now },
        loadAutoWatchPreferences: () => { const read = deferred<void>(); reads.push(read); return read.promise; },
        autoWatchConfiguredStreams: () => { watches++; },
        autoWatchRetryDelayMs: 100, autoWatchPollDurationMs: 10_000, autoWatchPollIntervalMs: 1000,
        applicationStreamingStore: {}, channelRtcStore: {},
        FluxDispatcher: { subscribe: (event: string, handler: () => void) => events.set(event, handler), unsubscribe: (event: string) => events.delete(event) },
        persistAutoWatchPreferences() { },
        normalizeUserId: () => null, getUserIdFromStreamKey: () => null,
        autoWatchConfiguredStream() { }
    }, source => `${source.slice(source.indexOf("let autoWatchRetryTimeout:"), source.indexOf("// True from the first change"))}\n${source.slice(source.indexOf("const scheduleAutoWatchConfiguredStreams ="), source.indexOf("export const isStreamParticipant ="))}`);
    return { watcher, clock, reads, events, advance: (ms: number) => { now += ms; }, watches: () => watches };
}

test("stopping auto-watch while preferences load prevents watches and timer resurrection", async () => {
    const h = autoWatch();
    h.watcher.startAutoWatch();
    h.watcher.stopAutoWatch();
    h.reads[0].resolve();
    await flush();
    assert.equal(h.watches(), 0);
    assert.equal(h.clock.pending.size, 0);
});

test("overlapping auto-watch polls keep only the latest timer", async () => {
    const h = autoWatch();
    h.watcher.startAutoWatch();
    h.watcher.pollAutoWatchConfiguredStreams();
    h.reads[1].resolve();
    await flush();
    h.reads[0].resolve();
    await flush();
    assert.equal(h.watches(), 1);
    assert.equal(h.clock.pending.size, 1);
    h.watcher.stopAutoWatch();
    assert.equal(h.clock.pending.size, 0);
});

test("voice-channel events start a bounded auto-watch poll rather than treating the payload as a deadline", async () => {
    const h = autoWatch();
    h.watcher.startAutoWatch();
    h.events.get("VOICE_CHANNEL_SELECT")?.({ channelId: "voice" });
    h.reads[1].resolve();
    await flush();
    h.reads[0].resolve();
    await flush();
    assert.equal(h.watches(), 1);
    assert.equal(h.clock.pending.size, 1);
    h.advance(10_000);
    h.clock.fire();
    h.reads[2].resolve();
    await flush();
    assert.equal(h.clock.pending.size, 0);
    h.watcher.stopAutoWatch();
});

function mediaTrack(kind: string) {
    const listeners = new Set<() => void>();
    return {
        kind, stopped: 0, readyState: "live", enabled: true, contentHint: "",
        stop() { this.stopped++; this.readyState = "ended"; },
        addEventListener(_event: string, listener: () => void) { listeners.add(listener); },
        removeEventListener(_event: string, listener: () => void) { listeners.delete(listener); },
        listeners
    };
}

function mediaStream(tracks: ReturnType<typeof mediaTrack>[]) {
    return {
        getTracks: () => tracks,
        getVideoTracks: () => tracks.filter(t => t.kind === "video"),
        getAudioTracks: () => tracks.filter(t => t.kind === "audio"),
        removeTrack: (track: ReturnType<typeof mediaTrack>) => { tracks.splice(tracks.indexOf(track), 1); },
        addTrack: (track: ReturnType<typeof mediaTrack>) => { tracks.push(track); }
    };
}

function shareCapture() {
    const display = deferred<ReturnType<typeof mediaStream>>();
    const inputs: ReturnType<typeof deferred<ReturnType<typeof mediaStream>>>[] = [];
    const frames: Array<{ isConnected: boolean; }> = [];
    const contexts: Array<{ closed: boolean; }> = [];
    const original = () => display.promise;
    const mediaDevices = { getDisplayMedia: original as (constraints?: { audio?: boolean; }) => Promise<ReturnType<typeof mediaStream>>, getUserMedia: () => {
        const request = deferred<ReturnType<typeof mediaStream>>();
        inputs.push(request);
        return request.promise;
    } };
    const capture = load<typeof import("../src/testcordplugins/StreamEnhancer/shareCapture")>("StreamEnhancer/shareCapture.ts", {
        "./settings": { getConfiguredStreamFps: () => 60 }
    }, {
        Date, console, navigator: { mediaDevices }, window: {},
        document: {
            createElement: () => {
                const frame = { isConnected: false, contentWindow: { navigator: { mediaDevices } }, style: {}, remove() { this.isConnected = false; } };
                frames.push(frame);
                return frame;
            },
            body: { appendChild: (frame: { isConnected: boolean; }) => { frame.isConnected = true; } }
        },
        AudioContext: class {
            closed = false;
            constructor() { contexts.push(this); }
            async close() { this.closed = true; }
            createMediaStreamDestination() { return { stream: mediaStream([mediaTrack("audio")]) }; }
            createGain() { return { connect() { } }; }
            createMediaStreamSource() { return { connect() { } }; }
        }
    });
    capture.installShareCapture();
    capture.setPendingShare({ kind: "device", id: "camera", audio: "input" });
    return { capture, display, inputs, mediaDevices, original, frames, contexts };
}

test("share teardown closes owned audio, restores track methods, and removes the clean iframe", async () => {
    const h = shareCapture();
    const video = mediaTrack("video");
    const originalStop = video.stop;
    const request = h.mediaDevices.getDisplayMedia({ audio: true });
    h.inputs[0].resolve(mediaStream([video]));
    await flush();
    const input = mediaTrack("audio");
    h.inputs[1].resolve(mediaStream([input]));
    const stream = await request;
    assert.equal(h.contexts.length, 1);
    assert.equal(video.listeners.size, 1);
    h.capture.uninstallShareCapture();
    assert.equal(h.contexts[0].closed, true);
    assert.equal(video.stop, originalStop);
    assert.equal(video.listeners.size, 0);
    assert.equal(video.stopped, 0);
    assert.equal(input.stopped, 1);
    assert.equal(stream.getAudioTracks()[0].stopped, 1);
    assert.equal(h.frames[0].isConnected, false);
    assert.equal(h.mediaDevices.getDisplayMedia, h.original);
    h.capture.uninstallShareCapture();
    assert.equal(input.stopped, 1);
});

test("stopping a shared video releases sound exactly once without stopping Discord-owned video during teardown", async () => {
    const h = shareCapture();
    const video = mediaTrack("video");
    const request = h.mediaDevices.getDisplayMedia({ audio: true });
    h.inputs[0].resolve(mediaStream([video]));
    await flush();
    const input = mediaTrack("audio");
    h.inputs[1].resolve(mediaStream([input]));
    await request;
    assert.equal(h.capture.setLiveShareAudio(false), true);
    video.stop();
    assert.equal(video.stopped, 1);
    assert.equal(video.listeners.size, 0);
    assert.equal(input.stopped, 1);
    assert.equal(h.capture.setLiveShareAudio(true), false);
    h.capture.uninstallShareCapture();
    assert.equal(input.stopped, 1);
});

test("late display capture does not acquire sound after uninstall", async () => {
    const h = shareCapture();
    h.capture.setPendingShare({ kind: "desktop", id: "screen", audio: "input" });
    const request = h.mediaDevices.getDisplayMedia({ audio: true });
    h.capture.uninstallShareCapture();
    h.display.resolve(mediaStream([mediaTrack("video")]));
    await flush();
    assert.equal(h.inputs.length, 0);
    assert.equal(h.frames.length, 0);
    await request;
});

test("an input that arrives after uninstall is closed without attaching it to the share", async () => {
    const h = shareCapture();
    const video = mediaTrack("video");
    const request = h.mediaDevices.getDisplayMedia({ audio: true });
    h.inputs[0].resolve(mediaStream([video]));
    await flush();
    h.capture.uninstallShareCapture();
    const input = mediaTrack("audio");
    h.inputs[1].resolve(mediaStream([input]));
    const stream = await request;
    assert.equal(input.stopped, 1);
    assert.equal(h.contexts[0].closed, true);
    assert.equal(video.listeners.size, 0);
    assert.equal(stream.getAudioTracks().length, 0);
});

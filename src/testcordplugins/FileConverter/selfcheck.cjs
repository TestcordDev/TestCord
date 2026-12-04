/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
// Run from the repo root: node src/userplugins/FileConverter/selfcheck.cjs
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { buildSync } = require("esbuild");

const root = fs.mkdtempSync(path.join(__dirname, ".check-"));
process.env.TMPDIR = root;
function load(file, mocks = {}) {
    const result = buildSync({ entryPoints: [path.join(__dirname, file)], bundle: true, write: false, platform: "node", format: "cjs", external: Object.keys(mocks), logLevel: "silent" });
    const module = new Module(path.join(__dirname, file + ".cjs"), moduleParent);
    module.filename = path.join(__dirname, file + ".cjs");
    module.paths = Module._nodeModulePaths(__dirname);
    const originalRequire = module.require.bind(module);
    module.require = name => mocks[name] ?? originalRequire(name);
    module._compile(result.outputFiles[0].text, module.filename);
    return module.exports;
}
const moduleParent = module;
const native = load("native.ts");
const { PRESETS, normalizeOptions, detectMediaKind, replaceExtension } = load("ffmpeg/presets.ts");
const ffmpeg = args => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { stdio: "pipe" });
const probe = file => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", file]).toString()).streams;
(async () => {
    await native.checkAvailable(null);
    assert.equal(detectMediaKind("x.MKV"), "video");
    assert.equal(detectMediaKind("x.gif"), "gif");
    assert.equal(detectMediaKind("x.txt"), null);
    assert.equal(replaceExtension("clip.final.mkv", "mp4"), "clip.final.mp4");
    assert.deepEqual(normalizeOptions({ crf: NaN, compressCrf: 1000, gifFps: -1, gifMaxSize: Infinity, x264Preset: "-y;evil" }), { crf: 20, compressCrf: 51, gifFps: 1, gifMaxSize: 480, x264Preset: "veryfast" });
    const video = path.join(root, "fixture.mp4");
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=0.5", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
    const gif = path.join(root, "fixture.gif");
    ffmpeg(["-i", video, "-vf", "fps=5,scale=63:47", gif]);
    const wav = path.join(root, "fixture.wav");
    ffmpeg(["-i", video, "-vn", wav]);
    for (const preset of PRESETS) {
        const input = preset.accepts.includes("gif") ? gif : video;
        const result = await native.convert(null, "test-" + preset.id, new Uint8Array(fs.readFileSync(input)), path.basename(input), preset.id, {});
        assert.ok("data" in result, preset.id + ": " + JSON.stringify(result));
        const output = path.join(root, "out-" + preset.id + "." + preset.ext);
        fs.writeFileSync(output, result.data);
        const streams = probe(output);
        assert.ok(streams.length > 0, preset.id + " has no streams");
        if (["mp3", "flac", "wav"].includes(preset.id)) assert.ok(streams.every(s => s.codec_type === "audio"));
        if (preset.id === "remux-mp4") assert.equal(streams[0].codec_name, probe(video)[0].codec_name);
        if (preset.id === "gif-webm") assert.equal(streams[0].codec_name, "vp8");
        if (preset.id === "gif") assert.equal(streams[0].codec_name, "gif");
    }
    const audio = await native.convert(null, "audio", new Uint8Array(fs.readFileSync(wav)), "audio.wav", "mp3", {});
    assert.ok("data" in audio);
    assert.ok("error" in await native.convert(null, "invalid", new Uint8Array([1]), "../evil.mp4", "evil", {}));
    assert.ok("error" in await native.convert(null, "bad", new Uint8Array([1, 2, 3]), "bad.mp4", "mp3", {}));
    await assert.rejects(() => native.fetchAttachment(null, "https://example.com/file.mp4", 100), /Only Discord/);
    await assert.rejects(() => native.fetchAttachment(null, "http://cdn.discordapp.com/file.mp4", 100), /Only Discord/);
    const oldFetch = global.fetch;
    let fetchOptions;
    global.fetch = async (_url, options) => { fetchOptions = options; return new Response(new Uint8Array(8)); };
    await assert.rejects(() => native.fetchAttachment(null, "https://cdn.discordapp.com/a", 4), /size limit/);
    assert.equal(fetchOptions.redirect, "error");
    global.fetch = oldFetch;
    const pending = native.convert(null, "cancel", new Uint8Array(fs.readFileSync(video)), "a.mp4", "compress", {});
    assert.notEqual(native.progress(null, "cancel"), null);
    native.cancel(null, "cancel");
    assert.match((await pending).error, /cancelled/);
    assert.equal(native.progress(null, "cancel"), null);
    const { FFmpegService, AbortError } = load("ffmpeg/FFmpegService.ts");
    const previousNative = global.VencordNative;
    global.VencordNative = { pluginHelpers: { FileConverter: Object.fromEntries(Object.entries(native).filter(([, value]) => typeof value === "function").map(([name, fn]) => [name, (...args) => Promise.resolve(fn(null, ...args))])) } };
    const service = new FFmpegService();
    await service.load();
    const serviceFile = await service.convert(new Blob([fs.readFileSync(video)]), "input.mp4", PRESETS[0]);
    assert.equal(serviceFile.type, "audio/mpeg");
    assert.ok(serviceFile.size > 0);
    const waiting = service.convert(new Blob([fs.readFileSync(video)]), "input.mp4", PRESETS[0]);
    service.dispose();
    await assert.rejects(waiting, AbortError);
    await assert.rejects(() => service.load(), AbortError);
    service.resume();
    await service.load();
    global.VencordNative = previousNative;
    const first = { id: "first", filename: "a.wav", mimeType: "audio/wav", channelId: "channel", item: { file: new File(["audio"], "a.wav") }, spoiler: true, description: "kept" };
    const other = { id: "other" };
    let uploads = [first, other];
    class Uploader { constructor(item, channelId) { this.item = item; this.channelId = channelId; } }
    const converter = load("utils/converter.ts", {
        "@utils/Logger": { Logger: class { error() {} } },
        "@vencord/discord-types/enums": { CloudUploadPlatform: { WEB: 1 } },
        "@webpack/common": { DraftType: { ChannelMessage: 0 }, ChannelStore: {}, UploadHandler: {}, CloudUploader: Uploader,
            UploadAttachmentStore: { getUploads: () => uploads },
            UploadManager: { setUploads: value => { uploads = value.uploads; assert.equal(value.draftType, 0); } } },
        "../settings": { settings: { store: { maxInputSizeMB: 1 } } }
    });
    const converted = new File(["converted"], "a.mp3");
    converter.replaceUpload(first, converted, 0);
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].item.file, converted);
    assert.equal(uploads[0].spoiler, true);
    assert.equal(uploads[0].description, "kept");
    assert.equal(uploads[1], other);
    assert.throws(() => converter.replaceUpload(first, converted, 0), /no longer/);
    assert.throws(() => converter.checkInputSize(2 * 1048576), /input limit/);
    const { collectMedia, pickClicked, isDiscordMediaUrl } = load("utils/media.ts");
    assert.equal(isDiscordMediaUrl("https://cdn.discordapp.com.evil.test/x.mp4"), false);
    const attachment = { id: "123", filename: "a.mp4", url: "https://cdn.discordapp.com/attachments/1/123/a.mp4", content_type: "video/mp4", size: 12 };
    const media = collectMedia({ attachments: [attachment], embeds: [], messageSnapshots: [{ message: { attachments: [attachment], embeds: [] } }] });
    assert.equal(media.length, 1);
    assert.equal(pickClicked(media, [attachment.url]).length, 1);
    assert.ok(fs.readdirSync(root).every(name => !name.startsWith("testcord-file-converter-")), "native temp directories leaked");
    console.log(`PASS: ${PRESETS.length} presets, audio input, validation, bounded downloads, cancellation, queue replacement, forwarded media, cleanup. Discord runtime untested.`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));

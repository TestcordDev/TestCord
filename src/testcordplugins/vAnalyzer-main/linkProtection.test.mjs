/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { transformSync } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const listeners = new Map();
const modals = [];
const opened = [];
const requests = [];
const analyzed = [];
const stored = new Map([["vAnalyzer_antiScamDomains", ["Cached.Example."]]]);
const config = { warnOnLinkClick: true, enableBlocklists: true, enableFmhyBlocklist: false, useBuiltinWhitelist: true, customWhitelist: "", customBlocklist: "" };
class Element {
    closest(selector) {
        if (selector === "a[href]") return this.anchor ?? null;
        if (selector === '[id^="message-content-"], [id^="message-accessories-"]') {
            return this.scope === "content" || this.scope === "accessories" ? this : null;
        }
        throw new Error(`Unexpected selector: ${selector}`);
    }
}
class Anchor extends Element {
    constructor(href, scope) { super(); this.href = href; this.protocol = new URL(href).protocol; this.anchor = this; this.scope = scope; }
}
const modules = new Map();
let online = true;
const sandbox = {
    console, URL, AbortController, AbortSignal, TextDecoder, TextEncoder, Response, setTimeout, clearTimeout,
    Element, HTMLAnchorElement: Anchor, Node: class {},
    document: {
        addEventListener(type, listener, capture) { assert.equal(capture, true); assert.ok(!listeners.has(type)); listeners.set(type, listener); },
        removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); }
    },
    VencordNative: { native: { openExternal: href => opened.push(href) } },
    fetch: async (url, options) => {
        requests.push({ url, options });
        if (!online) throw new Error("fixture offline");
        return new Response("WWW.Bad.Example.\n sub.listed.example \ninvalid/path\ncom\nBÜCHER.example\n");
    }
};
const context = vm.createContext(sandbox);
const jsx = (type, props, ...children) => ({ type, props: { ...props, children } });
function load(path) {
    if (modules.has(path)) return modules.get(path).exports;
    const module = { exports: {} };
    modules.set(path, module);
    const require = spec => {
        if (spec.endsWith(".css")) return {};
        if (spec === "@utils/types") return { __esModule: true, default: value => value };
        if (spec === "@utils/Logger") return { Logger: class { warn() {} error() {} } };
        if (spec === "@utils/startup") return { runAfterFirstRender: callback => { callback(); return () => {}; } };
        if (spec === "@api/RuntimeInterposition") return { RuntimeInteractions: { isActive: () => false } };
        if (spec === "@utils/css") return { classNameFactory: () => () => "" };
        if (spec === "@api/DataStore") return { get: async key => stored.get(key), set: async (key, value) => stored.set(key, value) };
        if (spec === "@utils/modal") return {
            openModal: (render, options) => { modals.push({ node: render({ onClose() {} }), options }); return String(modals.length); },
            closeModal: key => modals[Number(key) - 1].options.onCloseCallback()
        };
        if (spec === "@webpack/common") return { React: { createElement: jsx }, ConfirmModal: "ConfirmModal", Menu: { MenuItem: "MenuItem" } };
        if (spec === "./settings") return { settings: { store: config } };
        if (spec === "@api/ContextMenu") return { findGroupChildrenByChildId: () => undefined };
        if (spec === "./autoAnalyze") return load(resolve(root, "autoAnalyze.ts"));
        if (spec === "@api/MessageAccessories") return { rerenderMessageAccessories() {} };
        if (spec === "./AnalysisAccesory") {
            const actual = load(resolve(root, "AnalysisAccesory.tsx"));
            return { ...actual, handleAnalysis: (id, result, url) => { analyzed.push({ id, result, url }); actual.handleAnalysis(id, result, url); } };
        }
        if (spec === "./modularScanStore") return { getModulesSync: () => [{ id: "fixture", type: "url", autoScan: true }, { id: "file-fixture", type: "file", autoScan: true }] };
        if (spec === "./analyzers/ModularScan") return { runModularScan: async (_module, url) => ({ details: [{ message: url, type: "safe" }], timestamp: Date.now() }) };
        if (spec === "./analyzers/HybridAnalysis") return {
            analyzeFileWithHybridAnalysis: async url => ({ details: [{ message: url, type: "safe" }], timestamp: Date.now() }),
            analyzeUrlWithHybridAnalysis: async url => ({ details: [{ message: url, type: "safe" }], timestamp: Date.now() })
        };
        if (spec === "./analyzers/VirusTotal") return { analyzeWithVirusTotal: async (_id, url) => ({ details: [{ message: url, type: "safe" }], timestamp: Date.now() }) };
        if (spec === "./analyzers/DiscordInvite") return { isDiscordInvite: () => false };
        if (spec.startsWith(".") && ["./utils", "./threatStore", "./urlFilter", "./linkProtection"].includes(spec)) return load(resolve(dirname(path), `${spec}.ts`));
        return {};
    };
    const { code } = transformSync(readFileSync(path, "utf8"), { loader: path.endsWith("tsx") ? "tsx" : "ts", format: "cjs", jsx: "transform", jsxFactory: "React.createElement" });
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename: path })(require, module, module.exports);
    return module.exports;
}
const plugin = load(resolve(root, "index.tsx")).default;
const protection = load(resolve(root, "linkProtection.ts"));
const threats = load(resolve(root, "threatStore.ts"));
const utils = load(resolve(root, "utils.ts"));
const filters = load(resolve(root, "urlFilter.ts"));
const tick = () => new Promise(resolve => setImmediate(resolve));
function click(href, type = "click", button = 0, scope = "content") {
    const event = { target: new Anchor(href, scope), type, button, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; } };
    listeners.get(type)?.(event);
    return event;
}
await plugin.start();
await tick();
assert.equal(listeners.size, 2);
assert.equal(requests.length, 1);
assert.equal(requests[0].options.credentials, "omit");
assert.equal(utils.extractDomain("https://WWW.BAD.EXAMPLE.:443/a"), "bad.example");
assert.equal(utils.extractDomain("https://BÜCHER.example"), "xn--bcher-kva.example");
assert.equal(utils.extractDomain("not a host"), "");
for (const scope of ["sidebar", "profile", "settings", "message-header"]) {
    for (const [type, button] of [["click", 0], ["auxclick", 1]]) {
        const event = click("https://bad.example/navigation", type, button, scope);
        assert.equal(event.prevented || event.stopped, false, `${scope} links must not be intercepted`);
    }
}
assert.equal(modals.length, 0);
for (const scope of ["content", "accessories"]) {
    assert.ok(click("https://bad.example/user-link", "click", 0, scope).prevented);
    modals.at(-1).node.props.onCancel();
    await tick();
}
for (const href of ["https://notbad.example", "https://bad.example.safe.example", "https://safe.example/bad.example", "https://bad.example@safe.example", "https://a.com"]) {
    assert.equal(click(href).prevented, false, href);
}
for (const href of ["https://WWW.BAD.EXAMPLE./a", "https://child.bad.example", "https://sub.listed.example", "https://BÜCHER.example"]) {
    const event = click(href);
    assert.ok(event.prevented && event.stopped);
    assert.equal(opened.length, 0, "no navigation before confirmation");
    const modal = modals.at(-1);
    assert.equal(modal.node.props.confirmText, "Open Anyway");
    modal.node.props.onCancel();
    await tick();
    assert.equal(opened.length, 0);
}
click("https://bad.example/confirmed");
const confirm = modals.at(-1);
const modalCount = modals.length;
click("https://bad.example/confirmed");
assert.equal(modals.length, modalCount, "duplicate clicks cannot stack or bypass");
assert.equal(opened.length, 0);
confirm.node.props.onConfirm();
confirm.options.onCloseCallback();
await tick();
assert.deepEqual(opened, ["https://bad.example/confirmed"]);
click("https://bad.example/closed", "auxclick", 1);
modals.at(-1).options.onCloseCallback();
await tick();
assert.equal(opened.length, 1);
threats.flagDomain("WWW.FLAGGED.EXAMPLE.", "suspicious", "fixture");
assert.ok(protection.getLinkThreat("https://a.flagged.example"));
assert.equal(protection.getLinkThreat("https://notflagged.example"), null);
for (const host of ["discord.com", "canary.discord.com", "ptb.discord.com", "www.discord.com", "discordapp.com", "canary.discordapp.com", "ptb.discordapp.com"]) {
    threats.flagDomain(host, "suspicious", "fixture: an invite must not flag channel navigation");
    for (const path of ["/channels/@me", "/channels/123/456", "/channels/123/456/789?jump=true#message"]) {
        const href = `https://${host}${path}`;
        assert.equal(protection.getLinkThreat(href), null, href);
        for (const [type, button] of [["click", 0], ["auxclick", 1]]) {
            const event = click(href, type, button);
            assert.equal(event.prevented || event.stopped, false, href);
        }
        assert.equal(await plugin.handleLinkClick({ href }), false, href);
    }
}
for (const href of [
    "https://canary.discord.com.evil.example/channels/123/456",
    "https://canary.discord.com@evil.example/channels/123/456",
    "https://canary.discord.com:8443/channels/123/456",
    "http://canary.discord.com/channels/123/456",
    "https://canary.discord.com/channels-redirect/123/456",
    "https://canary.discord.com/invite/unsafe",
    "https://cdn.discordapp.com/attachments/123/456/file.exe"
]) {
    threats.flagDomain(href, "malicious", "fixture: not channel navigation");
    assert.ok(click(href).prevented, href);
    modals.at(-1).node.props.onCancel();
    await tick();
}
// A file verdict currently poisons the shared CDN host, even though this image was never scanned.
const accessory = load(resolve(root, "AnalysisAccesory.tsx"));
const ordinaryImage = "https://cdn.discordapp.com/attachments/123/456/image.png?ex=123&hm=signed";
const executable = "https://cdn.discordapp.com/attachments/123/456/image.png.exe";
threats.clearThreats();
config.ignoreMediaFiles = true;
config.warnOnFileDownload = true;
accessory.handleAnalysis("dangerous-file", { details: [{ message: "fixture file verdict", type: "malicious" }], timestamp: Date.now() }, executable);
assert.equal(protection.getLinkThreat(ordinaryImage), null, "an unrelated file verdict must not warn on ordinary CDN images");
assert.equal(await plugin.handleLinkClick({ href: ordinaryImage }), false);
assert.equal(plugin.handleFileDownload(ordinaryImage), false);
assert.ok(protection.getLinkThreat(executable), "executables must keep their warning");
assert.equal(plugin.handleFileDownload(executable), true);
for (const href of [
    "https://media.discordapp.net/attachments/123/456/PHOTO%2EJPG?format=webp",
    "https://cdn.discordapp.com/ephemeral-attachments/123/456/clip.webm"
]) {
    threats.flagDomain(href, "suspicious", "fixture shared CDN verdict");
    assert.equal(protection.getLinkThreat(href), null, href);
    assert.equal(click(href).prevented, false, href);
    assert.equal(click(href, "auxclick", 1).prevented, false, href);
}
for (const href of [
    executable,
    "https://cdn.discordapp.com/attachments/123/456/archive.zip",
    "https://cdn.discordapp.com/attachments/123/456/download",
    "https://cdn.discordapp.com/attachments/123/456/png",
    "https://cdn.discordapp.com/attachments/123/456/image.png.exe?preview=image.png",
    "https://cdn.discordapp.com/attachments/123/456/image.exe%00.png",
    "https://cdn.discordapp.com/attachments/123/456/folder%2Fimage.png",
    "https://cdn.discordapp.com/attachments/123/456/%ZZ.png",
    "https://cdn.discordapp.com/not-attachments/image.png",
    "https://cdn.discordapp.com/attachments/not-an-id/456/image.png",
    "https://cdn.discordapp.com.evil.example/attachments/123/456/image.png",
    "https://cdn.discordapp.com@evil.example/attachments/123/456/image.png",
    "https://user:pass@cdn.discordapp.com/attachments/123/456/image.png",
    "https://cdn.discordapp.com:8443/attachments/123/456/image.png",
    "http://cdn.discordapp.com/attachments/123/456/image.png"
]) {
    threats.flagDomain(href, "malicious", "fixture not ordinary media");
    assert.ok(protection.getLinkThreat(href), href);
    assert.equal(plugin.handleFileDownload(href), true, href);
    assert.ok(click(href).prevented, href);
    modals.at(-1).node.props.onCancel();
    await tick();
}
config.ignoreMediaFiles = false;
assert.ok(protection.getLinkThreat(ordinaryImage), "disabling the media filter restores warnings");
config.ignoreMediaFiles = true;
threats.clearThreats();
accessory.handleAnalysis("late-media-result", { details: [{ message: "fixture late image verdict", type: "suspicious" }], timestamp: Date.now() }, ordinaryImage);
assert.equal(accessory.hasAnalysisResult("late-media-result"), false, "an ignored image result must not produce an accessory warning");
assert.equal(threats.getThreat(executable), null, "an ignored image verdict must not poison the CDN domain");
await filters.setCustomBlocklist(["Blocked.Example."]);
assert.ok(click("https://child.blocked.example").prevented);
modals.at(-1).node.props.onCancel();
click("https://bad.example/stopped");
const stopped = modals.at(-1);
plugin.stop();
stopped.node.props.onConfirm();
await tick();
assert.equal(opened.length, 1);
assert.equal(listeners.size, 0);
assert.equal(requests[0].options.signal.aborted, true);
assert.equal(protection.getLinkThreat("https://bad.example"), null);
assert.equal(threats.getThreat("https://flagged.example"), null);
online = false;
await plugin.start();
await tick();
assert.ok(click("https://bad.example/from-cache").prevented);
plugin.flux.LOGOUT.call(plugin);
await tick();
assert.equal(listeners.size, 0);
assert.equal(opened.length, 1);
assert.equal(requests.length, 2, "clicks must not send analysis requests");
const auto = load(resolve(root, "autoAnalyze.ts"));
const channelUrl = "https://canary.discord.com/channels/123/456";
const userUrl = "https://user-link.example/download";
const message = { id: "message-links", content: `${channelUrl} ${userUrl}`, author: { id: "user" }, channel_id: "channel", attachments: [], embeds: [{ url: channelUrl }], components: [{ url: channelUrl }] };
config.checkEmbeds = true;
config.useBuiltinWhitelist = false;
assert.deepEqual(Array.from(auto.extractUrlsFromMessage(message)), [userUrl], "channel URLs must not be offered to message analyzers");
assert.equal(auto.extractUrlsFromEmbeds(message).length, 0, "embedded channel URLs are not scan targets");
config.autoScanUrls = true;
auto.autoAnalyzeMessage(message);
auto.manualAnalyzeUrls({ ...message, id: "manual-links" }, [channelUrl, userUrl]);
await tick();
assert.deepEqual(analyzed.map(result => result.url), [userUrl, userUrl], "automatic and manual scans only receive user links, never channel navigation");
const mediaUrls = [
    "https://cdn.discordapp.com/attachments/1541960185948672011/1579525530020225217/image.png?ex=6b182748&is=6b16d5c8&hm=f5d258ec449a5c8d7a6baa6faab80f1d57ef76372e667ad589ca623cc2f175d0&",
    "https://media.discordapp.net/attachments/123/456/PHOTO%2EJPG?format=webp",
    "https://images.example/photo.avif?width=900#preview",
    "https://images.example/animated.apng",
    "https://images.example/photo.heic",
    "https://images.example/clip.webm?download=1",
    "https://images.example/sound.mp3"
];
const fileUrl = "https://cdn.discordapp.com/attachments/123/456/image.png.exe?download=image.png";
const pageUrl = "https://user-link.example/download?preview=image.png";
const mediaMessage = { ...message, id: "media-links", content: mediaUrls.join(" "), embeds: [{ url: mediaUrls[1] }], components: [{ url: mediaUrls[2] }], attachments: [{ filename: "image.png", content_type: "image/png", url: mediaUrls[0] }] };
config.ignoreMediaFiles = true;
assert.equal(auto.extractUrlsFromMessage(mediaMessage).length, 0, "signed and encoded image URLs are not scan targets");
assert.equal(auto.extractUrlsFromEmbeds(mediaMessage).length, 0, "embedded images are not scan targets");
analyzed.length = 0;
config.autoScanUrlsHybridAnalysis = true;
config.autoScanFiles = true;
config.autoScanFilesVirusTotal = true;
config.autoScanFilesHybridAnalysis = true;
auto.autoAnalyzeMessage(mediaMessage);
auto.manualAnalyzeUrls({ ...mediaMessage, id: "manual-media" }, mediaUrls);
await tick();
assert.equal(analyzed.length, 0, "media must not reach URL, file, or modular analyzers");
const mediaMenu = [];
plugin.contextMenus.message(mediaMenu, { message: mediaMessage });
assert.equal(mediaMenu.length, 0, "ignored media attachments must not bypass filtering through direct context-menu file scanners");
const unsafeMediaUrls = [
    "https://user:pass@cdn.discordapp.com/attachments/123/456/image.png",
    "https://cdn.discordapp.com:8443/attachments/123/456/image.png",
    "http://cdn.discordapp.com/attachments/123/456/image.png",
    "ftp://cdn.discordapp.com/attachments/123/456/image.png",
    "https://cdn.discordapp.com/attachments/123/456/folder%2Fimage.png",
    "https://cdn.discordapp.com/attachments/123/456/image.exe%00.png"
];
analyzed.length = 0;
auto.manualAnalyzeUrls({ ...message, id: "unsafe-media-urls" }, unsafeMediaUrls);
await tick();
for (const url of unsafeMediaUrls) assert.ok(analyzed.some(result => result.url === url), `${url} must not be exempted by a media suffix`);
const mismatchedAttachment = { filename: "image.png.exe", content_type: "image/png", url: fileUrl };
assert.equal(auto.isScannableAttachment(mismatchedAttachment), true, "image MIME metadata must not hide a double-extension executable");
assert.equal(auto.isScannableAttachment({ ...mismatchedAttachment, filename: "image.png" }), true, "media filename metadata must not hide an executable URL");
analyzed.length = 0;
const mixedMessage = { ...mediaMessage, id: "mixed-links", content: [...mediaUrls, fileUrl, pageUrl].join(" ") };
assert.deepEqual(Array.from(auto.extractUrlsFromMessage(mixedMessage)), [fileUrl, pageUrl], "non-media links and double-extension executables remain scannable");
auto.autoAnalyzeMessage(mixedMessage);
await tick();
assert.equal(analyzed.length, 6, "both URL analyzers and both CDN file analyzers still run for non-media targets");
assert.ok(analyzed.every(result => result.url === fileUrl || result.url === pageUrl));
const archiveUrl = "https://cdn.discordapp.com/attachments/123/456/archive.zip";
const attachmentMessage = {
    ...message, id: "attachment-menu", content: "", embeds: [], components: [],
    attachments: [...mediaMessage.attachments, mismatchedAttachment, { filename: "archive.zip", content_type: "application/zip", url: archiveUrl }]
};
analyzed.length = 0;
auto.autoAnalyzeMessage(attachmentMessage);
await tick();
assert.equal(analyzed.length, 6, "two non-media attachments reach VT, Hybrid Analysis and file modules");
assert.ok(analyzed.every(result => result.url === fileUrl || result.url === archiveUrl));
function menuItems(nodes) {
    return nodes.flatMap(node => Array.isArray(node) ? menuItems(node) : node?.props ? [node, ...menuItems(node.props.children ?? [])] : []);
}
const attachmentMenu = [];
plugin.contextMenus.message(attachmentMenu, { message: attachmentMessage });
const actions = menuItems(attachmentMenu).filter(item => typeof item.props.action === "function");
analyzed.length = 0;
for (const item of actions) await item.props.action();
await tick();
assert.equal(analyzed.length, 7, "manual file and modular menu actions still scan executables and archives");
assert.ok(analyzed.every(result => result.url === fileUrl || result.url === archiveUrl), "manual actions cannot send the adjacent image attachment to scanners");
config.ignoreMediaFiles = false;
assert.ok(auto.extractUrlsFromMessage(mediaMessage).includes(mediaUrls[0]), "cached extraction respects disabling the media filter");
analyzed.length = 0;
auto.autoAnalyzeMessage({ ...mediaMessage, id: "media-opt-in" });
await tick();
assert.ok(analyzed.some(result => result.url === mediaUrls[0]), "media scanning can still be explicitly enabled");
config.ignoreMediaFiles = true;
assert.equal(auto.extractUrlsFromMessage(mediaMessage).length, 0, "cached extraction respects re-enabling the media filter");
console.log("PASS VAnalyzer message-only link protection, channel exclusions, signed/encoded media skipped across URL/file/modular scans, non-media scans and media opt-in preserved");

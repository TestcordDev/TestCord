/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChildProcess, execFile, spawn } from "child_process";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "fs";
import { createServer, Server } from "http";
import { get as httpsGet, request as httpsRequest } from "https";
import { AddressInfo, Socket } from "net";
import { arch, homedir } from "os";
import { join } from "path";
import { promisify } from "util";

const EXTENSION_FILE = "testcord-spicetify-jam.js";
const LEGACY_FILES = ["spicetify-jam.js", "vencord-spicetify-jam.js"];
const MARKER = "testcord-spicetify-jam: managed by";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 65536;
const MAX_CLIENTS = 4;
const MAX_INBOX = 200;
const MAX_GUESTS = 10;
const MAX_DOWNLOAD = 150 * 1024 * 1024;
const GITHUB_HOST = /(^|\.)(github\.com|githubusercontent\.com)$/;
const CLOUDFLARED_DIR = join(homedir(), ".testcord-spicetify-jam");
try { if (existsSync(join(homedir(), ".vencord-spicetify-jam")) && !existsSync(CLOUDFLARED_DIR)) renameSync(join(homedir(), ".vencord-spicetify-jam"), CLOUDFLARED_DIR); } catch { }
const OWN_CLOUDFLARED = join(CLOUDFLARED_DIR, process.platform === "win32" ? "cloudflared.exe" : "cloudflared");

interface Client { buffer: Buffer; authed: boolean; timer: ReturnType<typeof setTimeout>; }

interface Guest { buffer: Buffer; id: string; name: string | null; timer: ReturnType<typeof setTimeout>; }

const clients = new Map<Socket, Client>();
const guests = new Map<Socket, Guest>();
let server: Server | null = null;
let jamServer: Server | null = null;
let tunnel: ChildProcess | null = null;
let upstream: Socket | null = null;
let tokenDigest: Buffer | null = null;
let inbox: string[] = [];
let jamInbox: string[] = [];

const EXTENSION = String.raw`// testcord-spicetify-jam: managed by the Testcord SpicetifyJam plugin. Remove it with the plugin's Uninstall button.
(async function SpicetifyJam() {
    "use strict";

    var TOKEN = "__JAM_TOKEN__";
    var PORT = __JAM_PORT__;
    var ID = /^[A-Za-z0-9]{22}$/;
    var PATHS = {
        prev: "M3.3 1a.7.7 0 0 1 .7.7v5.15l9.95-5.744a.7.7 0 0 1 1.05.606v12.575a.7.7 0 0 1-1.05.607L4 9.149V14.3a.7.7 0 0 1-.7.7H1.7a.7.7 0 0 1-.7-.7V1.7a.7.7 0 0 1 .7-.7z",
        next: "M12.7 1a.7.7 0 0 0-.7.7v5.15L2.05 1.107A.7.7 0 0 0 1 1.712v12.575a.7.7 0 0 0 1.05.607L12 9.149V14.3a.7.7 0 0 0 .7.7h1.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7z",
        play: "M3 1.713a.7.7 0 0 1 1.05-.607l10.89 6.288a.7.7 0 0 1 0 1.212L4.05 14.894A.7.7 0 0 1 3 14.288z",
        pause: "M2.7 1a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7zm8 0a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7z"
    };
    var ICON = '<svg role="img" height="16" width="16" viewBox="0 0 16 16" fill="currentColor"><path d="M6 2v8.268A2.5 2.5 0 1 0 7.5 12.5V5.6l5-1.1v4.768A2.5 2.5 0 1 0 14 11.5V1.5z"/></svg>';

    function sleep(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    while (!(window.Spicetify && Spicetify.Player && Spicetify.Platform && Spicetify.Platform.PlayerAPI && Spicetify.addToQueue && Spicetify.Topbar && Spicetify.PopupModal && Spicetify.ContextMenu)) {
        await sleep(300);
    }

    var ws = null;
    var authed = false;
    var applying = false;
    var pending = null;
    var lastQueue = "";
    var lastRemote = null;
    var lastSync = 0;
    var panel = null;
    var shown = null;
    var view = null;
    var expected = "";
    var until = 0;
    var dragging = false;
    var info = { role: "idle", host: "", members: [], play: false, add: false, all: { play: false, add: false } };

    function idOf(uri) {
        return typeof uri === "string" && uri.indexOf("spotify:track:") === 0 && ID.test(uri.slice(14)) ? uri.slice(14) : null;
    }

    function current() {
        var data = Spicetify.Player.data;
        return (data && (data.item || data.track)) || null;
    }

    function queueItems() {
        var next = (Spicetify.Queue && Spicetify.Queue.nextTracks) || [];
        return next.filter(function (t) { return idOf(t && t.contextTrack && t.contextTrack.uri); }).slice(0, 20);
    }

    function queueIds() {
        return queueItems().map(function (t) { return idOf(t.contextTrack.uri); });
    }

    function titleOf(item) {
        return item ? item.name || (item.metadata && item.metadata.title) || "" : "";
    }

    function artistOf(item) {
        return item ? (item.artists || []).map(function (a) { return a.name; }).filter(Boolean).join(", ") || (item.metadata && item.metadata.artist_name) || "" : "";
    }

    function coverOf(item) {
        var m = (item && item.metadata) || {};
        var uri = m.image_large_url || m.image_url || (item && item.images && item.images[0] && item.images[0].url) || "";
        var id = String(uri).split(/[:/]/).pop();
        return /^[0-9a-f]{40}$/.test(id) ? id : "";
    }

    function send(message) {
        if (ws && ws.readyState === 1 && authed) ws.send(JSON.stringify(message));
    }

    function pushState() {
        if (applying) return;
        var item = current();
        send({
            type: "state",
            tr: idOf(item && item.uri),
            title: titleOf(item),
            artist: artistOf(item),
            cover: coverOf(item),
            playing: Spicetify.Player.isPlaying(),
            pos: Spicetify.Player.getProgress(),
            at: Date.now(),
            q: queueIds()
        });
    }

    function playTrack(uri) {
        if (Spicetify.Player.playUri) return Spicetify.Player.playUri(uri);
        return Spicetify.Platform.PlayerAPI.play({ uri: uri }, {}, {});
    }

    function valid(m) {
        if (!m || typeof m !== "object") return false;
        if (m.tr !== null && !(typeof m.tr === "string" && ID.test(m.tr))) return false;
        if (!Array.isArray(m.q) || m.q.length > 20) return false;
        for (var i = 0; i < m.q.length; i++) {
            if (typeof m.q[i] !== "string" || !ID.test(m.q[i])) return false;
        }
        return typeof m.pos === "number" && isFinite(m.pos) && typeof m.at === "number" && isFinite(m.at);
    }

    async function apply(m) {
        lastRemote = m;
        lastSync = Date.now();
        refresh();

        if (applying) {
            pending = m;
            return;
        }
        applying = true;

        try {
            if (m.tr && m.tr !== idOf(current() && current().uri)) {
                await playTrack("spotify:track:" + m.tr);
                await sleep(800);
            }

            var queue = m.q.join(",");
            if (queue !== lastQueue) {
                lastQueue = queue;
                await clearQueued();
                if (m.q.length) await Spicetify.addToQueue(m.q.map(function (id) { return { uri: "spotify:track:" + id }; }));
            }

            var wantPlaying = m.p === 1;
            if (Spicetify.Player.isPlaying() !== wantPlaying) {
                if (wantPlaying) Spicetify.Player.play();
                else Spicetify.Player.pause();
            }

            var elapsed = Math.min(Math.max(Date.now() - m.at, 0), 30000);
            var offset = typeof m.offset === "number" && isFinite(m.offset) ? Math.min(Math.max(m.offset, -5000), 5000) : 0;
            var target = Math.max(0, m.pos) + (wantPlaying ? elapsed + offset : 0);
            if (Math.abs(Spicetify.Player.getProgress() - target) > 1500) {
                Spicetify.Player.seek(Math.max(2, Math.round(target)));
            }
        } catch (error) {
            console.error("[SpicetifyJam]", error);
        }

        applying = false;
        if (pending) {
            var next = pending;
            pending = null;
            apply(next);
        }
    }

    var CLIP = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    var MUTED = "color:var(--text-subdued,#b3b3b3);font-size:13px";
    var CARD = "background:var(--background-elevated-base,#282828)";

    function el(tag, css, text) {
        var node = document.createElement(tag);
        if (css) node.style.cssText = css;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function pill(label, danger, onClick) {
        var node = el("button", "border:0;border-radius:500px;padding:8px 16px;font-weight:700;cursor:pointer;color:" + (danger ? "#fff" : "#000") + ";background:" + (danger ? "#e91429" : "#1ed760"), label);
        node.onclick = onClick;
        return node;
    }

    function icon(name) {
        return '<svg role="img" height="16" width="16" viewBox="0 0 16 16" fill="currentColor"><path d="' + PATHS[name] + '"/></svg>';
    }

    function control(name, solid, onClick) {
        var node = el("button", "border:0;border-radius:50%;width:40px;height:40px;display:flex;align-items:center;justify-content:center;cursor:pointer;" + (solid ? "background:#fff;color:#000" : "background:transparent;color:var(--text-base,#fff)"));
        node.innerHTML = icon(name);
        node.onclick = onClick;
        return node;
    }

    function heading(text, css) {
        return el("div", MUTED + ";font-weight:700;text-transform:uppercase;letter-spacing:.08em;" + (css || ""), text);
    }

    function sw(onChange) {
        var on = false;
        var track = el("div", "position:relative;flex:none;width:36px;height:20px;border-radius:10px;transition:background .15s");
        var knob = el("div", "position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s");
        var box = {};
        function paint() {
            track.style.background = on ? "#1ed760" : "#535353";
            knob.style.transform = on ? "translateX(16px)" : "";
        }
        Object.defineProperty(box, "checked", { get: function () { return on; }, set: function (v) { on = !!v; paint(); } });
        track.setAttribute("role", "switch");
        track.append(knob);
        track.box = box;
        track.flip = function () { on = !on; paint(); onChange(on); };
        paint();
        return track;
    }

    function toggle(label, onChange, hint) {
        var node = el("div", "display:flex;align-items:center;justify-content:space-between;gap:12px;cursor:pointer;user-select:none");
        var text = el("div", "min-width:0");
        var s = sw(onChange);
        text.append(el("div", "font-weight:600", label));
        if (hint) text.append(el("div", MUTED, hint));
        node.append(text, s);
        node.box = s.box;
        node.onclick = s.flip;
        return node;
    }

    function chip(label, onChange) {
        var node = el("div", "display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;user-select:none");
        var s = sw(onChange);
        node.append(s, el("span", "", label));
        node.box = s.box;
        node.onclick = s.flip;
        return node;
    }

    function row(item, css) {
        var node = el("div", "display:flex;align-items:center;gap:10px;padding:6px 8px;border-radius:6px;" + css);
        var cover = coverOf(item);
        var img = el("img", "width:40px;height:40px;border-radius:4px;object-fit:cover;flex:none;background:#333");
        if (cover) img.src = "https://i.scdn.co/image/" + cover;
        var text = el("div", "min-width:0;flex:1");
        text.append(el("div", "font-weight:600;" + CLIP, titleOf(item)), el("div", MUTED + ";" + CLIP, artistOf(item)));
        node.append(img, text);
        return node;
    }

    function playback(cmd) {
        if (info.role === "guest") send({ type: "action", action: "cmd", v: cmd });
        else if (cmd === "toggle") Spicetify.Player.togglePlay();
        else if (cmd === "next") Spicetify.Player.next();
        else Spicetify.Player.back();
    }

    function addTrack(id) {
        if (info.role === "guest") send({ type: "action", action: "add", v: id });
        else Spicetify.addToQueue([{ uri: "spotify:track:" + id }]);
    }

    function perm(id, key, on) {
        if (id === "*") info.all[key] = on;
        else info.members.forEach(function (x) { if (x.id === id) x[key] = on; });
        renderMembers();
        send({ type: "action", action: "perm", id: id, key: key, on: on });
    }

    function uriOf(t) {
        return t.contextTrack.uri;
    }

    function ref(t) {
        return { uri: uriOf(t), uid: t.contextTrack.uid };
    }

    async function clearQueued() {
        var queued = ((Spicetify.Queue && Spicetify.Queue.nextTracks) || []).filter(function (t) { return t.provider === "queue"; }).map(ref);
        try { await Spicetify.Platform.PlayerAPI.clearQueue(); } catch (e) { }
        try { if (queued.length && Spicetify.removeFromQueue) await Spicetify.removeFromQueue(queued); } catch (e) { }
    }

    function currentQueue() {
        var list = queueItems();
        if (view && (list.map(uriOf).join(",").indexOf(expected) === 0 || Date.now() > until)) view = null;
        return view || list;
    }

    async function settle(wanted) {
        var target = wanted.map(uriOf).join(",");
        for (var i = 0; i < 12; i++) {
            await sleep(250);
            if (queueItems().slice(0, wanted.length).map(uriOf).join(",") === target) return true;
        }
        return false;
    }

    async function reorder(from, to, list) {
        var api = Spicetify.Platform.PlayerAPI;
        var real = queueItems();
        if (api.reorderQueue && real[from] && real[to]) {
            try {
                await api.reorderQueue([ref(real[from])], to > from ? { after: ref(real[to]) } : { before: ref(real[to]) });
                if (await settle(list.slice(0, Math.max(from, to) + 1))) return true;
            } catch (e) { }
        }
        var fresh = queueItems();
        var span = Math.max(from, to, fresh.filter(function (t) { return t.provider === "queue"; }).length - 1) + 1;
        try {
            await Spicetify.removeFromQueue(fresh.slice(0, span).map(ref));
        } catch (e) {
            await clearQueued();
        }
        await Spicetify.addToQueue(list.slice(0, span).map(function (t) { return { uri: uriOf(t) }; }));
        return settle(list.slice(0, span));
    }

    async function move(from, to) {
        var list = currentQueue().slice();
        if (applying || from === to || !list[from] || !list[to]) return;
        list.splice(to, 0, list.splice(from, 1)[0]);
        view = list;
        expected = list.map(uriOf).join(",");
        until = Date.now() + 6000;
        shown = null;
        refresh();
        if (info.role === "guest") return send({ type: "action", action: "move", v: [from, to] });
        applying = true;
        try {
            if (!(await reorder(from, to, list))) throw new Error("the queue didn't change");
            lastQueue = list.map(function (t) { return idOf(uriOf(t)); }).join(",");
        } catch (error) {
            console.error("[SpicetifyJam]", error);
            view = null;
            shown = null;
            Spicetify.showNotification("Couldn't reorder the queue", true);
        }
        applying = false;
        pushState();
    }

    async function remove(index) {
        var list = currentQueue().slice();
        var item = list[index];
        if (!item) return;
        list.splice(index, 1);
        view = list;
        expected = list.map(uriOf).join(",");
        until = Date.now() + 6000;
        shown = null;
        refresh();
        if (info.role === "guest") return send({ type: "action", action: "remove", v: index });
        applying = true;
        try {
            if (Spicetify.removeFromQueue) await Spicetify.removeFromQueue([ref(item)]);
            lastQueue = list.map(function (t) { return idOf(uriOf(t)); }).join(",");
        } catch (error) {
            console.error("[SpicetifyJam]", error);
        }
        applying = false;
        pushState();
    }

    function tool(label, title, disabled, onClick) {
        var node = el("button", "border:0;background:transparent;color:inherit;cursor:pointer;padding:4px 6px;font-size:12px;opacity:" + (disabled ? ".3" : "1"), label);
        node.title = title;
        node.disabled = disabled;
        node.onpointerdown = node.onmousedown = node.onmouseup = function (e) { e.stopPropagation(); };
        node.onclick = function (e) {
            e.stopPropagation();
            onClick();
        };
        return node;
    }

    function buildPanel() {
        var p = {
            root: el("div", "display:flex;flex-direction:column;gap:12px;width:440px;max-width:100%;max-height:80vh;overflow-y:auto;color:var(--text-base,#fff)"),
            role: el("div", MUTED),
            now: el("div"),
            nowKey: undefined,
            sync: el("div", MUTED),
            controls: el("div", "display:flex;gap:8px;justify-content:center;align-items:center"),
            play: control("play", true, function () { playback("toggle"); }),
            playing: null,
            add: el("div", MUTED, "Right-click any song and choose Add to Jam queue."),
            list: el("div", "display:flex;flex-direction:column;gap:4px;flex:none;max-height:min(400px,45vh);overflow-y:auto"),
            host: el("div", "display:flex;flex-direction:column;gap:12px"),
            members: el("div", "display:flex;flex-direction:column;gap:12px"),
            membersKey: null,
            allPlay: toggle("Everyone can control playback", function (on) { perm("*", "play", on); }, "Play, pause and skip for the whole jam"),
            allAdd: toggle("Everyone can add songs", function (on) { perm("*", "add", on); }, "Add, remove and reorder the queue"),
            resync: pill("Resync", false, function () { if (lastRemote) apply(lastRemote); }),
            leave: pill("", true, function () { send({ type: "action", action: info.role === "host" ? "end" : "leave" }); })
        };

        var label = "Uninstall extension";
        p.uninstall = pill(label, false, function () {
            if (p.uninstall.textContent === label) {
                p.uninstall.textContent = "Click again to confirm";
                setTimeout(function () { p.uninstall.textContent = label; }, 4000);
            } else {
                send({ type: "action", action: "uninstall" });
            }
        });
        p.uninstall.style.cssText += ";background:transparent;color:#e91429;border:1px solid #e91429";

        var settings = el("div", "display:flex;flex-direction:column;gap:14px;padding:12px;border-radius:8px;" + CARD);
        settings.append(p.allPlay, p.allAdd);
        p.host.append(heading("Permissions"), settings, heading("Members", "margin-top:16px"), p.members);
        p.controls.append(control("prev", false, function () { playback("prev"); }), p.play, control("next", false, function () { playback("next"); }));
        var actions = el("div", "display:flex;gap:8px");
        actions.append(p.resync, p.leave);
        p.root.onclick = p.root.onmousedown = p.root.onmouseup = function (e) { e.stopPropagation(); };
        p.root.append(p.role, heading("Now playing"), p.now, p.sync, p.controls, p.add, heading("Up next"), p.list, p.host, actions, p.uninstall);
        return p;
    }

    function grab(e, node, from, rows) {
        if (e.button !== 0) return;
        var scroller = panel.list;
        var startY = e.clientY;
        var startScroll = scroller.scrollTop;
        var step = node.offsetHeight + 4;
        var to = from;
        var dy = 0;
        dragging = true;
        node.setPointerCapture(e.pointerId);
        node.style.cssText += ";transition:none;z-index:1;position:relative;cursor:grabbing;opacity:.85";

        function update() {
            var delta = dy + scroller.scrollTop - startScroll;
            to = Math.max(0, Math.min(rows.length - 1, from + Math.round(delta / step)));
            node.style.transform = "translateY(" + delta + "px)";
            rows.forEach(function (r, k) {
                if (r !== node) r.style.transform = k > from && k <= to ? "translateY(" + -step + "px)" : k < from && k >= to ? "translateY(" + step + "px)" : "";
            });
        }

        scroller.addEventListener("scroll", update);
        node.onpointermove = function (ev) {
            dy = ev.clientY - startY;
            var box = scroller.getBoundingClientRect();
            scroller.scrollTop += ev.clientY < box.top + 24 ? -12 : ev.clientY > box.bottom - 24 ? 12 : 0;
            update();
        };
        node.onpointerup = node.onpointercancel = function () {
            scroller.removeEventListener("scroll", update);
            node.onpointermove = node.onpointerup = node.onpointercancel = null;
            dragging = false;
            move(from, to);
            shown = null;
            renderQueue();
        };
    }

    function renderQueue() {
        if (dragging) return;
        var items = currentQueue();
        var drag = info.role !== "guest" || info.add;
        var key = drag + items.map(uriOf).join(",");
        if (key === shown) return;
        shown = key;
        panel.list.textContent = items.length ? "" : "Queue is empty";
        var rows = [];
        items.forEach(function (t, i) {
            var node = row(t.contextTrack, CARD + ";user-select:none;transition:transform .15s" + (drag ? ";cursor:grab;touch-action:none" : ""));
            rows.push(node);
            node.ondragstart = function (e) { e.preventDefault(); };
            if (drag) {
                node.onpointerdown = function (e) { grab(e, node, i, rows); };
                node.append(
                    tool("\u25B2", "Move up", i === 0, function () { move(i, i - 1); }),
                    tool("\u25BC", "Move down", i === items.length - 1, function () { move(i, i + 1); }),
                    tool("\u2715", "Remove from queue", false, function () { remove(i); })
                );
            }
            panel.list.append(node);
        });
    }

    function renderMembers() {
        var key = JSON.stringify(info.members);
        if (key === panel.membersKey) return;
        panel.membersKey = key;
        panel.members.textContent = "";
        if (!info.members.length) panel.members.append(el("div", MUTED, "No one has joined yet"));
        info.members.forEach(function (x) {
            var hue = 0;
            for (var i = 0; i < x.name.length; i++) hue = (hue * 31 + x.name.charCodeAt(i)) % 360;
            var node = el("div", "display:flex;flex-direction:column;gap:10px;padding:10px 12px;border-radius:8px;" + CARD);
            var top = el("div", "display:flex;align-items:center;gap:10px");
            var perms = el("div", "display:flex;gap:20px;flex-wrap:wrap");
            var playBox = chip("Controls", function (on) { perm(x.id, "play", on); });
            var addBox = chip("Add songs", function (on) { perm(x.id, "add", on); });
            playBox.box.checked = x.play;
            addBox.box.checked = x.add;
            top.append(el("div", "flex:none;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;color:#fff;background:hsl(" + hue + ",45%,38%)", (x.name.charAt(0) || "?").toUpperCase()), el("div", "min-width:0;flex:1;font-weight:600;" + CLIP, x.name));
            perms.append(playBox, addBox);
            node.append(top, perms);
            panel.members.append(node);
        });
    }

    function refresh() {
        if (panel && !panel.root.isConnected) panel = null;
        if (!panel) return;

        var guest = info.role === "guest";
        var joined = info.members.length;
        panel.role.textContent = !authed ? "Waiting for Discord\u2026"
            : info.role === "host" ? "Hosting a jam \u00B7 " + joined + " joined"
            : guest ? "Following " + (info.host || "the host")
            : "Not in a jam. Start one from the + menu in a Discord chat.";

        var item = current();
        var key = item && item.uri;
        if (key !== panel.nowKey) {
            panel.nowKey = key;
            panel.now.textContent = "";
            panel.now.append(row(item, ""));
        }

        var playing = Spicetify.Player.isPlaying();
        if (playing !== panel.playing) {
            panel.playing = playing;
            panel.play.innerHTML = icon(playing ? "pause" : "play");
        }

        panel.controls.style.opacity = !guest || info.play ? "1" : "0.4";
        panel.controls.style.pointerEvents = !guest || info.play ? "" : "none";
        panel.add.style.display = info.role === "host" || info.add ? "" : "none";
        panel.host.style.display = info.role === "host" ? "" : "none";
        panel.allPlay.box.checked = info.all.play;
        panel.allAdd.box.checked = info.all.add;
        panel.sync.textContent = guest && lastSync ? "Last synced " + Math.round((Date.now() - lastSync) / 1000) + "s ago" : "";
        panel.resync.style.display = guest ? "" : "none";
        panel.leave.style.display = info.role === "idle" ? "none" : "";
        panel.leave.textContent = info.role === "host" ? "End jam" : "Leave jam";
        panel.uninstall.disabled = !authed;
        panel.uninstall.style.opacity = authed ? "1" : "0.5";
        renderQueue();
        renderMembers();
    }

    function openPanel() {
        panel = buildPanel();
        shown = null;
        Spicetify.PopupModal.display({ title: "Jam", content: panel.root });
        refresh();
    }

    function leftJam() {
        if (info.role === "guest") return;
        pending = null;
        lastRemote = null;
        lastSync = 0;
        lastQueue = "";
        if (applying) return setTimeout(leftJam, 300);
        clearQueued().then(function () { shown = null; refresh(); });
    }

    function setInfo(m) {
        var role = m.role === "host" || m.role === "guest" ? m.role : "idle";
        var wasGuest = info.role === "guest";
        var host = typeof m.host === "string" ? m.host.slice(0, 40) : "";
        var members = Array.isArray(m.members) ? m.members.slice(0, 100).map(function (x) {
            return { id: String(x.id), name: String(x.name).slice(0, 40), play: x.play === true, add: x.add === true };
        }) : [];

        if (role !== info.role) {
            if (role === "guest") Spicetify.showNotification("Jam: following " + (host || "the host"));
            else if (role === "host") Spicetify.showNotification("Jam: hosting");
            else Spicetify.showNotification("Jam: ended");
        }
        info = { role: role, host: host, members: members, play: m.play === true, add: m.add === true, all: { play: !!(m.all && m.all.play), add: !!(m.all && m.all.add) } };
        if (wasGuest && role !== "guest") leftJam();
        refresh();
    }

    function handle(data) {
        var m;
        try { m = JSON.parse(data); } catch (e) { return; }
        if (!m || typeof m !== "object") return;

        if (m.type === "ready") {
            authed = true;
            pushState();
            refresh();
        } else if (!authed) {
            return;
        } else if (m.type === "apply") {
            if (valid(m)) apply(m);
        } else if (m.type === "status") {
            setInfo(m);
        } else if (m.type === "command" && info.role === "host") {
            if (m.cmd === "add" && typeof m.id === "string" && ID.test(m.id)) addTrack(m.id);
            else if (m.cmd === "move" && Number.isInteger(m.from) && Number.isInteger(m.to)) move(m.from, m.to);
            else if (m.cmd === "remove" && Number.isInteger(m.index)) remove(m.index);
            else if (m.cmd === "toggle" || m.cmd === "next" || m.cmd === "prev") playback(m.cmd);
        }
    }

    function connect() {
        var socket = new WebSocket("ws://127.0.0.1:" + PORT);
        ws = socket;
        socket.onopen = function () { socket.send(JSON.stringify({ type: "hello", token: TOKEN })); };
        socket.onmessage = function (event) { handle(event.data); };
        socket.onclose = function () {
            if (ws === socket) {
                ws = null;
                authed = false;
                refresh();
            }
            setTimeout(connect, 3000);
        };
        socket.onerror = function () { socket.close(); };
    }

    var iconName = ["plus2px", "plus-alt", "queue"].filter(function (n) { return Spicetify.SVGIcons && Spicetify.SVGIcons[n]; })[0];
    new Spicetify.ContextMenu.Item("Add to Jam queue", function (uris) {
        uris.slice(0, 5).forEach(function (uri) { var id = idOf(uri); if (id) addTrack(id); });
    }, function (uris) {
        return (info.role === "host" || info.add) && uris.length > 0 && uris.every(function (uri) { return idOf(uri); });
    }, iconName).register();
    new Spicetify.Topbar.Button("Jam", ICON, openPanel);
    Spicetify.Player.addEventListener("songchange", pushState);
    Spicetify.Player.addEventListener("onplaypause", pushState);
    function guard(e) {
        var modal = panel && panel.root.isConnected && panel.root.closest('.GenericModal, [role="dialog"]');
        if (!modal) return;
        var inside = e.target instanceof Node && e.target.isConnected && modal.contains(e.target);
        if (e.type === "keydown" ? e.key === "Escape" : !inside) e.stopPropagation();
    }
    ["click", "mousedown", "mouseup", "pointerdown", "keydown"].forEach(function (name) { document.addEventListener(name, guard, true); });
    setInterval(function () { pushState(); refresh(); }, 1000);
    connect();
})();
`;

const validPort = (port: unknown): port is number => Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535;
const validToken = (token: unknown): token is string => typeof token === "string" && /^[0-9a-f]{48}$/.test(token);
const digest = (text: string) => createHash("sha256").update(text).digest();
const push = (text: string) => { inbox.push(text); if (inbox.length > MAX_INBOX) inbox.shift(); };

const bytes = (chunk: string | Buffer) => typeof chunk === "string" ? Buffer.from(chunk) : chunk;
const jamPush = (event: object) => { jamInbox.push(JSON.stringify(event)); if (jamInbox.length > MAX_INBOX) jamInbox.shift(); };
const validCode = (code: unknown): code is string => typeof code === "string" && code.length <= 63 && /^[a-z0-9]+(?:-[a-z0-9]+){2,}$/.test(code);

function encode(text: string, mask = false) {
    const data = Buffer.from(text);
    const n = data.length;
    const bit = mask ? 128 : 0;
    const key = randomBytes(4);
    const head = n < 126 ? Buffer.from([0x81, bit | n]) : Buffer.from([0x81, bit | 126, n >> 8, n & 255]);
    return Buffer.concat(mask ? [head, key, data.map((b, i) => b ^ key[i % 4])] : [head, data]);
}

function onText(socket: Socket, client: Client, text: string) {
    if (client.authed) return push(text);

    try {
        const m = JSON.parse(text);
        if (m?.type === "hello" && typeof m.token === "string" && tokenDigest && timingSafeEqual(digest(m.token), tokenDigest)) {
            client.authed = true;
            clearTimeout(client.timer);
            socket.write(encode('{"type":"ready"}'));
            push('{"type":"ready"}');
            return;
        }
    } catch { }
    socket.destroy();
}

function readFrames(socket: Socket, holder: { buffer: Buffer; }, onFrame: (text: string) => void) {
    let buf = holder.buffer;
    while (buf.length >= 2 && !socket.destroyed) {
        const opcode = buf[0] & 15;
        const masked = (buf[1] & 128) !== 0;
        let len = buf[1] & 127;
        let offset = 2;
        if (len === 126) {
            if (buf.length < 4) break;
            len = buf.readUInt16BE(2);
            offset = 4;
        } else if (len === 127) {
            socket.destroy();
            return;
        }
        if (len > MAX_FRAME) {
            socket.destroy();
            return;
        }

        const maskLength = masked ? 4 : 0;
        const total = offset + maskLength + len;
        if (buf.length < total) break;

        let payload = buf.subarray(offset + maskLength, total);
        if (masked) {
            const mask = buf.subarray(offset, offset + 4);
            payload = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
        }
        buf = buf.subarray(total);

        if (opcode === 1) onFrame(payload.toString());
        else if (opcode === 8) socket.end();
        else if (opcode === 9 && payload.length < 126) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
    }
    holder.buffer = buf;
}

function originAllowed(origin?: string) {
    if (!origin) return true;
    try {
        const { hostname } = new URL(origin);
        return hostname === "spotify.com" || hostname.endsWith(".spotify.com");
    } catch {
        return origin.startsWith("spotify:");
    }
}

function closeAll() {
    for (const [socket, client] of clients) {
        clearTimeout(client.timer);
        socket.destroy();
    }
    clients.clear();
    server?.close();
    server = null;
    tokenDigest = null;
    inbox = [];
}

export function start(_: IpcMainInvokeEvent, port: number, token: string) {
    closeAll();
    if (!validPort(port) || !validToken(token)) return Promise.resolve(false);
    tokenDigest = digest(token);

    return new Promise<boolean>(resolve => {
        const s = createServer((_req, res) => {
            res.statusCode = 426;
            res.end();
        });

        s.on("upgrade", (req, socket: Socket) => {
            const key = req.headers["sec-websocket-key"];
            if (typeof key !== "string" || !originAllowed(req.headers.origin) || clients.size >= MAX_CLIENTS) {
                socket.destroy();
                return;
            }

            const accept = createHash("sha1").update(key + GUID).digest("base64");
            socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

            const client: Client = { buffer: Buffer.alloc(0), authed: false, timer: setTimeout(() => socket.destroy(), 3000) };
            clients.set(socket, client);

            socket.on("data", (chunk: string | Buffer) => {
                client.buffer = Buffer.concat([client.buffer, bytes(chunk)]);
                readFrames(socket, client, text => onText(socket, client, text));
            });
            const drop = () => {
                clearTimeout(client.timer);
                clients.delete(socket);
            };
            socket.on("close", drop);
            socket.on("error", drop);
        });

        s.once("error", () => resolve(false));
        s.listen(port, "127.0.0.1", () => resolve(true));
        server = s;
    });
}

export function stop(_: IpcMainInvokeEvent) {
    closeAll();
    closeHost();
    closeGuest();
    jamInbox = [];
}

export function poll(_: IpcMainInvokeEvent): { frames: string[]; connected: boolean; } {
    const out = inbox;
    inbox = [];
    let connected = false;
    for (const client of clients.values()) {
        if (client.authed) {
            connected = true;
            break;
        }
    }
    return { frames: out, connected };
}

export function send(_: IpcMainInvokeEvent, message: string) {
    if (typeof message !== "string" || message.length > 8192) return;
    const frame = encode(message);
    for (const [socket, client] of clients) if (client.authed) socket.write(frame);
}

export function connected(_: IpcMainInvokeEvent) {
    for (const client of clients.values()) if (client.authed) return true;
    return false;
}

function closeHost() {
    const child = tunnel;
    tunnel = null;
    if (child) setTimeout(() => child.kill(), 1000);
    for (const [socket, guest] of guests) {
        clearTimeout(guest.timer);
        socket.end();
    }
    guests.clear();
    jamServer?.close();
    jamServer = null;
}

function closeGuest() {
    const socket = upstream;
    upstream = null;
    socket?.destroy();
}

function onGuestText(socket: Socket, guest: Guest, text: string) {
    try {
        const m = JSON.parse(text);
        if (text.length > 1024) throw new Error();
        if (guest.name !== null) return jamPush({ t: "msg", id: guest.id, m });
        if (m?.type !== "hello" || typeof m.name !== "string") throw new Error();
        guest.name = m.name.slice(0, 40);
        clearTimeout(guest.timer);
        jamPush({ t: "join", id: guest.id, name: guest.name });
    } catch {
        socket.destroy();
    }
}

function openJamServer() {
    return new Promise<number>((resolve, reject) => {
        const s = createServer((_req, res) => {
            res.statusCode = 426;
            res.end();
        });

        s.on("upgrade", (req, socket: Socket) => {
            const key = req.headers["sec-websocket-key"];
            if (typeof key !== "string" || guests.size >= MAX_GUESTS) {
                socket.destroy();
                return;
            }

            const accept = createHash("sha1").update(key + GUID).digest("base64");
            socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

            const guest: Guest = { buffer: Buffer.alloc(0), id: randomBytes(6).toString("hex"), name: null, timer: setTimeout(() => socket.destroy(), 3000) };
            guests.set(socket, guest);

            socket.on("data", (chunk: string | Buffer) => {
                guest.buffer = Buffer.concat([guest.buffer, bytes(chunk)]);
                readFrames(socket, guest, text => onGuestText(socket, guest, text));
            });
            socket.on("end", () => socket.destroy());
            const drop = () => {
                clearTimeout(guest.timer);
                if (guests.delete(socket) && guest.name !== null) jamPush({ t: "leave", id: guest.id });
            };
            socket.on("close", drop);
            socket.on("error", drop);
        });

        s.once("error", reject);
        s.listen(0, "127.0.0.1", () => resolve((s.address() as AddressInfo).port));
        jamServer = s;
    });
}

function assetName() {
    const cpu = arch();
    if (process.platform === "win32") return `cloudflared-windows-${cpu === "ia32" ? "386" : "amd64"}.exe`;
    if (process.platform === "darwin") return `cloudflared-darwin-${cpu === "arm64" ? "arm64" : "amd64"}.tgz`;
    return `cloudflared-linux-${cpu === "arm64" ? "arm64" : cpu === "arm" ? "arm" : cpu === "ia32" ? "386" : "amd64"}`;
}

function download(url: string, hops = 0): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const target = new URL(url);
        if (target.protocol !== "https:" || !GITHUB_HOST.test(target.hostname)) return reject(new Error("blocked download address"));

        httpsGet(url, { headers: { "User-Agent": "testcord-spicetify-jam" } }, res => {
            const status = res.statusCode ?? 0;
            if (status >= 300 && status < 400 && res.headers.location && hops < 5) {
                res.resume();
                return resolve(download(new URL(res.headers.location, url).href, hops + 1));
            }
            if (status !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${status}`));
            }

            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > MAX_DOWNLOAD) res.destroy(new Error("download too large"));
                else chunks.push(chunk);
            });
            res.on("end", () => resolve(Buffer.concat(chunks)));
            res.on("error", reject);
        }).on("error", reject);
    });
}

async function ensureCloudflared() {
    const known = [OWN_CLOUDFLARED, join(process.env["ProgramFiles(x86)"] ?? "", "cloudflared", "cloudflared.exe"), "/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"].find(existsSync);
    if (known) return known;
    try {
        await run("cloudflared", ["--version"], { windowsHide: true });
        return "cloudflared";
    } catch { }

    const name = assetName();
    const release = JSON.parse((await download("https://api.github.com/repos/cloudflare/cloudflared/releases/latest")).toString());
    const asset = (release.assets ?? []).find((a: { name: string; }) => a.name === name);
    if (typeof asset?.digest !== "string" || !asset.digest.startsWith("sha256:") || typeof asset.browser_download_url !== "string") throw new Error("no verified download for this system");

    const data = await download(asset.browser_download_url);
    if (createHash("sha256").update(data).digest("hex") !== asset.digest.slice(7)) throw new Error("the download didn't match its checksum");

    mkdirSync(CLOUDFLARED_DIR, { recursive: true });
    if (name.endsWith(".tgz")) {
        const archive = join(CLOUDFLARED_DIR, name);
        writeFileSync(archive, data);
        try {
            await run("tar", ["-xzf", archive, "-C", CLOUDFLARED_DIR]);
        } finally {
            unlinkSync(archive);
        }
    } else {
        writeFileSync(OWN_CLOUDFLARED, data, { mode: 0o755 });
    }
    return OWN_CLOUDFLARED;
}

const cloudflaredError = (e: unknown) => `Couldn't install cloudflared (${e instanceof Error ? e.message : e}). Install it yourself (Windows: winget install Cloudflare.cloudflared).`;

export async function installCloudflared(_: IpcMainInvokeEvent): Promise<{ ok: boolean; message: string; }> {
    try {
        await ensureCloudflared();
        return { ok: true, message: "cloudflared is ready." };
    } catch (e) {
        return { ok: false, message: cloudflaredError(e) };
    }
}

export const hasCloudflared = (_: IpcMainInvokeEvent) => existsSync(OWN_CLOUDFLARED);

export function removeCloudflared(_: IpcMainInvokeEvent): { ok: boolean; message: string; } {
    try {
        if (existsSync(OWN_CLOUDFLARED)) unlinkSync(OWN_CLOUDFLARED);
        try { rmdirSync(CLOUDFLARED_DIR); } catch { }
        return { ok: true, message: "Removed the downloaded cloudflared." };
    } catch (e) {
        return { ok: false, message: `Couldn't remove cloudflared: ${e instanceof Error ? e.message : e}` };
    }
}

export async function hostStart(_: IpcMainInvokeEvent): Promise<{ ok: boolean; code: string; message: string; }> {
    closeHost();
    let bin: string;
    try {
        bin = await ensureCloudflared();
    } catch (e) {
        return { ok: false, code: "", message: cloudflaredError(e) };
    }

    let port: number;
    try {
        port = await openJamServer();
    } catch {
        return { ok: false, code: "", message: "Couldn't open a local port for the jam." };
    }

    return new Promise(resolve => {
        let settled = false;
        const finish = (code: string, message: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (!code) closeHost();
            resolve({ ok: !!code, code, message });
        };

        const child = spawn(bin, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"], { windowsHide: true });
        tunnel = child;
        const timer = setTimeout(() => finish("", "Cloudflare took too long to open the tunnel."), 30000);

        const scan = (chunk: Buffer) => {
            const match = /https:\/\/(?!api\.)([a-z0-9-]+)\.trycloudflare\.com/.exec(chunk.toString());
            if (match) finish(match[1], "");
        };
        child.stdout.on("data", scan);
        child.stderr.on("data", scan);
        child.once("error", () => finish("", "Couldn't start cloudflared."));
        child.once("exit", () => {
            if (tunnel !== child) return;
            if (!settled) return finish("", "The tunnel closed unexpectedly.");
            jamPush({ t: "down" });
            closeHost();
        });
    });
}

export function hostStop(_: IpcMainInvokeEvent) {
    closeHost();
}

export function hostSend(_: IpcMainInvokeEvent, id: string, message: string) {
    if (typeof id !== "string" || typeof message !== "string" || message.length > 8192) return;
    const frame = encode(message);
    for (const [socket, guest] of guests) if (guest.id === id && guest.name !== null) socket.write(frame);
}

export function guestJoin(_: IpcMainInvokeEvent, code: string, name: string) {
    closeGuest();
    if (!validCode(code) || typeof name !== "string") return Promise.resolve(false);

    return new Promise<boolean>(resolve => {
        const key = randomBytes(16).toString("base64");
        const req = httpsRequest({ host: `${code}.trycloudflare.com`, timeout: 10000, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": key, "Sec-WebSocket-Version": "13" } });

        req.once("upgrade", (res, socket: Socket, head: Buffer) => {
            if (res.headers["sec-websocket-accept"] !== createHash("sha1").update(key + GUID).digest("base64")) {
                socket.destroy();
                return resolve(false);
            }

            const holder = { buffer: head };
            const feed = () => readFrames(socket, holder, text => { try { jamPush({ t: "msg", m: JSON.parse(text) }); } catch { } });
            const drop = () => {
                if (upstream !== socket) return;
                upstream = null;
                jamPush({ t: "closed" });
            };

            upstream = socket;
            socket.setTimeout(0);
            socket.write(encode(JSON.stringify({ type: "hello", name: name.slice(0, 40) }), true));
            socket.on("data", (chunk: string | Buffer) => {
                holder.buffer = Buffer.concat([holder.buffer, bytes(chunk)]);
                feed();
            });
            socket.on("close", drop);
            socket.on("error", drop);
            feed();
            resolve(true);
        });
        req.once("response", res => {
            res.destroy();
            resolve(false);
        });
        req.once("timeout", () => {
            req.destroy();
            resolve(false);
        });
        req.once("error", () => resolve(false));
        req.end();
    });
}

export function guestSend(_: IpcMainInvokeEvent, message: string) {
    if (typeof message === "string" && message.length <= 1024) upstream?.write(encode(message, true));
}

export function guestLeave(_: IpcMainInvokeEvent) {
    closeGuest();
}

export function jamPoll(_: IpcMainInvokeEvent) {
    const out = jamInbox;
    jamInbox = [];
    return out;
}

const run = promisify(execFile);
const applySpicetify = (bin: string, options: object) => run(bin, ["backup", "apply"], options).catch(() => run(bin, ["apply"], options));

function extensionsDir() {
    if (process.platform === "win32") return join(process.env.APPDATA ?? "", "spicetify", "Extensions");
    return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "spicetify", "Extensions");
}

function spicetifyBinary() {
    const known = process.platform === "win32"
        ? join(process.env.LOCALAPPDATA ?? "", "spicetify", "spicetify.exe")
        : join(homedir(), ".spicetify", "spicetify");
    return existsSync(known) ? known : "spicetify";
}

const isOurs = (text: string) => text.includes(MARKER) || text.includes("async function SpicetifyJam()");

function inspect(dir: string, port: number, token: string) {
    const file = join(dir, EXTENSION_FILE);
    const legacy = LEGACY_FILES.filter(name => existsSync(join(dir, name)) && isOurs(readFileSync(join(dir, name), "utf8")));
    return {
        file,
        legacy,
        expected: EXTENSION.replace("__JAM_TOKEN__", () => token).replace("__JAM_PORT__", () => String(port)),
        installed: existsSync(file) ? readFileSync(file, "utf8") : null,
        hadLegacy: legacy.length > 0
    };
}

export function needsUpdate(_: IpcMainInvokeEvent, port: number, token: string) {
    const dir = extensionsDir();
    if (!validPort(port) || !validToken(token) || !existsSync(dir)) return false;
    const { installed, expected, hadLegacy } = inspect(dir, port, token);
    return hadLegacy || (installed !== null && isOurs(installed) && installed !== expected);
}

export async function installExtension(_: IpcMainInvokeEvent, port: number, token: string, onlyIfInstalled: boolean): Promise<{ ok: boolean; changed: boolean; message: string; }> {
    if (!validPort(port) || !validToken(token)) return { ok: false, changed: false, message: "Invalid port or token." };

    const dir = extensionsDir();
    if (!existsSync(dir)) return { ok: false, changed: false, message: "Couldn't find Spicetify's Extensions folder. Is Spicetify installed?" };

    const { file, legacy, expected, installed, hadLegacy } = inspect(dir, port, token);

    if (installed !== null && !isOurs(installed)) {
        return {
            ok: onlyIfInstalled,
            changed: false,
            message: onlyIfInstalled ? "" : `A different extension named ${EXTENSION_FILE} is already in Spicetify's Extensions folder, so I left it alone. Remove or rename it and try again.`
        };
    }
    if (onlyIfInstalled && (installed === expected || (installed === null && !hadLegacy))) return { ok: true, changed: false, message: "" };

    try {
        writeFileSync(file, expected, { mode: 0o600 });
        for (const name of legacy) unlinkSync(join(dir, name));
    } catch (e) {
        return { ok: false, changed: false, message: `Couldn't write the extension: ${e instanceof Error ? e.message : e}` };
    }

    const bin = spicetifyBinary();
    const options = { windowsHide: true, timeout: 120000 };
    try {
        for (const name of legacy) await run(bin, ["config", "extensions", `${name}-`], options).catch(() => { });
        await run(bin, ["config", "extensions", EXTENSION_FILE], options);
        await applySpicetify(bin, options);
        return { ok: true, changed: true, message: installed === null && !hadLegacy ? "Extension installed. Spotify is restarting with it." : "Extension updated. Spotify is restarting with it." };
    } catch (e) {
        return { ok: false, changed: true, message: `Copied the extension, but running spicetify failed (${e instanceof Error ? e.message.split("\n")[0] : e}). Run "spicetify config extensions ${EXTENSION_FILE}" and "spicetify apply" yourself.` };
    }
}

export async function uninstallExtension(_: IpcMainInvokeEvent): Promise<{ ok: boolean; message: string; }> {
    const dir = extensionsDir();
    if (!existsSync(dir)) return { ok: false, message: "Couldn't find Spicetify's Extensions folder. Is Spicetify installed?" };

    const removed: string[] = [];
    try {
        for (const name of [EXTENSION_FILE, ...LEGACY_FILES]) {
            const file = join(dir, name);
            if (!existsSync(file) || !isOurs(readFileSync(file, "utf8"))) continue;
            unlinkSync(file);
            removed.push(name);
        }
    } catch (e) {
        return { ok: false, message: `Couldn't remove the extension: ${e instanceof Error ? e.message : e}` };
    }
    if (!removed.length) return { ok: false, message: "The extension isn't installed." };

    const bin = spicetifyBinary();
    const options = { windowsHide: true, timeout: 120000 };
    try {
        for (const name of removed) await run(bin, ["config", "extensions", `${name}-`], options).catch(() => { });
        await applySpicetify(bin, options);
        return { ok: true, message: "Extension removed. Spotify is restarting without it." };
    } catch (e) {
        return { ok: false, message: `Removed the file, but running spicetify failed (${e instanceof Error ? e.message.split("\n")[0] : e}). Run "spicetify apply" yourself.` };
    }
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import { createHash, timingSafeEqual } from "crypto";
import { IpcMainInvokeEvent } from "electron";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { createServer, Server } from "http";
import { Socket } from "net";
import { homedir } from "os";
import { join } from "path";
import { promisify } from "util";

const EXTENSION_FILE = "vencord-spicetify-jam.js";
const LEGACY_FILE = "spicetify-jam.js";
const MARKER = "vencord-spicetify-jam: managed by";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME = 65536;
const MAX_CLIENTS = 4;
const MAX_INBOX = 200;

interface Client { buffer: Buffer; authed: boolean; timer: ReturnType<typeof setTimeout>; }

const clients = new Map<Socket, Client>();
let server: Server | null = null;
let tokenDigest: Buffer | null = null;
let inbox: string[] = [];

const EXTENSION = String.raw`// vencord-spicetify-jam: managed by the Vencord SpicetifyJam plugin. Remove it with the plugin's Uninstall button.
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
    var info = { role: "idle", host: "", groups: [], members: [], play: false, add: false, all: { play: false, add: false } };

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

    function heading(text) {
        return el("div", MUTED + ";font-weight:700;text-transform:uppercase;letter-spacing:.08em", text);
    }

    function toggle(label, onChange) {
        var node = el("label", "display:flex;align-items:center;gap:6px;cursor:pointer;font-size:13px");
        node.box = el("input");
        node.box.type = "checkbox";
        node.box.onchange = function () { onChange(node.box.checked); };
        node.append(node.box, label);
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

    async function clearQueued() {
        var queued = ((Spicetify.Queue && Spicetify.Queue.nextTracks) || []).filter(function (t) { return t.provider === "queue"; }).map(function (t) { return { uri: t.contextTrack.uri, uid: t.contextTrack.uid }; });
        try { await Spicetify.Platform.PlayerAPI.clearQueue(); } catch (e) { }
        try { if (queued.length && Spicetify.removeFromQueue) await Spicetify.removeFromQueue(queued); } catch (e) { }
    }

    function currentQueue() {
        var list = queueItems();
        if (view && (list.map(uriOf).join(",").indexOf(expected) === 0 || Date.now() > until)) view = null;
        return view || list;
    }

    async function move(from, to) {
        var list = currentQueue().slice();
        var queued = list.filter(function (t) { return t.provider === "queue"; }).length;
        if (from === to || !list[from] || !list[to]) return;
        list.splice(to, 0, list.splice(from, 1)[0]);
        view = list;
        expected = list.map(uriOf).join(",");
        until = Date.now() + 6000;
        shown = null;
        refresh();
        if (info.role === "guest") return send({ type: "action", action: "move", v: [from, to] });
        applying = true;
        try {
            await clearQueued();
            await Spicetify.addToQueue(list.slice(0, Math.max(from, to, queued - 1) + 1).map(function (t) { return { uri: uriOf(t) }; }));
            lastQueue = list.map(function (t) { return idOf(uriOf(t)); }).join(",");
        } catch (error) {
            console.error("[SpicetifyJam]", error);
        }
        applying = false;
        pushState();
    }

    function buildPanel() {
        var p = {
            root: el("div", "display:flex;flex-direction:column;gap:12px;width:440px;max-width:100%;max-height:70vh;overflow-y:auto;color:var(--text-base,#fff)"),
            role: el("div", MUTED),
            now: el("div"),
            nowKey: undefined,
            sync: el("div", MUTED),
            controls: el("div", "display:flex;gap:8px;justify-content:center;align-items:center"),
            play: control("play", true, function () { playback("toggle"); }),
            playing: null,
            add: el("div", MUTED, "Right-click any song and choose Add to Jam queue."),
            list: el("div", "display:flex;flex-direction:column;gap:4px;max-height:240px;overflow-y:auto"),
            host: el("div", "display:flex;flex-direction:column;gap:8px"),
            members: el("div", "display:flex;flex-direction:column;gap:4px"),
            membersKey: null,
            allPlay: toggle("Everyone can control playback", function (on) { perm("*", "play", on); }),
            allAdd: toggle("Everyone can add songs", function (on) { perm("*", "add", on); }),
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

        p.host.append(heading("Members"), p.allPlay, p.allAdd, p.members);
        p.controls.append(control("prev", false, function () { playback("prev"); }), p.play, control("next", false, function () { playback("next"); }));
        var actions = el("div", "display:flex;gap:8px");
        actions.append(p.resync, p.leave);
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
            if (drag) node.onpointerdown = function (e) { grab(e, node, i, rows); };
            panel.list.append(node);
        });
    }

    function renderMembers() {
        var key = JSON.stringify([info.groups, info.members]);
        if (key === panel.membersKey) return;
        panel.membersKey = key;
        panel.members.textContent = info.groups.length ? "" : "No one invited yet";
        info.groups.forEach(function (g) {
            var group = el("div", "display:flex;flex-direction:column;gap:4px");
            var head = el("div", "display:flex;align-items:center;gap:12px;padding:4px 8px");
            var cancel = el("button", "border:0;background:transparent;color:#e91429;cursor:pointer;font-size:13px", "Cancel invite");
            cancel.onclick = function () { send({ type: "action", action: "cancel", id: g.id }); };
            head.append(el("div", MUTED + ";flex:1;min-width:0;font-weight:700;" + CLIP, g.name), cancel);
            group.append(head);
            info.members.filter(function (x) { return x.chat === g.id; }).forEach(function (x) {
                var node = el("div", "display:flex;align-items:center;gap:12px;padding:8px;border-radius:6px;" + CARD);
                var playBox = toggle("Controls", function (on) { perm(x.id, "play", on); });
                var addBox = toggle("Add songs", function (on) { perm(x.id, "add", on); });
                playBox.box.checked = x.play;
                addBox.box.checked = x.add;
                node.append(el("div", "flex:1;min-width:0;font-weight:600;" + CLIP, x.name + (x.joined ? "" : " (invited)")), playBox, addBox);
                group.append(node);
            });
            panel.members.append(group);
        });
    }

    function refresh() {
        if (panel && !panel.root.isConnected) panel = null;
        if (!panel) return;

        var guest = info.role === "guest";
        var joined = info.members.filter(function (x) { return x.joined; }).length;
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

    function setInfo(m) {
        var role = m.role === "host" || m.role === "guest" ? m.role : "idle";
        var host = typeof m.host === "string" ? m.host.slice(0, 40) : "";
        var groups = Array.isArray(m.groups) ? m.groups.slice(0, 20).map(function (g) {
            return { id: String(g.id), name: String(g.name).slice(0, 60) };
        }) : [];
        var members = Array.isArray(m.members) ? m.members.slice(0, 100).map(function (x) {
            return { id: String(x.id), chat: String(x.chat), name: String(x.name).slice(0, 40), joined: x.joined === true, play: x.play === true, add: x.add === true };
        }) : [];

        if (role !== info.role) {
            if (role === "guest") Spicetify.showNotification("Jam: following " + (host || "the host"));
            else if (role === "host") Spicetify.showNotification("Jam: hosting");
            else Spicetify.showNotification("Jam: ended");
        }
        info = { role: role, host: host, groups: groups, members: members, play: m.play === true, add: m.add === true, all: { play: !!(m.all && m.all.play), add: !!(m.all && m.all.add) } };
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
    setInterval(function () { pushState(); refresh(); }, 1000);
    connect();
})();
`;

const validPort = (port: unknown): port is number => Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535;
const validToken = (token: unknown): token is string => typeof token === "string" && /^[0-9a-f]{48}$/.test(token);
const digest = (text: string) => createHash("sha256").update(text).digest();
const push = (text: string) => { inbox.push(text); if (inbox.length > MAX_INBOX) inbox.shift(); };

function encode(text: string) {
    const data = Buffer.from(text);
    const n = data.length;
    let head: Buffer;
    if (n < 126) head = Buffer.from([0x81, n]);
    else if (n < 65536) head = Buffer.from([0x81, 126, n >> 8, n & 255]);
    else {
        head = Buffer.alloc(10);
        head[0] = 0x81;
        head[1] = 127;
        head.writeBigUInt64BE(BigInt(n), 2);
    }
    return Buffer.concat([head, data]);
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

function readFrames(socket: Socket, client: Client) {
    let buf = client.buffer;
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

        if (opcode === 1) onText(socket, client, payload.toString());
        else if (opcode === 8) socket.end();
        else if (opcode === 9 && payload.length < 126) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
    }
    client.buffer = buf;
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
                const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
                client.buffer = Buffer.concat([client.buffer, data]);
                readFrames(socket, client);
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
    const legacy = join(dir, LEGACY_FILE);
    return {
        file,
        legacy,
        expected: EXTENSION.replace("__JAM_TOKEN__", () => token).replace("__JAM_PORT__", () => String(port)),
        installed: existsSync(file) ? readFileSync(file, "utf8") : null,
        hadLegacy: existsSync(legacy) && isOurs(readFileSync(legacy, "utf8"))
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
        if (hadLegacy) unlinkSync(legacy);
    } catch (e) {
        return { ok: false, changed: false, message: `Couldn't write the extension: ${e instanceof Error ? e.message : e}` };
    }

    const bin = spicetifyBinary();
    const options = { windowsHide: true, timeout: 120000 };
    try {
        if (hadLegacy) await run(bin, ["config", "extensions", `${LEGACY_FILE}-`], options).catch(() => { });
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
        for (const name of [EXTENSION_FILE, LEGACY_FILE]) {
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

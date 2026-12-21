/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import zlib from "node:zlib";

import { transformSync } from "esbuild";

import {
    applyPlatformProperties,
    applySpoofedRequestHeaders,
    isDiscordTrafficUrl,
    normalizeTokenInput,
    resolveMainClientPlatform,
    shouldSpoofHeadersForUrl,
} from "./profiles";
import {
    encodeClientFrame,
    loginForPlatform,
    parseCloseFramePayload,
    SidecarGatewayClient,
    submitPlatformMfa,
    validatePlatformToken,
    WsFrameParser,
} from "./sidecarGateway";

interface LoadedPlugin {
    plugin: any;
    settingsStore: Record<string, any>;
    fakeWindow: Record<string, any>;
    fakeGatewaySocket: {
        isConnected: () => boolean;
        presenceUpdate: (status: string, since: number | null, activities: any[], afk: boolean) => void;
        sentWirePresences: Array<{ status: string; since: number | null; activities: any[]; afk: boolean; }>;
    };
    sentMessages: Array<{ channelId: string; msg: any; }>;
    toasts: Array<{ message: string; type: any; }>;
    logs: string[];
    syncedNativePlatforms: string[];
    sidecarConnectCalls: Array<{ platform: string; presence: any; }>;
    sidecarPresenceUpdates: any[];
    sidecarDisconnectCount: number;
}

function loadTsModule(relPath: string): any {
    const source = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const { code } = transformSync(source, {
        loader: "ts",
        format: "cjs",
        target: "es2022"
    });
    const mod = { exports: {} as any };
    runInNewContext(code, { module: mod, exports: mod.exports, URL, navigator: undefined });
    return mod.exports;
}

function loadPlugin(opts?: {
    plateforme?: string;
    aggressiveSpoofing?: boolean;
    aggressiveLevel?: string;
    userAgent?: string;
    platform?: string;
    isWeb?: boolean;
    isDesktop?: boolean;
    initialWs?: any;
    vaultSummary?: any[];
}): LoadedPlugin {
    const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
    const { code } = transformSync(source, {
        loader: "tsx",
        format: "cjs",
        jsx: "transform",
        target: "es2022"
    });

    const profilesMod = loadTsModule("./profiles.ts");

    const settingsStore: Record<string, any> = {
        plateforme: opts?.plateforme ?? "native",
        aggressiveSpoofing: opts?.aggressiveSpoofing ?? false,
        aggressiveLevel: opts?.aggressiveLevel ?? "medium",
    };

    const sentMessages: Array<{ channelId: string; msg: any; }> = [];
    const toasts: Array<{ message: string; type: any; }> = [];
    const logs: string[] = [];
    const syncedNativePlatforms: string[] = [];
    const sidecarConnectCalls: Array<{ platform: string; presence: any; }> = [];
    const sidecarPresenceUpdates: any[] = [];
    let sidecarDisconnectCount = 0;

    const sentWirePresences: Array<{ status: string; since: number | null; activities: any[]; afk: boolean; }> = [];
    const mod = { exports: {} as any };

    const fakeGatewaySocket = {
        isConnected: () => true,
        presenceUpdate(status: string, since: number | null, activities: any[], afk: boolean) {
            // Simulates Discord's patched GatewaySocket.presenceUpdate calling transformMainPresence.
            const wire = mod.exports.default.transformMainPresence(fakeGatewaySocket, status, since, activities, afk);
            sentWirePresences.push(wire);
        },
        sentWirePresences,
    };

    const storage = new Map<string, string>();
    const fakeWindow: Record<string, any> = {
        localStorage: {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
        }
    };
    if (opts?.initialWs !== undefined) {
        fakeWindow._ws = opts.initialWs;
    }

    const fakeNavigator = {
        userAgent: opts?.userAgent ?? "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
        platform: opts?.platform ?? "Linux x86_64"
    };

    const req = (id: string) => {
        if (id === "./profiles") return profilesMod;
        if (id === "@api/Commands/commandHelpers") {
            return { sendBotMessage: (channelId: string, msg: any) => sentMessages.push({ channelId, msg }) };
        }
        if (id === "@api/Settings") {
            return {
                definePluginSettings: (def: any) => ({
                    def,
                    store: settingsStore,
                    use: () => settingsStore,
                })
            };
        }
        if (id === "@components/Button") return { Button: () => null };
        if (id === "@components/Card") return { Card: () => null };
        if (id === "@components/Flex") return { Flex: () => null };
        if (id === "@components/Heading") return { Heading: () => null };
        if (id === "@components/Notice") return { Notice: { Warning: () => null, Info: () => null, Positive: () => null } };
        if (id === "@components/Paragraph") return { Paragraph: () => null };
        if (id === "@utils/constants") return { TestcordDevs: { sirphantom89: {}, x2b: {} } };
        if (id === "@utils/Logger") {
            return {
                Logger: class {
                    warn(msg: string) { logs.push(msg); }
                    info(msg: string) { logs.push(msg); }
                }
            };
        }
        if (id === "@utils/types") {
            return {
                __esModule: true,
                default: (p: any) => p,
                OptionType: { STRING: 0, BOOLEAN: 3, SELECT: 4, COMPONENT: 6 },
                StartAt: { Init: "Init" }
            };
        }
        if (id === "@webpack") {
            return {
                findStoreLazy: (name: string) => {
                    if (name === "GatewayConnectionStore") {
                        return { getSocket: () => fakeGatewaySocket };
                    }
                    return {};
                },
            };
        }
        if (id === "@webpack/common") {
            return {
                ConnectedAccountsStore: { getAccounts: () => [] },
                SelfPresenceStore: {
                    getLocalPresence: () => ({ status: "online", since: 0, activities: [], afk: false }),
                    getStatus: () => "online",
                },
                UserStore: { getCurrentUser: () => ({ id: "123", username: "tester" }) },
                TextInput: () => null,
                useState: (v: any) => [v, () => {}],
                useEffect: () => {},
                showToast: (message: string, type: any) => toasts.push({ message, type }),
                Toasts: { Type: { FAILURE: "FAILURE" } }
            };
        }
        throw new Error(`Unexpected import in test: ${id}`);
    };

    const nativeHelper = {
        syncActivePlatform: async (platform: string) => {
            syncedNativePlatforms.push(platform);
            return platform;
        },
        getVaultSummary: async () => opts?.vaultSummary ?? [],
        getSidecarStatus: async () => ({
            state: "disconnected",
            platform: null,
            tokenType: null,
            userId: null,
            username: null,
            sessionIdPrefix: null,
            lastCloseCode: null,
            lastError: null,
            connectedAt: null,
        }),
        connectSidecar: async (platform: string, presence: any) => {
            sidecarConnectCalls.push({ platform, presence });
            return { state: "connecting", platform };
        },
        disconnectSidecar: async () => {
            sidecarDisconnectCount += 1;
            return { state: "disconnected", platform: null };
        },
        updateSidecarPresence: async (presence: any) => {
            sidecarPresenceUpdates.push(presence);
            return { state: "connected" };
        },
    };

    runInNewContext(code, {
        module: mod,
        exports: mod.exports,
        require: req,
        window: fakeWindow,
        navigator: fakeNavigator,
        IS_WEB: opts?.isWeb ?? false,
        IS_DISCORD_DESKTOP: opts?.isDesktop ?? true,
        VencordNative: { pluginHelpers: { PlatformEmulator: nativeHelper } },
        React: { createElement: () => null },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Date,
    });

    return {
        plugin: mod.exports.default,
        settingsStore,
        fakeWindow,
        fakeGatewaySocket,
        sentMessages,
        toasts,
        logs,
        syncedNativePlatforms,
        sidecarConnectCalls,
        sidecarPresenceUpdates,
        get sidecarDisconnectCount() { return sidecarDisconnectCount; },
    };
}

function encodeServerFrame(opcode: number, payload: Buffer = Buffer.alloc(0), fin = true): Buffer {
    const len = payload.length;
    let header: Buffer;
    if (len < 126) {
        header = Buffer.from([(fin ? 0x80 : 0x00) | opcode, len]);
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = (fin ? 0x80 : 0x00) | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = (fin ? 0x80 : 0x00) | opcode;
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([header, payload]);
}

function encodeServerClose(code: number, reason = ""): Buffer {
    const reasonBuf = Buffer.from(reason, "utf8");
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    return encodeServerFrame(0x08, payload);
}

// --- Core Routing & Main Client Spoofing Tests ---

test("resolveMainClientPlatform ONLY spoofs Desktop-to-Desktop; Web/Mobile/VR/Console ALWAYS stay Native", () => {
    assert.equal(resolveMainClientPlatform("native"), "native");
    assert.equal(resolveMainClientPlatform("windows"), "windows");
    assert.equal(resolveMainClientPlatform("linux"), "linux");
    assert.equal(resolveMainClientPlatform("macos"), "macos");

    // Web, Android, iOS, VR, Xbox, and PlayStation NEVER change the main Desktop token's browser away from "Discord Client".
    assert.equal(resolveMainClientPlatform("web"), "native");
    assert.equal(resolveMainClientPlatform("android"), "native");
    assert.equal(resolveMainClientPlatform("mobile"), "native");
    assert.equal(resolveMainClientPlatform("vr"), "native");
    assert.equal(resolveMainClientPlatform("xbox"), "native");
    assert.equal(resolveMainClientPlatform("playstation"), "native");
});

test("normalizeTokenInput strips quotes and detects OAuth2 Bearer vs user tokens", () => {
    assert.deepEqual(normalizeTokenInput('  "abc.def.ghi"  '), { token: "abc.def.ghi", tokenType: "user" });
    assert.deepEqual(normalizeTokenInput("Bearer oauth_token_123"), { token: "oauth_token_123", tokenType: "bearer" });
    assert.deepEqual(normalizeTokenInput("bearer   xyz987"), { token: "xyz987", tokenType: "bearer" });
    assert.equal(normalizeTokenInput("bad\ntoken"), null);
    assert.equal(normalizeTokenInput("   "), null);
});

test("desktop-to-desktop spoofing updates OS, strips Linux display_server/runtime_environment, and aligns UA", () => {
    const base = {
        os: "Linux",
        os_version: "6.8.0",
        distro: "Arch Linux",
        window_manager: "Hyprland,unknown",
        runtime_environment: "native",
        display_server: "wayland",
        browser: "Discord Client",
        client_version: "0.0.85",
        client_build_number: 699679,
        browser_user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
    };

    const win = applyPlatformProperties(base, { platform: "windows", hostPlatform: "linux" });
    assert.equal(win.os, "Windows");
    assert.equal(win.browser, "Discord Client");
    assert.equal(win.distro, undefined);
    assert.equal(win.display_server, undefined);
    assert.equal(win.runtime_environment, undefined);
    assert.equal(win.client_build_number, 699679);
    assert.match(win.browser_user_agent, /Windows NT 10\.0; Win64; x64/);
    assert.match(win.browser_user_agent, /discord\/1\.0\.9274/);
});

test("Web, Android, and VR leave main Desktop IDENTIFY and SuperProperties patches inactive (zero 401 risk)", () => {
    for (const platform of ["web", "android", "mobile", "vr", "xbox", "playstation"]) {
        const { plugin } = loadPlugin({ plateforme: platform, platform: "Linux x86_64" });
        plugin.start();

        const superPatch = plugin.patches.find((p: any) => p.find === "getSuperPropertiesBase64:");
        const identifyPatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){" && typeof p.predicate === "function");
        const presencePatch = plugin.patches.find((p: any) => p.find === "_doIdentify(){" && !p.predicate);

        assert.equal(superPatch.predicate(), false, `${platform} must not patch SuperProperties`);
        assert.equal(identifyPatch.predicate(), false, `${platform} must not patch main _doIdentify`);
        assert.ok(presencePatch, `${platform} should keep lightweight presenceUpdate hook available`);
        plugin.stop();
    }
});

test("Mobile sidecar auto-idle rewrites Desktop wire status online->idle ONLY while Mobile sidecar is connected", () => {
    const { plugin, fakeGatewaySocket, sidecarPresenceUpdates } = loadPlugin({
        plateforme: "android",
        platform: "Linux x86_64",
    });
    plugin.start();

    // 1. Before Mobile sidecar connects, Desktop presence passes through untouched.
    fakeGatewaySocket.presenceUpdate("online", 0, [{ name: "Hollow Knight", type: 0 }], false);
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "online");
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.afk, false);
    assert.equal(sidecarPresenceUpdates.at(-1)?.status, "online");

    // 2. When Android sidecar reaches "connected", Desktop automatically re-sends status="idle", afk=true.
    plugin.applySidecarStatus({
        state: "connected",
        platform: "android",
        tokenType: "user",
        userId: "42",
        username: "mobile_user",
        sessionIdPrefix: "sess1234",
        lastCloseCode: null,
        lastError: null,
        connectedAt: Date.now(),
    });
    const idleWire = fakeGatewaySocket.sentWirePresences.at(-1)!;
    assert.equal(idleWire.status, "idle");
    assert.equal(idleWire.afk, true);
    assert.equal(typeof idleWire.since, "number");
    assert.equal(idleWire.activities[0]?.name, "Hollow Knight");

    // 3. Subsequent Desktop "online" updates stay idle on the wire while mirroring "online" to Mobile sidecar.
    fakeGatewaySocket.presenceUpdate("online", 0, [], false);
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "idle");
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.afk, true);
    assert.equal(sidecarPresenceUpdates.at(-1)?.status, "online");

    // 4. Non-online statuses (dnd / invisible) are NEVER overridden with idle.
    fakeGatewaySocket.presenceUpdate("dnd", 0, [], false);
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "dnd");
    assert.equal(sidecarPresenceUpdates.at(-1)?.status, "dnd");

    fakeGatewaySocket.presenceUpdate("online", 0, [], false);
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "idle");

    // 5. When Mobile sidecar disconnects, Desktop immediately restores "online" on the wire!
    plugin.applySidecarStatus({
        state: "disconnected",
        platform: null,
        tokenType: null,
        userId: null,
        username: null,
        sessionIdPrefix: null,
        lastCloseCode: null,
        lastError: null,
        connectedAt: null,
    });
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "online");
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.afk, false);

    // 6. Web and VR sidecars do NOT put Desktop into auto-idle.
    plugin.applySidecarStatus({
        state: "connected",
        platform: "web",
        tokenType: "user",
        userId: "42",
        username: "web_user",
        sessionIdPrefix: "web12345",
        lastCloseCode: null,
        lastError: null,
        connectedAt: Date.now(),
    });
    fakeGatewaySocket.presenceUpdate("online", 0, [], false);
    assert.equal(fakeGatewaySocket.sentWirePresences.at(-1)?.status, "online");

    plugin.stop();
});

test("StartAt.Init traps window._ws before fast-connect sends Desktop IDENTIFY when main spoofing is active", () => {
    const { plugin, fakeWindow } = loadPlugin({ plateforme: "windows", platform: "Linux x86_64" });
    plugin.start();

    let sendCount = 0;
    let closeCode: number | null = null;
    const fakeWs: Record<string, any> = {
        onopen: () => { fakeWs.send("identify"); },
        send: () => { sendCount += 1; },
        close: (code: number) => { closeCode = code; },
    };

    fakeWindow._ws = { ws: fakeWs };
    assert.equal(fakeWindow._ws, null);
    assert.equal(closeCode, 1000);
    assert.equal(fakeWs.onopen, null);
    fakeWs.send("late");
    assert.equal(sendCount, 0);
    plugin.stop();
});

test("4004 circuit breaker resets main spoof to Native and warns without looping", () => {
    const { plugin, settingsStore, syncedNativePlatforms, toasts, logs } = loadPlugin({
        plateforme: "windows",
        platform: "Linux x86_64",
    });
    plugin.start();

    plugin.flux.CONNECTION_CLOSED({ code: 4004, reason: "Authentication failed." });
    assert.equal(settingsStore.plateforme, "native");
    assert.equal(syncedNativePlatforms.at(-1), "native");
    assert.equal(toasts.length, 1);
    assert.match(logs[0], /4004/);
    plugin.stop();
});

test("URL scoping and header rewriting stay strictly scoped to Desktop-to-Desktop Discord app origins", () => {
    assert.equal(isDiscordTrafficUrl("wss://gateway.discord.gg/?v=9&encoding=etf"), true);
    assert.equal(shouldSpoofHeadersForUrl("https://discord.com/api/v9/users/@me", "windows"), true);
    assert.equal(shouldSpoofHeadersForUrl("https://cdn.discordapp.com/avatars/1/a.png", "windows"), true);
    assert.equal(shouldSpoofHeadersForUrl("https://discord.com/api/v9/users/@me", "native"), false);

    const winHeaders = applySpoofedRequestHeaders(
        {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
            "Sec-CH-UA-Platform": '"Linux"',
        },
        "windows",
        "linux"
    );
    assert.match(winHeaders["User-Agent"], /Windows NT 10\.0; Win64; x64/);
    assert.match(winHeaders["User-Agent"], /discord\/1\.0\.9274/);
    assert.equal(winHeaders["Sec-CH-UA-Platform"], '"Windows"');
});

// --- RFC 6455 Codec Unit Tests ---

test("WsFrameParser handles fragmented frames, 16-bit payloads, interleaved pings, and close codes", () => {
    const parser = new WsFrameParser();
    const bigText = "A".repeat(400);
    const f1 = encodeServerFrame(0x01, Buffer.from(bigText.slice(0, 200)), false);
    const ping = encodeServerFrame(0x09, Buffer.from("hi"), true);
    const f2 = encodeServerFrame(0x00, Buffer.from(bigText.slice(200)), true);
    const close = encodeServerClose(4003, "Not authenticated.");

    // Push in awkward 7-byte chunks to verify streaming reassembly.
    const wire = Buffer.concat([f1, ping, f2, close]);
    const out: Array<{ opcode: number; payload: Buffer; }> = [];
    for (let i = 0; i < wire.length; i += 7) {
        out.push(...parser.push(wire.subarray(i, i + 7)));
    }

    assert.equal(out.length, 3);
    assert.equal(out[0].opcode, 0x09);
    assert.equal(out[0].payload.toString("utf8"), "hi");
    assert.equal(out[1].opcode, 0x01);
    assert.equal(out[1].payload.toString("utf8"), bigText);
    assert.equal(out[2].opcode, 0x08);
    assert.deepEqual(parseCloseFramePayload(out[2].payload), { code: 4003, reason: "Not authenticated." });

    // Verify client frame masking roundtrips through WsFrameParser.
    const maskedClient = encodeClientFrame(0x01, Buffer.from("{\"op\":1,\"d\":null}"));
    const clientParser = new WsFrameParser();
    const decoded = clientParser.push(maskedClient);
    assert.equal(decoded.length, 1);
    assert.equal(decoded[0].payload.toString("utf8"), "{\"op\":1,\"d\":null}");
});

// --- Real Local Mock Discord Gateway Integration Tests ---

test("SidecarGatewayClient completes RFC 6455 + zlib-stream IDENTIFY, rotates auth_token, mirrors presence, and stops on 4003/4004", async () => {
    const receivedHeaders: Record<string, string> = {};
    const receivedPayloads: any[] = [];
    let serverSocket: net.Socket | null = null;
    let connectionCount = 0;

    const deflateZlibStream = (obj: any): Buffer => {
        // Real zlib-stream sync flush chunk ending with 00 00 ff ff
        return zlib.deflateSync(Buffer.from(JSON.stringify(obj), "utf8"), {
            finishFlush: zlib.constants.Z_SYNC_FLUSH,
        });
    };

    const server = net.createServer(sock => {
        connectionCount += 1;
        serverSocket = sock;
        let upgraded = false;
        let rawBuf = Buffer.alloc(0);
        const frameParser = new WsFrameParser();

        sock.on("data", rawChunk => {
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            if (!upgraded) {
                rawBuf = Buffer.concat([rawBuf, chunk]);
                const end = rawBuf.indexOf("\r\n\r\n");
                if (end === -1) return;
                const reqText = rawBuf.subarray(0, end).toString("latin1");
                const lines = reqText.split("\r\n");
                for (let i = 1; i < lines.length; i++) {
                    const idx = lines[i].indexOf(":");
                    if (idx === -1) continue;
                    receivedHeaders[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
                }
                const key = receivedHeaders["sec-websocket-key"];
                const accept = createHash("sha1")
                    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
                    .digest("base64");
                sock.write(
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
                );
                upgraded = true;
                // Send OP 10 HELLO compressed via zlib-stream binary frame.
                sock.write(encodeServerFrame(0x02, deflateZlibStream({ op: 10, d: { heartbeat_interval: 60_000 } })));
                return;
            }

            for (const msg of frameParser.push(chunk)) {
                if (msg.opcode === 0x01) {
                    const parsed = JSON.parse(msg.payload.toString("utf8"));
                    receivedPayloads.push(parsed);
                    if (parsed.op === 2) {
                        // Send READY with rotated auth_token via plain text frame to verify both transports work.
                        sock.write(encodeServerFrame(0x01, Buffer.from(JSON.stringify({
                            op: 0,
                            s: 1,
                            t: "READY",
                            d: {
                                session_id: "sess_android_999",
                                resume_gateway_url: "ws://127.0.0.1",
                                auth_token: "rotated_mobile_token_2",
                                user: { id: "42", username: "mobile_tester" },
                            }
                        }))));
                    }
                }
            }
        });
    });

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as net.AddressInfo;

    try {
        let rotatedToken: string | null = null;
        let resolveReady!: () => void;
        let resolveAuthFail!: () => void;
        const readyPromise = new Promise<void>(r => { resolveReady = r; });
        const authFailPromise = new Promise<void>(r => { resolveAuthFail = r; });

        const client = new SidecarGatewayClient({
            platform: "android",
            token: "initial_mobile_token_1",
            tokenType: "user",
            gatewayUrl: `ws://127.0.0.1:${port}/?v=9&encoding=json&compress=zlib-stream`,
            onTokenRotated: t => { rotatedToken = t; },
            onStatusChange: st => {
                if (st.state === "connected") resolveReady();
                if (st.state === "auth_failed") resolveAuthFail();
            },
        });

        client.start();
        await readyPromise;

        // 1. Verify clean Upgrade headers (ZERO browser headers!).
        assert.equal(receivedHeaders["user-agent"], "Discord-Android/359020;RNA");
        assert.equal(receivedHeaders.origin, undefined);
        assert.equal(receivedHeaders.referer, undefined);
        assert.equal(receivedHeaders["sec-fetch-mode"], undefined);

        // 2. Verify OP 2 IDENTIFY payload has clean Android properties & NO intents/Desktop keys.
        const identify = receivedPayloads.find(p => p.op === 2);
        assert.ok(identify);
        assert.equal(identify.d.token, "initial_mobile_token_1");
        assert.equal(identify.d.intents, undefined);
        assert.equal(identify.d.properties.os, "Android");
        assert.equal(identify.d.properties.browser, "Discord Android");
        assert.equal(identify.d.properties.client_build_number, 359020);
        assert.equal(identify.d.properties.distro, undefined);
        assert.equal(identify.d.properties.display_server, undefined);

        // 3. Verify READY + auth_token rotation.
        assert.equal(rotatedToken, "rotated_mobile_token_2");
        assert.equal(client.getStatus().username, "mobile_tester");

        // 4. Verify OP 3 PRESENCE_UPDATE mirroring.
        client.updatePresence({ status: "dnd", since: 0, activities: [{ name: "Test Game", type: 0 }], afk: false });
        await new Promise(r => setTimeout(r, 50));
        const pres = receivedPayloads.find(p => p.op === 3);
        assert.ok(pres);
        assert.equal(pres.d.status, "dnd");
        assert.equal(pres.d.activities[0].name, "Test Game");

        // 5. Verify post-READY 4003 triggers immediate hard circuit-breaker (ZERO reconnects!).
        serverSocket!.write(encodeServerClose(4003, "Not authenticated."));
        await authFailPromise;
        await new Promise(r => setTimeout(r, 120));
        assert.equal(client.getStatus().state, "auth_failed");
        assert.equal(client.getStatus().lastCloseCode, 4003);
        assert.equal(connectionCount, 1);

        client.stop();
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

// --- Real Local Mock Discord REST API Tests (Login + MFA + Captcha + Bearer Validation) ---

test("loginForPlatform, submitPlatformMfa, and validatePlatformToken send clean platform headers and handle MFA/Bearer", async () => {
    const seenRequests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: any; }> = [];

    const apiServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", c => chunks.push(c));
        req.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let body: any = null;
            try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
            seenRequests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });

            res.setHeader("Content-Type", "application/json");
            if (req.url === "/api/v9/experiments") {
                res.end(JSON.stringify({ fingerprint: "fp_123456.abcdef" }));
                return;
            }
            if (req.url === "/api/v9/auth/login") {
                if (body?.login === "mfa@example.com") {
                    res.end(JSON.stringify({ mfa: true, ticket: "mfa_ticket_xyz", totp: true }));
                    return;
                }
                if (body?.login === "captcha@example.com") {
                    res.statusCode = 400;
                    res.end(JSON.stringify({ captcha_key: ["captcha-required"], captcha_service: "hcaptcha" }));
                    return;
                }
                res.end(JSON.stringify({ token: "minted_vr_token_abc" }));
                return;
            }
            if (req.url === "/api/v9/auth/mfa/totp") {
                assert.equal(body?.ticket, "mfa_ticket_xyz");
                assert.equal(body?.code, "123456");
                res.end(JSON.stringify({ token: "mfa_minted_android_token" }));
                return;
            }
            if (req.url === "/api/v9/users/@me") {
                if (req.headers.authorization === "minted_vr_token_abc" || req.headers.authorization === "mfa_minted_android_token") {
                    res.end(JSON.stringify({ id: "9001", username: "quest_user", global_name: "Quest User" }));
                    return;
                }
                res.statusCode = 401;
                res.end(JSON.stringify({ message: "401: Unauthorized", code: 0 }));
                return;
            }
            if (req.url === "/api/v9/oauth2/@me") {
                if (req.headers.authorization === "Bearer valid_console_oauth") {
                    res.end(JSON.stringify({
                        scopes: ["identify", "gateway.connect"],
                        user: { id: "777", username: "ps5_user", global_name: "PS5 User" },
                    }));
                    return;
                }
                if (req.headers.authorization === "Bearer missing_scope_oauth") {
                    res.end(JSON.stringify({
                        scopes: ["identify"],
                        user: { id: "777", username: "ps5_user" },
                    }));
                    return;
                }
                res.statusCode = 401;
                res.end(JSON.stringify({ message: "Invalid OAuth2 token" }));
                return;
            }
            res.statusCode = 404;
            res.end("{}");
        });
    });

    await new Promise<void>(resolve => apiServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = apiServer.address() as net.AddressInfo;
    const apiBaseUrl = `http://127.0.0.1:${port}/api/v9`;

    try {
        // 1. VR direct login mints and validates a token with clean headers + X-Fingerprint.
        const vrLogin = await loginForPlatform("vr", "vr@example.com", "secret", { apiBaseUrl });
        assert.equal(vrLogin.status, "authenticated");
        assert.equal(vrLogin.token, "minted_vr_token_abc");
        assert.equal(vrLogin.username, "quest_user");

        const loginReq = seenRequests.find(r => r.url === "/api/v9/auth/login")!;
        assert.equal(loginReq.headers["user-agent"], "Discord-Android/359020;RNA");
        assert.equal(loginReq.headers["x-fingerprint"], "fp_123456.abcdef");
        assert.equal(loginReq.headers.origin, undefined);
        assert.equal(loginReq.headers.referer, undefined);
        const decodedSp = JSON.parse(Buffer.from(String(loginReq.headers["x-super-properties"]), "base64").toString("utf8"));
        assert.equal(decodedSp.browser, "Discord VR");
        assert.equal(decodedSp.device, "Quest 3");

        // 2. Android 2FA/MFA flow.
        const mfaStep1 = await loginForPlatform("android", "mfa@example.com", "secret", { apiBaseUrl });
        assert.equal(mfaStep1.status, "mfa_required");
        assert.equal(mfaStep1.ticket, "mfa_ticket_xyz");

        const mfaStep2 = await submitPlatformMfa("android", mfaStep1.ticket!, "123 456", mfaStep1.fingerprint, { apiBaseUrl });
        assert.equal(mfaStep2.status, "authenticated");
        assert.equal(mfaStep2.token, "mfa_minted_android_token");

        // 3. Captcha detection.
        const cap = await loginForPlatform("android", "captcha@example.com", "secret", { apiBaseUrl });
        assert.equal(cap.status, "captcha_required");

        // 4. Console /auth/login is honestly blocked with clear explanation.
        const psLogin = await loginForPlatform("playstation", "a@b.com", "pw", { apiBaseUrl });
        assert.equal(psLogin.status, "error");
        assert.match(psLogin.message ?? "", /OAuth2/i);

        // 5. Console OAuth2 Bearer token validation checks required Gateway scopes.
        const okBearer = await validatePlatformToken("playstation", "Bearer valid_console_oauth", { apiBaseUrl });
        assert.equal(okBearer.ok, true);
        assert.equal(okBearer.tokenType, "bearer");
        assert.equal(okBearer.username, "ps5_user");

        const badScope = await validatePlatformToken("playstation", "Bearer missing_scope_oauth", { apiBaseUrl });
        assert.equal(badScope.ok, false);
        assert.match(badScope.error ?? "", /gateway\.connect/);
        // 6. Web (Chrome) sidecar login sends Origin, Referer, Sec-CH-UA, and Chrome X-Super-Properties.
        const webLogin = await loginForPlatform("web", "web@example.com", "secret", { apiBaseUrl });
        assert.equal(webLogin.status, "authenticated");
        const webLoginReq = seenRequests.filter(r => r.url === "/api/v9/auth/login").at(-1)!;
        assert.equal(webLoginReq.headers.origin, "https://discord.com");
        assert.equal(webLoginReq.headers.referer, "https://discord.com/");
        assert.match(String(webLoginReq.headers["sec-ch-ua"]), /Google Chrome/);
        assert.doesNotMatch(String(webLoginReq.headers["user-agent"]), /Electron|discord\//i);
        const webSp = JSON.parse(Buffer.from(String(webLoginReq.headers["x-super-properties"]), "base64").toString("utf8"));
        assert.equal(webSp.browser, "Chrome");
        assert.equal(webSp.os, "Windows");
    } finally {
        await new Promise<void>(resolve => apiServer.close(() => resolve()));
    }
});

test("SidecarGatewayClient for Web (Chrome) includes Origin: https://discord.com and Chrome IDENTIFY properties", async () => {
    const receivedHeaders: Record<string, string> = {};
    const receivedPayloads: any[] = [];

    const server = net.createServer(sock => {
        let upgraded = false;
        let rawBuf = Buffer.alloc(0);
        const frameParser = new WsFrameParser();

        sock.on("data", rawChunk => {
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            if (!upgraded) {
                rawBuf = Buffer.concat([rawBuf, chunk]);
                const end = rawBuf.indexOf("\r\n\r\n");
                if (end === -1) return;
                const lines = rawBuf.subarray(0, end).toString("latin1").split("\r\n");
                for (let i = 1; i < lines.length; i++) {
                    const idx = lines[i].indexOf(":");
                    if (idx === -1) continue;
                    receivedHeaders[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
                }
                const accept = createHash("sha1")
                    .update(receivedHeaders["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
                    .digest("base64");
                sock.write(
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
                );
                upgraded = true;
                sock.write(encodeServerFrame(0x01, Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))));
                return;
            }

            for (const msg of frameParser.push(chunk)) {
                if (msg.opcode === 0x01) {
                    const parsed = JSON.parse(msg.payload.toString("utf8"));
                    receivedPayloads.push(parsed);
                    if (parsed.op === 2) {
                        sock.write(encodeServerFrame(0x01, Buffer.from(JSON.stringify({
                            op: 0,
                            s: 1,
                            t: "READY",
                            d: { session_id: "sess_web_123", user: { id: "88", username: "web_tester" } },
                        }))));
                    }
                }
            }
        });
    });

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as net.AddressInfo;

    try {
        let resolveReady!: () => void;
        const readyPromise = new Promise<void>(r => { resolveReady = r; });

        const client = new SidecarGatewayClient({
            platform: "web",
            token: "web_sidecar_token",
            tokenType: "user",
            gatewayUrl: `ws://127.0.0.1:${port}/?v=9&encoding=json&compress=zlib-stream`,
            onStatusChange: st => {
                if (st.state === "connected") resolveReady();
            },
        });

        client.start();
        await readyPromise;

        assert.equal(receivedHeaders.origin, "https://discord.com");
        assert.match(receivedHeaders["user-agent"], /Chrome\/134\.0\.0\.0/);
        const identify = receivedPayloads.find(p => p.op === 2);
        assert.ok(identify);
        assert.equal(identify.d.properties.browser, "Chrome");
        assert.equal(identify.d.properties.os, "Windows");
        assert.equal(client.getStatus().username, "web_tester");

        client.stop();
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});

// --- Native Main Process Encrypted Vault & Header Sync Tests ---

test("native.ts encrypts vaulted tokens, keeps main Electron 100% Native for ALL sidecar platforms, and spoofs Desktop-to-Desktop", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "pe-vault-test-"));
    try {
        const source = readFileSync(new URL("./native.ts", import.meta.url), "utf8");
        const { code } = transformSync(source, { loader: "ts", format: "cjs", target: "es2022" });
        const profilesMod = loadTsModule("./profiles.ts");

        let headerListener: ((details: any, cb: (res: any) => void) => void) | null = null;
        let sidecarStartCount = 0;
        const mod = { exports: {} as any };

        const req = (id: string) => {
            if (id === "./profiles") return profilesMod;
            if (id === "./sidecarGateway") {
                return {
                    validatePlatformToken: async (platform: string) => ({
                        ok: true,
                        platform,
                        tokenType: "user",
                        userId: "555",
                        username: "vault_user",
                        globalName: "Vault User",
                    }),
                    loginForPlatform: async () => ({ status: "error", platform: "android", message: "unused" }),
                    submitPlatformMfa: async () => ({ status: "error", platform: "android", message: "unused" }),
                    SidecarGatewayClient: class {
                        private readonly p: string;
                        constructor(cfg: any) { this.p = cfg.platform; }
                        start() { sidecarStartCount += 1; }
                        stop() {}
                        updatePresence() {}
                        getStatus() {
                            return {
                                state: "connecting",
                                platform: this.p,
                                tokenType: "user",
                                userId: "555",
                                username: "vault_user",
                                sessionIdPrefix: null,
                                lastCloseCode: null,
                                lastError: null,
                                connectedAt: null,
                            };
                        }
                    }
                };
            }
            if (id === "@main/settings") {
                return {
                    RendererSettings: {
                        store: {
                            plugins: {
                                PlatformEmulator: { enabled: true, plateforme: "android" }
                            }
                        }
                    }
                };
            }
            if (id === "@main/utils/constants") {
                return { SETTINGS_DIR: tmpDir };
            }
            if (id === "electron") {
                return {
                    app: {
                        isReady: () => true,
                        whenReady: () => Promise.resolve(),
                        on: () => {},
                    },
                    safeStorage: {
                        isEncryptionAvailable: () => true,
                        encryptString: (s: string) => Buffer.from(`ENC:${s}`, "utf8"),
                        decryptString: (b: Buffer) => b.toString("utf8").replace(/^ENC:/, ""),
                    },
                    session: {
                        defaultSession: {
                            webRequest: {
                                onBeforeSendHeaders: (_filter: any, listener: any) => {
                                    headerListener = listener;
                                }
                            }
                        }
                    }
                };
            }
            if (id.startsWith("node:")) return require(id);
            throw new Error(`Unexpected native import: ${id}`);
        };

        runInNewContext(code, {
            module: mod,
            exports: mod.exports,
            require: req,
            process: { platform: "linux" },
            Buffer,
            Date,
        });

        const nativeMod = mod.exports;
        const rawElectronUa = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36";

        // Save & validate an Android sidecar token (must NOT double-connect before connectSidecar is invoked).
        const valRes = await nativeMod.validateAndSaveToken({}, "android", "super_secret_mobile_token");
        assert.equal(valRes.ok, true);
        assert.equal(sidecarStartCount, 0, "validateAndSaveToken must not open a duplicate socket before connectSidecar");

        nativeMod.connectSidecar({}, "android", { status: "online", since: 0, activities: [], afk: false });
        assert.equal(sidecarStartCount, 1, "connectSidecar must open exactly one sidecar socket");

        // Disk file MUST be encrypted (never contain plaintext token).
        const vaultDisk = readFileSync(join(tmpDir, "platform-emulator-vault.json"), "utf8");
        assert.equal(vaultDisk.includes("super_secret_mobile_token"), false);

        // Vault summary returned to renderer MUST NOT contain raw token or ciphertext.
        const summary = nativeMod.getVaultSummary({});
        assert.equal(summary.length, 1);
        assert.equal(summary[0].platform, "android");
        assert.equal(summary[0].username, "vault_user");
        assert.equal("token" in summary[0], false);
        assert.equal("ciphertext" in summary[0], false);

        // ALL 6 sidecar platforms MUST leave main Electron headers 100% Native!
        for (const sidecar of ["web", "android", "mobile", "vr", "xbox", "playstation"]) {
            nativeMod.syncActivePlatform({}, sidecar);
            let outHeaders: Record<string, string> = {};
            headerListener!(
                { url: "https://discord.com/api/v9/users/@me", requestHeaders: { "User-Agent": rawElectronUa } },
                res => { outHeaders = res.requestHeaders; }
            );
            assert.equal(outHeaders["User-Agent"], rawElectronUa, `${sidecar} must keep main Electron UA untouched`);
        }

        // Desktop-to-Desktop (windows from linux) rewrites main Electron headers cleanly and strips Sec-CH-UA-Platform-Version.
        nativeMod.syncActivePlatform({}, "windows");
        let winHeaders: Record<string, string> = {};
        headerListener!(
            {
                url: "https://discord.com/api/v9/users/@me",
                requestHeaders: {
                    "User-Agent": rawElectronUa,
                    "Sec-CH-UA-Platform": '"Linux"',
                    "Sec-CH-UA-Platform-Version": '"6.8.0"',
                },
            },
            res => { winHeaders = res.requestHeaders; }
        );
        assert.match(winHeaders["User-Agent"], /Windows NT 10\.0; Win64; x64/);
        assert.match(winHeaders["User-Agent"], /discord\/1\.0\.9274/);
        assert.equal(winHeaders["Sec-CH-UA-Platform"], '"Windows"');
        assert.equal(winHeaders["Sec-CH-UA-Platform-Version"], undefined);

        // Clearing Android token removes it cleanly.
        nativeMod.clearPlatformToken({}, "android");
        assert.equal(nativeMod.getVaultSummary({}).length, 0);
    } finally {
        rmSync(tmpDir, { recursive: true, force: true });
    }
});

// --- Exhaustive All-9-Platform Matrix Tests ---

test("All 6 Desktop-to-Desktop cross-OS pairs produce coherent properties and HTTP headers", () => {
    const hostSamples = {
        windows: {
            props: {
                os: "Windows",
                os_version: "10.0.26300",
                os_sdk_version: "26300",
                os_build_revision: "9974",
                os_version_is_release: true,
                native_build_number: 101645,
                browser: "Discord Client",
                client_version: "1.0.9274",
                client_build_number: 697750,
                browser_user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9274 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
            },
            platformHint: '"Windows"',
        },
        linux: {
            props: {
                os: "Linux",
                os_version: "6.8.0",
                distro: "Arch Linux",
                window_manager: "Hyprland,unknown",
                runtime_environment: "native",
                display_server: "wayland",
                native_build_number: null,
                browser: "Discord Client",
                client_version: "0.0.85",
                client_build_number: 697750,
                browser_user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.85 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
            },
            platformHint: '"Linux"',
        },
        macos: {
            props: {
                os: "Mac OS X",
                os_version: "24.2.0",
                os_sdk_version: "24",
                native_build_number: null,
                browser: "Discord Client",
                client_version: "0.0.340",
                client_build_number: 697750,
                browser_user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) discord/0.0.340 Chrome/152.0.7977.169 Electron/44.12.1 Safari/537.36",
            },
            platformHint: '"macOS"',
        },
    } as const;

    const expected = {
        windows: { os: "Windows", osToken: /Windows NT 10\.0; Win64; x64/, ver: /discord\/1\.0\.9274/, hint: '"Windows"' },
        linux: { os: "Linux", osToken: /X11; Linux x86_64/, ver: /discord\/0\.0\.85/, hint: '"Linux"' },
        macos: { os: "Mac OS X", osToken: /Macintosh; Intel Mac OS X 10_15_7/, ver: /discord\/0\.0\.340/, hint: '"macOS"' },
    } as const;

    const desktopOsList = ["windows", "linux", "macos"] as const;
    for (const host of desktopOsList) {
        for (const target of desktopOsList) {
            if (host === target) continue;
            const out = applyPlatformProperties(hostSamples[host].props, { platform: target, hostPlatform: host });
            assert.equal(out.browser, "Discord Client", `${host}->${target} must preserve Discord Client`);
            assert.equal(out.os, expected[target].os, `${host}->${target} os`);
            assert.match(out.browser_user_agent, expected[target].osToken, `${host}->${target} UA OS token`);
            assert.match(out.browser_user_agent, expected[target].ver, `${host}->${target} UA client version`);

            if (target === "linux") {
                assert.equal(out.os_sdk_version, undefined);
                assert.equal(out.os_build_revision, undefined);
                assert.equal(out.os_version_is_release, undefined);
                assert.equal(out.native_build_number, null);
                assert.ok(out.distro);
            } else if (target === "macos") {
                assert.equal(out.distro, undefined);
                assert.equal(out.display_server, undefined);
                assert.equal(out.os_build_revision, undefined);
                assert.equal(out.os_version_is_release, undefined);
                assert.equal(out.os_sdk_version, "24");
                assert.equal(out.native_build_number, null);
            } else {
                assert.equal(out.distro, undefined);
                assert.equal(out.display_server, undefined);
                assert.equal(out.os_sdk_version, "22631");
                assert.equal(out.os_version_is_release, true);
                assert.equal(out.os_build_revision, "4317");
            }

            const hdrs = applySpoofedRequestHeaders(
                {
                    "User-Agent": hostSamples[host].props.browser_user_agent,
                    "Sec-CH-UA-Platform": hostSamples[host].platformHint,
                    "Sec-CH-UA-Platform-Version": '"15.0.0"',
                },
                target,
                host
            );
            assert.match(hdrs["User-Agent"], expected[target].osToken);
            assert.match(hdrs["User-Agent"], expected[target].ver);
            assert.equal(hdrs["Sec-CH-UA-Platform"], expected[target].hint);
            assert.equal(hdrs["Sec-CH-UA-Platform-Version"], undefined);
        }
    }
});

test("All 6 sidecar platforms (web, android, mobile/iOS, vr, xbox, playstation) complete Gateway IDENTIFY with authentic headers & auto-idle matrix", async () => {
    const cases: Array<{
        platform: "web" | "android" | "mobile" | "vr" | "xbox" | "playstation";
        tokenType: "user" | "bearer";
        expectOrigin: string | undefined;
        expectUa: RegExp;
        expectOs: string;
        expectBrowser: string;
        expectBuild: number;
        expectDesktopAutoIdle: boolean;
    }> = [
        {
            platform: "web",
            tokenType: "user",
            expectOrigin: "https://discord.com",
            expectUa: /Chrome\/134\.0\.0\.0/,
            expectOs: "Windows",
            expectBrowser: "Chrome",
            expectBuild: 699679,
            expectDesktopAutoIdle: false,
        },
        {
            platform: "android",
            tokenType: "user",
            expectOrigin: undefined,
            expectUa: /^Discord-Android\/359020;RNA$/,
            expectOs: "Android",
            expectBrowser: "Discord Android",
            expectBuild: 359020,
            expectDesktopAutoIdle: true,
        },
        {
            platform: "mobile",
            tokenType: "user",
            expectOrigin: undefined,
            expectUa: /^Discord\/96963 CFNetwork\/1568\.300\.101 Darwin\/24\.2\.0$/,
            expectOs: "iOS",
            expectBrowser: "Discord iOS",
            expectBuild: 96963,
            expectDesktopAutoIdle: true,
        },
        {
            platform: "vr",
            tokenType: "user",
            expectOrigin: undefined,
            expectUa: /^Discord-Android\/359020;RNA$/,
            expectOs: "Android",
            expectBrowser: "Discord VR",
            expectBuild: 359020,
            expectDesktopAutoIdle: false,
        },
        {
            platform: "xbox",
            tokenType: "bearer",
            expectOrigin: undefined,
            expectUa: /^Discord Embedded\/0\.0\.8$/,
            expectOs: "Xbox",
            expectBrowser: "Discord Embedded",
            expectBuild: 4440,
            expectDesktopAutoIdle: false,
        },
        {
            platform: "playstation",
            tokenType: "bearer",
            expectOrigin: undefined,
            expectUa: /^Discord Embedded\/0\.0\.8$/,
            expectOs: "Playstation",
            expectBrowser: "Discord Embedded",
            expectBuild: 4440,
            expectDesktopAutoIdle: false,
        },
    ];

    for (const tc of cases) {
        const receivedHeaders: Record<string, string> = {};
        let identifyPayload: any = null;

        const server = net.createServer(sock => {
            let upgraded = false;
            let rawBuf = Buffer.alloc(0);
            const frameParser = new WsFrameParser();

            sock.on("data", rawChunk => {
                const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
                if (!upgraded) {
                    rawBuf = Buffer.concat([rawBuf, chunk]);
                    const end = rawBuf.indexOf("\r\n\r\n");
                    if (end === -1) return;
                    const lines = rawBuf.subarray(0, end).toString("latin1").split("\r\n");
                    for (let i = 1; i < lines.length; i++) {
                        const idx = lines[i].indexOf(":");
                        if (idx === -1) continue;
                        receivedHeaders[lines[i].slice(0, idx).trim().toLowerCase()] = lines[i].slice(idx + 1).trim();
                    }
                    const accept = createHash("sha1")
                        .update(receivedHeaders["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
                        .digest("base64");
                    sock.write(
                        "HTTP/1.1 101 Switching Protocols\r\n"
                        + "Upgrade: websocket\r\n"
                        + "Connection: Upgrade\r\n"
                        + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
                    );
                    upgraded = true;
                    sock.write(encodeServerFrame(0x01, Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }))));
                    return;
                }

                for (const msg of frameParser.push(chunk)) {
                    if (msg.opcode === 0x01) {
                        const parsed = JSON.parse(msg.payload.toString("utf8"));
                        if (parsed.op === 2) {
                            identifyPayload = parsed;
                            sock.write(encodeServerFrame(0x01, Buffer.from(JSON.stringify({
                                op: 0,
                                s: 1,
                                t: "READY",
                                d: { session_id: `sess_${tc.platform}`, user: { id: "100", username: `u_${tc.platform}` } },
                            }))));
                        }
                    }
                }
            });
        });

        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
        const { port } = server.address() as net.AddressInfo;

        try {
            let resolveReady!: () => void;
            const readyPromise = new Promise<void>(r => { resolveReady = r; });

            const client = new SidecarGatewayClient({
                platform: tc.platform,
                token: `tok_${tc.platform}`,
                tokenType: tc.tokenType,
                gatewayUrl: `ws://127.0.0.1:${port}/?v=9&encoding=json&compress=zlib-stream`,
                onStatusChange: st => {
                    if (st.state === "connected") resolveReady();
                },
            });

            client.start();
            await readyPromise;

            assert.equal(receivedHeaders.origin, tc.expectOrigin, `${tc.platform} Upgrade Origin`);
            assert.match(receivedHeaders["user-agent"] ?? "", tc.expectUa, `${tc.platform} Upgrade UA`);
            assert.ok(identifyPayload, `${tc.platform} IDENTIFY received`);
            assert.equal(
                identifyPayload.d.token,
                tc.tokenType === "bearer" ? `Bearer tok_${tc.platform}` : `tok_${tc.platform}`,
                `${tc.platform} IDENTIFY token format`
            );
            assert.equal(identifyPayload.d.properties.os, tc.expectOs, `${tc.platform} IDENTIFY os`);
            assert.equal(identifyPayload.d.properties.browser, tc.expectBrowser, `${tc.platform} IDENTIFY browser`);
            assert.equal(identifyPayload.d.properties.client_build_number, tc.expectBuild, `${tc.platform} IDENTIFY build`);
            assert.equal(identifyPayload.d.intents, undefined, `${tc.platform} must never send bot intents`);

            // Verify renderer auto-idle matrix matches SIDECAR_PROFILES[platform].requiresDesktopIdleForIcon.
            const { plugin, fakeGatewaySocket } = loadPlugin({ plateforme: tc.platform, platform: "Win32" });
            plugin.start();
            fakeGatewaySocket.presenceUpdate("online", 0, [], false);
            plugin.applySidecarStatus(client.getStatus());
            assert.equal(
                fakeGatewaySocket.sentWirePresences.at(-1)?.status,
                tc.expectDesktopAutoIdle ? "idle" : "online",
                `${tc.platform} Desktop wire status`
            );
            plugin.stop();
            client.stop();
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    }
});

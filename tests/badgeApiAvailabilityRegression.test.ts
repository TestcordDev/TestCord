/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import test from "node:test";

import { normalizeSnowflake } from "../src/plugins/_api/badges/badgeCrypto.ts";
import { loadModule } from "./updaterHarness.ts";

function loadCrypto(globals: Record<string, unknown> = {}) {
    return loadModule<typeof import("../src/plugins/_api/badges/badgeCrypto.ts")>(
        "plugins/_api/badges/badgeCrypto.ts",
        {},
        { TextEncoder, TextDecoder, setTimeout, clearTimeout, ...globals }
    );
}

function loadEncrypted(badgeCrypto: Record<string, unknown>, fetch: unknown) {
    return loadModule<typeof import("../src/plugins/_api/badges/encryptedBadges.ts")>(
        "plugins/_api/badges/encryptedBadges.ts",
        {
            "@shared/vencordUserAgent": { gitHashShort: "test" },
            "@utils/Logger": { Logger: class { debug(): void {} } },
            "../cosmetics/personalCosmetics": {
                acceptSyncedProfileCosmetics: async () => undefined,
                clearSyncedProfileCosmetics: () => undefined
            },
            "./badgeCrypto": { normalizeSnowflake, ...badgeCrypto },
            "./personalLayouts": { acceptSyncedBadgeLayout: async () => undefined, getSyncedBadgeLayout: () => undefined },
            "./userBadgeAuth": {
                acceptSyncedUserBadgeAuth: async () => undefined,
                clearSyncedUserBadgeAuthorizations: () => undefined,
                getVerifiedUserBadgeAuth: () => undefined
            }
        },
        { AbortController, VERSION: "2.3.6.1", IS_WEB: false, setTimeout, clearTimeout, fetch }
    );
}

function loadGlobalBadges(fetch: typeof globalThis.fetch) {
    return loadModule<typeof import("../src/equicordplugins/globalBadges/utils")>(
        "equicordplugins/globalBadges/utils.ts",
        {
            "./styles.css": {},
            "@utils/css": { classNameFactory: (prefix: string) => (name: string) => prefix + name },
            "./settings": { settings: { store: { apiUrl: "https://badges.example/", showAero: true } } }
        },
        { fetch }
    );
}

test("global badges coalesce overlapping loads, keep provider filters, and bump the cache version on refresh", async () => {
    let requests = 0;
    const badges = loadGlobalBadges(async () => {
        const badge = `https://badges.example/${++requests}.png`;
        return Response.json({ users: { "123": [
            { badge, tooltip: "Aero", mod: "aero" },
            { badge, tooltip: "Duplicate", mod: "equicord" }
        ] } });
    });
    const first = badges.loadBadges();
    assert.equal(badges.loadBadges(), first);
    await first;
    assert.equal(requests, 1);
    assert.equal(badges.globalBadgesVersion, 1);
    assert.equal(badges.GlobalBadges["123"].length, 1);
    assert.equal(badges.GlobalBadges["123"][0].badge, "https://badges.example/1.png");
    await badges.loadBadges();
    assert.equal(badges.globalBadgesVersion, 2);
    assert.equal(badges.GlobalBadges["123"][0].badge, "https://badges.example/2.png");
});

test("PoW rejects invalid server difficulty before hashing", async () => {
    let digestCalls = 0;
    const crypto = loadCrypto({
        crypto: {
            subtle: {
                digest: async () => {
                    digestCalls++;
                    throw new Error("digest should not be called");
                }
            }
        }
    });

    for (const difficulty of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 65, 256]) {
        await assert.rejects(crypto.solvePowChallenge("prefix", difficulty), /Invalid PoW difficulty/);
    }
    assert.equal(digestCalls, 0);
});

test("PoW accepts a valid server difficulty above 18", async () => {
    const crypto = loadCrypto({
        performance,
        crypto: {
            subtle: {
                digest: async () => new Uint8Array(32).fill(0)
            }
        }
    });

    assert.equal(await crypto.solvePowChallenge("prefix", 19), "0");
});

test("PoW stops at its monotonic work deadline", async () => {
    let digestCalls = 0;
    const crypto = loadCrypto({
        performance: { now: () => digestCalls * 100 },
        crypto: {
            subtle: {
                digest: async () => {
                    digestCalls++;
                    if (digestCalls > 1024) throw new Error("work was not bounded");
                    return new Uint8Array(32).fill(255);
                }
            }
        }
    });

    await assert.rejects(crypto.solvePowChallenge("prefix", 1), /PoW work limit exceeded/);
    assert.equal(digestCalls, 512);
});

test("PoW observes cancellation before starting work", async () => {
    const crypto = loadCrypto({ crypto: globalThis.crypto, performance });
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
        crypto.solvePowChallenge("prefix", 0, controller.signal),
        { name: "AbortError" }
    );
});

test("pure BigInt X25519 yields without changing the public key", async () => {
    const crypto = loadCrypto({
        crypto: {
            getRandomValues<T extends Uint8Array>(bytes: T): T {
                bytes.fill(7);
                return bytes;
            },
            subtle: {
                generateKey: async () => {
                    throw new Error("X25519 unavailable");
                },
                importKey: async () => ({}),
                deriveBits: async () => new Uint8Array(32).buffer,
                encrypt: async (_algorithm: unknown, _key: unknown, data: ArrayBuffer) => {
                    const plaintext = new Uint8Array(data);
                    const ciphertext = new Uint8Array(plaintext.length + 16);
                    ciphertext.set(plaintext);
                    return ciphertext.buffer;
                }
            }
        }
    });
    const peerPublicKey = new Uint8Array(32);
    peerPublicKey[0] = 9;
    let timerFired = false;
    const timer = setTimeout(() => {
        timerFired = true;
    }, 0);

    const sealed = await crypto.sealClientEnvelope(peerPublicKey, "/v1/badges/handshake", {});
    clearTimeout(timer);

    const pkcs8 = Buffer.concat([
        Buffer.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]),
        Buffer.alloc(32, 7)
    ]);
    const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    const expectedPublicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
    assert.deepEqual(Buffer.from(sealed.wireBytes.subarray(1, 33)), expectedPublicKey);
    assert.equal(timerFired, true, "the fallback must yield to a queued macrotask");

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
        crypto.sealClientEnvelope(peerPublicKey, "/v1/badges/handshake", {}, controller.signal),
        { name: "AbortError" }
    );
});

test("openResponse observes cancellation after AES decryption", async () => {
    let markDecryptStarted = () => {};
    const decryptStarted = new Promise<void>(resolve => {
        markDecryptStarted = resolve;
    });
    let releaseDecrypt = () => {};
    const crypto = loadCrypto({
        crypto: {
            getRandomValues<T extends Uint8Array>(bytes: T): T {
                bytes.fill(7);
                return bytes;
            },
            subtle: {
                generateKey: async () => ({ privateKey: {}, publicKey: {} }),
                exportKey: async () => new Uint8Array(32).buffer,
                importKey: async () => ({}),
                deriveBits: async () => new Uint8Array(32).fill(7).buffer,
                encrypt: async (_algorithm: unknown, _key: unknown, data: ArrayBuffer) => {
                    const plaintext = new Uint8Array(data);
                    const ciphertext = new Uint8Array(plaintext.length + 16);
                    ciphertext.set(plaintext);
                    return ciphertext.buffer;
                },
                decrypt: (_algorithm: unknown, _key: unknown, data: ArrayBuffer) => {
                    markDecryptStarted();
                    return new Promise<ArrayBuffer>(resolve => {
                        releaseDecrypt = () => {
                            const ciphertext = new Uint8Array(data);
                            resolve(ciphertext.slice(0, -16).buffer);
                        };
                    });
                }
            }
        }
    });
    const controller = new AbortController();
    const sealed = await crypto.sealClientEnvelope(new Uint8Array(32), "/v1/badges/handshake", {}, controller.signal);
    const json = new TextEncoder().encode(JSON.stringify({ type: "challenge" }));
    const padded = new Uint8Array(crypto.ENVELOPE_BUCKET_BYTES);
    new DataView(padded.buffer).setUint32(0, json.length, false);
    padded.set(json, 4);
    const response = new Uint8Array(1 + 12 + padded.length + 16);
    response[0] = crypto.PROTOCOL_VERSION;
    response.set(padded, 13);

    const opening = sealed.openResponse(response);
    await decryptStarted;
    controller.abort();
    releaseDecrypt();
    await assert.rejects(opening, { name: "AbortError" });
});

test("badge blob decryption observes cancellation after AES decryption", async () => {
    let markDecryptStarted = () => {};
    const decryptStarted = new Promise<void>(resolve => {
        markDecryptStarted = resolve;
    });
    let releaseDecrypt = () => {};
    const crypto = loadCrypto({
        crypto: {
            subtle: {
                importKey: async () => ({}),
                deriveBits: async () => new Uint8Array(32).buffer,
                decrypt: (_algorithm: unknown, _key: unknown, data: ArrayBuffer) => {
                    markDecryptStarted();
                    return new Promise<ArrayBuffer>(resolve => {
                        releaseDecrypt = () => {
                            const ciphertext = new Uint8Array(data);
                            resolve(ciphertext.slice(0, -16).buffer);
                        };
                    });
                }
            }
        }
    });
    const json = new TextEncoder().encode(JSON.stringify({ tooltip: "Badge", badge: "badge.png" }));
    const padded = new Uint8Array(crypto.BADGE_BLOB_BUCKET_BYTES);
    new DataView(padded.buffer).setUint32(0, json.length, false);
    padded.set(json, 4);
    const blob = new Uint8Array(1 + 12 + padded.length + 16);
    blob[0] = crypto.PROTOCOL_VERSION;
    blob.set(padded, 13);
    const controller = new AbortController();

    const decrypting = crypto.decryptUserBadgeBlob(
        "123456789012345",
        blob,
        new Uint8Array(32),
        controller.signal
    );
    await decryptStarted;
    controller.abort();
    releaseDecrypt();
    await assert.rejects(decrypting, { name: "AbortError" });
});

test("stop cancels PoW and binding rearms the next handshake", async () => {
    let markPowStarted = () => {};
    const powStarted = new Promise<void>(resolve => {
        markPowStarted = resolve;
    });
    let markPowRestarted = () => {};
    const powRestarted = new Promise<void>(resolve => {
        markPowRestarted = resolve;
    });
    let powCalls = 0;
    let observedSignal: AbortSignal | undefined;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async () => "token",
        decryptUserBadgeBlob: async () => ({}),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type: string; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => ({
                type: "challenge",
                challenge: "challenge",
                powPrefix: "prefix",
                difficulty: 14,
                serverTime: 0
            })
        }),
        solvePowChallenge: (_prefix: string, _difficulty: number, signal?: AbortSignal) => {
            observedSignal = signal;
            powCalls++;
            if (powCalls === 1) markPowStarted();
            else markPowRestarted();
            return new Promise<string>((_resolve, reject) => {
                if (!signal) return;
                if (signal.aborted) reject(signal.reason);
                else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
        },
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        if (init?.signal?.aborted) throw init.signal.reason;
        return {
            ok: true,
            status: 200,
            arrayBuffer: async () => new ArrayBuffer(0)
        };
    });

    const warming = encrypted.warmUpEncryptedBadges();
    await powStarted;
    encrypted.stopEncryptedBadges();
    encrypted.bindEncryptedBadgesState({}, () => {});
    const restarted = encrypted.warmUpEncryptedBadges();
    const outcome = await Promise.race([
        warming.then(() => "stopped"),
        new Promise<string>(resolve => setTimeout(() => resolve("pending"), 50))
    ]);

    assert.equal(outcome, "stopped");
    assert.equal(observedSignal?.aborted, true);

    const restartOutcome = await Promise.race([
        powRestarted.then(() => "restarted"),
        new Promise<string>(resolve => setTimeout(() => resolve("pending"), 50))
    ]);
    encrypted.stopEncryptedBadges();
    assert.equal(restartOutcome, "restarted");
    await restarted;
});

test("stop aborts an in-flight handshake request", async () => {
    let markRequested = () => {};
    const requested = new Promise<void>(resolve => {
        markRequested = resolve;
    });
    let requestSignal: AbortSignal | null | undefined;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async () => "token",
        decryptUserBadgeBlob: async () => ({}),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async () => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => ({})
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, (_url: unknown, init?: RequestInit) => {
        requestSignal = init?.signal;
        markRequested();
        return new Promise<Response>((_resolve, reject) => {
            if (!requestSignal) return;
            if (requestSignal.aborted) reject(requestSignal.reason);
            else requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
        });
    });

    const warming = encrypted.warmUpEncryptedBadges();
    await requested;
    encrypted.stopEncryptedBadges();
    const outcome = await Promise.race([
        warming.then(() => "stopped"),
        new Promise<string>(resolve => setTimeout(() => resolve("pending"), 50))
    ]);

    assert.equal(outcome, "stopped");
    assert.equal(requestSignal?.aborted, true);
});

test("automatic badge lookups leave room to refresh a viewed user without exceeding the total rate limit", { timeout: 5000 }, async t => {
    const userId = "223456789012345";
    const batches: string[][] = [];
    const backgroundSaturated = Promise.withResolvers<void>();
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (id: string) => `token-${id}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Testcord Artist", badge: "artist.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") return { type: "challenge", difficulty: 0 };
                if (payload.type === "verify") return { type: "session", sessionToken: "session", expiresAt: Date.now() + 600_000 };
                const hashes = payload.hashes ?? [];
                batches.push(hashes);
                if (batches.length === 2) backgroundSaturated.resolve();
                const viewed = `token-${userId}`;
                return { badges: hashes.includes(viewed) ? { [viewed]: ["blob"] } : {} };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }));
    t.after(() => encrypted.stopEncryptedBadges());
    for (let i = 0; i < 30; i++) encrypted.enqueueEncryptedBadgeLookup(String(323456789012300 + i));
    await backgroundSaturated.promise;

    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), true);
    assert.equal(encrypted.getCachedEncryptedCustomBadges(userId)[0]?.tooltip, "Testcord Artist");
    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), true);
    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), false);
    assert.deepEqual(batches.map(batch => batch.length), [20, 2, 1, 1]);
});

test("identical badge batches do not invalidate visible profile data", async t => {
    let queryCount = 0;
    let invalidations = 0;
    let tooltip = "Same badge";
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({
            tooltip,
            badge: "same.png",
            name: tooltip,
            detail: "Visible detail",
            infoLabel: "Testcord",
            largeIconSrc: "large.png",
            link: "https://example.invalid",
            obtainedAt: "2026-01-01",
            rarity: 1
        }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    return {
                        type: "session",
                        sessionToken: "session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, ["blob"]])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: string, init?: RequestInit) => {
        if (init?.headers && "X-Session-Token" in init.headers) queryCount++;
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    const mirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    encrypted.bindEncryptedBadgesState(mirror, () => {
        invalidations++;
    });
    const userId = "123456789012345";
    const waitForQueries = async (expected: number) => {
        const deadline = Date.now() + 2000;
        while (queryCount < expected && Date.now() < deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 5));
        }
        assert.equal(queryCount, expected);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    };

    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(1);
    assert.equal(invalidations, 1);
    assert.equal(mirror[userId][0].tooltip, "Same badge");
    assert.equal(mirror[userId][0].badge, "same.png");

    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(2);
    assert.equal(invalidations, 1, "an identical forced refresh must not emit a profile change");

    tooltip = "Changed badge";
    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(3);
    assert.equal(invalidations, 2, "visible badge changes must still emit a profile change");
});

test("refetching removed badges clears the mirror and invalidates once", async t => {
    let queryCount = 0;
    let invalidations = 0;
    let encryptedBlobs = ["blob"];
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Badge", badge: "badge.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    return {
                        type: "session",
                        sessionToken: "session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, encryptedBlobs])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        if (init?.headers && "X-Session-Token" in init.headers) queryCount++;
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    const mirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    encrypted.bindEncryptedBadgesState(mirror, () => {
        invalidations++;
    });
    const userId = "123456789012345";
    const waitForQueries = async (expected: number) => {
        const deadline = Date.now() + 2000;
        while (queryCount < expected && Date.now() < deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 5));
        }
        assert.equal(queryCount, expected);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    };

    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(1);
    assert.equal(invalidations, 1);
    assert.equal(mirror[userId][0].badge, "badge.png");

    invalidations = 0;
    encryptedBlobs = [];
    await encrypted.refetchEncryptedBadges(userId);
    await waitForQueries(2);

    assert.deepEqual(mirror, {}, "the refetch must remove visible badge entries");
    assert.equal(invalidations, 1, "clearing removed badges must invalidate profiles exactly once");
});

test("a stale badge response cannot repopulate a refetched mirror", async t => {
    let queryCount = 0;
    let invalidations = 0;
    let releaseStaleQuery: (value: { badges: Record<string, string[]>; }) => void = () => {};
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Badge", badge: "badge.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    return {
                        type: "session",
                        sessionToken: "session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                if (queryCount === 2) {
                    return new Promise<{ badges: Record<string, string[]>; }>(resolve => {
                        releaseStaleQuery = resolve;
                    });
                }
                return {
                    badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, queryCount === 1 ? ["blob"] : []]))
                };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        if (init?.headers && "X-Session-Token" in init.headers) queryCount++;
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    const mirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    encrypted.bindEncryptedBadgesState(mirror, () => {
        invalidations++;
    });
    const userId = "123456789012345";
    const waitForQueries = async (expected: number) => {
        const deadline = Date.now() + 2000;
        while (queryCount < expected && Date.now() < deadline) {
            await new Promise<void>(resolve => setTimeout(resolve, 5));
        }
        assert.equal(queryCount, expected);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    };

    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(1);
    assert.equal(mirror[userId][0].badge, "badge.png");

    invalidations = 0;
    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    await waitForQueries(2);
    await encrypted.refetchEncryptedBadges(userId);
    assert.deepEqual(mirror, {});
    assert.equal(invalidations, 1);

    releaseStaleQuery({ badges: { [`token-${userId}`]: ["blob"] } });
    await new Promise<void>(resolve => setTimeout(resolve, 10));
    assert.deepEqual(mirror, {}, "the superseded response must not restore removed badges");
    assert.equal(invalidations, 1, "the superseded response must not invalidate profiles");

    await waitForQueries(3);
    assert.deepEqual(mirror, {}, "the fresh empty response must remain authoritative");
    assert.equal(invalidations, 1);
});

test("refetch requeues non-self lookups interrupted with an empty mirror", async t => {
    let queryCount = 0;
    let invalidations = 0;
    let releaseStaleQuery: (value: { badges: Record<string, string[]>; }) => void = () => {};
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Badge", badge: "badge.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    return {
                        type: "session",
                        sessionToken: "session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                if (queryCount === 1) {
                    return new Promise<{ badges: Record<string, string[]>; }>(resolve => {
                        releaseStaleQuery = resolve;
                    });
                }
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, []])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        if (init?.headers && "X-Session-Token" in init.headers) queryCount++;
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    const mirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    encrypted.bindEncryptedBadgesState(mirror, () => {
        invalidations++;
    });
    const userId = "123456789012345";

    encrypted.enqueueEncryptedBadgeLookup(userId, true);
    const deadline = Date.now() + 2000;
    while (queryCount < 1 && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    assert.equal(queryCount, 1);
    assert.deepEqual(mirror, {});

    await encrypted.refetchEncryptedBadges();
    assert.equal(invalidations, 1, "empty mounted profiles must be notified to re-request");
    releaseStaleQuery({ badges: { [`token-${userId}`]: ["blob"] } });

    while (queryCount < 2 && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    assert.equal(queryCount, 2, "the interrupted non-self lookup must be retried");
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    assert.deepEqual(mirror, {});
    assert.equal(invalidations, 1, "the stale response and fresh empty result must not republish badges");
});

test("stop aborts an in-flight badge query", async t => {
    let markQueryStarted = () => {};
    const queryStarted = new Promise<void>(resolve => {
        markQueryStarted = resolve;
    });
    let querySignal: AbortSignal | null | undefined;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Badge", badge: "badge.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => payload.type === "init"
                ? { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 }
                : {
                    type: "session",
                    sessionToken: "session",
                    expiresAt: Date.now() + 600_000,
                    clientBlindSalt: "salt",
                    badgeClientKey: "key"
                }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, (_url: unknown, init?: RequestInit) => {
        const isQuery = !!init?.headers && "X-Session-Token" in init.headers;
        if (!isQuery) {
            return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) });
        }
        querySignal = init?.signal;
        markQueryStarted();
        return new Promise<Response>((_resolve, reject) => {
            if (!querySignal) return;
            if (querySignal.aborted) reject(querySignal.reason);
            else querySignal.addEventListener("abort", () => reject(querySignal.reason), { once: true });
        });
    });
    t.after(() => encrypted.stopEncryptedBadges());
    encrypted.bindEncryptedBadgesState({}, () => {
        throw new Error("a cancelled query must not publish badges");
    });

    encrypted.enqueueEncryptedBadgeLookup("123456789012345", true);
    await queryStarted;
    encrypted.stopEncryptedBadges();
    assert.equal(querySignal?.aborted, true);
});

test("stop does not requeue a batch cancelled during handshake", async t => {
    let markRequested = () => {};
    const requested = new Promise<void>(resolve => {
        markRequested = resolve;
    });
    let requestCount = 0;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async () => "token",
        decryptUserBadgeBlob: async () => ({}),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async () => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => ({})
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, (_url: unknown, init?: RequestInit) => {
        requestCount++;
        if (requestCount === 1) markRequested();
        return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) {
                reject(new Error("missing cancellation signal"));
                return;
            }
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
    });
    t.after(() => encrypted.stopEncryptedBadges());
    encrypted.bindEncryptedBadgesState({}, () => {});

    encrypted.enqueueEncryptedBadgeLookup("123456789012345", true);
    await requested;
    encrypted.stopEncryptedBadges();
    await new Promise<void>(resolve => setTimeout(resolve, 180));
    assert.equal(requestCount, 1, "a stopped batch must not schedule another handshake");
});

test("stop and rebind during badge decryption cannot publish to the new lifecycle", async t => {
    let markDecryptStarted = () => {};
    const decryptStarted = new Promise<void>(resolve => {
        markDecryptStarted = resolve;
    });
    let releaseDecrypt: (record: { tooltip: string; badge: string; }) => void = () => {};
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: () => {
            markDecryptStarted();
            return new Promise<{ tooltip: string; badge: string; }>(resolve => {
                releaseDecrypt = resolve;
            });
        },
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    return {
                        type: "session",
                        sessionToken: "session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, ["blob"]])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }));
    t.after(() => encrypted.stopEncryptedBadges());
    const oldMirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    const newMirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    let newListenerCalls = 0;
    encrypted.bindEncryptedBadgesState(oldMirror, () => {
        throw new Error("the stopped listener must not run");
    });

    encrypted.enqueueEncryptedBadgeLookup("123456789012345", true);
    await decryptStarted;
    encrypted.stopEncryptedBadges();
    encrypted.bindEncryptedBadgesState(newMirror, () => {
        newListenerCalls++;
    });
    releaseDecrypt({ tooltip: "Stale badge", badge: "stale.png" });
    await new Promise<void>(resolve => setTimeout(resolve, 0));

    assert.equal(newListenerCalls, 0, "a stopped query must not call the replacement listener");
    assert.deepEqual(newMirror, {}, "a stopped query must not mutate the replacement mirror");
    assert.deepEqual(oldMirror, {}, "a stopped query must not mutate its original mirror");
});

test("stop and rebind during handshake decryption cannot install the old session", async t => {
    let markVerifyStarted = () => {};
    const verifyStarted = new Promise<void>(resolve => {
        markVerifyStarted = resolve;
    });
    let releaseFirstVerify = () => {};
    let verifyCalls = 0;
    let queriedSession: string | undefined;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (userId: string) => `token-${userId}`,
        decryptUserBadgeBlob: async () => ({}),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") {
                    return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0, serverTime: 0 };
                }
                if (payload.type === "verify") {
                    verifyCalls++;
                    if (verifyCalls === 1) {
                        markVerifyStarted();
                        return new Promise(resolve => {
                            releaseFirstVerify = () => resolve({
                                type: "session",
                                sessionToken: "old-session",
                                expiresAt: Date.now() + 600_000,
                                clientBlindSalt: "salt",
                                badgeClientKey: "key"
                            });
                        });
                    }
                    return {
                        type: "session",
                        sessionToken: "new-session",
                        expiresAt: Date.now() + 600_000,
                        clientBlindSalt: "salt",
                        badgeClientKey: "key"
                    };
                }
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, []])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        if (init?.headers && "X-Session-Token" in init.headers) {
            queriedSession = String(init.headers["X-Session-Token"]);
        }
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    encrypted.bindEncryptedBadgesState({}, () => {});

    const oldWarmup = encrypted.warmUpEncryptedBadges();
    await verifyStarted;
    encrypted.stopEncryptedBadges();
    encrypted.bindEncryptedBadgesState({}, () => {
        throw new Error("the old handshake must not publish to the new lifecycle");
    });
    releaseFirstVerify();
    await oldWarmup;

    encrypted.enqueueEncryptedBadgeLookup("123456789012345", true);
    const deadline = Date.now() + 2000;
    while (!queriedSession && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    assert.equal(queriedSession, "new-session", "the stopped handshake must not become the active session");
    assert.equal(verifyCalls, 2, "the replacement lifecycle must establish its own session");
});

test("priority badge lookups promote users ahead of saturated background lookups", { timeout: 5000 }, async t => {
    const selfId = "223456789012345";
    const viewedId = "223456789012346";
    const batches: string[][] = [];
    let resolveUpdate: (() => void) | null = null;
    const waitUpdate = () => new Promise<void>(resolve => {
        resolveUpdate = resolve;
    });
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (id: string) => `token-${id}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Testcord Owner", badge: "owner.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") return { type: "challenge", difficulty: 0 };
                if (payload.type === "verify") return { type: "session", sessionToken: "session", expiresAt: Date.now() + 600_000 };
                const hashes = payload.hashes ?? [];
                batches.push(hashes);
                const badges: Record<string, string[]> = {};
                if (hashes.includes(`token-${selfId}`)) badges[`token-${selfId}`] = ["blob"];
                if (hashes.includes(`token-${viewedId}`)) badges[`token-${viewedId}`] = ["blob"];
                return { badges };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }));
    t.after(() => encrypted.stopEncryptedBadges());
    encrypted.bindEncryptedBadgesState({}, () => {
        const fn = resolveUpdate;
        resolveUpdate = null;
        fn?.();
    });

    const firstUpdate = waitUpdate();
    for (let i = 0; i < 30; i++) encrypted.enqueueEncryptedBadgeLookup(String(323456789012300 + i));
    encrypted.enqueueEncryptedBadgeLookup(selfId);
    encrypted.enqueueEncryptedBadgeLookup(selfId, false, true);

    await firstUpdate;
    assert.equal(batches[0]?.[0], `token-${selfId}`, "promoted user must be queried in the very first batch");
    assert.equal(encrypted.getCachedEncryptedCustomBadges(selfId)[0]?.tooltip, "Testcord Owner");

    // Wait for background queue to saturate the remaining 2 background slots (20 + 2 = 22)
    const deadline = Date.now() + 2000;
    while (batches.length < 2 && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    assert.equal(batches.length, 2);

    // Even with background slots saturated, a priority lookup still drains using reserved slots
    const secondUpdate = waitUpdate();
    encrypted.enqueueEncryptedBadgeLookup(viewedId, false, true);
    await secondUpdate;
    assert.deepEqual([...batches[2]], [`token-${viewedId}`]);
    assert.equal(encrypted.getCachedEncryptedCustomBadges(viewedId)[0]?.tooltip, "Testcord Owner");
});

test("failed badge batches requeue instead of being dropped, and forced refresh bypasses circuit backoff", { timeout: 5000 }, async t => {
    const userId = "223456789012347";
    let failHandshake = true;
    let failFirstQuery = true;
    let queryAttempts = 0;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (id: string) => `token-${id}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Recovered", badge: "ok.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") return { type: "challenge", difficulty: 0 };
                if (payload.type === "verify") return { type: "session", sessionToken: "session", expiresAt: Date.now() + 600_000 };
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, ["blob"]])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        const isQuery = !!init?.headers && "X-Session-Token" in init.headers;
        if (!isQuery) {
            return failHandshake
                ? { ok: false, status: 503, arrayBuffer: async () => new ArrayBuffer(0) }
                : { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        queryAttempts++;
        if (failFirstQuery) {
            failFirstQuery = false;
            return { ok: false, status: 502, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    const mirror: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    encrypted.bindEncryptedBadgesState(mirror, () => {});

    // Trigger circuit backoff via failed startup handshake
    await encrypted.warmUpEncryptedBadges(userId);
    assert.equal(queryAttempts, 0);

    // Server comes back: manual forced refresh must bypass circuitBackoffUntil
    failHandshake = false;
    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), false, "first 502 query fails cleanly");
    assert.equal(queryAttempts, 1);
    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), true, "subsequent forced refresh succeeds immediately");
    assert.equal(queryAttempts, 2);
    assert.equal(mirror[userId]?.[0]?.tooltip, "Recovered");

    // Failed refetch when handshake is unavailable must return false without wiping existing badges
    failHandshake = true;
    assert.equal(await encrypted.refetchEncryptedBadges(userId), false);
    assert.equal(mirror[userId]?.[0]?.tooltip, "Recovered");
});

test("flushBadgeQueue requeues failed batches so badges are not permanently lost", { timeout: 5000 }, async t => {
    const userId = "223456789012348";
    let failFirstQuery = true;
    let queryAttempts = 0;
    const encrypted = loadEncrypted({
        MAX_BATCH_HASHES: 20,
        base64UrlToBytes: () => new Uint8Array(32),
        computeClientAttestation: async () => "attestation",
        computeClientBlindToken: async (id: string) => `token-${id}`,
        decryptUserBadgeBlob: async () => ({ tooltip: "Retried", badge: "retry.png" }),
        isValidSnowflake: () => true,
        randomNonceHex: () => "nonce",
        sealClientEnvelope: async (_key: unknown, _path: unknown, payload: { type?: string; hashes?: string[]; }) => ({
            wireBytes: new Uint8Array(),
            openResponse: async () => {
                if (payload.type === "init") return { type: "challenge", difficulty: 0 };
                if (payload.type === "verify") return { type: "session", sessionToken: "session", expiresAt: Date.now() + 600_000 };
                return { badges: Object.fromEntries((payload.hashes ?? []).map(hash => [hash, ["blob"]])) };
            }
        }),
        solvePowChallenge: async () => "0",
        toBufferSource: (bytes: Uint8Array) => bytes.buffer
    }, async (_url: unknown, init?: RequestInit) => {
        const isQuery = !!init?.headers && "X-Session-Token" in init.headers;
        if (!isQuery) return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
        queryAttempts++;
        if (failFirstQuery) {
            failFirstQuery = false;
            return { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    });
    t.after(() => encrypted.stopEncryptedBadges());
    encrypted.bindEncryptedBadgesState({}, () => {});

    encrypted.enqueueEncryptedBadgeLookup(userId, false, true);
    const deadline = Date.now() + 2000;
    while (queryAttempts < 1 && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    assert.equal(queryAttempts, 1);
    assert.equal(encrypted.isRecentlyCheckedBadgeId(userId), false, "failed batch ID must be cleared from recentlyCheckedIds for retry");
    assert.equal(await encrypted.lookupUserBadgesNow(userId, true), true);
    assert.equal(encrypted.getCachedEncryptedCustomBadges(userId)[0]?.tooltip, "Retried");
});

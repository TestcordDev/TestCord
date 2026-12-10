/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const PROTOCOL_VERSION = 0x01;
export const ENVELOPE_BUCKET_BYTES = 2048;
export const BADGE_BLOB_BUCKET_BYTES = 512;
export const MAX_BATCH_HASHES = 20;

export interface EncryptedBadgeRecord {
    tooltip: string;
    badge: string;
    name?: string;
    detail?: string;
    infoLabel?: string;
    largeIconSrc?: string;
    link?: string;
    obtainedAt?: string;
    rarity?: number;
}

export interface HandshakeChallengeResponse {
    type: "challenge";
    challenge: string;
    powPrefix: string;
    difficulty: number;
    serverTime: number;
}

export interface HandshakeSessionResponse {
    type: "session";
    sessionToken: string;
    expiresAt: number;
    clientBlindSalt: string;
    badgeClientKey: string;
}

export interface VerifiedUserBadgeRecord {
    version: 1;
    testcordUser: boolean;
    og: boolean;
    authorizedAt: string;
}

export interface BadgeQueryResponse {
    badges: Record<string, string[]>;
    layouts?: Record<string, { payload: string; revision: number }>;
    authorizations?: Record<string, string>;
    cosmetics?: Record<string, { payload: string; revision: number }>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const X25519_PKCS8_PREFIX = new Uint8Array([
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
    0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
]);

export function normalizeSnowflake(discordId: string | null | undefined): string | null {
    if (typeof discordId !== "string") return null;
    let start = 0;
    let end = discordId.length;
    while (start < end && discordId.charCodeAt(start) <= 32) start++;
    while (end > start && discordId.charCodeAt(end - 1) <= 32) end--;
    const len = end - start;
    if (len < 15 || len > 22) return null;
    for (let i = start; i < end; i++) {
        const code = discordId.charCodeAt(i);
        if (code < 48 || code > 57) return null;
    }
    return start === 0 && end === discordId.length ? discordId : discordId.slice(start, end);
}

export function isValidSnowflake(discordId: string): boolean {
    return normalizeSnowflake(discordId) !== null;
}

export function utf8ToBytes(value: string): Uint8Array {
    return textEncoder.encode(value);
}

export function bytesToUtf8(bytes: Uint8Array): string {
    return textDecoder.decode(bytes);
}

export function toBufferSource(bytes: Uint8Array): ArrayBuffer {
    if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
        return bytes.buffer;
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
    let total = 0;
    for (const arr of arrays) total += arr.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const arr of arrays) {
        out.set(arr, offset);
        offset += arr.length;
    }
    return out;
}

export function randomBytes(length: number): Uint8Array {
    const out = new Uint8Array(length);
    const maxChunk = 65_536;
    for (let offset = 0; offset < length; offset += maxChunk) {
        const end = Math.min(offset + maxChunk, length);
        globalThis.crypto.getRandomValues(out.subarray(offset, end));
    }
    return out;
}

export function randomNonceHex(byteLength = 16): string {
    const bytes = randomBytes(byteLength);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        for (let j = 0; j < chunk.length; j++) {
            binary += String.fromCharCode(chunk[j]);
        }
    }
    return globalThis.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(input: string): Uint8Array {
    const normalized = input.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + "=".repeat(padLen);
    const binary = globalThis.atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

// RFC 7748 Pure-BigInt X25519 Fallback for older Electron / Chromium builds
const P25519 = (1n << 255n) - 19n;
const A24 = 121665n;

function modP(value: bigint): bigint {
    const r = value % P25519;
    return r < 0n ? r + P25519 : r;
}

function powModP(base: bigint, exp: bigint): bigint {
    let result = 1n;
    let b = modP(base);
    let e = exp;
    while (e > 0n) {
        if ((e & 1n) === 1n) result = modP(result * b);
        b = modP(b * b);
        e >>= 1n;
    }
    return result;
}

function cswap25519(swap: bigint, a: bigint, b: bigint): [bigint, bigint] {
    const mask = 0n - swap;
    const dummy = mask & (a ^ b);
    return [a ^ dummy, b ^ dummy];
}

function decodeScalar25519(scalarBytes: Uint8Array): bigint {
    const clamped = new Uint8Array(scalarBytes);
    clamped[0] &= 248;
    clamped[31] &= 127;
    clamped[31] |= 64;
    let k = 0n;
    for (let i = 0; i < 32; i++) {
        k |= BigInt(clamped[i]) << BigInt(i * 8);
    }
    return k;
}

function decodeU25519(uBytes: Uint8Array): bigint {
    const masked = new Uint8Array(uBytes);
    masked[31] &= 127;
    let u = 0n;
    for (let i = 0; i < 32; i++) {
        u |= BigInt(masked[i]) << BigInt(i * 8);
    }
    return modP(u);
}

function encodeU25519(value: bigint): Uint8Array {
    let v = modP(value);
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        out[i] = Number(v & 0xffn);
        v >>= 8n;
    }
    return out;
}

async function x25519ScalarMultPure(privateKey32: Uint8Array, peerPublicKey32: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    const k = decodeScalar25519(privateKey32);
    const x1 = decodeU25519(peerPublicKey32);

    let x2 = 1n;
    let z2 = 0n;
    let x3 = x1;
    let z3 = 1n;
    let swap = 0n;

    for (let t = 254n; t >= 0n; t--) {
        if ((t & 7n) === 0n) {
            signal?.throwIfAborted();
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
        }
        const kt = (k >> t) & 1n;
        swap ^= kt;
        [x2, x3] = cswap25519(swap, x2, x3);
        [z2, z3] = cswap25519(swap, z2, z3);
        swap = kt;

        const A = modP(x2 + z2);
        const AA = modP(A * A);
        const B = modP(x2 - z2);
        const BB = modP(B * B);
        const E = modP(AA - BB);
        const C = modP(x3 + z3);
        const D = modP(x3 - z3);
        const DA = modP(D * A);
        const CB = modP(C * B);
        const sum = modP(DA + CB);
        const diff = modP(DA - CB);

        x3 = modP(sum * sum);
        z3 = modP(x1 * modP(diff * diff));
        x2 = modP(AA * BB);
        z2 = modP(E * modP(AA + modP(A24 * E)));
    }

    [x2, x3] = cswap25519(swap, x2, x3);
    [z2, z3] = cswap25519(swap, z2, z3);

    signal?.throwIfAborted();
    return encodeU25519(modP(x2 * powModP(z2, P25519 - 2n)));
}

async function x25519PublicFromPrivatePure(privateKey32: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    const basePoint = new Uint8Array(32);
    basePoint[0] = 9;
    return x25519ScalarMultPure(privateKey32, basePoint, signal);
}

type SubtleKey = Parameters<typeof globalThis.crypto.subtle.exportKey>[1];

let webCryptoX25519Supported: boolean | null = null;

async function hasNativeX25519(): Promise<boolean> {
    if (webCryptoX25519Supported !== null) return webCryptoX25519Supported;
    try {
        await globalThis.crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
        webCryptoX25519Supported = true;
    } catch {
        webCryptoX25519Supported = false;
    }
    return webCryptoX25519Supported;
}

async function generateX25519KeyPairRaw(signal?: AbortSignal): Promise<{ privateKey: Uint8Array; publicKey: Uint8Array; }> {
    const nativeX25519 = await hasNativeX25519();
    signal?.throwIfAborted();
    if (nativeX25519) {
        const kp = await globalThis.crypto.subtle.generateKey(
            { name: "X25519" },
            true,
            ["deriveBits"]
        ) as unknown as { privateKey: SubtleKey; publicKey: SubtleKey; };
        signal?.throwIfAborted();
        const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", kp.privateKey));
        signal?.throwIfAborted();
        const publicKey = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", kp.publicKey));
        signal?.throwIfAborted();
        const privateKey = pkcs8.slice(pkcs8.length - 32);
        return { privateKey, publicKey };
    }
    const privateKey = randomBytes(32);
    const publicKey = await x25519PublicFromPrivatePure(privateKey, signal);
    signal?.throwIfAborted();
    return { privateKey, publicKey };
}

async function deriveX25519SharedSecret(privateKey32: Uint8Array, peerPublicKey32: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    let shared: Uint8Array;
    const nativeX25519 = await hasNativeX25519();
    signal?.throwIfAborted();
    if (nativeX25519) {
        try {
            const pkcs8 = concatBytes(X25519_PKCS8_PREFIX, privateKey32);
            const [privKey, pubKey] = await Promise.all([
                globalThis.crypto.subtle.importKey("pkcs8", toBufferSource(pkcs8), { name: "X25519" }, false, ["deriveBits"]),
                globalThis.crypto.subtle.importKey("raw", toBufferSource(peerPublicKey32), { name: "X25519" }, false, [])
            ]);
            signal?.throwIfAborted();
            const bits = await globalThis.crypto.subtle.deriveBits({ name: "X25519", public: pubKey }, privKey, 256);
            signal?.throwIfAborted();
            shared = new Uint8Array(bits);
        } catch {
            signal?.throwIfAborted();
            throw new Error("Rejected low-order X25519 public key");
        }
    } else {
        shared = await x25519ScalarMultPure(privateKey32, peerPublicKey32, signal);
    }

    signal?.throwIfAborted();
    let nonZero = 0;
    for (let i = 0; i < shared.length; i++) nonZero |= shared[i];
    if (nonZero === 0) throw new Error("Rejected low-order X25519 public key");
    return shared;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(data));
    return new Uint8Array(digest);
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const key = await globalThis.crypto.subtle.importKey(
        "raw",
        toBufferSource(keyBytes),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const sig = await globalThis.crypto.subtle.sign("HMAC", key, toBufferSource(data));
    return new Uint8Array(sig);
}

async function hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: string, byteLength = 32): Promise<Uint8Array> {
    const baseKey = await globalThis.crypto.subtle.importKey("raw", toBufferSource(ikm), "HKDF", false, ["deriveBits"]);
    const bits = await globalThis.crypto.subtle.deriveBits(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: toBufferSource(salt),
            info: toBufferSource(utf8ToBytes(info))
        },
        baseKey,
        byteLength * 8
    );
    return new Uint8Array(bits);
}

async function aes256GcmEncrypt(
    keyBytes32: Uint8Array,
    iv12: Uint8Array,
    plaintext: Uint8Array,
    aad?: Uint8Array
): Promise<Uint8Array> {
    const key = await globalThis.crypto.subtle.importKey(
        "raw",
        toBufferSource(keyBytes32),
        { name: "AES-GCM" },
        false,
        ["encrypt"]
    );
    const ct = await globalThis.crypto.subtle.encrypt(
        {
            name: "AES-GCM",
            iv: toBufferSource(iv12),
            tagLength: 128,
            ...(aad ? { additionalData: toBufferSource(aad) } : {})
        },
        key,
        toBufferSource(plaintext)
    );
    return new Uint8Array(ct);
}

async function aes256GcmDecrypt(
    keyBytes32: Uint8Array,
    iv12: Uint8Array,
    ciphertextWithTag: Uint8Array,
    aad?: Uint8Array
): Promise<Uint8Array> {
    const key = await globalThis.crypto.subtle.importKey(
        "raw",
        toBufferSource(keyBytes32),
        { name: "AES-GCM" },
        false,
        ["decrypt"]
    );
    const pt = await globalThis.crypto.subtle.decrypt(
        {
            name: "AES-GCM",
            iv: toBufferSource(iv12),
            tagLength: 128,
            ...(aad ? { additionalData: toBufferSource(aad) } : {})
        },
        key,
        toBufferSource(ciphertextWithTag)
    );
    return new Uint8Array(pt);
}

function padToBucket(payload: Uint8Array, bucketSize: number): Uint8Array {
    const headerAndPayload = 4 + payload.length;
    const totalBytes = Math.max(bucketSize, Math.ceil(headerAndPayload / bucketSize) * bucketSize);
    const frame = randomBytes(totalBytes);
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    view.setUint32(0, payload.length, false);
    frame.set(payload, 4);
    return frame;
}

function unpadFromBucket(frame: Uint8Array, bucketSize: number): Uint8Array {
    if (frame.length < bucketSize || frame.length % bucketSize !== 0) {
        throw new Error("Invalid padded frame size");
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const payloadLength = view.getUint32(0, false);
    if (payloadLength > frame.length - 4) {
        throw new Error("Corrupted padded frame length");
    }
    return frame.subarray(4, 4 + payloadLength);
}

export interface SealedClientEnvelope {
    wireBytes: Uint8Array;
    openResponse: <T>(responseWireBytes: Uint8Array) => Promise<T>;
}

export async function sealClientEnvelope(
    serverPublicKey32: Uint8Array,
    endpointPath: string,
    payload: unknown,
    signal?: AbortSignal
): Promise<SealedClientEnvelope> {
    signal?.throwIfAborted();
    const eph = await generateX25519KeyPairRaw(signal);
    signal?.throwIfAborted();
    const sharedSecret = await deriveX25519SharedSecret(eph.privateKey, serverPublicKey32, signal);
    signal?.throwIfAborted();
    const salt = concatBytes(eph.publicKey, serverPublicKey32);
    const [reqKey, resKey] = await Promise.all([
        hkdfSha256(sharedSecret, salt, "testcord:envelope:req:v1", 32),
        hkdfSha256(sharedSecret, salt, "testcord:envelope:res:v1", 32)
    ]);
    signal?.throwIfAborted();

    const reqNonce = randomBytes(12);
    const padded = padToBucket(utf8ToBytes(JSON.stringify(payload)), ENVELOPE_BUCKET_BYTES);
    const reqAad = concatBytes(new Uint8Array([PROTOCOL_VERSION]), eph.publicKey, utf8ToBytes(endpointPath));
    const ciphertext = await aes256GcmEncrypt(reqKey, reqNonce, padded, reqAad);
    signal?.throwIfAborted();

    const wireBytes = concatBytes(new Uint8Array([PROTOCOL_VERSION]), eph.publicKey, reqNonce, ciphertext);

    return {
        wireBytes,
        openResponse: async <T>(responseWireBytes: Uint8Array): Promise<T> => {
            signal?.throwIfAborted();
            if (responseWireBytes.length < 1 + 12 + ENVELOPE_BUCKET_BYTES + 16) {
                throw new Error("Encrypted response envelope truncated");
            }
            if (responseWireBytes[0] !== PROTOCOL_VERSION) {
                throw new Error("Unsupported envelope protocol version");
            }
            const resNonce = responseWireBytes.subarray(1, 13);
            const resCiphertext = responseWireBytes.subarray(13);
            const resAad = concatBytes(new Uint8Array([PROTOCOL_VERSION]), eph.publicKey, reqNonce);
            const resPadded = await aes256GcmDecrypt(resKey, resNonce, resCiphertext, resAad);
            signal?.throwIfAborted();
            const resJsonBytes = unpadFromBucket(resPadded, ENVELOPE_BUCKET_BYTES);
            return JSON.parse(bytesToUtf8(resJsonBytes)) as T;
        }
    };
}

export async function computeClientBlindToken(discordId: string, clientBlindSalt: Uint8Array, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const cleanId = discordId.trim();
    const mac = await hmacSha256(clientBlindSalt, utf8ToBytes(`testcord:blind:v1:${cleanId}`));
    signal?.throwIfAborted();
    return bytesToBase64Url(mac);
}

export async function computeBadgeSlotHash(
    discordId: string,
    badgeIdentifier: string,
    badgeClientKey: Uint8Array,
    signal?: AbortSignal
): Promise<Uint8Array> {
    signal?.throwIfAborted();
    const cleanId = discordId.trim();
    const mac = await hmacSha256(badgeClientKey, utf8ToBytes(`testcord:slot:v1:${cleanId}:${badgeIdentifier}`));
    signal?.throwIfAborted();
    return mac;
}

export async function decryptUserBadgeBlob(
    discordId: string,
    blob: Uint8Array,
    badgeClientKey: Uint8Array,
    signal?: AbortSignal
): Promise<EncryptedBadgeRecord> {
    signal?.throwIfAborted();
    const cleanId = discordId.trim();
    if (blob.length < 1 + 12 + BADGE_BLOB_BUCKET_BYTES + 16) {
        throw new Error("Badge blob truncated");
    }
    if (blob[0] !== PROTOCOL_VERSION) {
        throw new Error("Unsupported badge blob version");
    }
    const iv = blob.subarray(1, 13);
    const ciphertext = blob.subarray(13);
    const recordKey = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:badge-blob:v1", 32);
    signal?.throwIfAborted();
    const aad = utf8ToBytes(`testcord:badge-aad:v1:${cleanId}`);
    const padded = await aes256GcmDecrypt(recordKey, iv, ciphertext, aad);
    signal?.throwIfAborted();
    const jsonBytes = unpadFromBucket(padded, BADGE_BLOB_BUCKET_BYTES);
    return JSON.parse(bytesToUtf8(jsonBytes)) as EncryptedBadgeRecord;
}

export async function encryptBadgeLayoutBlob(discordId: string, layout: unknown, badgeClientKey: Uint8Array): Promise<Uint8Array> {
    if (!isValidSnowflake(discordId)) throw new Error("Sign in to your real Discord account first.");
    const cleanId = discordId.trim();
    const padded = padToBucket(utf8ToBytes(JSON.stringify(layout)), ENVELOPE_BUCKET_BYTES);
    if (padded.length > 16384) throw new Error("This badge layout is too large to share. Try sharing fewer cosmetic badges.");
    const key = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:badge-layout:v1", 32);
    const iv = randomBytes(12);
    const ciphertext = await aes256GcmEncrypt(key, iv, padded, utf8ToBytes(`testcord:badge-layout-aad:v1:${cleanId}`));
    return concatBytes(new Uint8Array([PROTOCOL_VERSION]), iv, ciphertext);
}

export async function decryptBadgeLayoutBlob(discordId: string, blob: Uint8Array, badgeClientKey: Uint8Array): Promise<unknown> {
    if (!isValidSnowflake(discordId) || blob[0] !== PROTOCOL_VERSION || blob.length < 2077 || blob.length > 16413) throw new Error("Invalid shared badge layout.");
    const cleanId = discordId.trim();
    const key = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:badge-layout:v1", 32);
    const padded = await aes256GcmDecrypt(key, blob.subarray(1, 13), blob.subarray(13), utf8ToBytes(`testcord:badge-layout-aad:v1:${cleanId}`));
    return JSON.parse(bytesToUtf8(unpadFromBucket(padded, ENVELOPE_BUCKET_BYTES)));
}

export async function encryptProfileCosmeticsBlob(discordId: string, cosmetics: unknown, badgeClientKey: Uint8Array): Promise<Uint8Array> {
    if (!isValidSnowflake(discordId)) throw new Error("Sign in to your real Discord account first.");
    const cleanId = discordId.trim();
    const padded = padToBucket(utf8ToBytes(JSON.stringify(cosmetics)), ENVELOPE_BUCKET_BYTES);
    if (padded.length > 16384) throw new Error("Your shared cosmetics payload is too large. Try disabling profile effect layers or sharing fewer items.");
    const key = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:profile-cosmetics:v1", 32);
    const iv = randomBytes(12);
    const ciphertext = await aes256GcmEncrypt(key, iv, padded, utf8ToBytes(`testcord:profile-cosmetics-aad:v1:${cleanId}`));
    return concatBytes(new Uint8Array([PROTOCOL_VERSION]), iv, ciphertext);
}

export async function decryptProfileCosmeticsBlob(discordId: string, blob: Uint8Array, badgeClientKey: Uint8Array): Promise<unknown> {
    if (!isValidSnowflake(discordId) || blob[0] !== PROTOCOL_VERSION || blob.length < 2077 || blob.length > 16413) throw new Error("Invalid shared profile cosmetics.");
    const cleanId = discordId.trim();
    const key = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:profile-cosmetics:v1", 32);
    const padded = await aes256GcmDecrypt(key, blob.subarray(1, 13), blob.subarray(13), utf8ToBytes(`testcord:profile-cosmetics-aad:v1:${cleanId}`));
    return JSON.parse(bytesToUtf8(unpadFromBucket(padded, ENVELOPE_BUCKET_BYTES)));
}

export async function decryptUserBadgeAuthBlob(
    discordId: string,
    blob: Uint8Array,
    badgeClientKey: Uint8Array
): Promise<VerifiedUserBadgeRecord> {
    const cleanId = discordId.trim();
    if (!isValidSnowflake(cleanId) || blob[0] !== PROTOCOL_VERSION || blob.length !== 1 + 12 + BADGE_BLOB_BUCKET_BYTES + 16) {
        throw new Error("Invalid user badge authorization blob.");
    }
    const key = await hkdfSha256(utf8ToBytes(cleanId), badgeClientKey, "testcord:user-auth:v1", 32);
    const padded = await aes256GcmDecrypt(
        key,
        blob.subarray(1, 13),
        blob.subarray(13),
        utf8ToBytes(`testcord:user-auth-aad:v1:${cleanId}`)
    );
    const parsed = JSON.parse(bytesToUtf8(unpadFromBucket(padded, BADGE_BLOB_BUCKET_BYTES))) as Partial<VerifiedUserBadgeRecord>;
    if (
        !parsed ||
        parsed.version !== 1 ||
        typeof parsed.testcordUser !== "boolean" ||
        typeof parsed.og !== "boolean" ||
        typeof parsed.authorizedAt !== "string"
    ) {
        throw new Error("Malformed user badge authorization record.");
    }
    return {
        version: 1,
        testcordUser: parsed.testcordUser,
        og: parsed.og,
        authorizedAt: parsed.authorizedAt
    };
}

function countLeadingZeroBits(bytes: Uint8Array): number {
    let count = 0;
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 0) {
            count += 8;
        } else {
            count += Math.clz32(b) - 24;
            break;
        }
    }
    return count;
}

export async function solvePowChallenge(powPrefix: string, difficultyBits: number, signal?: AbortSignal): Promise<string> {
    if (!Number.isInteger(difficultyBits) || difficultyBits < 0 || difficultyBits > 64) {
        throw new Error("Invalid PoW difficulty");
    }

    const startedAt = performance.now();
    let counter = 0;
    while (true) {
        signal?.throwIfAborted();
        const candidate = counter.toString(36);
        const digest = await sha256Bytes(utf8ToBytes(`${powPrefix}:${candidate}`));
        signal?.throwIfAborted();
        if (countLeadingZeroBits(digest) >= difficultyBits) {
            return candidate;
        }
        counter++;
        if ((counter & 511) === 0) {
            if (performance.now() - startedAt >= 30_000) {
                throw new Error("PoW work limit exceeded");
            }
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            signal?.throwIfAborted();
        }
    }
}

export async function computeClientAttestation(
    attestationKey: Uint8Array,
    powPrefix: string,
    solution: string,
    clientVersion: string,
    buildHash: string,
    signal?: AbortSignal
): Promise<string> {
    signal?.throwIfAborted();
    const msg = utf8ToBytes(`testcord:attest:v1:${powPrefix}:${solution}:${clientVersion}:${buildHash}`);
    const mac = await hmacSha256(attestationKey, msg);
    signal?.throwIfAborted();
    return bytesToBase64Url(mac);
}

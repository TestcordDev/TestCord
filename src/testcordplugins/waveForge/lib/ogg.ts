/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Ogg/Opus helpers. Discord voice messages have to be OggOpus.
// - webmToOgg remuxes the Opus packets of a MediaRecorder WebM into Ogg (no re-encoding)
// - buildOgg writes raw Opus packets (for example from WebCodecs) into an Ogg container
// - isOggOpus sniffs a file, since MIME types of picked files are unreliable

export interface OpusPacket {
    data: Uint8Array;
    /** decoded length of the packet in 48 kHz samples */
    samples: number;
}

const EBML_MASTER_IDS = new Set([
    0x18538067, // Segment
    0x1654AE6B, // Tracks
    0xAE, // TrackEntry
    0x1F43B675, // Cluster
]);
const EBML_CODEC_PRIVATE = 0x63A2;
const EBML_SIMPLE_BLOCK = 0xA3;

const OGG_BOS = 0x02;
const OGG_EOS = 0x04;

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++)
        r = r & 0x80000000 ? (r << 1) ^ 0x04C11DB7 : r << 1;
    CRC_TABLE[i] = r >>> 0;
}

function readVint(data: Uint8Array, pos: number, keepMarker: boolean) {
    const first = data[pos];
    if (!first) throw new Error("Invalid EBML element");

    const length = Math.clz32(first) - 23;
    let value = keepMarker ? first : first & (0xFF >> length);
    for (let i = 1; i < length; i++)
        value = value * 256 + data[pos + i];

    return { value, length };
}

function parseWebm(data: Uint8Array) {
    let opusHead: Uint8Array | undefined;
    const packets: Uint8Array[] = [];

    let pos = 0;
    while (pos < data.length) {
        const id = readVint(data, pos, true);
        pos += id.length;
        if (pos >= data.length) break;
        const size = readVint(data, pos, false);
        pos += size.length;

        // Step into master elements instead of skipping them. This also handles MediaRecorder's unknown-size Segment and Clusters
        if (EBML_MASTER_IDS.has(id.value)) continue;

        const body = data.subarray(pos, pos + size.value);
        pos += size.value;

        if (id.value === EBML_CODEC_PRIVATE) {
            opusHead = body;
        } else if (id.value === EBML_SIMPLE_BLOCK) {
            // track number, 16-bit timecode, flags
            const trackNumber = readVint(body, 0, false);
            packets.push(body.subarray(trackNumber.length + 3));
        }
    }

    if (!opusHead) throw new Error("WebM file has no OpusHead");

    return { opusHead, packets };
}

export function getOpusSampleCount(packet: Uint8Array) {
    const toc = packet[0];
    const config = toc >> 3;

    const frameSize = config < 12
        ? [480, 960, 1920, 2880][config & 3] // SILK
        : config < 16
            ? [480, 960][config & 1] // Hybrid
            : [120, 240, 480, 960][config & 3]; // CELT

    const frameCount = [1, 2, 2, packet[1] & 0x3F][toc & 3];

    return frameSize * frameCount;
}

export function crc32(data: Uint8Array) {
    let crc = 0;
    for (const byte of data)
        crc = (crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ byte];

    return crc >>> 0;
}

function createOggPage(packets: Uint8Array[], granulePosition: number, serial: number, sequence: number, headerType: number) {
    const lacing: number[] = [];
    let bodyLength = 0;
    for (const packet of packets) {
        for (let n = packet.length; n >= 255; n -= 255)
            lacing.push(255);
        lacing.push(packet.length % 255);
        bodyLength += packet.length;
    }

    const page = new Uint8Array(27 + lacing.length + bodyLength);
    const view = new DataView(page.buffer);

    page.set([0x4F, 0x67, 0x67, 0x53]); // OggS
    page[5] = headerType;
    view.setBigUint64(6, BigInt(granulePosition), true);
    view.setUint32(14, serial, true);
    view.setUint32(18, sequence, true);
    page[26] = lacing.length;
    page.set(lacing, 27);

    let offset = 27 + lacing.length;
    for (const packet of packets) {
        page.set(packet, offset);
        offset += packet.length;
    }

    view.setUint32(22, crc32(page), true);

    return page;
}

function createOpusTags() {
    const vendor = new TextEncoder().encode("WaveForge");
    const tags = new Uint8Array(8 + 4 + vendor.length + 4);

    tags.set(new TextEncoder().encode("OpusTags"));
    new DataView(tags.buffer).setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    // comment count stays 0

    return tags;
}

export function makeOpusHead(channels = 1, preSkip = 312, inputSampleRate = 48000) {
    const head = new Uint8Array(19);
    const view = new DataView(head.buffer);
    head.set(new TextEncoder().encode("OpusHead"));
    head[8] = 1; // version
    head[9] = channels;
    view.setUint16(10, preSkip, true);
    view.setUint32(12, inputSampleRate, true);
    view.setInt16(16, 0, true); // output gain
    head[18] = 0; // channel mapping family
    return head;
}

export function buildOgg(opusHead: Uint8Array, packets: OpusPacket[]) {
    const audio = packets.filter(p => p.data.length > 0);
    if (!audio.length) throw new Error("No audio packets to write");

    const serial = (Math.random() * 0xFFFFFFFF) >>> 0;
    const pages = [
        createOggPage([opusHead], 0, serial, 0, OGG_BOS),
        createOggPage([createOpusTags()], 0, serial, 1, 0)
    ];

    let pagePackets: Uint8Array[] = [];
    let pageSegments = 0;
    let granulePosition = 0;

    for (const { data, samples } of audio) {
        const segments = Math.floor(data.length / 255) + 1;
        if (pagePackets.length && pageSegments + segments > 255) {
            pages.push(createOggPage(pagePackets, granulePosition, serial, pages.length, 0));
            pagePackets = [];
            pageSegments = 0;
        }

        pagePackets.push(data);
        pageSegments += segments;
        granulePosition += samples;
    }

    pages.push(createOggPage(pagePackets, granulePosition, serial, pages.length, OGG_EOS));

    return new Blob(pages as BlobPart[], { type: "audio/ogg; codecs=opus" });
}

export function webmToOgg(webm: ArrayBuffer) {
    const { opusHead, packets } = parseWebm(new Uint8Array(webm));
    return buildOgg(opusHead, packets
        .filter(p => p.length > 0)
        .map(data => ({ data, samples: getOpusSampleCount(data) })));
}

/** True if the file starts with an Ogg page that contains an OpusHead packet. */
export async function isOggOpus(blob: Blob) {
    try {
        const head = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
        if (head[0] !== 0x4F || head[1] !== 0x67 || head[2] !== 0x67 || head[3] !== 0x53) return false;

        const magic = [0x4F, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]; // OpusHead
        for (let i = 27; i <= head.length - magic.length; i++) {
            if (magic.every((byte, k) => head[i + k] === byte)) return true;
        }
        return false;
    } catch {
        return false;
    }
}

function findLastOggPage(bytes: Uint8Array) {
    for (let i = bytes.length - 27; i >= 0; i--) {
        if (bytes[i] !== 0x4F || bytes[i + 1] !== 0x67 || bytes[i + 2] !== 0x67 || bytes[i + 3] !== 0x53 || bytes[i + 4] !== 0) continue;

        const segments = bytes[i + 26];
        if (i + 27 + segments > bytes.length) continue;

        let body = 0;
        for (let k = 0; k < segments; k++) body += bytes[i + 27 + k];

        // random "OggS" bytes inside audio data don't add up to the end of the file, a real last page does
        if (i + 27 + segments + body === bytes.length) return { start: i, length: 27 + segments + body };
    }
    return null;
}

function readPreSkip(bytes: Uint8Array) {
    const magic = [0x4F, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64];
    const limit = Math.min(bytes.length - 12, 512);
    for (let i = 0; i < limit; i++) {
        if (magic.every((byte, k) => bytes[i + k] === byte)) return bytes[i + 10] | (bytes[i + 11] << 8);
    }
    return 312;
}

/**
 * Rewrites the granule position of the last Ogg page, which is where players read the length of an Ogg file from.
 * Makes the file report `seconds` as its duration without touching the audio data.
 */
export async function stampOggDuration(blob: Blob, seconds: number) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const page = findLastOggPage(bytes);
    if (!page) throw new Error("Couldn't find the last Ogg page");

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setBigUint64(page.start + 6, BigInt(Math.round(seconds * 48000) + readPreSkip(bytes)), true);
    view.setUint32(page.start + 22, 0, true);
    view.setUint32(page.start + 22, crc32(bytes.subarray(page.start, page.start + page.length)), true);

    return new Blob([bytes as BlobPart], { type: blob.type || "audio/ogg; codecs=opus" });
}

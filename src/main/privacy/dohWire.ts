/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type DohFetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const IPV4_REGEX = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const FALLBACK_STATUS_CODES = new Set([400, 404, 405, 415, 501]);

export function buildDnsQuery(hostname: string, id = Math.floor(Math.random() * 0xffff)): Buffer {
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id & 0xffff, 0);
    header.writeUInt16BE(0x0100, 2);
    header.writeUInt16BE(1, 4);

    const labels = hostname.split(".").filter(Boolean);
    const qnameParts: Buffer[] = [];
    for (const label of labels) {
        const len = Buffer.byteLength(label, "ascii");
        const buf = Buffer.alloc(1 + len);
        buf.writeUInt8(len, 0);
        buf.write(label, 1, "ascii");
        qnameParts.push(buf);
    }
    qnameParts.push(Buffer.from([0]));

    const qtypeClass = Buffer.alloc(4);
    qtypeClass.writeUInt16BE(1, 0);
    qtypeClass.writeUInt16BE(1, 2);

    return Buffer.concat([header, ...qnameParts, qtypeClass]);
}

function skipDnsName(msg: Buffer, offset: number): number {
    while (offset < msg.length) {
        const len = msg.readUInt8(offset);
        if (len === 0) return offset + 1;
        if ((len & 0xc0) === 0xc0) return Math.min(offset + 2, msg.length);
        offset += 1 + len;
    }
    return msg.length;
}

export function parseDnsAnswer(msg: Buffer): string | null {
    if (msg.length < 12) return null;
    const qdcount = msg.readUInt16BE(4);
    const ancount = msg.readUInt16BE(6);
    if (ancount === 0) return null;

    let offset = 12;
    for (let q = 0; q < qdcount; q++) {
        offset = skipDnsName(msg, offset);
        offset += 4;
        if (offset > msg.length) return null;
    }

    for (let a = 0; a < ancount; a++) {
        if (offset >= msg.length) break;
        offset = skipDnsName(msg, offset);
        if (offset + 10 > msg.length) break;

        const type = msg.readUInt16BE(offset);
        const rdlength = msg.readUInt16BE(offset + 8);
        offset += 10;

        if (type === 1 && rdlength === 4 && offset + 4 <= msg.length) {
            return `${msg.readUInt8(offset)}.${msg.readUInt8(offset + 1)}.${msg.readUInt8(offset + 2)}.${msg.readUInt8(offset + 3)}`;
        }
        offset += rdlength;
    }
    return null;
}

async function fetchWithTimeout(fetchFn: DohFetchLike, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    try {
        return await fetchFn(url, {
            ...init,
            signal: controller.signal
        });
    } finally {
        clearTimeout(timeoutId);
    }
}

async function parseDoHResponse(res: Response): Promise<string | null> {
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("json")) {
        const data = await res.json() as { Answer?: Array<{ data: string; }>; };
        if (data.Answer && data.Answer.length > 0) {
            const ipRecord = data.Answer.find(a => IPV4_REGEX.test(a.data));
            if (ipRecord) return ipRecord.data;
        }
        return null;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    return parseDnsAnswer(buf);
}

export async function queryDoH(fetchFn: DohFetchLike, dohUrl: string, hostname: string, timeoutMs: number): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    const remainingMs = () => deadline - Date.now();
    const wireQuery = buildDnsQuery(hostname);
    const separator = dohUrl.includes("?") ? "&" : "?";

    // Standard RFC 8484 POST (application/dns-message)
    let res = await fetchWithTimeout(fetchFn, dohUrl, {
        method: "POST",
        headers: {
            "Content-Type": "application/dns-message",
            "Accept": "application/dns-message"
        },
        body: new Uint8Array(wireQuery)
    }, Math.max(100, remainingMs()));

    // Fallback to RFC 8484 GET (?dns=<base64url>) for GET-only servers
    if (!res.ok && FALLBACK_STATUS_CODES.has(res.status) && remainingMs() > 50) {
        await res.body?.cancel().catch(() => { });
        const dnsParam = wireQuery.toString("base64url");
        res = await fetchWithTimeout(fetchFn, `${dohUrl}${separator}dns=${dnsParam}`, {
            headers: { "Accept": "application/dns-message" }
        }, remainingMs());
    }

    // Fallback to JSON DoH (?name=...&type=A) for JSON-only custom endpoints
    if (!res.ok && FALLBACK_STATUS_CODES.has(res.status) && remainingMs() > 50) {
        await res.body?.cancel().catch(() => { });
        res = await fetchWithTimeout(fetchFn, `${dohUrl}${separator}name=${encodeURIComponent(hostname)}&type=A`, {
            headers: { "Accept": "application/dns-json" }
        }, remainingMs());
    }

    if (!res.ok) {
        await res.body?.cancel().catch(() => { });
        throw new Error(`HTTP ${res.status}`);
    }
    return await parseDoHResponse(res);
}

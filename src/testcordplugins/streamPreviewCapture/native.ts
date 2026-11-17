/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { randomUUID } from "crypto";
import { app, type IpcMainInvokeEvent, shell } from "electron";
import { appendFile, mkdir, readdir, readFile, rename, rm, rmdir, stat, statfs, writeFile } from "fs/promises";
import { isAbsolute, join, resolve, sep } from "path";

import { MAX_IMAGE_BYTES, readImageBytes } from "./download";

// ───────────────────────── types ─────────────────────────

/** Stream session metadata (session.json). */
export interface SessionMeta {
    startedAt: number;
    /** Why this session is being captured: guild | channel | group | user. */
    sources: string[];
    guildId: string | null;
    guildName: string | null;
    channelId: string;
    channelName: string;
    userId: string;
    userName: string;
    isPrivate: boolean;
}

/** Frame metadata known by the renderer at save time. */
export interface FrameMeta {
    capturedAt: number;
    hash: string;
    activity: string | null;
    viewers: number | null;
    host: string | null;
    fetchMs: number | null;
}

export interface FrameInfo {
    name: string;
    index: number;
    mtimeMs: number;
    size: number;
    capturedAt?: number;
    width?: number;
    height?: number;
    /** Milliseconds since the previous saved frame in this session. */
    deltaMs?: number | null;
    hash?: string;
    activity?: string | null;
    viewers?: number | null;
    host?: string | null;
    fetchMs?: number | null;
}

export interface SessionInfo {
    /** [guild, channel, user, session] folder names on disk. */
    parts: string[];
    guildLabel: string;
    guildId: string;
    channelLabel: string;
    channelId: string;
    userLabel: string;
    userId: string;
    sessionLabel: string;
    frameCount: number;
    bytes: number;
    firstMtimeMs: number;
    lastMtimeMs: number;
    meta: SessionMeta | null;
}

interface SaveOptions {
    maxTotalBytes: number;
    minFreeBytes: number;
    meta?: FrameMeta;
    session?: SessionMeta;
}

interface SaveResult {
    ok: boolean;
    index?: number;
    name?: string;
    bytes?: number;
    width?: number;
    height?: number;
    error?: string;
}

// ───────────────────────── constants / state ─────────────────────────

const FRAME_RE = /^(\d+)\.(jpg|png|webp)$/i;
const MIN_IMAGE_BYTES = 200;
const MAX_JSONL_BYTES = 8 * 1024 * 1024;
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const ALLOWED_CDN_HOSTS = ["discordapp.com", "discordapp.net", "discord.com", "discord.media", "discordcdn.com"] as const;
const fetchControllers = new Map<string, AbortController>();
const FRAMES_LOG = "frames.jsonl";
const SESSION_FILE = "session.json";

/** Base directories initialized via getBaseDir; any other paths are rejected. */
const allowedBases = new Set<string>();
const totalCache = new Map<string, number>();
const totalInit = new Map<string, Promise<void>>();
const nextIndex = new Map<string, number>();
const lastFrameAt = new Map<string, number>();
const freeCache = new Map<string, { at: number; free: number; }>();

interface FileEntry { size: number; mtimeMs: number; }
interface DirCache { mtimeMs: number; files: Map<string, FileEntry>; meta: SessionMeta | null; metaChecked: boolean; }
/** Session directory scan cache so only modified folders are rescanned. */
const dirCache = new Map<string, DirCache>();

// ───────────────────────── helpers ─────────────────────────

function sanitizePart(input: string): string {

    let out = String(input ?? "").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim();
    out = out.replace(/^\.+/, "_").replace(/[. ]+$/, "");
    if (!out) out = "_";
    if (RESERVED_RE.test(out)) out = "_" + out;
    return out.slice(0, 120);
}

function safeJoin(base: string, parts: string[]): string {
    if (!Array.isArray(parts) || parts.length > 5) throw new Error("bad-path");
    let cur = base;
    for (const p of parts) cur = join(cur, sanitizePart(String(p)));
    if (cur !== base && !cur.startsWith(base + sep)) throw new Error("path-escape");
    return cur;
}

function checkBase(baseDir: string): string {
    const b = resolve(String(baseDir ?? ""));
    if (!allowedBases.has(b)) throw new Error("base-not-initialized");
    return b;
}

function toBuffer(data: any): Buffer {
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    throw new Error("bad-data");
}

function detectExt(buf: Buffer): "jpg" | "png" | "webp" | null {
    if (buf.length > 12) {
        if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
        if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
    }
    return null;
}

/** Reads pixel dimensions from image headers without full decoding. */
function readImageSize(buf: Buffer, ext: string): { w: number; h: number; } | null {
    try {
        if (ext === "png" && buf.length >= 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
        if (ext === "jpg") {
            let i = 2;
            while (i + 9 < buf.length) {
                if (buf[i] !== 0xff) { i++; continue; }
                const m = buf[i + 1];
                if (m === 0xff) { i++; continue; }
                if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
                    return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
                if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
                i += 2 + buf.readUInt16BE(i + 2);
            }
            return null;
        }
        if (ext === "webp" && buf.length >= 30) {
            const fmt = buf.toString("ascii", 12, 16);
            if (fmt === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
            if (fmt === "VP8L") {
                const b = buf.readUInt32LE(21);
                return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
            }
            if (fmt === "VP8X") return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
        }
    } catch { /* ignore */ }
    return null;
}

function splitLabel(dirName: string): { label: string; id: string; } {
    const i = dirName.lastIndexOf("__");
    if (i > 0) {
        const id = dirName.slice(i + 2);
        if (id === "dm") return { label: "Direct Messages", id };
        if (id === "gdm") return { label: "Group Chats", id };
        return { label: dirName.slice(0, i), id };
    }
    return { label: dirName, id: "" };
}

async function subdirs(p: string): Promise<string[]> {
    try {
        return (await readdir(p, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name);
    } catch {
        return [];
    }
}

async function listSessionDirs(base: string): Promise<Array<{ parts: string[]; dir: string; }>> {
    const out: Array<{ parts: string[]; dir: string; }> = [];
    for (const g of await subdirs(base))
        for (const c of await subdirs(join(base, g)))
            for (const u of await subdirs(join(base, g, c)))
                for (const s of await subdirs(join(base, g, c, u)))
                    out.push({ parts: [g, c, u, s], dir: join(base, g, c, u, s) });
    return out;
}

async function dirSize(dir: string): Promise<number> {
    let total = 0;
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) total += await dirSize(p);
        else if (e.isFile()) {
            try {
                total += (await stat(p)).size;
            } catch { /* ignore */ }
        }
    }
    return total;
}

async function ensureTotal(base: string): Promise<void> {
    if (totalCache.has(base)) return;
    let p = totalInit.get(base);
    if (!p) {
        p = dirSize(base).then(n => {
            if (!totalCache.has(base)) totalCache.set(base, n);
        });
        totalInit.set(base, p);
    }
    await p;
}

function invalidateTotals(base: string) {
    totalCache.delete(base);
    totalInit.delete(base);
}

function forgetDir(dir: string) {
    dirCache.delete(dir);
    nextIndex.delete(dir);
    lastFrameAt.delete(dir);
}

async function scanNextIndex(dir: string): Promise<number> {
    let max = 0;
    try {
        for (const n of await readdir(dir)) {
            const m = FRAME_RE.exec(n);
            if (m) max = Math.max(max, parseInt(m[1], 10));
        }
    } catch { /* directory does not exist yet */ }
    return max + 1;
}

async function readSessionMeta(dir: string): Promise<SessionMeta | null> {
    try {
        const j = JSON.parse(await readFile(join(dir, SESSION_FILE), "utf8"));
        return j && typeof j === "object" ? (j as SessionMeta) : null;
    } catch {
        return null;
    }
}

/**
 * Scans a session folder. Results are cached by directory mtime and stat is only called
 * for newly added files, making repeated gallery opens nearly free.
 */
async function scanSessionDir(dir: string): Promise<DirCache | null> {
    let st;
    try {
        st = await stat(dir);
    } catch {
        dirCache.delete(dir);
        return null;
    }
    const cached = dirCache.get(dir);
    const fresh = Date.now() - st.mtimeMs > 3000; // newly updated folders may share the same mtime tick
    if (cached && fresh && cached.mtimeMs === st.mtimeMs && cached.metaChecked) return cached;

    let names: string[];
    try {
        names = (await readdir(dir)).filter(n => FRAME_RE.test(n));
    } catch {
        dirCache.delete(dir);
        return null;
    }

    const files = new Map<string, FileEntry>();
    const todo: string[] = [];
    for (const n of names) {
        const prev = cached?.files.get(n);
        if (prev) files.set(n, prev); else todo.push(n);
    }
    for (let i = 0; i < todo.length; i += 200) {
        const res = await Promise.all(todo.slice(i, i + 200).map(async n => {
            try {
                const s = await stat(join(dir, n));
                return [n, { size: s.size, mtimeMs: s.mtimeMs }] as const;
            } catch {
                return null;
            }
        }));
        for (const r of res) if (r) files.set(r[0], r[1]);
    }

    const meta = cached?.meta ?? await readSessionMeta(dir);
    const entry: DirCache = { mtimeMs: st.mtimeMs, files, meta, metaChecked: true };
    dirCache.set(dir, entry);
    return entry;
}

async function getFreeSpace(dir: string): Promise<{ free: number; total: number; } | null> {
    try {
        if (typeof statfs !== "function") return null;
        const s: any = await statfs(dir);
        return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    } catch {
        return null;
    }
}

/** Returns true if at least `minFree` bytes remain after writing `need` bytes, or when free space cannot be measured. */
async function hasEnoughFree(base: string, need: number, minFree: number): Promise<boolean> {
    if (!(minFree > 0)) return true;
    const now = Date.now();
    let c = freeCache.get(base);
    if (!c || now - c.at > 15_000) {
        const info = await getFreeSpace(base);
        if (!info) return true;
        c = { at: now, free: info.free };
        freeCache.set(base, c);
    }
    return c.free - need >= minFree;
}

function defaultRoot(): string {
    try {
        return app.getPath("pictures");
    } catch {
        return app.getPath("userData");
    }
}

// ───────────────────────── API ─────────────────────────

/** Returns (and creates) the root save directory, always ending in a StreamPreviewCapture subfolder. */
export async function getBaseDir(_: IpcMainInvokeEvent, customDir: string): Promise<string> {
    const c = String(customDir ?? "").trim();
    const candidates: string[] = [];
    if (c && isAbsolute(c)) {
        const r = resolve(c);
        candidates.push(r.endsWith(sep + "StreamPreviewCapture") ? r : join(r, "StreamPreviewCapture"));
    }
    candidates.push(join(defaultRoot(), "StreamPreviewCapture"));
    candidates.push(join(app.getPath("userData"), "StreamPreviewCapture"));

    let lastErr: unknown;
    for (const dir of candidates) {
        try {
            await mkdir(dir, { recursive: true });
            allowedBases.add(dir);
            return dir;
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr ?? new Error("cannot-create-base-dir");
}

export async function getUsage(_: IpcMainInvokeEvent, baseDir: string): Promise<number> {
    const base = checkBase(baseDir);
    await ensureTotal(base);
    return totalCache.get(base) ?? 0;
}

export async function getDiskInfo(
    _: IpcMainInvokeEvent,
    baseDir: string
): Promise<{ freeBytes: number | null; totalBytes: number | null; }> {
    const base = checkBase(baseDir);
    const i = await getFreeSpace(base);
    return { freeBytes: i?.free ?? null, totalBytes: i?.total ?? null };
}

export async function saveFrame(
    _: IpcMainInvokeEvent,
    baseDir: string,
    parts: string[],
    data: Uint8Array | ArrayBuffer,
    opts: SaveOptions
): Promise<SaveResult> {
    try {
        const base = checkBase(baseDir);
        const buf = toBuffer(data);
        if (buf.length < MIN_IMAGE_BYTES || buf.length > MAX_IMAGE_BYTES) return { ok: false, error: "bad-size" };
        const ext = detectExt(buf);
        if (!ext) return { ok: false, error: "not-image" };

        await ensureTotal(base);
        const total = totalCache.get(base) ?? 0;
        if (opts?.maxTotalBytes > 0 && total + buf.length > opts.maxTotalBytes) return { ok: false, error: "quota" };
        if (!(await hasEnoughFree(base, buf.length, opts?.minFreeBytes ?? 0))) return { ok: false, error: "low-disk" };

        const dir = safeJoin(base, parts);
        await mkdir(dir, { recursive: true });

        const idx = nextIndex.get(dir) ?? await scanNextIndex(dir);
        const name = `${String(idx).padStart(4, "0")}.${ext}`;
        const file = join(dir, name);
        const tmp = file + ".tmp";
        await writeFile(tmp, buf);
        await rename(tmp, file);

        nextIndex.set(dir, idx + 1);
        totalCache.set(base, (totalCache.get(base) ?? total) + buf.length);
        const fc = freeCache.get(base);
        if (fc) fc.free -= buf.length;

        // ── metadata (failures here must not fail saving the frame) ──
        const size = readImageSize(buf, ext);
        const now = Date.now();
        const prevTs = lastFrameAt.get(dir);
        lastFrameAt.set(dir, now);
        const deltaMs = prevTs ? now - prevTs : null;

        try {
            const m = opts?.meta;
            const rec = {
                i: idx, n: name, t: m?.capturedAt ?? now, size: buf.length,
                w: size?.w ?? null, h: size?.h ?? null, dt: deltaMs,
                hash: m?.hash ? m.hash.slice(0, 16) : null,
                act: m?.activity ?? null, viewers: m?.viewers ?? null,
                host: m?.host ?? null, ms: m?.fetchMs ?? null
            };
            await appendFile(join(dir, FRAMES_LOG), JSON.stringify(rec) + "\n");
        } catch { /* ignore */ }

        if (opts?.session) {
            try {
                await writeFile(join(dir, SESSION_FILE), JSON.stringify(opts.session, null, 2), { flag: "wx" });
            } catch { /* already exists */ }
        }

        return { ok: true, index: idx, name, bytes: buf.length, width: size?.w, height: size?.h };
    } catch (e: any) {
        return { ok: false, error: String(e?.message ?? e) };
    }
}

export async function cancelFetch(event: IpcMainInvokeEvent, requestId: string): Promise<void> {
    if (typeof requestId === "string") fetchControllers.get(`${event.sender.id}:${requestId}`)?.abort();
}

/** Downloads a preview from the main process as a fallback when renderer fetch fails. Discord CDN hosts only. */
export async function fetchUrl(
    event: IpcMainInvokeEvent,
    url: string,
    requestId = randomUUID()
): Promise<{ ok: boolean; data?: Uint8Array; error?: string; }> {
    if (typeof requestId !== "string" || requestId.length > 64 || fetchControllers.size >= 32) {
        return { ok: false, error: "bad-request" };
    }
    const key = `${event.sender.id}:${requestId}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    fetchControllers.set(key, ctrl);
    try {
        const res = await safeFetch(String(url), {
            signal: ctrl.signal,
            allowedHosts: ALLOWED_CDN_HOSTS
        });
        if (!res.ok) return { ok: false, error: `http-${res.status}` };
        const data = await readImageBytes(res, ctrl.signal);
        return { ok: true, data };
    } catch {
        return { ok: false, error: ctrl.signal.aborted ? "aborted" : "fetch-failed" };
    } finally {
        clearTimeout(timer);
        fetchControllers.delete(key);
        ctrl.abort();
    }
}

export async function listTree(
    _: IpcMainInvokeEvent,
    baseDir: string
): Promise<{ sessions: SessionInfo[]; totalBytes: number; hourly: number[]; }> {
    const base = checkBase(baseDir);
    const now = Date.now();
    const hourly: number[] = new Array(24).fill(0);
    const sessions: SessionInfo[] = [];
    const seen = new Set<string>();
    let totalBytes = 0;

    for (const { parts, dir } of await listSessionDirs(base)) {
        const e = await scanSessionDir(dir);
        if (!e || !e.files.size) continue;
        seen.add(dir);

        let bytes = 0, first = Infinity, last = 0;
        for (const f of e.files.values()) {
            bytes += f.size;
            if (f.mtimeMs < first) first = f.mtimeMs;
            if (f.mtimeMs > last) last = f.mtimeMs;
        }
        totalBytes += bytes;

        if (now - last < 24 * 3600_000) {
            for (const f of e.files.values()) {
                const bin = 23 - Math.floor(Math.max(0, now - f.mtimeMs) / 3600_000); // mtime may be slightly ahead of now
                if (bin >= 0 && bin < 24) hourly[bin]++;
            }
        }

        const gl = splitLabel(parts[0]), cl = splitLabel(parts[1]), ul = splitLabel(parts[2]);
        sessions.push({
            parts,
            guildLabel: gl.label, guildId: gl.id,
            channelLabel: cl.label, channelId: cl.id,
            userLabel: ul.label, userId: ul.id,
            sessionLabel: parts[3],
            frameCount: e.files.size,
            bytes,
            firstMtimeMs: first,
            lastMtimeMs: last,
            meta: e.meta
        });
    }

    for (const k of [...dirCache.keys()]) {
        if (k.startsWith(base + sep) && !seen.has(k)) dirCache.delete(k);
    }
    return { sessions, totalBytes, hourly };
}

export async function listFrames(
    _: IpcMainInvokeEvent,
    baseDir: string,
    parts: string[]
): Promise<{ frames: FrameInfo[]; meta: SessionMeta | null; }> {
    const base = checkBase(baseDir);
    const dir = safeJoin(base, parts);
    const e = await scanSessionDir(dir);
    if (!e) return { frames: [], meta: null };

    // merge metadata from frames.jsonl
    const byName = new Map<string, any>();
    try {
        const log = join(dir, FRAMES_LOG);
        const st = await stat(log);
        if (st.size <= MAX_JSONL_BYTES) {
            for (const line of (await readFile(log, "utf8")).split("\n")) {
                if (!line) continue;
                try {
                    const r = JSON.parse(line);
                    if (r?.n) byName.set(r.n, r);
                } catch { /* skip malformed line */ }
            }
        }
    } catch { /* no log file in older sessions */ }

    const frames: FrameInfo[] = [];
    for (const [name, f] of e.files) {
        const r = byName.get(name);
        frames.push({
            name,
            index: parseInt(name, 10),
            mtimeMs: f.mtimeMs,
            size: f.size,
            capturedAt: r?.t,
            width: r?.w ?? undefined,
            height: r?.h ?? undefined,
            deltaMs: r?.dt ?? null,
            hash: r?.hash ?? undefined,
            activity: r?.act ?? null,
            viewers: r?.viewers ?? null,
            host: r?.host ?? null,
            fetchMs: r?.ms ?? null
        });
    }
    frames.sort((a, b) => a.index - b.index);
    return { frames, meta: e.meta };
}

export async function readFrame(
    _: IpcMainInvokeEvent,
    baseDir: string,
    parts: string[]
): Promise<{ ok: boolean; dataUrl?: string; error?: string; }> {
    try {
        const base = checkBase(baseDir);
        const fileName = String(parts[parts.length - 1] ?? "");
        const m = FRAME_RE.exec(fileName);
        if (!m) return { ok: false, error: "bad-name" };
        const file = safeJoin(base, parts);
        const st = await stat(file);
        if (st.size > MAX_IMAGE_BYTES) return { ok: false, error: "too-large" };
        const buf = await readFile(file);
        const ext = m[2].toLowerCase();
        const mime = ext === "jpg" ? "image/jpeg" : ext === "png" ? "image/png" : "image/webp";
        return { ok: true, dataUrl: `data:${mime};base64,${buf.toString("base64")}` };
    } catch (e: any) {
        return { ok: false, error: String(e?.message ?? e) };
    }
}

export async function openFolder(
    _: IpcMainInvokeEvent,
    baseDir: string,
    parts?: string[]
): Promise<{ ok: boolean; error?: string; }> {
    try {
        const base = checkBase(baseDir);
        const dir = parts && parts.length ? safeJoin(base, parts) : base;
        await mkdir(dir, { recursive: true });
        const err = await shell.openPath(dir);
        return err ? { ok: false, error: err } : { ok: true };
    } catch (e: any) {
        return { ok: false, error: String(e?.message ?? e) };
    }
}

async function removeEmptyParents(base: string, parts: string[]) {
    for (let i = 3; i >= 1; i--) {
        try {
            await rmdir(safeJoin(base, parts.slice(0, i)));
        } catch {
            break;
        }
    }
}

export async function deleteSession(
    _: IpcMainInvokeEvent,
    baseDir: string,
    parts: string[]
): Promise<{ ok: boolean; error?: string; }> {
    try {
        const base = checkBase(baseDir);
        if (!Array.isArray(parts) || parts.length !== 4) return { ok: false, error: "bad-path" };
        const dir = safeJoin(base, parts);
        await rm(dir, { recursive: true, force: true });
        forgetDir(dir);
        invalidateTotals(base);
        await removeEmptyParents(base, parts);
        return { ok: true };
    } catch (e: any) {
        return { ok: false, error: String(e?.message ?? e) };
    }
}

/** Deletes sessions whose newest frame is older than `days` days. */
export async function pruneOld(
    _: IpcMainInvokeEvent,
    baseDir: string,
    days: number
): Promise<{ deleted: number; freedBytes: number; }> {
    const base = checkBase(baseDir);
    const d = Math.floor(Number(days));
    if (!(d >= 1)) return { deleted: 0, freedBytes: 0 };
    const cutoff = Date.now() - d * 86_400_000;

    let deleted = 0, freedBytes = 0;
    for (const { parts, dir } of await listSessionDirs(base)) {
        try {
            const e = await scanSessionDir(dir);
            let last = 0, bytes = 0;
            if (e) for (const f of e.files.values()) { bytes += f.size; if (f.mtimeMs > last) last = f.mtimeMs; }
            if (!last) last = (await stat(dir)).mtimeMs; // empty or unreadable folder falls back to directory mtime
            if (last >= cutoff) continue;

            await rm(dir, { recursive: true, force: true });
            forgetDir(dir);
            await removeEmptyParents(base, parts);
            deleted++;
            freedBytes += bytes;
        } catch { /* a single unreadable folder should not abort cleanup */ }
    }
    if (deleted) invalidateTotals(base);
    return { deleted, freedBytes };
}

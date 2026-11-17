/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get, set } from "@api/DataStore";
import { PluginNative } from "@utils/types";

import { buildZip, type ZipEntry } from "./assets";
import type { SaveDestination } from "./native";
import { MIME, sanitizeFilename, throwIfAborted } from "./utils";

/**
 * Where the finished export goes. Strategies, best first:
 *
 *  1. native  , dialogs and writes in Electron's main process (native.ts). Always works.
 *  2. fs      , File System Access API. Discord's desktop app lets the picker open but then refuses
 *                to write (createWritable → NotAllowedError), so it is probed right after picking and
 *                dropped (and remembered as broken) when it fails.
 *  3. dialog  , DiscordNative.fileManager.saveWithDialog at the end.
 *  4. download, plain browser download into the default folder.
 *
 * The location is requested when the user presses Export, before the long download.
 */
export type SaveTarget =
    | { kind: "native-file"; path: string; token: string; label: string; }
    | { kind: "native-folder"; path: string; token: string; label: string; }
    | { kind: "fs-file"; handle: any; label: string; }
    | { kind: "fs-folder"; handle: any; label: string; }
    | { kind: "dialog"; label: string; }
    | { kind: "download"; label: string; };

export interface SaveOutcome { where: string; method: SaveTarget["kind"]; filename: string; path: string | null; note?: string; }

const DIR_KEY = "ExporterEnhanced_saveFolder";
const NATIVE_DIR_KEY = "ExporterEnhanced_saveFolderPath";
const FS_BROKEN_KEY = "ExporterEnhanced_fsBroken";
const LAST_DIR_KEY = "ExporterEnhanced_lastDir";
const w = () => window as any;
const nativeDestinations = new Map<string, SaveDestination>();

/* ───────────── capability detection ───────────── */

export function findNative(): PluginNative<typeof import("./native")> | null {
    if (typeof VencordNative === "undefined") return null;
    return (VencordNative.pluginHelpers.ExporterEnhanced as PluginNative<typeof import("./native")> | undefined) ?? null;
}

let fsBroken = false;
get(FS_BROKEN_KEY).then(v => { fsBroken = !!v; }).catch(() => { /* ignore */ });

const fsSaveOk = () => !fsBroken && typeof w().showSaveFilePicker === "function";
const fsDirOk = () => !fsBroken && typeof w().showDirectoryPicker === "function";
const nativeDialog = () => typeof w().DiscordNative?.fileManager?.saveWithDialog === "function";

export type SaveMode = "native" | "fs" | "dialog" | "download";
export function saveMode(): SaveMode {
    if (findNative()) return "native";
    if (fsSaveOk()) return "fs";
    if (nativeDialog()) return "dialog";
    return "download";
}

export const canChooseFolder = () => !!findNative() || fsDirOk();

const isAbort = (e: any) => e?.name === "AbortError";

async function markFsBroken() {
    fsBroken = true;
    try { await set(FS_BROKEN_KEY, true); } catch { /* ignore */ }
}

/* ───────────── remembered folder ───────────── */

export interface SavedFolder { label: string; target: SaveTarget; }

export async function getSavedFolder(): Promise<SavedFolder | null> {
    const N = findNative();
    try {
        if (N) {
            const path: string | undefined = await get(NATIVE_DIR_KEY);
            const value = path ? await N.eeGetFolder(path) : null;
            if (value) {
                nativeDestinations.set(value.path, value);
                return { label: value.path, target: { kind: "native-folder", ...value, label: `folder ${value.path}` } };
            }
            return null;
        }
        const handle = await get(DIR_KEY);
        if (handle && fsDirOk()) return { label: handle.name, target: { kind: "fs-folder", handle, label: `folder “${handle.name}”` } };
    } catch { /* ignore */ }
    return null;
}

/** Must be called from a click handler (the FS fallback needs a user gesture). */
export async function chooseFolder(): Promise<SavedFolder | null> {
    const N = findNative();
    try {
        if (N) {
            const value = await N.eePickFolder(await get(NATIVE_DIR_KEY));
            if (!value) return null;
            nativeDestinations.set(value.path, value);
            await set(NATIVE_DIR_KEY, value.path);
            return { label: value.path, target: { kind: "native-folder", ...value, label: `folder ${value.path}` } };
        }
        if (fsDirOk()) {
            const handle = await w().showDirectoryPicker({ id: "exporter-enhanced", mode: "readwrite" });
            if (!await probeDir(handle)) { await markFsBroken(); return null; }
            await set(DIR_KEY, handle).catch(() => { /* handle will not survive a restart */ });
            return { label: handle.name, target: { kind: "fs-folder", handle, label: `folder “${handle.name}”` } };
        }
    } catch (e) {
        if (!isAbort(e)) throw e;
    }
    return null;
}

async function probeDir(handle: any): Promise<boolean> {
    try {
        const opts = { mode: "readwrite" };
        if ((await handle.queryPermission?.(opts)) !== "granted" && (await handle.requestPermission?.(opts)) !== "granted") return false;
        const f = await handle.getFileHandle(".exporter-enhanced-probe", { create: true });
        await (await f.createWritable()).close();
        await handle.removeEntry(".exporter-enhanced-probe").catch(() => { /* ignore */ });
        return true;
    } catch {
        return false;
    }
}

async function probeFile(handle: any): Promise<boolean> {
    try {
        const stream = await handle.createWritable({ keepExistingData: true });
        await stream.abort();
        return true;
    } catch {
        return false;
    }
}

/* ───────────── plan → target (call from the Export click) ───────────── */

export interface SavePlan {
    destination: "ask" | "folder";
    /** one loose file, a ZIP, or an unpacked folder tree */
    shape: "single" | "zip" | "tree";
    suggestedName: string; // includes the extension for single / zip
    mime: string;
}

export type PrepareResult = { target: SaveTarget; } | { cancelled: true; } | { error: string; };

export async function prepareTarget(plan: SavePlan): Promise<PrepareResult> {
    try {
        // a remembered folder: no dialog at all
        if (plan.destination === "folder") {
            const saved = await getSavedFolder() ?? await chooseFolder();
            if (saved) return { target: saved.target };
            if (canChooseFolder()) return { cancelled: true };
        }

        const N = findNative();
        if (N) {
            const lastDir: string | undefined = await get(LAST_DIR_KEY).catch(() => undefined);
            if (plan.shape === "tree") {
                const value = await N.eePickFolder(lastDir);
                if (!value) return { cancelled: true };
                nativeDestinations.set(value.path, value);
                await set(LAST_DIR_KEY, value.path).catch(() => { /* ignore */ });
                return { target: { kind: "native-folder", ...value, label: `folder ${value.path}` } };
            }
            const value = await N.eePickSaveFile(plan.suggestedName, lastDir);
            if (!value) return { cancelled: true };
            nativeDestinations.set(value.path, value);
            await set(LAST_DIR_KEY, value.path.replace(/[\\/][^\\/]*$/, "")).catch(() => { /* ignore */ });
            return { target: { kind: "native-file", ...value, label: value.path } };
        }

        if (plan.shape === "tree" && fsDirOk()) {
            const dir = await w().showDirectoryPicker({ id: "exporter-enhanced", mode: "readwrite" });
            if (await probeDir(dir)) return { target: { kind: "fs-folder", handle: dir, label: `folder “${dir.name}”` } };
            await markFsBroken();
        } else if (plan.shape !== "tree" && fsSaveOk()) {
            const ext = plan.suggestedName.includes(".") ? `.${plan.suggestedName.split(".").pop()}` : "";
            const handle = await w().showSaveFilePicker({
                id: "exporter-enhanced",
                suggestedName: plan.suggestedName,
                types: ext ? [{ description: ext.slice(1).toUpperCase(), accept: { [plan.mime]: [ext] } }] : undefined,
            });
            if (await probeFile(handle)) return { target: { kind: "fs-file", handle, label: handle.name } };
            await markFsBroken(); // the picker opened but writing is forbidden in this client
        }

        if (nativeDialog()) return { target: { kind: "dialog", label: "the location you pick in Discord's save dialog" } };
        return { target: { kind: "download", label: "your browser's download folder" } };
    } catch (e: any) {
        if (isAbort(e)) return { cancelled: true };
        return { error: e?.message ?? String(e) };
    }
}

/* ───────────── writing ───────────── */

const CHUNK = 4 * 1024 * 1024;

/** Electron IPC structured-clones the *whole* backing buffer of a view, so chunks are real copies. */
async function sendChunks(fn: (data: Uint8Array, append: boolean) => Promise<{ success: boolean; error?: string; }>, data: Uint8Array, signal?: AbortSignal) {
    for (let off = 0; off < Math.max(1, data.byteLength); off += CHUNK) {
        throwIfAborted(signal);
        const result = await fn(data.slice(off, off + CHUNK), off > 0);
        if (!result.success) throw new Error(result.error ?? "Could not save the export.");
    }
}

async function fsWrite(fileHandle: any, data: Uint8Array) {
    const stream = await fileHandle.createWritable();
    try { await stream.write(data); } finally { await stream.close(); }
}

async function fsUnique(dir: any, name: string, kind: "file" | "directory"): Promise<string> {
    const dot = kind === "file" ? name.lastIndexOf(".") : -1;
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let i = 1; i < 1000; i++) {
        const candidate = i === 1 ? name : `${base} (${i})${ext}`;
        try {
            if (kind === "file") await dir.getFileHandle(candidate); else await dir.getDirectoryHandle(candidate);
        } catch {
            return candidate;
        }
    }
    return `${base}-${Date.now()}${ext}`;
}

function downloadViaBrowser(data: Uint8Array, filename: string, mime: string) {
    const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function deliver(target: SaveTarget, entries: ZipEntry[], shape: SavePlan["shape"], stem: string, signal?: AbortSignal): Promise<SaveOutcome> {
    throwIfAborted(signal);
    const single = shape === "single" && entries.length === 1;
    const folderName = sanitizeFilename(stem);

    /* ── unpacked tree ── */
    if (shape === "tree") {
        if (target.kind === "native-folder") {
            const N = findNative();
            if (!N) throw new Error("Native saving is unavailable.");
            const sub = await N.eeUniqueName(target.token, folderName, true);
            if (!sub) throw new Error("Choose the export folder again.");
            for (const e of entries) await sendChunks((d, append) => N.eeWriteRel(target.token, `${sub}/${e.name}`, d, append), e.data, signal);
            const full = `${target.path.replace(/[\\/]$/, "")}/${sub}`;
            return { where: full, method: target.kind, filename: sub, path: full };
        }
        if (target.kind === "fs-folder") {
            const sub = await fsUnique(target.handle, folderName, "directory");
            const root = await target.handle.getDirectoryHandle(sub, { create: true });
            const cache = new Map<string, any>();
            for (const e of entries) {
                const parts = e.name.split("/");
                const file = parts.pop()!;
                let dir = root;
                let path = "";
                for (const p of parts) {
                    path += `/${p}`;
                    let next = cache.get(path);
                    if (!next) { next = await dir.getDirectoryHandle(p, { create: true }); cache.set(path, next); }
                    dir = next;
                }
                await fsWrite(await dir.getFileHandle(file, { create: true }), e.data);
            }
            return { where: `${target.handle.name}/${sub}`, method: target.kind, filename: sub, path: null };
        }
        // no folder access at all → degrade to a ZIP instead of failing
        return deliver(target, entries, "zip", stem, signal);
    }

    const filename = single ? entries[0].name : `${stem}.zip`;
    const data = single ? entries[0].data : await buildZip(entries, signal);
    const mime = MIME[filename.split(".").pop() ?? ""] ?? "application/octet-stream";

    switch (target.kind) {
        case "native-file": {
            const N = findNative();
            if (!N) throw new Error("Native saving is unavailable.");
            await sendChunks((d, append) => N.eeWrite(target.token, d, append), data, signal);
            return { where: target.path, method: target.kind, filename, path: target.path };
        }
        case "native-folder": {
            const N = findNative();
            if (!N) throw new Error("Native saving is unavailable.");
            const name = await N.eeUniqueName(target.token, sanitizeFilename(filename), false);
            if (!name) throw new Error("Choose the export folder again.");
            await sendChunks((d, append) => N.eeWriteRel(target.token, name, d, append), data, signal);
            const full = `${target.path.replace(/[\\/]$/, "")}/${name}`;
            return { where: full, method: target.kind, filename: name, path: full };
        }
        case "fs-file":
            try {
                await fsWrite(target.handle, data);
                return { where: target.handle.name, method: target.kind, filename: target.handle.name, path: null };
            } catch {
                await markFsBroken();
                downloadViaBrowser(data, filename, mime);
                return { where: "your browser's download folder", method: "download", filename, path: null, note: "This client blocked writing to the chosen file, so the browser saved it to its download folder instead." };
            }
        case "fs-folder":
            try {
                const name = await fsUnique(target.handle, sanitizeFilename(filename), "file");
                await fsWrite(await target.handle.getFileHandle(name, { create: true }), data);
                return { where: `${target.handle.name}/${name}`, method: target.kind, filename: name, path: null };
            } catch {
                await markFsBroken();
                downloadViaBrowser(data, filename, mime);
                return { where: "your browser's download folder", method: "download", filename, path: null, note: "This client blocked writing to the folder, so the browser saved it to its download folder instead." };
            }
        case "dialog":
            await w().DiscordNative.fileManager.saveWithDialog(data, filename);
            return { where: "the location chosen in the save dialog", method: target.kind, filename, path: null };
        default:
            downloadViaBrowser(data, filename, mime);
            return { where: "your browser's download folder", method: "download", filename, path: null };
    }
}

export async function reveal(path: string): Promise<void> {
    const entry = [...nativeDestinations.values()].find(value => path === value.path || path.startsWith(value.path.replace(/[\\/]$/, "") + "/"));
    if (entry) await findNative()?.eeReveal(entry.token, path === entry.path ? undefined : path.slice(entry.path.length + 1));
}

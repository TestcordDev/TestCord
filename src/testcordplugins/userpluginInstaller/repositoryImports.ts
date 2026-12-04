/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { safeFetch } from "@main/utils/safeFetch";
import { createHash, randomUUID } from "crypto";
import { dialog } from "electron";
import { existsSync, lstatSync, readdirSync, readFileSync } from "fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "fs/promises";
import { join } from "path";
import ts from "typescript";

import { parseRepoLink } from "./repo";

const forbidden = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype", "then"].map(key => key.toLowerCase()));
const folded = (name: string) => name.replace(/[^a-z0-9]/gi, "").toLowerCase();
const digest = (source: string) => createHash("sha256").update(source, "utf8").digest("hex");
const maxFileBytes = 512 * 1024;

export interface RepositoryFile {
    path: string;
    url: string;
    sha256?: string;
}
export interface RepositoryEntry {
    name: string;
    description: string;
    repository: string;
    tags: string[];
    files: RepositoryFile[];
}
export interface RepositoryCatalog {
    token: string;
    manifestUrl: string;
    manifestSha256: string;
    plugins: RepositoryEntry[];
}
export interface RepositoryReview extends Omit<RepositoryCatalog, "plugins"> {
    entry: RepositoryEntry;
    files: (RepositoryFile & { source: string; sha256: string; })[];
    reviewSha256: string;
    installable: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
    return value != null && typeof value === "object" && !Array.isArray(value);
}

export function validateImportName(name: unknown): asserts name is string {
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || forbidden.has(name.toLowerCase()) || forbidden.has(folded(name))) {
        throw new Error("Invalid or reserved plugin name.");
    }
}

export function validateImportPath(path: unknown): asserts path is string {
    if (typeof path !== "string" || path.length > 240 || !path.split("/").every(segment => /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment) && !forbidden.has(segment.toLowerCase())) || path.includes("..") || path === "testcord-import.json") {
        throw new Error("Invalid source path.");
    }
}

export function validateSourceUrl(value: unknown): string {
    if (typeof value !== "string" || value.length > 2048 || /[\\\s\x00-\x1f]|%(?:2e|2f|5c|00)/i.test(value) || /\/(?:\.|\.\.)(?:\/|$)/.test(value)) throw new Error("Invalid source URL.");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) throw new Error("Only plain HTTPS source URLs are supported.");
    return url.href;
}

export function parseRepositoryManifest(source: string, manifestUrl: string): RepositoryEntry[] {
    validateSourceUrl(manifestUrl);
    const value: unknown = JSON.parse(source, (key, value) => {
        if (["__proto__", "prototype", "constructor"].includes(key.toLowerCase())) throw new Error("Reserved manifest property.");
        return value;
    });
    if (!record(value) || !Array.isArray(value.plugins) || !value.plugins.length || value.plugins.length > 100) throw new Error("Manifest must contain 1 to 100 plugins.");
    const names = new Set<string>();
    return value.plugins.map((entry: unknown) => {
        if (!record(entry)) throw new Error("Invalid plugin entry.");
        validateImportName(entry.name);
        const key = folded(entry.name);
        if (names.has(key)) throw new Error("Duplicate plugin name in manifest.");
        names.add(key);
        const repository = typeof entry.repository === "string" ? parseRepoLink(entry.repository)?.link : "";
        if (entry.repository && !repository) throw new Error("Unsupported repository provenance URL.");
        const files = entry.files ?? (entry.url ? [{ path: "remote.js", url: entry.url, sha256: entry.sha256 }] : []);
        if (!Array.isArray(files) || !files.length || files.length > 32) throw new Error("Each plugin needs 1 to 32 source files.");
        const paths = new Set<string>();
        const parsedFiles = files.map((file: unknown) => {
            if (!record(file)) throw new Error("Invalid source file.");
            validateImportPath(file.path);
            const path = file.path;
            const lower = path.toLowerCase();
            if (paths.has(lower) || [...paths].some(other => other.startsWith(lower + "/") || lower.startsWith(other + "/"))) throw new Error("Overlapping source paths.");
            paths.add(lower);
            if (file.sha256 !== undefined && (typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(file.sha256))) throw new Error("Invalid SHA-256 pin.");
            return { path, url: validateSourceUrl(file.url), sha256: typeof file.sha256 === "string" ? file.sha256.toLowerCase() : undefined };
        });
        return {
            name: entry.name,
            description: typeof entry.description === "string" ? entry.description.slice(0, 2000) : "",
            repository: repository || "",
            tags: Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 16).map(tag => tag.slice(0, 80)) : [],
            files: parsedFiles
        };
    });
}

function sourceIdentities(file: { source: string; path: string; }, expectedName: string): string[] | null {
    const parsed = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const exported = parsed.statements.find(ts.isExportAssignment)?.expression;
    if (!exported || !ts.isCallExpression(exported) || !ts.isIdentifier(exported.expression) || exported.expression.text !== "definePlugin") return null;
    const definition = exported.arguments[0];
    if (!definition || !ts.isObjectLiteralExpression(definition) || definition.properties.some(prop => ts.isSpreadAssignment(prop))) return null;
    const identities: string[] = [];
    let name = "";
    for (const prop of definition.properties) {
        if (!prop.name || ts.isComputedPropertyName(prop.name)) return null;
        const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : "";
        if (!["name", "id", "aliases"].includes(key)) continue;
        if (!ts.isPropertyAssignment(prop)) return null;
        const values = key === "aliases" && ts.isArrayLiteralExpression(prop.initializer) ? [...prop.initializer.elements] : [prop.initializer];
        for (const value of values) {
            if (!ts.isStringLiteral(value)) return null;
            validateImportName(value.text);
            identities.push(value.text);
            if (key === "name") name = value.text;
        }
    }
    return name === expectedName ? identities : null;
}

function assertNoShadow(root: string, name: string) {
    const occupied = new Set<string>();
    for (const tree of ["plugins", "plugins/_api", "plugins/_core", "userplugins", "equicordplugins", "equicordplugins/_api", "equicordplugins/_core", "testcordplugins", "Betterdiscordplugins/generated"]) {
        const base = join(root, "src", tree);
        if (!existsSync(base)) continue;
        for (const item of readdirSync(base, { withFileTypes: true })) {
            occupied.add(folded(item.name));
            const paths = item.isDirectory() ? [join(base, item.name, "index.ts"), join(base, item.name, "index.tsx")] : [join(base, item.name)];
            for (const path of paths) {
                if (!existsSync(path) || !/\.tsx?$/.test(path) || !lstatSync(path).isFile()) continue;
                const source = readFileSync(path, "utf8");
                for (const match of source.matchAll(/\b(?:name|id)\s*:\s*["'`]([^"'`]+)["'`]/g)) occupied.add(folded(match[1]));
                for (const match of source.matchAll(/\baliases\s*:\s*\[([^\]]*)\]/g)) {
                    for (const alias of match[1].matchAll(/["'`]([^"'`]+)["'`]/g)) occupied.add(folded(alias[1]));
                }
            }
        }
    }
    if (occupied.has(folded(name))) throw new Error("That name already belongs to an installed or bundled plugin.");
}

async function fetchText(url: string, maxBytes: number) {
    const response = await safeFetch(validateSourceUrl(url), { cache: "no-store", credentials: "omit", maxRedirects: 0, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Source request failed (${response.status}). Redirects are not followed.`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty source response.");
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) throw new Error("Source exceeds the review size limit.");
            chunks.push(value);
        }
    } finally {
        await reader.cancel();
    }
    // Preserve BOM and reject invalid UTF-8 so the displayed, hashed and saved bytes agree.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

const catalogs = new Map<string, RepositoryCatalog & { expires: number; }>();
const reviews = new Map<string, RepositoryReview & { expires: number; }>();
function remember<T>(entries: Map<string, T & { expires: number; }>, value: T & { token: string; }) {
    for (const [key, entry] of entries) if (entry.expires < Date.now()) entries.delete(key);
    if (entries.size >= 10) entries.delete(entries.keys().next().value!);
    entries.set(value.token, { ...value, expires: Date.now() + 15 * 60_000 });
}
function pending<T>(entries: Map<string, T & { expires: number; }>, token: unknown) {
    const value = typeof token === "string" ? entries.get(token) : undefined;
    if (!value || value.expires < Date.now()) throw new Error("Review expired. Preview the source again.");
    return value;
}

export async function loadRepository(root: string, manifestUrl: unknown, consent: unknown): Promise<RepositoryCatalog> {
    if (consent !== true) throw new Error("Choose a trusted repository and consent before requesting it.");
    const url = validateSourceUrl(manifestUrl);
    const source = await fetchText(url, maxFileBytes);
    const plugins = parseRepositoryManifest(source, url);
    const catalog = { token: randomUUID(), manifestUrl: url, manifestSha256: digest(source), plugins };
    remember(catalogs, catalog);
    return catalog;
}

export async function previewRepositoryPlugin(root: string, token: unknown, name: unknown): Promise<RepositoryReview> {
    const catalog = pending(catalogs, token);
    const entry = catalog.plugins.find(entry => entry.name === name);
    if (!entry) throw new Error("Plugin is not in the selected manifest.");
    assertNoShadow(root, entry.name);
    const files: RepositoryReview["files"] = [];
    let bytes = 0;
    for (const file of entry.files) {
        const source = await fetchText(file.url, maxFileBytes);
        bytes += Buffer.byteLength(source);
        if (bytes > 2 * 1024 * 1024) throw new Error("Plugin exceeds the 2 MiB review limit.");
        const sha256 = digest(source);
        if (file.sha256 && file.sha256 !== sha256) throw new Error(`SHA-256 mismatch for ${file.path}. Nothing was saved or executed.`);
        files.push({ ...file, source, sha256 });
    }
    const entryFile = files.find(file => /^index\.tsx?$/.test(file.path));
    // ponytail: runtime registration scripts are saved for review, never executed by this installer.
    const installable = !!entryFile && new RegExp(`\\bname\\s*:\\s*["'\x60]${entry.name}["'\x60]`).test(entryFile.source);
    const review = {
        token: randomUUID(), manifestUrl: catalog.manifestUrl, manifestSha256: catalog.manifestSha256,
        entry, files, installable,
        reviewSha256: digest(JSON.stringify({ manifestUrl: catalog.manifestUrl, manifestSha256: catalog.manifestSha256, entry, files }))
    };
    remember(reviews, review);
    return review;
}

export function cancelRepositoryReview(token: unknown) {
    if (typeof token === "string") {
        reviews.delete(token);
        catalogs.delete(token);
    }
}

async function directory(path: string) {
    await mkdir(path, { recursive: true });
    if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()) throw new Error("Import directory must not be a symbolic link.");
}

export async function finishRepositoryReview(root: string, token: unknown, pin: unknown, consent: unknown, install: unknown) {
    const review = pending(reviews, token);
    if (consent !== true || pin !== review.reviewSha256 || typeof install !== "boolean") throw new Error("Explicit source review and its matching SHA-256 pin are required.");
    if (install && !review.installable) throw new Error("This runtime script is review-only. A literal named index.ts or index.tsx source plugin is needed for a manual build.");
    assertNoShadow(root, review.entry.name);
    reviews.delete(review.token);
    const { response } = await dialog.showMessageBox({
        type: "warning", message: install ? `Import ${review.entry.name} for a manual build?` : `Save reviewed ${review.entry.name} source?`,
        detail: `${review.manifestUrl}\nManifest SHA-256: ${review.manifestSha256}\nReview SHA-256: ${review.reviewSha256}\n${review.files.map(file => `${file.path}\n${file.url}\nSHA-256: ${file.sha256}`).join("\n")}\n\nOnly trust sources you have reviewed. Plugins cannot be sandboxed and can access your account and machine when built and run. Saving alone never executes code. Importing adds build inputs; no build, enable, reload or restart is performed.`,
        buttons: [install ? "I trust this source, import" : "Save review only", "Cancel"], defaultId: 1, cancelId: 1, noLink: true
    });
    if (response !== 0) return { saved: false, installed: false };
    assertNoShadow(root, review.entry.name);
    const savedDir = join(root, ".userplugin-imports");
    await directory(savedDir);
    const savedName = `${review.entry.name}-${review.reviewSha256}.json`;
    const serialized = JSON.stringify({ manifestUrl: review.manifestUrl, manifestSha256: review.manifestSha256, entry: review.entry, files: review.files, reviewSha256: review.reviewSha256, installable: review.installable }, null, 2);
    try {
        await writeFile(join(savedDir, savedName), serialized, { flag: "wx", mode: 0o600 });
    } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST") || readFileSync(join(savedDir, savedName), "utf8") !== serialized) throw error;
    }
    if (install) {
        const plugins = join(root, "src", "userplugins");
        await directory(plugins);
        const target = join(plugins, review.entry.name);
        if (existsSync(target)) throw new Error("Plugin directory already exists. Nothing was replaced.");
        const staging = await mkdtemp(join(plugins, ".reviewed-"));
        try {
            for (const file of review.files) {
                validateImportPath(file.path);
                if (digest(file.source) !== file.sha256) throw new Error("Saved source hash changed.");
                const parts = file.path.split("/");
                if (parts.length > 1) await mkdir(join(staging, ...parts.slice(0, -1)), { recursive: true });
                await writeFile(join(staging, ...parts), file.source, { flag: "wx" });
            }
            await writeFile(join(staging, "testcord-import.json"), JSON.stringify({ manifestUrl: review.manifestUrl, manifestSha256: review.manifestSha256, reviewSha256: review.reviewSha256, repository: review.entry.repository, files: review.files.map(({ source, ...file }) => file) }, null, 2));
            await mkdir(target);
            await rename(staging, target);
        } finally {
            await rm(staging, { recursive: true, force: true });
        }
    }
    return { saved: true, installed: install, savedName };
}

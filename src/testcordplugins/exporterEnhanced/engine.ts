/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { AssetStore, collectAssets, PASSTHROUGH, type ZipEntry } from "./assets";
import { channelInfoFor, type MemberEntry, serializeMember } from "./discord";
import { fetchChannelMessages, type FetchResult } from "./fetcher";
import { applyContentToggles, compileFilter } from "./filters";
import { buildMembersFile } from "./formats/members";
import { buildMessagesFile } from "./formats/text";
import { buildWhatsappFile, createWhatsappMedia } from "./formats/whatsapp";
import { deliver, type SavePlan, type SaveTarget } from "./save";
import type { ChannelInfo, ChannelNode, ExportFormat, ExportOptions, ExportResult, ExportTab, JobItem } from "./types";
import {
    AbortExportError, applyFilenameTemplate, EXT, MIME, runPool, sanitizeFilename, throwIfAborted,
    toDayString, uniqueName, yieldToUi
} from "./utils";

export interface ExportRequest {
    tab: ExportTab;
    guildId: string | null;
    guildName: string;
    channels: ChannelNode[];
    members: MemberEntry[];
    opts: ExportOptions;
    plan: SavePlan;
    target: SaveTarget;
}

/** What will be written, decided up front so the picker can be shown on the click. */
export function planSave(req: Pick<ExportRequest, "tab" | "guildName" | "channels" | "guildId" | "opts">): SavePlan {
    const { opts, tab } = req;
    const date = toDayString(new Date());
    const oneThing = tab === "members" || (tab === "messages" && req.channels.length === 1);
    const mediaWillBeBundled = opts.downloadMedia && (tab !== "members" ? true : opts.mediaAvatars && opts.memberIncludeIcons);
    const splits = tab !== "members" && opts.partitionSize > 0;

    let shape: SavePlan["shape"];
    if (opts.packaging === "files") shape = "tree";
    else if (opts.packaging === "zip" || !oneThing || mediaWillBeBundled || splits) shape = "zip";
    else shape = "single";

    if (shape === "single") {
        const fmt = tab === "members" ? opts.memberFormat : opts.chatFormat;
        const name = tab === "members"
            ? `${sanitizeFilename(`Members - ${req.guildName}`)}.${EXT[fmt]}`
            : `${applyFilenameTemplate(opts.filenameTemplate, channelInfoFor(req.channels[0], req.guildId), date, opts.after, opts.before)}.${EXT[fmt]}`;
        return { destination: opts.destination, shape, suggestedName: name, mime: MIME[EXT[fmt]] ?? "application/octet-stream" };
    }

    const stem = oneThing && tab === "messages"
        ? applyFilenameTemplate(opts.filenameTemplate, channelInfoFor(req.channels[0], req.guildId), date, opts.after, opts.before)
        : `ExporterEnhanced - ${sanitizeFilename(req.guildName)} - ${date}`;
    return { destination: opts.destination, shape, suggestedName: shape === "zip" ? `${stem}.zip` : stem, mime: MIME.zip };
}

export interface EngineHooks {
    signal: AbortSignal;
    stop: { requested: boolean; };
    items: JobItem[];
    touch(): void;
    payload?: { entries: ZipEntry[]; shape: SavePlan["shape"]; stem: string; };
}

const encoder = new TextEncoder();

function patch(item: JobItem, p: Partial<JobItem>, hooks: EngineHooks) {
    Object.assign(item, p);
    hooks.touch();
}

export async function runExport(req: ExportRequest, hooks: EngineHooks): Promise<ExportResult> {
    const { opts, tab } = req;
    const wantMessages = tab === "messages" || tab === "both";
    const wantMembers = tab === "members" || tab === "both";

    const filter = compileFilter(opts);
    if (filter.error) throw new Error(filter.error);

    const date = toDayString(new Date());
    const exportedAt = new Date();
    const usedNames = new Set<string>();
    const textFiles: ZipEntry[] = [];
    const errors: string[] = [];
    const assets = opts.downloadMedia ? new AssetStore() : null;
    const waMedia = createWhatsappMedia();
    let totalMessages = 0;
    let partial = false;

    /* ── phase 1: fetch (parallel across channels) ── */
    const channelJobs = wantMessages ? req.channels : [];
    const jobItems = new Map<string, JobItem>();
    for (const c of channelJobs) {
        const item = hooks.items.find(i => i.id === c.id)!;
        jobItems.set(c.id, item);
    }
    const memberItem = hooks.items.find(i => i.id === "members");

    const fetched = new Map<string, { info: ChannelInfo; res: FetchResult; }>();

    await runPool(channelJobs, Math.max(1, Math.min(4, opts.concurrency)), async node => {
        const item = jobItems.get(node.id)!;
        const info = channelInfoFor(node, req.guildId);

        if (!node.canRead) {
            patch(item, { state: "error", note: "No permission to read this channel" }, hooks);
            errors.push(`${node.name}: no permission to read this channel`);
            return;
        }

        patch(item, { state: "fetching", startedAt: Date.now(), note: "" }, hooks);
        try {
            const res = await fetchChannelMessages(info, opts, hooks, p => {
                const secs = Math.max(0.5, (Date.now() - item.startedAt) / 1000);
                patch(item, { count: p.count, pct: p.pct, rate: p.count / secs }, hooks);
            });
            if (res.partial) partial = true;
            fetched.set(node.id, { info, res });
        } catch (e: any) {
            if (e instanceof AbortExportError) throw e;
            patch(item, { state: "error", note: e?.message ?? String(e) }, hooks);
            errors.push(`${node.name}: ${e?.message ?? e}`);
        }
    }, hooks.signal);

    /* ── phase 2: filter, bundle media, build files ── */
    for (const node of channelJobs) {
        const entry = fetched.get(node.id);
        if (!entry) continue;
        throwIfAborted(hooks.signal);

        const item = jobItems.get(node.id)!;
        const { info, res } = entry;
        fetched.delete(node.id); // let the raw list be collected once built

        let { messages } = res;
        if (filter.active) messages = messages.filter(filter.test);
        messages = messages.map(m => applyContentToggles(m, opts));

        if (!messages.length) {
            patch(item, { state: "skipped", note: "No messages match", pct: 100 }, hooks);
            continue;
        }

        let resolver = PASSTHROUGH;
        if (assets) {
            const wanted = collectAssets(messages, info, opts);
            if (wanted.length && !hooks.stop.requested) {
                patch(item, { state: "downloading", note: `0/${wanted.length} files` }, hooks);
                await assets.download(wanted, {
                    maxBytes: opts.maxMediaMb * 1024 * 1024,
                    signal: hooks.signal,
                    stop: hooks.stop,
                    onProgress: (d, t) => patch(item, { note: `${d}/${t} files`, pct: (d / t) * 100 }, hooks),
                });
            }
            resolver = assets;
        }

        patch(item, { state: "building", note: "Generating file", pct: 100 }, hooks);
        await yieldToUi();

        const partSize = opts.partitionSize > 0 ? opts.partitionSize : (messages.length > 200_000 && req.plan.shape !== "single" ? 100_000 : 0);
        const parts = partSize ? Math.ceil(messages.length / partSize) : 1;
        const base = applyFilenameTemplate(opts.filenameTemplate, info, date, opts.after, opts.before);

        for (let p = 0; p < parts; p++) {
            throwIfAborted(hooks.signal);
            const slice = parts > 1 ? messages.slice(p * partSize, (p + 1) * partSize) : messages;
            const content = opts.chatFormat === "whatsapp"
                ? buildWhatsappFile({ messages: slice, opts, resolver: res.resolver, assets: resolver, media: waMedia })
                : buildMessagesFile(opts.chatFormat, {
                    channel: info, messages: slice, opts, resolver: res.resolver, assets: resolver, exportedAt,
                    part: parts > 1 ? { index: p + 1, total: parts } : null,
                    totalMessages: messages.length,
                });
            const name = uniqueName(`${base}${parts > 1 ? ` - part ${p + 1}` : ""}.${EXT[opts.chatFormat]}`, usedNames);
            textFiles.push({ name, data: encoder.encode(content) });
            await yieldToUi();
        }

        totalMessages += messages.length;
        patch(item, {
            state: "done", count: messages.length, pct: 100,
            note: res.partial ? "Stopped early (partial)" : (res.skippedBroken ? `${res.skippedBroken} unreadable message(s) skipped` : ""),
        }, hooks);
    }

    /* ── members ── */
    let memberCount = 0;
    if (wantMembers && memberItem) {
        patch(memberItem, { state: "building", note: "Serialising members" }, hooks);
        const gid = req.guildId;
        if (!gid) {
            patch(memberItem, { state: "error", note: "Member lists need a server" }, hooks);
            errors.push("Members: select a server first");
        } else {
            let list = req.members.map(e => serializeMember(e, gid));
            if (!opts.memberIncludeBots) list = list.filter(m => !m.bot);
            memberCount = list.length;

            let resolver = PASSTHROUGH;
            if (assets && opts.mediaAvatars && opts.memberIncludeIcons) {
                const items = list.flatMap(m => [
                    { url: m.avatarUrl, folder: "avatars" as const },
                    ...(m.bannerUrl ? [{ url: m.bannerUrl, folder: "avatars" as const }] : []),
                ]);
                patch(memberItem, { state: "downloading", note: `0/${items.length} files` }, hooks);
                await assets.download(items, {
                    maxBytes: opts.maxMediaMb * 1024 * 1024, signal: hooks.signal, stop: hooks.stop,
                    onProgress: (d, t) => patch(memberItem, { note: `${d}/${t} files`, pct: (d / t) * 100 }, hooks),
                });
                resolver = assets;
            }

            const fmt: ExportFormat = opts.memberFormat;
            const content = buildMembersFile(fmt, { title: req.guildName, members: list, opts, assets: resolver, exportedAt });
            textFiles.push({
                name: uniqueName(`${sanitizeFilename(`Members - ${req.guildName}`)}.${EXT[fmt]}`, usedNames),
                data: encoder.encode(content),
            });
            patch(memberItem, { state: "done", count: memberCount, pct: 100, note: "" }, hooks);
        }
    }

    if (!textFiles.length) {
        throw new Error(errors.length ? `Nothing could be exported. ${errors[0]}` : "Nothing to export: no messages matched the filters.");
    }

    /* ── assemble & save ── */
    throwIfAborted(hooks.signal);
    if (assets && waMedia.renames.size) {
        for (const [from, to] of waMedia.renames) {
            const data = assets.files.get(from);
            if (!data) continue;
            assets.files.delete(from);
            assets.files.set(to, data);
        }
    }
    const mediaFiles = assets?.files.size ?? 0;
    const entries: ZipEntry[] = [...textFiles];
    if (assets) for (const [name, data] of assets.files) entries.push({ name, data });

    const shape: SavePlan["shape"] = req.plan.shape === "single" && entries.length > 1 ? "zip" : req.plan.shape;
    const stem = textFiles.length === 1 && shape === "zip"
        ? textFiles[0].name.replace(/\.[^.]+$/, "")
        : req.plan.suggestedName.replace(/\.zip$/i, "");

    hooks.payload = { entries, shape, stem };
    const outcome = await deliver(req.target, entries, shape, stem, hooks.signal);
    const { filename } = outcome;
    const bytes = entries.reduce((n, e) => n + e.data.byteLength, 0);

    return {
        filename, files: textFiles.length, messages: totalMessages, members: memberCount, mediaFiles,
        mediaFailed: assets?.failed ?? 0, bytes, errors, partial,
        savedTo: outcome.where, savedPath: outcome.path, method: outcome.method, note: outcome.note ?? null,
    };
}

/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@utils/css";
import { saveFile } from "@utils/web";
import { CloudUpload, ModalAction, RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, showToast, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { stripBanner } from "../ffmpeg/errors";
import { AbortError, ConversionError, ConvertProgress } from "../ffmpeg/FFmpegService";
import { detectMediaKind, MediaKind, presetsFor } from "../ffmpeg/presets";
import { settings } from "../settings";
import { checkInputSize, fetchAttachment, ffmpeg, getPresetOptions, loadFFmpeg, logger, queueUpload, replaceUpload } from "../utils/converter";

const cl = classNameFactory("vc-fconv-");

export type ConvertSource =
    // file in the chat box, gets replaced
    | { type: "upload"; upload: CloudUpload; draftType?: number; }
    // picked from the + menu
    | { type: "file"; file: File; channelId: string; }
    // someone else's attachment
    | { type: "attachment"; url: string; filename: string; mime?: string; size: number; channelId: string; };

type Phase =
    | { name: "pick"; }
    | { name: "loading"; }
    | { name: "converting"; progress: ConvertProgress; }
    | { name: "done"; file: File; message?: string; }
    | { name: "not-smaller"; file: File; }
    | { name: "error"; message: string; log: string[]; };

function sourceInfo(src: ConvertSource) {
    switch (src.type) {
        case "upload": return { filename: src.upload.filename, mime: src.upload.mimeType ?? "", size: src.upload.item?.file?.size ?? 0 };
        case "file": return { filename: src.file.name, mime: src.file.type, size: src.file.size };
        case "attachment": return { filename: src.filename, mime: src.mime ?? "", size: src.size };
    }
}

async function sourceBlob(src: ConvertSource): Promise<Blob> {
    switch (src.type) {
        case "upload": {
            const file = src.upload.item?.file;
            if (!file) throw new Error("Couldn't read this file from the chat box. Try removing it and adding it again.");
            return file;
        }
        case "file": return src.file;
        case "attachment": return fetchAttachment(src.url);
    }
}

function defaultPresetFor(kind: MediaKind) {
    const { defaultVideoPreset, defaultAudioPreset, defaultGifPreset } = settings.store;
    return { video: defaultVideoPreset, audio: defaultAudioPreset, gif: defaultGifPreset }[kind];
}

export function formatBytes(n: number) {
    if (n < 1024) return `${n} B`;
    const units = ["KB", "MB", "GB"];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

function formatTime(s: number) {
    const m = Math.floor(s / 60);
    return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function ProgressBar({ progress }: { progress: ConvertProgress | null; }) {
    const ratio = progress?.ratio;
    const indeterminate = ratio == null;
    return (
        <div className={cl("progress")}>
            <div
                className={cl("progress-track")}
                role="progressbar"
                aria-label="Conversion progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={indeterminate ? undefined : Math.round(ratio * 100)}
            >
                <div
                    className={cl("progress-fill", { "progress-indeterminate": indeterminate })}
                    style={indeterminate ? undefined : { width: `${ratio * 100}%` }}
                />
            </div>
            <div className={cl("progress-label")}>
                {!progress
                    ? "Starting FFmpeg…"
                    : indeterminate
                        ? `Processed ${formatTime(progress.seconds)}`
                        : `${Math.round(ratio * 100)}%`}
            </div>
        </div>
    );
}

function ConvertModal({ source, modalProps }: { source: ConvertSource; modalProps: RenderModalProps; }) {
    const info = useMemo(() => sourceInfo(source), [source]);
    const kind = detectMediaKind(info.filename, info.mime);
    const presets = kind ? presetsFor(kind) : [];

    const [presetId, setPresetId] = useState(() => {
        const preferred = kind && defaultPresetFor(kind);
        return presets.some(p => p.id === preferred) ? preferred! : presets[0]?.id;
    });
    const [phase, setPhase] = useState<Phase>({ name: "pick" });
    const abortRef = useRef<AbortController | null>(null);
    const mounted = useRef(true);
    // embeds don't know their size until downloaded
    const [inputSize, setInputSize] = useState(info.size);

    // cancel if the modal gets closed
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; abortRef.current?.abort(); };
    }, []);

    const preset = presets.find(p => p.id === presetId);

    async function start() {
        if (!preset || abortRef.current) return;
        const abort = abortRef.current = new AbortController();
        try {
            checkInputSize(info.size);
            setPhase({ name: "loading" });
            await loadFFmpeg();
            if (abort.signal.aborted) return;
            const blob = await sourceBlob(source);
            if (abort.signal.aborted) return;
            checkInputSize(blob.size);
            setInputSize(blob.size);

            setPhase({ name: "converting", progress: { ratio: 0, seconds: 0 } });
            let last = 0;
            const file = await ffmpeg.convert(blob, info.filename, preset, {
                presetOptions: getPresetOptions(),
                signal: abort.signal,
                onProgress: progress => {
                    const now = performance.now();
                    if (abort.signal.aborted || (now - last < 250 && progress.ratio !== 1)) return;
                    last = now;
                    setPhase({ name: "converting", progress });
                },
            });

            if (abort.signal.aborted || !mounted.current) return;
            if (preset.mustShrink && file.size >= blob.size)
                setPhase({ name: "not-smaller", file });
            else await finish(file, blob.size);
        } catch (e) {
            // ignore errors that come in after cancelling
            if (e instanceof AbortError || abort.signal.aborted || !mounted.current) return;
            logger.error("Conversion failed", e);
            setPhase({
                name: "error",
                message: e instanceof Error ? e.message : String(e),
                log: e instanceof ConversionError ? e.logTail : [],
            });
        } finally {
            if (abortRef.current === abort) abortRef.current = null;
        }
    }

    async function finish(file: File, inSize = inputSize) {
        const summary = `${info.filename} → ${file.name} (${formatBytes(inSize)} → ${formatBytes(file.size)})`;
        try {
            if (source.type === "attachment" && !settings.store.autoSendConverted) {
                setPhase({ name: "done", file });
                return;
            }
            if (source.type === "upload") replaceUpload(source.upload, file, source.draftType);
            else await queueUpload(file, source.channelId);
            showToast({ text: `Converted ${summary}. Added to your upload queue`, variant: "success" });
            modalProps.onClose();
        } catch (error) {
            if (!mounted.current) return;
            logger.error("Could not update the upload queue", error);
            // Do not lose a successful conversion if Discord's upload API rejects it.
            setPhase({ name: "done", file, message: `Could not update the queue: ${error instanceof Error ? error.message : String(error)} Save the result below.` });
        }
    }

    function cancel() {
        abortRef.current?.abort();
        setPhase({ name: "pick" });
    }

    const busy = phase.name === "loading" || phase.name === "converting";

    const actions: ModalAction[] = [];
    if (phase.name === "pick" || phase.name === "error")
        actions.push({ text: phase.name === "error" ? "Retry" : "Convert", variant: "primary", onClick: start, disabled: !preset });
    if (busy)
        actions.push({ text: "Cancel", variant: "critical-primary", onClick: cancel });
    if (phase.name === "not-smaller") {
        const { file } = phase;
        actions.push(
            { text: "Keep original", variant: "primary", onClick: modalProps.onClose },
            { text: "Use it anyway", variant: "secondary", onClick: () => finish(file) },
        );
    }
    if (phase.name === "done") {
        const { file } = phase;
        const channelId = source.type === "upload" ? source.upload.channelId : source.channelId;
        actions.push(
            { text: "Save", variant: "primary", onClick: () => { saveFile(file); modalProps.onClose(); } },
            { text: "Add to upload queue", variant: "secondary", onClick: async () => {
                try { await queueUpload(file, channelId); modalProps.onClose(); }
                catch (error) { setPhase({ name: "done", file, message: String(error) }); }
            } },
        );
    }

    return (
        <Modal
            {...modalProps}
            size="sm"
            title="Convert Media"
            subtitle={info.size > 0 ? `${info.filename} · ${formatBytes(info.size)}` : info.filename}
            actions={actions}
        >
            <div className={cl("content")}>
                {!kind && <div className={cl("error")}>This file type isn't supported.</div>}

                {phase.name === "pick" && (
                    <div className={cl("presets")} role="radiogroup" aria-label="Conversion preset">
                        {presets.map(p => (
                            <label key={p.id} className={cl("preset", { "preset-selected": p.id === presetId })}>
                                <input
                                    type="radio"
                                    name="vc-fconv-preset"
                                    checked={p.id === presetId}
                                    onChange={() => setPresetId(p.id)}
                                />
                                <div>
                                    <div className={cl("preset-label")}>{p.label}</div>
                                    <div className={cl("muted")}>{p.description}</div>
                                </div>
                            </label>
                        ))}
                    </div>
                )}

                {phase.name === "loading" && <ProgressBar progress={null} />}
                {phase.name === "converting" && <ProgressBar progress={phase.progress} />}

                {phase.name === "not-smaller" && (
                    <div>
                        This video is already well compressed: the result would be {formatBytes(phase.file.size)},
                        {" "}not smaller than the original ({formatBytes(inputSize)}), so nothing was changed.
                        <div className={cl("muted")}>For a smaller file, raise the compress strength in the plugin settings.</div>
                    </div>
                )}

                {phase.name === "done" && (
                    <div className={cl("success")}>
                        Done! {phase.file.name} ({formatBytes(phase.file.size)})
                        {phase.message && <div className={cl("error")}>{phase.message}</div>}
                    </div>
                )}

                {phase.name === "error" && (
                    <>
                        <div className={cl("error")}>{phase.message}</div>
                        {phase.log.length > 0 && (
                            <details className={cl("details")}>
                                <summary>Technical details</summary>
                                <pre className={cl("log")}>{stripBanner(phase.log).join("\n")}</pre>
                            </details>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}

export function openConvertModal(source: ConvertSource) {
    openModal(props => <ConvertModal source={source} modalProps={props} />);
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ClockIcon } from "@components/Icons";
import { Logger } from "@utils/Logger";
import { chooseFile } from "@utils/web";
import { showToast, useEffect, useMemo, useRef, useState } from "@webpack/common";

import { settings } from "../shared";
import { Analysis, analyzeBlob, decodeAudio, MAX_ANALYZE_BYTES, MAX_ANALYZE_SECONDS, probeDuration } from "./audio";
import { canConvertToOpus, encodeOggOpus } from "./convert";
import { DEFAULT_EFFECTS, Effects, effectsActive, encodeWav, findSilenceBounds, MAX_FX_SECONDS, processAudio, SAMPLE_RATE } from "./dsp";
import { useDebounced, useObjectUrl } from "./hooks";
import { isOggOpus, stampOggDuration } from "./ogg";
import { addPreset, loadPresets, removePreset, WaveformPreset } from "./presets";
import { useVoiceRecorder } from "./recorder";
import { sendVoiceMessage } from "./send";
import {
    autoBinCount, clamp, computeRms, encodeWaveform, fadeBins, generateShape, invertBins, jitterBins, mirrorBins, mixToMono,
    morseBins, normalizeBins, parseDuration, quantizeBins, resampleBins, reverseBins, rmsToBins, shiftBins, smoothBins
} from "./waveform";

const logger = new Logger("WaveForge");

export type PanelTab = "audio" | "waveform" | "length";
export type WaveTab = "real" | "shape" | "morse";
export interface Trim { start: number; end: number; }
interface Edited { base: Uint8Array; bins: Uint8Array; }
interface Processed { samples: Float32Array; duration: number; }

const AUDIO_EXTENSION = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm|weba|mp4)$/i;

export function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || AUDIO_EXTENSION.test(file.name);
}

export function useForge(channelId: string, onClose: () => void) {
    /* ---------------- source ---------------- */
    const [blob, setBlob] = useState<Blob>();
    const [sourceUrl, setSourceUrl] = useObjectUrl();
    const [analysis, setAnalysis] = useState<Analysis>({ status: "idle" });
    const [oggOpus, setOggOpus] = useState<boolean | null>(null);
    const [convertible, setConvertible] = useState(false);
    const [recError, setRecError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [panel, setPanel] = useState<PanelTab>("audio");

    /* ---------------- audio edits ---------------- */
    const [trim, setTrim] = useState<Trim | null>(null);
    const [fx, setFx] = useState<Effects>(DEFAULT_EFFECTS);
    const [processed, setProcessed] = useState<Processed | null>(null);
    const [processing, setProcessing] = useState(false);
    const [procUrl, setProcUrl] = useObjectUrl();

    /* ---------------- waveform ---------------- */
    const [waveTab, setWaveTab] = useState<WaveTab>("real");
    const [shapeId, setShapeId] = useState("speech");
    const [amp, setAmp] = useState(100);
    const [cycles, setCycles] = useState(4);
    const [seed, setSeed] = useState(1);
    const [gain, setGain] = useState(100);
    const [binPref, setBinPref] = useState<number>(Number(settings.store.defaultBins) || 0);
    const [morseText, setMorseText] = useState("SOS");
    const [brush, setBrush] = useState(1);
    const [edited, setEdited] = useState<Edited | null>(null);
    const history = useRef<Edited[]>([]);
    const [, bump] = useState(0);
    const [presets, setPresets] = useState<WaveformPreset[]>([]);

    /* ---------------- length ---------------- */
    const [durMode, setDurMode] = useState<"real" | "custom">("real");
    const [durText, setDurText] = useState("");
    const [stamp, setStamp] = useState(true);

    /* ---------------- recorder ---------------- */
    const recorder = useVoiceRecorder({
        engine: settings.store.engine as "browser" | "native" | "auto",
        maxSeconds: clamp(Number(settings.store.maxRecordingMinutes) || 10, 1, 20) * 60,
        onAudio: file => {
            setRecError(null);
            setAudioBlob(file);
        },
        onError: setRecError,
    });
    const recActive = recorder.state !== "idle";

    function setAudioBlob(file: Blob) {
        setBlob(file);
        setSourceUrl(file);
        setTrim(null);
        setEdited(null);
        history.current = [];
    }

    /* ---------------- analysis ---------------- */

    useEffect(() => {
        if (!blob) {
            setAnalysis({ status: "idle" });
            setOggOpus(null);
            return;
        }

        let cancelled = false;
        setAnalysis({ status: "loading" });
        setOggOpus(null);

        analyzeBlob(blob)
            .then(result => { if (!cancelled) setAnalysis(result); })
            .catch(e => {
                logger.error("Analysis failed", e);
                if (!cancelled) setAnalysis({ status: "error", message: "Couldn't analyze this audio.", duration: null });
            });
        isOggOpus(blob).then(v => { if (!cancelled) setOggOpus(v); });

        return () => { cancelled = true; };
    }, [blob]);

    useEffect(() => {
        canConvertToOpus().then(setConvertible);
        loadPresets().then(setPresets);
    }, []);

    useEffect(() => {
        if ((analysis.status === "skipped" || analysis.status === "error") && waveTab === "real") setWaveTab("shape");
    }, [analysis.status]);

    const ready = analysis.status === "ready";
    const sourceDuration = analysis.status === "ready" || analysis.status === "skipped" || analysis.status === "error"
        ? analysis.duration
        : null;

    // trimming and effects change the audio itself, so the result has to be re-encoded when sending
    const canEdit = ready && convertible;
    const clipLength = analysis.status === "ready" ? (trim ? trim.end - trim.start : analysis.duration) : 0;
    const fxAllowed = canEdit && clipLength <= MAX_FX_SECONDS;

    /* ---------------- trimming & effects ---------------- */

    const editSpec = useMemo(() => ({ trim, fx }), [trim, fx]);
    const debouncedEdits = useDebounced(editSpec, 220);

    const trimActive = !!trim && analysis.status === "ready" && (trim.start > 0.02 || trim.end < analysis.duration - 0.02);

    useEffect(() => {
        if (analysis.status !== "ready" || !canEdit) {
            setProcessed(null);
            return;
        }

        const { trim: t, fx: effects } = debouncedEdits;
        const trimmed = !!t && (t.start > 0.02 || t.end < analysis.duration - 0.02);
        const effectsOn = fxAllowed && effectsActive(effects);
        if (!trimmed && !effectsOn) {
            setProcessed(null);
            return;
        }

        setProcessing(true);
        const timer = setTimeout(() => {
            try {
                const samples = processAudio(analysis.mono, SAMPLE_RATE, trimmed ? t : null, effectsOn ? effects : DEFAULT_EFFECTS);
                setProcessed({ samples, duration: samples.length / SAMPLE_RATE });
            } catch (e) {
                logger.error("Processing failed", e);
                showToast({ text: "Couldn't apply the audio edits.", variant: "critical" });
                setProcessed(null);
            } finally {
                setProcessing(false);
            }
        }, 0);

        return () => {
            clearTimeout(timer);
            setProcessing(false);
        };
    }, [analysis, canEdit, fxAllowed, debouncedEdits]);

    useEffect(() => {
        if (processed) setProcUrl(encodeWav(processed.samples));
    }, [processed]);

    const previewSrc = processed ? (procUrl ?? sourceUrl) : sourceUrl;
    const sourceSamples = processed?.samples ?? (analysis.status === "ready" ? analysis.mono : null);
    const realDuration = processed ? processed.duration : sourceDuration;

    function setTrimRange(next: Trim | null) {
        if (analysis.status !== "ready") return;
        setTrim(next);
    }

    function trimSilence() {
        if (analysis.status !== "ready") return;
        const bounds = findSilenceBounds(analysis.mono, SAMPLE_RATE);
        setTrim(bounds.end - bounds.start < 0.2 ? null : bounds);
    }

    function patchFx(patch: Partial<Effects>) {
        setFx(current => ({ ...current, ...patch }));
    }

    function applyFxPreset(patch: Partial<Effects>) {
        setFx({ ...DEFAULT_EFFECTS, ...patch });
    }

    /* ---------------- waveform ---------------- */

    const binCount = binPref || autoBinCount(realDuration);
    const rms = useMemo(() => sourceSamples ? computeRms(sourceSamples, binCount) : null, [sourceSamples, binCount]);
    const morse = useMemo(() => morseBins(morseText, binCount), [morseText, binCount]);

    const generated = useMemo<Uint8Array>(() => {
        if (waveTab === "real") return rms ? rmsToBins(rms, gain / 100) : new Uint8Array(binCount).fill(8);
        if (waveTab === "shape") return generateShape(shapeId, binCount, { amp: amp / 100, cycles, seed });
        return morse.bins;
    }, [waveTab, rms, gain, binCount, shapeId, amp, cycles, seed, morse]);

    // an edit belongs to the exact generated array it was painted on, so changing any setting drops it automatically
    const bins = edited && edited.base === generated ? edited.bins : generated;
    const isEdited = bins !== generated;
    const waveformB64 = useMemo(() => encodeWaveform(bins), [bins]);
    const previewWaveform = useDebounced(waveformB64, 160);
    const canUndo = history.current.some(h => h.base === generated);

    function applyEdit(next: Uint8Array, begin = true) {
        if (begin) {
            history.current.push({ base: generated, bins });
            if (history.current.length > 40) history.current.shift();
        }
        setEdited({ base: generated, bins: next });
        bump(v => v + 1);
    }

    function undo() {
        while (history.current.length) {
            const previous = history.current.pop()!;
            if (previous.base === generated) {
                setEdited(previous);
                bump(v => v + 1);
                return;
            }
        }
    }

    function resetEdits() {
        setEdited(null);
        history.current = [];
        bump(v => v + 1);
    }

    const tools = {
        invert: () => applyEdit(invertBins(bins)),
        reverse: () => applyEdit(reverseBins(bins)),
        smooth: () => applyEdit(smoothBins(bins, 1)),
        normalize: () => applyEdit(normalizeBins(bins)),
        jitter: () => applyEdit(jitterBins(bins)),
        mirror: () => applyEdit(mirrorBins(bins)),
        fadeIn: () => applyEdit(fadeBins(bins, "in")),
        fadeOut: () => applyEdit(fadeBins(bins, "out")),
        quantize: () => applyEdit(quantizeBins(bins, 5)),
        shiftLeft: () => applyEdit(shiftBins(bins, -Math.max(1, Math.round(bins.length / 20)))),
        shiftRight: () => applyEdit(shiftBins(bins, Math.max(1, Math.round(bins.length / 20)))),
    };

    async function borrowWaveform() {
        const file = await chooseFile("audio/*");
        if (!file) return;

        try {
            const probed = await probeDuration(file);
            if ((probed != null && probed > MAX_ANALYZE_SECONDS) || (probed == null && file.size > MAX_ANALYZE_BYTES)) {
                showToast({ text: "That file is too long to read the waveform from.", variant: "critical" });
                return;
            }

            const buffer = await decodeAudio(file);
            const channels: Float32Array[] = [];
            for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
            applyEdit(rmsToBins(computeRms(mixToMono(channels), bins.length)));
        } catch (e) {
            logger.error("Couldn't borrow the waveform", e);
            showToast({ text: "Couldn't read the waveform from that file.", variant: "critical" });
        }
    }

    async function savePreset(name: string) {
        try {
            setPresets(await addPreset(name, bins));
        } catch (e) {
            logger.error("Couldn't save preset", e);
            showToast({ text: "Couldn't save the preset.", variant: "critical" });
        }
    }

    async function deletePreset(id: string) {
        try {
            setPresets(await removePreset(id));
        } catch (e) {
            logger.error("Couldn't delete preset", e);
        }
    }

    function applyPreset(preset: WaveformPreset) {
        applyEdit(resampleBins(Uint8Array.from(preset.bins), bins.length));
    }

    /* ---------------- length & format ---------------- */

    const customSeconds = parseDuration(durText);
    const effectiveDuration = durMode === "custom" ? customSeconds : realDuration;

    const willConvert = !!blob && oggOpus === false && !!settings.store.autoConvert && convertible && ready;
    const showFormatWarning = !!blob && oggOpus === false && !willConvert && analysis.status !== "loading";
    // edits are applied a moment after the last change, don't let Send slip through that gap
    const editsPending = debouncedEdits !== editSpec;
    const canSend = !!blob && !busy && !recActive && !processing && !editsPending && analysis.status !== "loading" && effectiveDuration != null;

    /* ---------------- actions ---------------- */

    async function pickFile() {
        const file = await chooseFile("audio/*");
        if (file) setAudioBlob(file);
    }

    function dropFile(file: File | undefined) {
        if (!file || recActive) return;
        if (isAudioFile(file)) setAudioBlob(file);
        else showToast({ text: "That doesn't look like an audio file.", variant: "critical" });
    }

    async function send() {
        if (!blob || effectiveDuration == null || !canSend) return;

        try {
            let out: Blob = blob;
            let isOgg = oggOpus === true;

            if (processed || willConvert) {
                const samples = processed?.samples ?? (analysis.status === "ready" ? analysis.mono : null);
                if (!samples) throw new Error("No audio to encode");

                setBusy("Encoding...");
                try {
                    out = await encodeOggOpus(
                        samples,
                        SAMPLE_RATE,
                        Number(settings.store.convertBitrate) * 1000,
                        fraction => setBusy(`Encoding ${Math.round(fraction * 100)}%`)
                    );
                    isOgg = true;
                } catch (e) {
                    logger.error("Encoding failed", e);
                    if (processed) {
                        showToast({ text: "Couldn't encode the edited audio. Nothing was sent.", variant: "critical" });
                        setBusy(null);
                        return;
                    }
                    showToast({ text: "Couldn't convert to OggOpus, sending the original file.", variant: "critical" });
                }
            }

            if (durMode === "custom" && stamp && isOgg) {
                try {
                    out = await stampOggDuration(out, effectiveDuration);
                } catch (e) {
                    logger.error("Couldn't write the length into the file", e);
                    showToast({ text: "Couldn't write the length into the file, sending with the label only.", variant: "critical" });
                }
            }

            sendVoiceMessage({
                blob: out,
                waveform: waveformB64,
                duration: effectiveDuration,
                channelId,
                reportLength: durMode === "custom",
            });
            onClose();
            showToast({ text: "Now sending voice message... Please be patient", icon: ClockIcon, iconColor: "var(--text-default)" });
        } catch (e) {
            logger.error("Failed to send voice message", e);
            showToast({ text: "Failed to send voice message.", variant: "critical" });
            setBusy(null);
        }
    }

    return {
        panel, setPanel,
        // source
        blob, previewSrc, previewWaveform, analysis, ready, oggOpus, convertible, recorder, recActive, recError,
        busy, pickFile, dropFile,
        // audio edits
        trim, trimActive, setTrimRange, trimSilence, fx, patchFx, applyFxPreset, canEdit, fxAllowed, processing, processed,
        sourceSamples,
        // waveform
        waveTab, setWaveTab, shapeId, setShapeId, amp, setAmp, cycles, setCycles, seed, setSeed, gain, setGain,
        binPref, setBinPref, binCount, morseText, setMorseText, morse, brush, setBrush, bins, isEdited, canUndo,
        applyEdit, undo, resetEdits, tools, borrowWaveform, presets, savePreset, deletePreset, applyPreset,
        // length
        realDuration, durMode, setDurMode, durText, setDurText, stamp, setStamp, customSeconds, effectiveDuration,
        // send
        willConvert, showFormatWarning, canSend, send,
    };
}

export type Forge = ReturnType<typeof useForge>;

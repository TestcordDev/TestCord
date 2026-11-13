/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Card } from "@components/Card";
import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, useEffect, useRef } from "@webpack/common";

import { effectsActive } from "../lib/dsp";
import { PanelTab, useForge } from "../lib/useForge";
import { formatDuration } from "../lib/waveform";
import { cl } from "../shared";
import { LiveMeter } from "./LiveMeter";
import { AudioPanel } from "./panels/AudioPanel";
import { LengthPanel } from "./panels/LengthPanel";
import { WaveformPanel } from "./panels/WaveformPanel";
import { Btn, Seg } from "./ui";
import { VoicePreview } from "./VoicePreview";
import { WaveEditor } from "./WaveEditor";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toString().padStart(2, "0")}`;

/** Discord's modal is narrow. Widen it when we can, the layout falls back to one column when we can't. */
function useWidenDialog(ref: { current: HTMLElement | null; }) {
    useEffect(() => {
        const dialog = ref.current?.closest<HTMLElement>("[role=\"dialog\"]");
        if (!dialog) return;

        const previous = [dialog.style.width, dialog.style.maxWidth];
        dialog.style.width = "min(1000px, calc(100vw - 64px))";
        dialog.style.maxWidth = "none";

        return () => {
            dialog.style.width = previous[0];
            dialog.style.maxWidth = previous[1];
        };
    }, []);
}

interface WaveForgeModalProps {
    modalProps: RenderModalProps;
    channelId: string;
}

export function WaveForgeModal({ modalProps, channelId }: WaveForgeModalProps) {
    const forge = useForge(channelId, modalProps.onClose);
    const { recorder, recActive, analysis } = forge;
    const rootRef = useRef<HTMLDivElement>(null);
    useWidenDialog(rootRef);

    const summary: string[] = [];
    if (forge.effectiveDuration != null) summary.push(formatDuration(forge.effectiveDuration));
    summary.push(`${forge.bins.length} bars`);
    if (forge.blob) {
        if (forge.trimActive) summary.push("trimmed");
        if (forge.processed && effectsActive(forge.fx)) summary.push("voice effect");
        summary.push(forge.processed ? "re-encoded to OggOpus" : forge.willConvert ? "converted to OggOpus" : forge.oggOpus ? "OggOpus" : "original format");
    }

    return (
        <Modal
            {...modalProps}
            title="WaveForge"
            actions={[{
                text: forge.busy ?? "Send",
                variant: "primary",
                onClick: forge.send,
                disabled: !forge.canSend
            }]}
        >
            <ErrorBoundary>
                <div
                    ref={rootRef}
                    className={cl("root")}
                    onDrop={e => { e.preventDefault(); forge.dropFile(e.dataTransfer.files[0]); }}
                    onDragOver={e => e.preventDefault()}
                    onKeyDown={e => {
                        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                            e.preventDefault();
                            forge.send();
                        }
                    }}
                >
                    <div className={cl("layout")}>
                        {/* ---------------- left: source, preview, waveform ---------------- */}
                        <div className={cl("main")}>
                            <div className={cl("row")}>
                                {!recActive || recorder.state === "starting" ? (
                                    <Btn kind="record" disabled={recorder.state === "starting" || !!forge.busy} onClick={recorder.start}>
                                        <span className={cl("rec-dot")} />
                                        {recorder.state === "starting" ? "Starting..." : forge.blob ? "Record again" : "Record"}
                                    </Btn>
                                ) : (
                                    <>
                                        <Btn kind="stop" disabled={recorder.state === "processing"} onClick={recorder.stop}>Stop</Btn>
                                        {recorder.canPause && (
                                            <Btn disabled={recorder.state === "processing"} onClick={recorder.state === "paused" ? recorder.resume : recorder.pause}>
                                                {recorder.state === "paused" ? "Resume" : "Pause"}
                                            </Btn>
                                        )}
                                    </>
                                )}
                                <Btn disabled={recActive || !!forge.busy} onClick={forge.pickFile}>Upload file</Btn>
                                <span className={cl("hint")}>or drop an audio file here</span>
                            </div>

                            {forge.recError && <Paragraph className={cl("error")}>{forge.recError}</Paragraph>}

                            {recActive ? (
                                <div className={cl("stage", "stage-recording", recorder.state === "paused" && "stage-paused")}>
                                    <span className={cl("rec-indicator")} />
                                    <span className={cl("stage-time")}>{clock(recorder.elapsed)}</span>
                                    <LiveMeter levels={recorder.levels} active={recorder.state === "recording"} />
                                    <span className={cl("stage-label")}>
                                        {recorder.state === "paused" ? "Paused" : recorder.state === "processing" ? "Saving" : "Recording"}
                                    </span>
                                </div>
                            ) : forge.previewSrc ? (
                                <VoicePreview
                                    src={forge.previewSrc}
                                    waveform={forge.previewWaveform}
                                    durationSecs={forge.effectiveDuration ?? undefined}
                                />
                            ) : (
                                <div className={cl("stage", "stage-empty")}>
                                    Record, upload or drop an audio file. You can design the waveform first.
                                </div>
                            )}

                            <div className={cl("editor-block")}>
                                <div className={cl("editor-head")}>
                                    <span className={cl("group-title")}>Waveform</span>
                                    <span className={cl("group-aside")}>
                                        {forge.isEdited ? "Edited by hand" : analysis.status === "loading" ? "Analyzing..." : "Click and drag to paint"}
                                    </span>
                                </div>
                                <WaveEditor bins={forge.bins} onEdit={forge.applyEdit} brush={forge.brush} />
                            </div>

                            {analysis.status === "skipped" && (
                                <Card variant="warning" defaultPadding>
                                    <Paragraph>{analysis.reason} Pick a shape or paint the waveform instead. The audio is sent unchanged.</Paragraph>
                                </Card>
                            )}

                            {analysis.status === "error" && (
                                <Card variant="warning" defaultPadding>
                                    <Paragraph>Couldn't read this audio: {analysis.message}. You can still send it with a drawn waveform and a custom length.</Paragraph>
                                </Card>
                            )}

                            {forge.showFormatWarning && (
                                <Card variant="warning" defaultPadding>
                                    <Paragraph>
                                        Voice Messages have to be OggOpus to be playable on iOS. This file isn't, so it won't play on iOS.
                                        {" "}Turn on "Convert uploaded audio to OggOpus automatically" in the plugin settings to fix this for you.
                                    </Paragraph>
                                </Card>
                            )}

                            <div className={cl("summary")}>
                                {forge.effectiveDuration != null
                                    ? `Sends ${summary.join(", ")}`
                                    : forge.blob ? "Set a length to send." : "Nothing to send yet."}
                            </div>
                        </div>

                        {/* ---------------- right: tools ---------------- */}
                        <div className={cl("side")}>
                            <Seg<PanelTab>
                                value={forge.panel}
                                options={[["audio", "Audio"], ["waveform", "Waveform"], ["length", "Length"]] as const}
                                onChange={forge.setPanel}
                            />
                            <div className={cl("panel")}>
                                {forge.panel === "audio" && <AudioPanel forge={forge} />}
                                {forge.panel === "waveform" && <WaveformPanel forge={forge} />}
                                {forge.panel === "length" && <LengthPanel forge={forge} />}
                            </div>
                        </div>
                    </div>
                </div>
            </ErrorBoundary>
        </Modal>
    );
}

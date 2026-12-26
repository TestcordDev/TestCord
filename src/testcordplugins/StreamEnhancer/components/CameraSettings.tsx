/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import type { RenderModalProps, VideoDevice } from "@vencord/discord-types";
import { FluxDispatcher, MediaEngineStore, Modal, openModalLazy, Select, useEffect, useRef, useState, useStateFromStores } from "@webpack/common";
import type { CSSProperties } from "react";

import { SectionHeading, streamEnhancerSettings, useStreamEnhancerModalStyle } from "../settings";
import { Field, Segmented, Warn } from "./StreamSettings";

const ccl = classNameFactory("vc-stream-enhancer-camera-");
const MODAL_BODY_HEIGHT = 440;

interface Dvx { get(key: string): unknown; set(key: string, value: unknown): void; applyCamera(): void; }
// Older shells expose __dvx without get/set; treat that as no camera controls instead of crashing.
const dvx = () => {
    const api = (window as { __dvx?: Partial<Dvx>; }).__dvx;
    return typeof api?.get === "function" && typeof api.set === "function" && typeof api.applyCamera === "function" ? api as Dvx : undefined;
};

const presets = [
    { id: "720p60", label: "720p \u00b7 60fps", vW: 1280, vH: 720, vFps: 60, vbMin: 2500000, vbTarget: 6000000, vbMax: 12000000 },
    { id: "1080p30", label: "1080p \u00b7 30fps", vW: 1920, vH: 1080, vFps: 30, vbMin: 4000000, vbTarget: 8000000, vbMax: 16000000 },
    { id: "1080p60", label: "1080p \u00b7 60fps", vW: 1920, vH: 1080, vFps: 60, vbMin: 2000000, vbTarget: 8000000, vbMax: 12000000 },
    { id: "1440p30", label: "1440p \u00b7 30fps", vW: 2560, vH: 1440, vFps: 30, vbMin: 8000000, vbTarget: 16000000, vbMax: 40000000 },
    { id: "1440p60", label: "1440p \u00b7 60fps", vW: 2560, vH: 1440, vFps: 60, vbMin: 10000000, vbTarget: 20000000, vbMax: 40000000 },
    { id: "1080p120", label: "1080p \u00b7 120fps", vW: 1920, vH: 1080, vFps: 120, vbMin: 10000000, vbTarget: 20000000, vbMax: 40000000 },
    { id: "2160p60", label: "4K \u00b7 60fps", vW: 3840, vH: 2160, vFps: 60, vbMin: 20000000, vbTarget: 40000000, vbMax: 80000000 }
] as const;
const presetChoices = presets.map(p => ({ value: p.id, label: p.label }));

function CameraModalIcon({ style, className }: { style?: CSSProperties; className?: string; }) {
    return (
        <svg style={style} className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="6" width="14" height="12" rx="2.5" stroke="currentColor" strokeWidth="2" />
            <path d="M16 10.5L22 7V17L16 13.5V10.5Z" fill="currentColor" />
        </svg>
    );
}

// The preview's on/off is a plugin setting, so it stays as left across openings and restarts.
function Preview({ deviceId, deviceName }: { deviceId: string; deviceName?: string; }) {
    const video = useRef<HTMLVideoElement>(null);
    const { cameraPreview: on, noMirroredCamera } = streamEnhancerSettings.use(["cameraPreview", "noMirroredCamera"]);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (!on) return;
        let stream: MediaStream | undefined;
        let live = true;
        setFailed(false);
        const stripUsbId = (label: string) => label.replace(/\s+\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "");
        (async () => {
            let webId: string | undefined;
            if (deviceId && deviceId !== "default") {
                const webDevices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
                const matched = webDevices.find(d => d.deviceId === deviceId)
                    ?? (deviceName ? webDevices.find(d => d.label === deviceName || stripUsbId(d.label) === deviceName) : undefined);
                webId = matched?.deviceId;
            }
            const s = await navigator.mediaDevices.getUserMedia({ video: webId ? { deviceId: { exact: webId } } : true, audio: false });
            if (!live) return s.getTracks().forEach(t => t.stop());
            stream = s;
            if (video.current) video.current.srcObject = s;
        })().catch(() => { if (live) setFailed(true); });
        return () => { live = false; stream?.getTracks().forEach(t => t.stop()); };
    }, [on, deviceId, deviceName]);

    return (
        <>
            <div className={ccl("preview", !noMirroredCamera && "preview-mirror")}>
                {on && !failed ? <video ref={video} autoPlay muted playsInline /> : <span>{failed ? "The camera could not be opened." : "Preview is off."}</span>}
            </div>
            <FormSwitch
                title="Camera Preview"
                description="Show a live preview of your selected camera inside Video Settings."
                value={on}
                onChange={v => { streamEnhancerSettings.store.cameraPreview = v; }}
            />
        </>
    );
}

const CameraSettings = ErrorBoundary.wrap(function CameraSettings({ modalProps }: { modalProps: RenderModalProps; }) {
    useStreamEnhancerModalStyle();
    const [, redraw] = useState(0);
    const { noMirroredCamera } = streamEnhancerSettings.use(["noMirroredCamera"]);
    const deviceMap = useStateFromStores([MediaEngineStore], () => MediaEngineStore.getVideoDevices());
    const devices = Object.values(deviceMap ?? {}) as VideoDevice[];
    const current = useStateFromStores([MediaEngineStore], () => MediaEngineStore.getVideoDeviceId() as string);
    const api = dvx();
    const unlocked = !!api?.get("videoHD");
    const active = presets.find(p => api?.get("vW") === p.vW && api?.get("vH") === p.vH && api?.get("vFps") === p.vFps)?.id;

    const change = (apply: () => void) => {
        apply();
        api?.applyCamera();
        redraw(n => n + 1);
    };
    const toggle = () => change(() => {
        api?.set("videoHD", !unlocked);
        api?.set("videoHDUserSet", true);
    });
    const pick = (id: typeof presets[number]["id"]) => change(() => {
        const p = presets.find(x => x.id === id);
        if (p) for (const key of ["vW", "vH", "vFps", "vbMin", "vbTarget", "vbMax"] as const) api?.set(key, p[key]);
    });

    const resetDefaults = () => {
        streamEnhancerSettings.store.cameraPreview = false;
        streamEnhancerSettings.store.noMirroredCamera = false;
        if (api) {
            api.set("videoHD", false);
            api.set("videoHDUserSet", false);
            api.applyCamera();
            redraw(n => n + 1);
        }
    };

    return (
        <Modal
            title={
                <Flex gap={12} alignItems="center" style={{ width: "100%" }}>
                    <div style={{
                        display: "flex", alignItems: "center", justifyContent: "center",
                        width: "40px", height: "40px", borderRadius: "12px",
                        background: "linear-gradient(160deg, color-mix(in srgb, var(--brand-experiment, var(--background-brand)) 100%, white 12%), var(--brand-experiment, var(--background-brand)))",
                        color: "white",
                        flexShrink: 0,
                    }}>
                        <CameraModalIcon />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <BaseText size="lg" weight="semibold" color="text-strong" tag="h1">
                            Video Settings
                        </BaseText>
                        <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px", marginTop: "2px" }}>
                            {api
                                ? "Configure camera device, live preview, mirroring, and HD capture presets."
                                : "Configure camera device, live preview, and mirroring."}
                        </Paragraph>
                    </div>
                </Flex>
            }
            actionBarInput={
                <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center" }}>
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={resetDefaults}
                    >
                        Reset to Defaults
                    </Button>
                    <Button
                        variant="secondary"
                        style={{ backgroundColor: "#174b71", color: "#fff" }}
                        onClick={() => modalProps.onClose()}
                    >
                        Done
                    </Button>
                </div>
            }
            {...modalProps}
            size="lg"
        >
            <div className="vc-se-modal-root deracul-scrollbar" style={{ height: `${MODAL_BODY_HEIGHT}px`, overflowY: "auto", paddingRight: "4px" }}>
                <Flex flexDirection="column" gap={16}>
                    <SectionHeading>Camera Device</SectionHeading>
                    <Card variant="primary">
                        <Flex flexDirection="column" gap={12}>
                            <Field title="Camera">
                                <Select
                                    options={devices.map(d => ({ label: d.name, value: d.id }))}
                                    placeholder="No cameras found"
                                    isDisabled={!devices.length}
                                    isSelected={v => v === current}
                                    select={id => FluxDispatcher.dispatch({ type: "MEDIA_ENGINE_SET_VIDEO_DEVICE", id })}
                                    serialize={v => v}
                                    closeOnSelect={true}
                                />
                            </Field>
                            <Preview deviceId={current} deviceName={devices.find(d => d.id === current)?.name} />
                            <FormSwitch
                                title="No Mirrored Camera"
                                description="Shows your own camera the way others see it instead of as a mirror image."
                                value={noMirroredCamera}
                                onChange={v => { streamEnhancerSettings.store.noMirroredCamera = v; }}
                                hideBorder
                            />
                        </Flex>
                    </Card>

                    {api && (
                        <>
                            <SectionHeading>Advanced Camera Controls</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch
                                        title="Unlocked Camera"
                                        description="Removes Discord's 720p limit."
                                        value={unlocked}
                                        onChange={toggle}
                                    />
                                    <Warn title="Unlocked camera.">
                                        Resolution is negotiated up to the preset below. Your camera and connection decide the real result, and more cameras on a call cost more CPU and GPU.
                                    </Warn>
                                    <Field title="Quality Preset">
                                        <Segmented label="Quality preset" choices={presetChoices} value={active} disabled={!unlocked} onChange={pick} />
                                        {!unlocked && <Paragraph style={{ color: "var(--text-muted)", fontSize: "12px" }}>Turn on Unlocked Camera to choose a preset.</Paragraph>}
                                    </Field>
                                </Flex>
                            </Card>
                        </>
                    )}
                </Flex>
            </div>
        </Modal>
    );
});

export const openCameraSettings = () => openModalLazy(async () => props => <CameraSettings modalProps={props} />);

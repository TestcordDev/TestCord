/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Divider } from "@components/Divider";
import ErrorBoundary from "@components/ErrorBoundary";
import { ErrorCard } from "@components/ErrorCard";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Paragraph } from "@components/Paragraph";
import { Switch } from "@components/Switch";
import { classNameFactory } from "@utils/css";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModalLazy, Select, Slider, TextInput, useEffect, useRef, useState } from "@webpack/common";
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from "react";

import { badgeFpsPresets, badgeResolutionPresets, maxBadgeFps, maxBadgeHeight, sanitizeBadgeVisibility } from "../badge";
import { applyLive, frameRates, heavyNote, isHeavy, loadSaved, type Mode, modeFor, modes, resolutions, type Saved } from "../quality";
import {
    applyStreamPreset,
    badgeVisibilityOptions,
    chooseCustomPreviewFile,
    clearChosenPreviewFile,
    defaultStreamEnhancerConfig,
    forceRefreshStreamPreview,
    getActiveConflicts,
    getActiveStreamPreset,
    getSupportedStreamCodec,
    isStreamCodecAvailable,
    normalizeConfig,
    NumberEditor,
    type PickerTab,
    pickerTabs,
    PreviewUrlEditor,
    refreshAvailableVideoCodecs,
    SectionHeading,
    type StreamCodec,
    type StreamEnhancerConfig,
    streamEnhancerSettings,
    streamPresetButtons,
    streamResolutionOptions,
    syncCurrentGoLiveSource,
    syncCustomPreviewForKey,
    useStreamEnhancerModalStyle
} from "../settings";
import { sharePanBlocker } from "../shareCapture";
import { badgeSize, choiceAt, nearestChoice, showChoiceLabel } from "../slider";
import { StreamAudioRoutingPanel } from "./StreamAudioRoutingPanel";

const cl = classNameFactory("vc-stream-enhancer-share-");
const MODAL_BODY_HEIGHT = 440;

type StreamTab = "quality" | "audio" | "badge" | "preview" | "general";

function StreamEnhancerModalIcon({ style, className }: { style?: CSSProperties; className?: string; }) {
    return (
        <svg style={style} className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="4" width="20" height="13" rx="2.5" stroke="currentColor" strokeWidth="2" />
            <path d="M10 8.5L15 10.5L10 12.5V8.5Z" fill="currentColor" />
            <path d="M7 20H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

function TabQualityIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4" width="18" height="12" rx="2" stroke="currentColor" strokeWidth="2" />
            <path d="M8 20h8M12 16v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

function TabAudioIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M11 5L6 9H2v6h4l5 4V5Z" fill="currentColor" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

function TabBadgeIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="6" width="18" height="12" rx="3" stroke="currentColor" strokeWidth="2" />
            <path d="M7 10v4M7 12h3M10 10v4M14 10h2.5a1.5 1.5 0 0 1 1.5 1.5v1a1.5 1.5 0 0 1-1.5 1.5H14v-4Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function TabPreviewIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3" stroke="currentColor" strokeWidth="2" />
            <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" />
            <path d="M21 15l-5-5L5 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
}

function TabGeneralIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M4 4h7v7H4V4zm0 9h7v7H4v-7zm9-9h7v7h-7V4zm0 9h7v7h-7v-7z" fill="currentColor" />
        </svg>
    );
}

const TAB_ICONS: Record<StreamTab, () => ReactElement> = {
    quality: TabQualityIcon,
    audio: TabAudioIcon,
    badge: TabBadgeIcon,
    preview: TabPreviewIcon,
    general: TabGeneralIcon,
};

export function StatusPill({ tone, children }: { tone: "good" | "warn"; children: ReactNode; }) {
    const isWarn = tone === "warn";
    return (
        <span style={{
            display: "inline-flex",
            alignItems: "center",
            padding: "2px 8px",
            borderRadius: "999px",
            fontSize: "11px",
            fontWeight: 600,
            background: isWarn
                ? "color-mix(in srgb, var(--status-warning, #f0b232) 16%, transparent)"
                : "color-mix(in srgb, var(--status-positive, #23a55a) 16%, transparent)",
            border: isWarn
                ? "1px solid color-mix(in srgb, var(--status-warning, #f0b232) 40%, transparent)"
                : "1px solid color-mix(in srgb, var(--status-positive, #23a55a) 40%, transparent)",
            color: isWarn ? "var(--status-warning, #f0b232)" : "var(--status-positive, #23a55a)",
        }}>
            {children}
        </span>
    );
}

export function useAudioInputs() {
    const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
    useEffect(() => {
        let live = true;
        navigator.mediaDevices.enumerateDevices()
            .then(d => live && setInputs(d.filter(x => x.kind === "audioinput" && x.deviceId && x.deviceId !== "default" && x.deviceId !== "communications")))
            .catch(() => { });
        return () => { live = false; };
    }, []);
    return inputs;
}

// A labelled row with the same pill switch the plugin list uses; the whole row toggles it.
export function ToggleRow({ label, checked, onChange, disabled, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string; }) {
    return (
        <label className={cl("toggle", disabled && "toggle-off")} title={title}>
            <span>{label}</span>
            <Switch checked={checked} onChange={onChange} disabled={disabled} />
        </label>
    );
}

// Warning callout styled to fit PanelLayout cards.
export function Warn({ title, children }: { title: string; children: ReactNode; }) {
    return (
        <div className={cl("warn")} role="note">
            <span aria-hidden="true">{"\u26a0\ufe0f "}</span><b>{title}</b> {children}
        </div>
    );
}

// Field wrapper styled like PanelLayout's Dropdown/SliderRow headers.
export function Field({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode; }) {
    return (
        <Flex flexDirection="column" gap={8} style={{ width: "100%" }}>
            <Flex justifyContent="space-between" alignItems="center">
                <BaseText size="md" weight="medium" color="text-default">{title}</BaseText>
                {side}
            </Flex>
            {children}
        </Flex>
    );
}

export interface Choice<T> { value: T; label: string; note?: string; }

// Segmented pill selector styled with PanelLayout's brand-experiment accent.
export function Segmented<T extends string | number>({ label, choices, value, onChange, disabled }: {
    label: string;
    choices: ReadonlyArray<Choice<T>>;
    value: T | undefined;
    onChange: (value: T) => void;
    disabled?: boolean;
}) {
    return (
        <div className={cl("seg")} role="radiogroup" aria-label={label}>
            {choices.map(c => {
                const active = c.value === value;
                return (
                    <button
                        key={String(c.value)}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={disabled}
                        className={cl("seg-item", active && "seg-on")}
                        onClick={() => onChange(c.value)}
                    >
                        <span>{c.label}</span>
                        {c.note && <span className={cl("seg-note")}>{c.note}</span>}
                    </button>
                );
            })}
        </div>
    );
}

// Pan positions in percent, 5% apart like the voice card's pan; the slider snaps to them, so the middle is exact centre.
const panChoices = Array.from({ length: 41 }, (_, i) => i * 5 - 100);
const panText = (pct: number) => !pct ? "Center" : pct < 0 ? `L ${-pct}` : `R ${pct}`;

function PanRow({ pan, set, muted }: { pan: number; set: (pan: number) => void; muted: boolean; }) {
    const [resets, setResets] = useState(0);
    const blocked = sharePanBlocker();
    const pct = Math.round(pan * 100);
    const lastPctRef = useRef(pct);
    const revRef = useRef(0);
    if (pct !== lastPctRef.current) {
        lastPctRef.current = pct;
        revRef.current += 1;
    }
    return (
        <Field title={`Pan: ${panText(pct)}`} side={blocked ? <StatusPill tone="warn">Off</StatusPill> : <StatusPill tone="good">Stereo on</StatusPill>}>
            <div onDoubleClick={() => { if (blocked || muted) return; lastPctRef.current = 0; set(0); setResets(n => n + 1); }}>
                <Slider
                    key={`${resets}-${revRef.current}`}
                    disabled={!!blocked || muted}
                    minValue={0}
                    maxValue={panChoices.length - 1}
                    markers={panChoices.map((_, i) => i)}
                    initialValue={nearestChoice(pct, panChoices)}
                    keyboardStep={1}
                    stickToMarkers={true}
                    onValueChange={i => {
                        const nextPct = choiceAt(i, panChoices);
                        lastPctRef.current = nextPct;
                        set(nextPct / 100);
                    }}
                    onMarkerRender={i => <span className="vc-stream-enhancer-slider-marker">{showChoiceLabel(i, panChoices.length) ? panText(choiceAt(i, panChoices)) : ""}</span>}
                    onValueRender={i => panText(choiceAt(i, panChoices))}
                />
            </div>
            {blocked && <Paragraph style={{ color: "var(--text-muted)", fontSize: "12px" }}>{blocked}</Paragraph>}
            <Warn title="Pan needs Stereo.">It only works while Stereo is on in audio settings. Without it, stream sound is sent in mono.</Warn>
        </Field>
    );
}

function AudioSource({ value, inputs, disabled, onChange }: { value: string; inputs: MediaDeviceInfo[]; disabled: boolean; onChange: (id: string) => void; }) {
    const rows: Array<{ id: string; label: string; note?: string; }> = [
        { id: "default", label: "Default", note: "Application or screen audio" },
        ...inputs.map(i => ({ id: i.deviceId, label: i.label || "Input device" }))
    ];
    if (inputs.length && !rows.some(r => r.id === value)) rows.push({ id: value, label: "Saved input", note: "Not connected" });
    return (
        <div className={cl("radios")} role="radiogroup" aria-label="Audio source">
            {rows.map(r => (
                <button key={r.id} type="button" role="radio" aria-checked={value === r.id} disabled={disabled}
                    className={cl("row", value === r.id && "row-on")} onClick={() => onChange(r.id)}>
                    <span className={cl("radio")} /><span>{r.label}</span>{r.note && <span className={cl("note")}>{r.note}</span>}
                </button>
            ))}
        </div>
    );
}

const modeChoices: Array<Choice<Mode>> = [
    ...(Object.keys(modes) as Array<keyof typeof modes>).map(k => ({ value: k, label: modes[k].label, note: modes[k].note })),
    { value: "custom", label: "Custom" }
];
const resolutionChoices = resolutions.map(r => ({ value: r.height, label: r.label }));
const fpsChoices = frameRates.map(f => ({ value: f, label: `${f} FPS` }));
const codecChoices: ReadonlyArray<Choice<StreamCodec>> = [
    { value: "auto", label: "AUTO" },
    { value: "av1", label: "AV1" },
    { value: "vp9", label: "VP9" },
    { value: "h264", label: "H264" },
];
const bitrateMarkers = [2500, 6000, 9000, 12000, 18000, 24000, 42000, 50000, 70000, 110000];

// Stream mode, resolution, frame rate and sound, reusable in panels.
export function QualityPanel({ opts, set, inputs }: { opts: Saved; set: (next: Partial<Saved>) => void; inputs: MediaDeviceInfo[]; }) {
    const mode = modeFor(opts.height, opts.fps);
    const pickMode = (m: Mode) => {
        if (m !== "custom") set({ height: modes[m].height, fps: modes[m].fps });
        else if (mode !== "custom") set({ height: 1080, fps: 30 });
    };

    return (
        <Flex flexDirection="column" gap={16}>
            <SectionHeading>Quality</SectionHeading>
            <Card variant="primary">
                <Flex flexDirection="column" gap={12}>
                    <Field title="Stream Mode">
                        <Segmented label="Stream mode" choices={modeChoices} value={mode} onChange={pickMode} />
                    </Field>
                    <Field title="Screen Resolution">
                        <Segmented label="Screen resolution" choices={resolutionChoices} value={opts.height} onChange={height => set({ height })} />
                    </Field>
                    <Field title="Frame Rate" side={isHeavy(opts.height, opts.fps) && <StatusPill tone="warn">Heavy</StatusPill>}>
                        <Segmented label="Frame rate" choices={fpsChoices} value={opts.fps} onChange={fps => set({ fps })} />
                    </Field>
                    <Warn title="Heavy settings.">{heavyNote}</Warn>
                </Flex>
            </Card>
            <SectionHeading>Sound</SectionHeading>
            <Card variant="primary">
                <Flex flexDirection="column" gap={12}>
                    <FormSwitch title="Mute Stream Audio" value={opts.mute} onChange={mute => set({ mute })} />
                    <Field title="Audio Source">
                        <AudioSource value={opts.audio} inputs={inputs} disabled={opts.mute} onChange={audio => set({ audio })} />
                    </Field>
                    <PanRow pan={opts.pan} set={pan => set({ pan })} muted={opts.mute} />
                </Flex>
            </Card>
        </Flex>
    );
}

const streamTabId = (t: StreamTab) => `vc-stream-enhancer-settings-tab-${t}`;

const StreamSettings = ErrorBoundary.wrap(function StreamSettings({ modalProps }: { modalProps: RenderModalProps; }) {
    useStreamEnhancerModalStyle();
    const [tab, setTab] = useState<StreamTab>("quality");
    const [opts, setOpts] = useState<Saved>(loadSaved);
    const tabRefs = useRef<Array<HTMLDivElement | null>>([]);
    const inputs = useAudioInputs();
    const { showPanelButton, pickerTab, shareInstant, config } = streamEnhancerSettings.use(["showPanelButton", "pickerTab", "shareInstant", "config"]);
    const normalized = normalizeConfig(config);
    const conflicts = getActiveConflicts();
    const activePreset = getActiveStreamPreset(normalized);
    const [availableCodecs, setAvailableCodecs] = useState<Record<StreamCodec, boolean>>({
        auto: true,
        av1: false,
        vp9: false,
        h264: true
    });

    useEffect(() => {
        void refreshAvailableVideoCodecs().then(() => {
            setAvailableCodecs({
                auto: true,
                av1: isStreamCodecAvailable("av1"),
                vp9: isStreamCodecAvailable("vp9"),
                h264: true
            });
        });
    }, []);

    // Changes here apply to a running stream right away and become the defaults for the next one.
    const set = (next: Partial<Saved>) => {
        setOpts(o => ({ ...o, ...next }));
        applyLive(next);
    };

    const syncSavedFromConfig = (nextCfg: StreamEnhancerConfig) => {
        const hasResolution = resolutions.some(r => r.height === nextCfg.streamHeight);
        const nextHeight = hasResolution ? nextCfg.streamHeight : opts.height;
        if (hasResolution) {
            streamEnhancerSettings.store.shareHeight = nextCfg.streamHeight;
        }
        setOpts(o => ({
            ...o,
            height: nextHeight,
            fps: nextCfg.streamMaxFps
        }));
    };

    const setCfg = <K extends keyof StreamEnhancerConfig>(key: K, next: StreamEnhancerConfig[K]) => {
        const updated = normalizeConfig({ ...normalized, [key]: next });
        streamEnhancerSettings.store.config = updated;
        syncCustomPreviewForKey(key);
        if (key === "streamCodec") {
            syncCurrentGoLiveSource(updated);
        }
    };

    const updateConfig = (next: Partial<StreamEnhancerConfig>) => {
        const updated = normalizeConfig({ ...normalized, ...next });
        streamEnhancerSettings.store.config = updated;
        for (const key of Object.keys(next)) syncCustomPreviewForKey(key);
        if ("streamHeight" in next || "streamMaxFps" in next) {
            syncSavedFromConfig(updated);
        }
        if ("streamCodec" in next || "streamHeight" in next || "streamMaxFps" in next) {
            syncCurrentGoLiveSource(updated);
        }
    };

    const resetDefaults = () => {
        streamEnhancerSettings.store.config = normalizeConfig(defaultStreamEnhancerConfig);
        streamEnhancerSettings.store.showPanelButton = true;
        streamEnhancerSettings.store.pickerTab = "apps";
        streamEnhancerSettings.store.shareInstant = true;
        const resetSaved: Saved = {
            height: 1080,
            fps: 60,
            mute: false,
            audio: "default",
            pan: 0
        };
        setOpts(resetSaved);
        applyLive(resetSaved);
    };

    const mode = modeFor(opts.height, opts.fps);
    const pickMode = (m: Mode) => {
        if (m !== "custom") set({ height: modes[m].height, fps: modes[m].fps });
        else if (mode !== "custom") set({ height: 1080, fps: 30 });
    };

    const selectedResolution = `${normalized.streamWidth} x ${normalized.streamHeight}`;
    const resolutionOptions = streamResolutionOptions.some(option => option.value === selectedResolution)
        ? streamResolutionOptions
        : [{ label: selectedResolution, value: selectedResolution }, ...streamResolutionOptions];

    const tabsList: { id: StreamTab; label: string; }[] = [
        { id: "quality", label: "Quality" },
        { id: "audio", label: "Sound" },
        { id: "badge", label: "Badge" },
        { id: "preview", label: "Preview" },
        { id: "general", label: "Picker & Viewer" },
    ];
    const selectedTabIndex = tabsList.findIndex(t => t.id === tab);

    const onTabKeyDown = (e: KeyboardEvent) => {
        const last = tabsList.length - 1;
        const next = {
            ArrowRight: selectedTabIndex === last ? 0 : selectedTabIndex + 1,
            ArrowLeft: selectedTabIndex === 0 ? last : selectedTabIndex - 1,
            Home: 0,
            End: last
        }[e.key];
        if (next == null) return;
        e.preventDefault();
        setTab(tabsList[next].id);
        tabRefs.current[next]?.focus();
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
                        <StreamEnhancerModalIcon />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <BaseText size="lg" weight="semibold" color="text-strong" tag="h1">
                            Stream Enhancer
                        </BaseText>
                        <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px", marginTop: "2px" }}>
                            Customize stream quality, audio routing, spoofed badges, previews, and viewer controls.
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
            size="xl"
        >
            <div className="vc-se-modal-root">
                <div
                    role="tablist"
                    aria-label="Stream Enhancer sections"
                    onKeyDown={onTabKeyDown}
                    className="vc-se-subtab-bar"
                >
                    {tabsList.map((t, i) => {
                        const Icon = TAB_ICONS[t.id];
                        const active = tab === t.id;
                        return (
                            <div
                                key={t.id}
                                ref={el => { tabRefs.current[i] = el; }}
                                id={streamTabId(t.id)}
                                role="tab"
                                aria-selected={active}
                                aria-controls="vc-stream-enhancer-settings-panel"
                                tabIndex={active ? 0 : -1}
                                onClick={() => setTab(t.id)}
                                className={`vc-pl-subtab vc-se-subtab ${active ? "active" : ""}`}
                            >
                                <span style={{ display: "flex", color: active ? "var(--brand-experiment, var(--background-brand))" : "var(--text-muted)", transition: "color 0.15s ease" }}>
                                    <Icon />
                                </span>
                                <BaseText size="md" weight="medium" color={active ? "text-strong" : "text-muted"}>
                                    {t.label}
                                </BaseText>
                            </div>
                        );
                    })}
                </div>

                <div
                    id="vc-stream-enhancer-settings-panel"
                    role="tabpanel"
                    aria-labelledby={streamTabId(tab)}
                    className="deracul-scrollbar"
                    style={{ height: `${MODAL_BODY_HEIGHT}px`, overflowY: "auto", paddingRight: "4px" }}
                >
                    <Flex flexDirection="column" gap={16}>
                        {conflicts.length > 0 && (
                            <ErrorCard>
                                StreamEnhancer replaces Discord's normal stream pipeline. Keep other stream tuning plugins off and restart Discord after changing them.
                                {` Active conflicts: ${conflicts.join(", ")}.`}
                            </ErrorCard>
                        )}

                        {tab === "quality" && <>
                            <SectionHeading>Stream Mode & Capture</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <Field title="Stream Mode">
                                        <Segmented label="Stream mode" choices={modeChoices} value={mode} onChange={pickMode} />
                                    </Field>
                                    <Field title="Screen Resolution">
                                        <Segmented label="Screen resolution" choices={resolutionChoices} value={opts.height} onChange={height => set({ height })} />
                                    </Field>
                                    <Field title="Frame Rate" side={isHeavy(opts.height, opts.fps) && <StatusPill tone="warn">Heavy</StatusPill>}>
                                        <Segmented label="Frame rate" choices={fpsChoices} value={opts.fps} onChange={fps => set({ fps })} />
                                    </Field>
                                    <Warn title="Heavy settings.">{heavyNote}</Warn>
                                </Flex>
                            </Card>

                            <SectionHeading>Stream Engine & Encoding</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch
                                        title="Override FPS and Resolution"
                                        description="Overrides Discord's stock capture and encode resolution/FPS limits with your configured values."
                                        value={normalized.streamTweaksEnabled}
                                        onChange={v => setCfg("streamTweaksEnabled", v)}
                                    />
                                    <Field title="Quality Presets">
                                        <Segmented
                                            label="Quality presets"
                                            choices={streamPresetButtons.map(([preset, label]) => ({ value: preset, label }))}
                                            value={activePreset ?? undefined}
                                            onChange={preset => {
                                                const nextCfg = applyStreamPreset(normalized, preset);
                                                streamEnhancerSettings.store.config = nextCfg;
                                                syncSavedFromConfig(nextCfg);
                                                syncCurrentGoLiveSource(nextCfg);
                                            }}
                                        />
                                    </Field>
                                    <Field title="Custom Resolution Override">
                                        <Select
                                            options={resolutionOptions}
                                            isSelected={value => value === selectedResolution}
                                            select={value => {
                                                const [width, height] = String(value).split(" x ").map(Number);
                                                if (!Number.isFinite(width) || !Number.isFinite(height)) return;
                                                updateConfig({ streamWidth: width, streamHeight: height });
                                            }}
                                            serialize={value => String(value)}
                                            closeOnSelect={true}
                                        />
                                    </Field>
                                    <Field title="Preferred Video Codec">
                                        <Segmented<StreamCodec>
                                            label="Preferred video codec"
                                            choices={codecChoices.filter(c => availableCodecs[c.value])}
                                            value={normalized.streamCodec as StreamCodec}
                                            onChange={codec => setCfg("streamCodec", getSupportedStreamCodec(codec))}
                                        />
                                    </Field>
                                    <NumberEditor
                                        label="Target Video Bitrate"
                                        value={normalized.streamVideoBitrateKbps}
                                        min={250}
                                        max={120000}
                                        markers={bitrateMarkers}
                                        markerFormatter={v => `${Math.round(v / 1000)} Mbps`}
                                        onChange={v => setCfg("streamVideoBitrateKbps", v)}
                                    />
                                    <NumberEditor
                                        label="Minimum Video Bitrate"
                                        value={normalized.streamMinVideoBitrateKbps}
                                        min={250}
                                        max={120000}
                                        markers={bitrateMarkers}
                                        markerFormatter={v => `${Math.round(v / 1000)} Mbps`}
                                        onChange={v => setCfg("streamMinVideoBitrateKbps", v)}
                                    />
                                    <NumberEditor
                                        label="Resolution Scale"
                                        value={normalized.streamScalePercent}
                                        min={50}
                                        max={400}
                                        markers={[50, 75, 100, 125, 150, 200, 250, 300, 400]}
                                        markerFormatter={v => `${v}%`}
                                        onChange={v => setCfg("streamScalePercent", v)}
                                    />
                                    <FormSwitch
                                        title="HDR Go Live Experiment"
                                        description="Forces Discord's HDR Go Live capture experiment on."
                                        value={normalized.streamHdrExperimentEnabled}
                                        onChange={v => setCfg("streamHdrExperimentEnabled", v)}
                                    />
                                    <FormSwitch
                                        title="HDR Capture Mode"
                                        description="Enables HDR capture mode when supported by your display and capture source."
                                        value={normalized.streamHdrCaptureMode}
                                        onChange={v => setCfg("streamHdrCaptureMode", v)}
                                        hideBorder
                                    />
                                </Flex>
                            </Card>
                        </>}

                        {tab === "audio" && <>
                            <SectionHeading>Stream Audio</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch
                                        title="Mute Stream Audio"
                                        description="Mutes outgoing desktop or application audio while screen sharing."
                                        value={opts.mute}
                                        onChange={mute => set({ mute })}
                                    />
                                    <Field title="Audio Source">
                                        <AudioSource value={opts.audio} inputs={inputs} disabled={opts.mute} onChange={audio => set({ audio })} />
                                    </Field>
                                    <PanRow pan={opts.pan} set={pan => set({ pan })} muted={opts.mute} />
                                    <StreamAudioRoutingPanel />
                                </Flex>
                            </Card>
                        </>}

                        {tab === "badge" && <>
                            <SectionHeading>Spoofed Stream Badge</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <Field title="Badge Visibility">
                                        <Select
                                            options={badgeVisibilityOptions}
                                            select={option => setCfg("badgeVisibility", sanitizeBadgeVisibility(option))}
                                            isSelected={option => option === normalized.badgeVisibility}
                                            serialize={option => String(option)}
                                            closeOnSelect={true}
                                        />
                                    </Field>
                                    <FormSwitch
                                        value={normalized.spoofBadgeEnabled}
                                        onChange={value => setCfg("spoofBadgeEnabled", value)}
                                        title="Show Spoofed Resolution and FPS"
                                        description="Changes your screen-share badge for you and viewers. Actual capture quality, bitrate, and camera settings stay the same. Start a new screen share after changing these values to update viewers."
                                    />
                                    <NumberEditor
                                        label="Badge Resolution"
                                        value={normalized.spoofBadgeHeight}
                                        min={144}
                                        max={maxBadgeHeight}
                                        markers={badgeResolutionPresets}
                                        markerFormatter={next => `${next}p`}
                                        onChange={next => {
                                            streamEnhancerSettings.store.config = normalizeConfig({ ...normalized, ...badgeSize(next) });
                                        }}
                                    />
                                    <NumberEditor
                                        label="Badge FPS"
                                        value={normalized.spoofBadgeFps}
                                        min={1}
                                        max={maxBadgeFps}
                                        markers={badgeFpsPresets}
                                        onChange={next => setCfg("spoofBadgeFps", next)}
                                    />
                                </Flex>
                            </Card>
                        </>}

                        {tab === "preview" && <>
                            <SectionHeading>Preview Appearance</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch value={normalized.previewTweaksEnabled} onChange={value => setCfg("previewTweaksEnabled", value)} title="Enable Stream Preview Tweaks" />
                                    <FormSwitch value={normalized.previewStretchFill} onChange={value => setCfg("previewStretchFill", value)} title="Stretch Custom Preview to Fill" />
                                    <FormSwitch value={normalized.previewFlipX} onChange={value => setCfg("previewFlipX", value)} title="Flip Custom Preview Horizontally" />
                                    <FormSwitch value={normalized.previewFlipY} onChange={value => setCfg("previewFlipY", value)} title="Flip Custom Preview Vertically" />
                                    <NumberEditor label="Preview Scale" value={normalized.previewScalePercent} min={80} max={160} markers={[80, 90, 100, 110, 120, 140, 160]} markerFormatter={v => `${v}%`} onChange={next => setCfg("previewScalePercent", next)} />
                                    <NumberEditor label="Preview Saturation" value={normalized.previewSaturationPercent} min={50} max={200} markers={[50, 75, 100, 125, 150, 175, 200]} markerFormatter={v => `${v}%`} onChange={next => setCfg("previewSaturationPercent", next)} />
                                    <NumberEditor label="Preview Contrast" value={normalized.previewContrastPercent} min={50} max={200} markers={[50, 75, 100, 125, 150, 175, 200]} markerFormatter={v => `${v}%`} onChange={next => setCfg("previewContrastPercent", next)} />
                                </Flex>
                            </Card>

                            <SectionHeading>Upload Pipeline</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <NumberEditor label="Preview Upload Width" value={normalized.previewUploadWidth} min={320} max={3840} markers={[640, 960, 1280, 1600, 1920, 2560, 3840]} markerFormatter={v => `${v}px`} onChange={next => setCfg("previewUploadWidth", next)} />
                                    <NumberEditor label="Preview Upload Height" value={normalized.previewUploadHeight} min={180} max={2160} markers={[360, 540, 720, 900, 1080, 1440, 2160]} markerFormatter={v => `${v}px`} onChange={next => setCfg("previewUploadHeight", next)} />
                                    <NumberEditor label="Preview JPEG Quality" value={normalized.previewJpegQualityPercent} min={10} max={100} markers={[10, 25, 40, 55, 70, 85, 100]} markerFormatter={v => `${v}%`} onChange={next => setCfg("previewJpegQualityPercent", next)} />
                                    <NumberEditor label="Preview Refresh Interval" value={normalized.previewRefreshIntervalSec} min={5} max={300} markers={[5, 15, 30, 60, 120, 300]} markerFormatter={v => `${v}s`} onChange={next => setCfg("previewRefreshIntervalSec", next)} />
                                    <NumberEditor label="Preview Retry Interval" value={normalized.previewRetryIntervalSec} min={3} max={120} markers={[3, 5, 10, 15, 30, 60, 120]} markerFormatter={v => `${v}s`} onChange={next => setCfg("previewRetryIntervalSec", next)} />
                                    <FormSwitch value={normalized.previewUploadFilterEnabled} onChange={value => setCfg("previewUploadFilterEnabled", value)} title="Enable Upload Contrast & Sharpness Filter" />
                                    <NumberEditor label="Upload Filter Contrast" value={normalized.previewUploadFilterContrastPercent} min={50} max={200} markers={[50, 75, 100, 125, 150, 175, 200]} markerFormatter={v => `${v}%`} onChange={next => setCfg("previewUploadFilterContrastPercent", next)} />
                                    <Flex gap={8}>
                                        <Button size="small" variant="secondary" style={{ backgroundColor: "#174b71", color: "#fff" }} onClick={forceRefreshStreamPreview}>
                                            Force Refresh Preview
                                        </Button>
                                    </Flex>
                                </Flex>
                            </Card>

                            <SectionHeading>Custom Stream Preview Image</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={10}>
                                    <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px" }}>
                                        {normalized.customPreviewFileName ? `Using file: ${normalized.customPreviewFileName}` : "No file chosen. The URL below is used if set."}
                                    </Paragraph>
                                    <Flex gap={8} style={{ flexWrap: "wrap" }}>
                                        <Button size="small" variant="secondary" style={{ backgroundColor: "#174b71", color: "#fff" }} onClick={() => chooseCustomPreviewFile(name => setCfg("customPreviewFileName", name))}>
                                            Choose Image File
                                        </Button>
                                        <Button size="small" variant="secondary" onClick={() => clearChosenPreviewFile(() => setCfg("customPreviewFileName", ""))}>
                                            Clear Image File
                                        </Button>
                                    </Flex>
                                    <Divider />
                                    <PreviewUrlEditor value={normalized.customPreviewUrl} onChange={url => setCfg("customPreviewUrl", url)} />
                                    <Paragraph style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                                        A chosen file takes priority over the URL. Some image hosts block cross-origin loads, so a local file always works. Changes apply live to outgoing media and stream previews.
                                    </Paragraph>
                                </Flex>
                            </Card>
                        </>}

                        {tab === "general" && <>
                            <SectionHeading>Share Picker & User Panel</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <Field title="Picker Opens On">
                                        <Segmented label="Picker opens on" choices={pickerTabs} value={pickerTab as PickerTab} onChange={v => { streamEnhancerSettings.store.pickerTab = v; }} />
                                    </Field>
                                    <FormSwitch
                                        title="Start Sharing on First Click"
                                        description="Clicking a window or screen in the picker starts the stream immediately instead of waiting for Go Live."
                                        value={shareInstant}
                                        onChange={v => { streamEnhancerSettings.store.shareInstant = v; }}
                                    />
                                    <FormSwitch
                                        title="Show Stream Settings Button in User Panel"
                                        description="Displays the Stream Enhancer button in the bottom-left user area panel."
                                        value={showPanelButton}
                                        onChange={v => { streamEnhancerSettings.store.showPanelButton = v; }}
                                        hideBorder
                                    />
                                </Flex>
                            </Card>

                            <SectionHeading>Go Live Launch Defaults</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch
                                        value={normalized.goLiveOpenStreamEnhancerByDefault}
                                        onChange={value => updateConfig({
                                            goLiveOpenStreamEnhancerByDefault: value,
                                            goLiveOpenEntireScreenByDefault: value ? false : normalized.goLiveOpenEntireScreenByDefault,
                                            goLiveOpenCameraByDefault: value ? false : normalized.goLiveOpenCameraByDefault
                                        })}
                                        title="Open on Stream Enhancer Tab"
                                        description="Opens Discord's Go Live modal directly on the Stream Enhancer quick setup panel."
                                    />
                                    <FormSwitch
                                        value={normalized.goLiveOpenEntireScreenByDefault}
                                        onChange={value => updateConfig({
                                            goLiveOpenEntireScreenByDefault: value,
                                            goLiveOpenCameraByDefault: value ? false : normalized.goLiveOpenCameraByDefault,
                                            goLiveOpenStreamEnhancerByDefault: false
                                        })}
                                        title="Open on Entire Screen"
                                        description="Selects the Entire Screen tab by default when opening Go Live."
                                        disabled={normalized.goLiveOpenStreamEnhancerByDefault}
                                    />
                                    <FormSwitch
                                        value={normalized.goLiveOpenCameraByDefault}
                                        onChange={value => updateConfig({
                                            goLiveOpenCameraByDefault: value,
                                            goLiveOpenEntireScreenByDefault: value ? false : normalized.goLiveOpenEntireScreenByDefault,
                                            goLiveOpenStreamEnhancerByDefault: false
                                        })}
                                        title="Open on Camera Devices"
                                        description="Selects the Camera / Capture Devices tab by default when opening Go Live."
                                        disabled={normalized.goLiveOpenEntireScreenByDefault || normalized.goLiveOpenStreamEnhancerByDefault}
                                        hideBorder
                                    />
                                </Flex>
                            </Card>

                            <SectionHeading>Viewer Controls</SectionHeading>
                            <Card variant="primary">
                                <FormSwitch
                                    value={normalized.viewerResizeSliderEnabled}
                                    onChange={value => setCfg("viewerResizeSliderEnabled", value)}
                                    title="Show Resize Slider in Stream Menu"
                                    description="Adds a video size slider to the in-viewer stream context menu."
                                    hideBorder
                                />
                            </Card>

                            <SectionHeading>Immersive Stream Player</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch value={normalized.immersiveFullscreenDoubleClick} onChange={value => setCfg("immersiveFullscreenDoubleClick", value)} title="Double-click stream fullscreen" description="Open the selected stream in a separate fullscreen portal." />
                                    <FormSwitch value={normalized.immersiveFullscreenCoverByDefault} onChange={value => setCfg("immersiveFullscreenCoverByDefault", value)} title="Fill screen by default" description="Use cover mode instead of letterboxed fit in the immersive player." />
                                    <FormSwitch value={normalized.immersiveFullscreenAutoHide} onChange={value => setCfg("immersiveFullscreenAutoHide", value)} title="Hide controls after inactivity" description="Hide the player controls and cursor after two seconds without movement." />
                                    <Field title="Immersive fullscreen hotkey">
                                        <TextInput value={normalized.immersiveFullscreenHotkey} onChange={value => setCfg("immersiveFullscreenHotkey", value.trim() || "KeyF")} placeholder="KeyF" />
                                    </Field>
                                </Flex>
                            </Card>

                            <SectionHeading>Camera Controls</SectionHeading>
                            <Card variant="primary">
                                <Flex flexDirection="column" gap={12}>
                                    <FormSwitch value={normalized.cameraWheelZoom} onChange={value => setCfg("cameraWheelZoom", value)} title="Wheel zoom" description="Zoom camera tiles with the mouse wheel." />
                                    <FormSwitch value={normalized.cameraDragPan} onChange={value => setCfg("cameraDragPan", value)} title="Drag to pan" description="Pan a zoomed camera by dragging it." />
                                    <FormSwitch value={normalized.cameraFloatingPanels} onChange={value => setCfg("cameraFloatingPanels", value)} title="Floating camera panels" description="Show a per-camera button for a resizable floating panel." hideBorder />
                                </Flex>
                            </Card>

                        </>}
                    </Flex>
                </div>
            </div>
        </Modal>
    );
});

export const openStreamSettings = () => openModalLazy(async () => props => <StreamSettings modalProps={props} />);

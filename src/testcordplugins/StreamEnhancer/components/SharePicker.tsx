/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import type { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModalLazy, useEffect, useRef, useState } from "@webpack/common";
import type { CSSProperties, KeyboardEvent, ReactElement } from "react";

import { loadSaved, modeFor, modes, resolutions, save, type Saved, type Size, sizeFor } from "../quality";
import { type PickerTab, pickerTabs, streamEnhancerSettings } from "../settings";
import { setPendingShare, type ShareChoice } from "../shareCapture";
import { openStreamSettings, ToggleRow, useAudioInputs } from "./StreamSettings";

const cl = classNameFactory("vc-stream-enhancer-share-");
const MODAL_BODY_HEIGHT = 440;

interface Source { id: string; name: string; thumb: string; icon?: string; }
interface Tile { id: string; name: string; thumb?: string; icon?: string; }

const Native = () => (window as { HaloCordNative?: { getShareSources?: () => Promise<Source[]>; }; }).HaloCordNative;

function SharePickerModalIcon({ style, className }: { style?: CSSProperties; className?: string; }) {
    return (
        <svg style={style} className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="4" width="20" height="13" rx="2.5" stroke="currentColor" strokeWidth="2" />
            <path d="M12 13V8M12 8L9.5 10.5M12 8L14.5 10.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M7 20H17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

function TabAppsIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="2" />
            <path d="M3 8h18" stroke="currentColor" strokeWidth="2" />
        </svg>
    );
}

function TabScreensIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="4" width="20" height="13" rx="2" stroke="currentColor" strokeWidth="2" />
            <path d="M8 20h8M12 17v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
    );
}

function TabDevicesIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="2" y="6" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="2" />
            <path d="M16 10l6-3v10l-6-3v-4Z" fill="currentColor" />
        </svg>
    );
}

const PICKER_TAB_ICONS: Record<PickerTab, () => ReactElement> = {
    apps: TabAppsIcon,
    screens: TabScreensIcon,
    devices: TabDevicesIcon,
};

function GearIcon() {
    return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fillRule="evenodd" d="M10.56 1.1c-.46.05-.7.53-.64.98.18 1.16-.19 2.2-.98 2.53-.8.33-1.79-.15-2.49-1.1-.27-.36-.78-.52-1.14-.24-.77.59-1.45 1.27-2.04 2.04-.28.36-.12.87.24 1.14.96.7 1.43 1.7 1.1 2.49-.33.8-1.37 1.16-2.53.98-.45-.07-.93.18-.99.64a11.1 11.1 0 0 0 0 2.88c.06.46.54.7.99.64 1.16-.18 2.2.19 2.53.98.33.8-.14 1.79-1.1 2.49-.36.27-.52.78-.24 1.14.59.77 1.27 1.45 2.04 2.04.36.28.87.12 1.14-.24.7-.95 1.7-1.43 2.49-1.1.8.33 1.16 1.37.98 2.53-.07.45.18.93.64.99a11.1 11.1 0 0 0 2.88 0c.46-.06.7-.54.64-.99-.18-1.16.19-2.2.98-2.53.8-.33 1.79.14 2.49 1.1.27.36.78.52 1.14.24.77-.59 1.45-1.27 2.04-2.04.28-.36.12-.87-.24-1.14-.96-.7-1.43-1.7-1.1-2.49.33-.8 1.37-1.16 2.53-.98.45.07.93-.18.99-.64a11.1 11.1 0 0 0 0-2.88c-.06-.46-.54-.7-.99-.64-1.16.18-2.2-.19-2.53-.98-.33-.8.14-1.79 1.1-2.49.36-.27.52-.78.24-1.14a11.07 11.07 0 0 0-2.04-2.04c-.36-.28-.87-.12-1.14.24-.7.96-1.7 1.43-2.49 1.1-.8-.33-1.16-1.37-.98-2.53.07-.45-.18-.93-.64-.99a11.1 11.1 0 0 0-2.88 0ZM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" clipRule="evenodd" /></svg>;
}

const tabId = (t: PickerTab) => `vc-stream-enhancer-share-tab-${t}`;
const asTab = (v: unknown): PickerTab => pickerTabs.some(t => t.value === v) ? v as PickerTab : "apps";

function SharePicker({ modalProps, onStart }: { modalProps: RenderModalProps; onStart: (choice: ShareChoice, size: Size, fps: number, sound: boolean) => void; }) {
    const [tab, setTab] = useState<PickerTab>(() => asTab(streamEnhancerSettings.store.pickerTab));
    const [sources, setSources] = useState<Source[] | null>(null);
    const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
    const inputs = useAudioInputs();
    const [picked, setPicked] = useState<string | null>(null);
    const tabRefs = useRef<Array<HTMLDivElement | null>>([]);
    // The gear opens the stream settings modal, which saves straight to settings; subscribing keeps the summary current.
    const { shareInstant } = streamEnhancerSettings.use(["shareInstant", "shareHeight", "shareMute", "shareAudio", "config"]);
    const opts: Saved = loadSaved();

    useEffect(() => {
        let live = true;
        const load = () => Native()?.getShareSources?.().then(s => live && setSources(s ?? [])).catch(() => live && setSources([]));
        load();
        const timer = setInterval(load, 3000);
        navigator.mediaDevices.enumerateDevices()
            .then(d => live && setCameras(d.filter(x => x.kind === "videoinput" && x.deviceId)))
            .catch(() => { });
        return () => { live = false; clearInterval(timer); };
    }, []);

    const tiles: Tile[] = tab === "devices"
        ? cameras.map((c, i) => ({ id: "device:" + c.deviceId, name: c.label || `Camera ${i + 1}` }))
        : (sources ?? []).filter(s => s.id.startsWith(tab === "apps" ? "window:" : "screen:"));
    const mode = modeFor(opts.height, opts.fps);
    const resLabel = resolutions.find(r => r.height === opts.height)?.label ?? "1080p";
    const summary = `${mode === "custom" ? "Custom" : modes[mode].label} ${resLabel} \u00b7 ${opts.fps}fps`;
    const audioName = opts.audio === "default" ? "Default" : inputs.find(i => i.deviceId === opts.audio)?.label || "Default";
    const selected = pickerTabs.findIndex(t => t.value === tab);

    const go = (id = picked) => {
        if (!id) return;
        save(opts);
        modalProps.onClose();
        const choice: ShareChoice = id.startsWith("device:")
            ? { kind: "device", id: id.slice(7), audio: opts.audio, muted: opts.mute, pan: opts.pan }
            : { kind: "desktop", id, audio: opts.audio, muted: opts.mute, pan: opts.pan };
        onStart(choice, sizeFor(opts.height), opts.fps, true);
    };

    const choose = (i: number) => {
        setTab(pickerTabs[i].value);
        setPicked(null);
    };
    // Tablist keyboard pattern: arrow keys, Home and End move focus and select.
    const onTabKey = (e: KeyboardEvent) => {
        const last = pickerTabs.length - 1;
        const next = { ArrowRight: selected === last ? 0 : selected + 1, ArrowLeft: selected === 0 ? last : selected - 1, Home: 0, End: last }[e.key];
        if (next == null) return;
        e.preventDefault();
        choose(next);
        tabRefs.current[next]?.focus();
    };

    return (
        <Modal
            title={
                <>
                    <Flex gap={12} alignItems="center" style={{ width: "100%", paddingRight: "36px" }}>
                        <div style={{
                            display: "flex", alignItems: "center", justifyContent: "center",
                            width: "40px", height: "40px", borderRadius: "12px",
                            background: "linear-gradient(160deg, color-mix(in srgb, var(--brand-experiment, var(--background-brand)) 100%, white 12%), var(--brand-experiment, var(--background-brand)))",
                            color: "white",
                            flexShrink: 0,
                        }}>
                            <SharePickerModalIcon />
                        </div>
                        <div style={{ flex: 1 }}>
                            <BaseText size="lg" weight="semibold" color="text-strong" tag="h1">
                                Screen Share
                            </BaseText>
                            <Paragraph style={{ color: "var(--text-muted)", fontSize: "13px", marginTop: "2px" }}>
                                Choose an application window, entire screen, or capture device to start streaming.
                            </Paragraph>
                        </div>
                    </Flex>

                    <Flex
                        gap={4}
                        role="tablist"
                        aria-label="What to share"
                        onKeyDown={onTabKey}
                        style={{ marginTop: "24px", borderBottom: "1px solid var(--background-modifier-accent, var(--border-muted))", width: "100%" }}
                    >
                        {pickerTabs.map((t, i) => {
                            const Icon = PICKER_TAB_ICONS[t.value];
                            const active = tab === t.value;
                            return (
                                <div
                                    key={t.value}
                                    ref={el => { tabRefs.current[i] = el; }}
                                    id={tabId(t.value)}
                                    role="tab"
                                    aria-selected={active}
                                    aria-controls={cl("panel")}
                                    tabIndex={active ? 0 : -1}
                                    onClick={() => choose(i)}
                                    className={`vc-pl-subtab vc-se-subtab ${active ? "active" : ""}`}
                                >
                                    <span style={{ display: "flex", color: active ? "var(--brand-experiment, var(--background-brand))" : "var(--text-muted)", transition: "color 0.15s ease" }}>
                                        <Icon />
                                    </span>
                                    <BaseText size="md" weight={active ? "semibold" : "medium"} color={active ? "text-strong" : "text-muted"}>
                                        {t.label}
                                    </BaseText>
                                </div>
                            );
                        })}
                    </Flex>
                </>
            }
            actionBarInput={
                <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                    <Flex alignItems="center" gap={12}>
                        <button className={cl("summary")} aria-label={`Stream settings: ${summary}`} onClick={openStreamSettings}>
                            <GearIcon />
                            <span>{summary}</span>
                            {!opts.mute && opts.audio !== "default" && <span className={cl("note")}>{"\u00b7"} {audioName}</span>}
                            {opts.mute && <span className={cl("note")}>{"\u00b7"} muted</span>}
                        </button>
                        <ToggleRow
                            label="Start on click"
                            checked={shareInstant}
                            title={shareInstant ? "Clicking a window or screen starts the stream right away. Turn off to pick first and press Go Live." : "Pick a window or screen, then press Go Live. Turn on to start the stream on the first click instead."}
                            onChange={v => { streamEnhancerSettings.store.shareInstant = v; setPicked(null); }}
                        />
                    </Flex>
                    <Flex alignItems="center" gap={8}>
                        <Button variant="secondary" onClick={modalProps.onClose}>
                            Cancel
                        </Button>
                        <Button
                            variant="secondary"
                            style={{ backgroundColor: "#174b71", color: "#fff" }}
                            disabled={!picked}
                            onClick={() => go()}
                        >
                            Go Live
                        </Button>
                    </Flex>
                </div>
            }
            {...modalProps}
            size="xl"
        >
            <div
                id={cl("panel")}
                role="tabpanel"
                aria-labelledby={tabId(tab)}
                className="deracul-scrollbar"
                style={{ height: `${MODAL_BODY_HEIGHT}px`, overflowY: "auto", paddingRight: "4px" }}
            >
                <div className={cl("grid")}>
                    {sources == null && tab !== "devices" && <div className={cl("empty")}>Loading\u2026</div>}
                    {(sources != null || tab === "devices") && !tiles.length && (
                        <div className={cl("empty")}>
                            {tab === "devices" ? "No cameras or capture devices found." : "Nothing to share here."}
                        </div>
                    )}
                    {tiles.map(t => (
                        <button
                            key={t.id}
                            className={cl("tile", picked === t.id && "tile-on")}
                            onClick={() => shareInstant ? go(t.id) : setPicked(t.id)}
                        >
                            <div className={cl("thumb")}>
                                {t.thumb ? <img src={t.thumb} alt="" /> : <span className={cl("cam")}>{"\ud83c\udfa5"}</span>}
                            </div>
                            <div className={cl("name")}>
                                {t.icon && <img className={cl("icon")} src={t.icon} alt="" />}
                                <span>{t.name}</span>
                            </div>
                        </button>
                    ))}
                </div>
            </div>
        </Modal>
    );
}

// The web build starts a stream straight from the Share Screen button, so StreamEnhancer opens a picker
// laid out with PanelLayout's modal chrome: what to share, quality summary, then Go Live.
export const openSharePicker = (start: (size: Size, sound: boolean, fps: number) => void) => {
    openModalLazy(async () => props => (
        <SharePicker
            modalProps={props}
            onStart={(choice, size, fps, sound) => {
                setPendingShare(choice);
                start(size, sound, fps);
            }}
        />
    ));
};

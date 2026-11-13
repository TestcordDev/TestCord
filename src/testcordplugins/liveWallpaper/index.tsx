/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { Button, Forms, React, showToast, Toasts } from "@webpack/common";

// ── Constants ──────────────────────────────────────────────────────────────────

const STYLE_ID = "live-wallpaper-style";
const CONTAINER_ID = "live-wallpaper-container";
const URL_DEBOUNCE_MS = 400;
let active = false;
let wallpaperGeneration = 0;
let currentBlobUrl: string | null = null;

function revokeCurrentBlobUrl() {
    if (currentBlobUrl) {
        URL.revokeObjectURL(currentBlobUrl);
        currentBlobUrl = null;
    }
}

// ── File picker ────────────────────────────────────────────────────────────────

function pickFile(): Promise<File | null> {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*,video/mp4,video/webm,.gif";
        input.style.display = "none";
        input.onchange = () => {
            const file = input.files?.[0] ?? null;
            input.remove();
            resolve(file);
        };
        input.oncancel = () => { resolve(null); input.remove(); };
        document.body.appendChild(input);
        input.click();
    });
}

const LOCAL_DATA_KEY = "live-wallpaper-local-data";
const REMOTE_URL_KEY = "live-wallpaper-remote-url";

interface WallpaperSource {
    url: string;
    isVideo: boolean;
}

async function resolveWallpaperSource(): Promise<WallpaperSource> {
    const remote = await DataStore.get<string>(REMOTE_URL_KEY);
    if (remote) {
        revokeCurrentBlobUrl();
        return {
            url: remote,
            isVideo: /\.(mp4|webm|mov)(\?|$)/i.test(remote) || remote.startsWith("data:video/")
        };
    }

    const local = await DataStore.get<Blob | string>(LOCAL_DATA_KEY);
    if (local instanceof Blob) {
        revokeCurrentBlobUrl();
        currentBlobUrl = URL.createObjectURL(local);
        return {
            url: currentBlobUrl,
            isVideo: local.type.startsWith("video/")
        };
    }

    if (typeof local === "string" && local.length > 0) {
        revokeCurrentBlobUrl();
        return {
            url: local,
            isVideo: local.startsWith("data:video/") || /\.(mp4|webm|mov)(\?|$)/i.test(local)
        };
    }

    revokeCurrentBlobUrl();
    return { url: "", isVideo: false };
}

async function inspectStoredWallpaper(): Promise<{ isLocal: boolean; remoteUrl: string; sizeKB: number; }> {
    const remote = await DataStore.get<string>(REMOTE_URL_KEY);
    if (remote) return { isLocal: false, remoteUrl: remote, sizeKB: 0 };

    const local = await DataStore.get<Blob | string>(LOCAL_DATA_KEY);
    if (local instanceof Blob) {
        return { isLocal: true, remoteUrl: "", sizeKB: Math.round(local.size / 1024) };
    }
    if (typeof local === "string" && local.length > 0) {
        return { isLocal: true, remoteUrl: "", sizeKB: Math.round(local.length / 1024) };
    }
    return { isLocal: false, remoteUrl: "", sizeKB: 0 };
}

function SettingsComponent() {
    const [isLocalFile, setIsLocalFile] = React.useState(false);
    const [localSizeKB, setLocalSizeKB] = React.useState(0);
    const [remoteUrl, setRemoteUrl] = React.useState("");
    const [inputValue, setInputValue] = React.useState("");
    const mounted = React.useRef(true);
    const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => {
        inspectStoredWallpaper().then(info => {
            if (!mounted.current) return;
            setIsLocalFile(info.isLocal);
            setLocalSizeKB(info.sizeKB);
            setRemoteUrl(info.remoteUrl);
            if (!info.isLocal) setInputValue(info.remoteUrl);
        });
        return () => {
            mounted.current = false;
            if (debounceTimerRef.current) {
                clearTimeout(debounceTimerRef.current);
                debounceTimerRef.current = null;
            }
        };
    }, []);

    const hasFile = isLocalFile || remoteUrl.length > 0;

    return (
        <div className="live-wallpaper-settings">
            <Forms.FormTitle tag="h3">File (Image / Gif / Video)</Forms.FormTitle>

            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {/* File Picker */}
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <Button
                        size={Button.Sizes.SMALL}
                        onClick={async () => {
                            const file = await pickFile();
                            if (!mounted.current || !file) return;
                            if (debounceTimerRef.current) {
                                clearTimeout(debounceTimerRef.current);
                                debounceTimerRef.current = null;
                            }
                            await DataStore.set(REMOTE_URL_KEY, "");
                            await DataStore.set(LOCAL_DATA_KEY, file);
                            if (!mounted.current) return;
                            setIsLocalFile(true);
                            setLocalSizeKB(Math.round(file.size / 1024));
                            setRemoteUrl("");
                            setInputValue("");
                            void applyWallpaper();
                            showToast("Local wallpaper applied!", Toasts.Type.SUCCESS);
                        }}
                    >
                        📁 Choose a local file
                    </Button>

                    {hasFile && (
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.RED}
                            onClick={async () => {
                                if (debounceTimerRef.current) {
                                    clearTimeout(debounceTimerRef.current);
                                    debounceTimerRef.current = null;
                                }
                                await DataStore.set(REMOTE_URL_KEY, "");
                                await DataStore.set(LOCAL_DATA_KEY, "");
                                if (!mounted.current) return;
                                setIsLocalFile(false);
                                setLocalSizeKB(0);
                                setRemoteUrl("");
                                setInputValue("");
                                void applyWallpaper();
                                showToast("Wallpaper removed", Toasts.Type.SUCCESS);
                            }}
                        >
                            🗑️ Delete
                        </Button>
                    )}
                </div>

                {/* URL Input (Alternative) */}
                <div style={{ marginTop: "8px" }}>
                    <Forms.FormTitle tag="h5" style={{ marginBottom: "8px" }}>OR Paste a URL</Forms.FormTitle>
                    <input
                        type="text"
                        placeholder="https://example.com/video.mp4"
                        value={isLocalFile ? "✅ [Local file loaded]" : inputValue}
                        disabled={isLocalFile}
                        style={{
                            width: "100%",
                            padding: "8px",
                            borderRadius: "4px",
                            background: "var(--input-background)",
                            color: "var(--text-normal)",
                            border: "1px solid var(--input-border)",
                            cursor: isLocalFile ? "not-allowed" : "text",
                            opacity: isLocalFile ? 0.6 : 1
                        }}
                        onChange={e => {
                            const raw = e.target.value;
                            const val = raw.trim();
                            setInputValue(raw);
                            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
                            debounceTimerRef.current = setTimeout(async () => {
                                debounceTimerRef.current = null;
                                await DataStore.set(LOCAL_DATA_KEY, "");
                                await DataStore.set(REMOTE_URL_KEY, val);
                                if (!mounted.current) return;
                                setIsLocalFile(false);
                                setRemoteUrl(val);
                                void applyWallpaper();
                            }, URL_DEBOUNCE_MS);
                        }}
                    />
                </div>
            </div>

            {hasFile && (
                <div style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)", fontStyle: "italic" }}>
                    {isLocalFile
                        ? `✅ Local file: ${localSizeKB} KB`
                        : `✅ URL: ${remoteUrl.slice(0, 50)}${remoteUrl.length > 50 ? "..." : ""}`
                    }
                </div>
            )}

            <div style={{ margin: "20px 0", borderBottom: "1px solid var(--background-modifier-accent)" }} />
        </div>
    );
}

// ── Settings ───────────────────────────────────────────────────────────────────

const settings = definePluginSettings({
    main: {
        type: OptionType.COMPONENT,
        component: SettingsComponent,
    },
    // Note: We removed wallpaperUrl from here.
    // Storage is handled MANUALLY via DataStore in SettingsComponent.
    opacity: {
        type: OptionType.SLIDER,
        description: "Wallpaper opacity (0 = invisible, 0.5 = max)",
        markers: [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5],
        default: 0.15,
        stickToMarkers: false,
        restartNeeded: false,
        onChange() { updateWallpaperStyleInPlace(); },
    },
    blur: {
        type: OptionType.SLIDER,
        description: "Wallpaper blur (px)",
        markers: [0, 2, 5, 10, 15, 20, 30],
        default: 0,
        stickToMarkers: false,
        restartNeeded: false,
        onChange() { updateWallpaperStyleInPlace(); },
    },
    brightness: {
        type: OptionType.SLIDER,
        description: "Wallpaper brightness (0.1 = very dark, 1 = normal, 2 = very bright)",
        markers: [0.1, 0.2, 0.3, 0.5, 0.7, 1.0, 1.5, 2.0],
        default: 1.0,
        stickToMarkers: false,
        restartNeeded: false,
        onChange() { updateWallpaperStyleInPlace(); },
    },
    muted: {
        type: OptionType.BOOLEAN,
        description: "Muted (no sound by default)",
        default: true,
        restartNeeded: false,
        onChange() { updateWallpaperAudioInPlace(); },
    },
    volume: {
        type: OptionType.SLIDER,
        description: "Wallpaper volume",
        markers: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0],
        default: 1.0,
        stickToMarkers: false,
        restartNeeded: false,
        onChange() { updateWallpaperAudioInPlace(); },
    },
});

// ── Wallpaper injection ────────────────────────────────────────────────────────

function buildStyleCss(): string {
    const opacity = settings.store.opacity ?? 0.15;
    const blur = settings.store.blur ?? 0;
    const brightness = settings.store.brightness ?? 1.0;

    const filters: string[] = [];
    if (blur > 0) filters.push(`blur(${blur}px)`);
    if (brightness !== 1.0) filters.push(`brightness(${brightness})`);
    const filterCSS = filters.length > 0 ? `filter: ${filters.join(" ")};` : "";

    return `
/* ── LiveWallpaper: full screen overlay OVER Discord ── */
#${CONTAINER_ID} {
    position: fixed;
    top: 0; left: 0; width: 100vw; height: 100vh;
    z-index: 2147483647;
    pointer-events: none;
    overflow: hidden;
    opacity: ${opacity};
    ${filterCSS}
}
#${CONTAINER_ID} img,
#${CONTAINER_ID} video {
    width: 100%; height: 100%;
    object-fit: cover;
}
`.trim();
}

function updateWallpaperStyleInPlace() {
    if (!active) return;
    const style = document.getElementById(STYLE_ID);
    if (style) {
        style.textContent = buildStyleCss();
    } else {
        void applyWallpaper();
    }
}

function updateWallpaperAudioInPlace() {
    if (!active) return;
    const container = document.getElementById(CONTAINER_ID);
    if (!container) return;
    const video = container.querySelector<HTMLVideoElement>("video");
    if (video) {
        video.muted = settings.store.muted ?? true;
        video.volume = settings.store.volume ?? 1.0;
    }
}

function onVisibilityChange() {
    const video = document.querySelector<HTMLVideoElement>(`#${CONTAINER_ID} video`);
    if (!video) return;
    if (document.hidden) {
        video.pause();
    } else if (active) {
        void video.play().catch(() => {});
    }
}

function removeWallpaperElements() {
    document.getElementById(STYLE_ID)?.remove();
    document.getElementById(CONTAINER_ID)?.remove();
    revokeCurrentBlobUrl();
}

async function applyWallpaper() {
    const generation = ++wallpaperGeneration;
    removeWallpaperElements();

    const { url, isVideo } = await resolveWallpaperSource();
    if (!active || generation !== wallpaperGeneration) {
        revokeCurrentBlobUrl();
        return;
    }
    if (!url) return;

    const muted = settings.store.muted ?? true;
    const volume = settings.store.volume ?? 1.0;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = buildStyleCss();
    document.head.appendChild(style);

    // Create the container with the image/video
    const container = document.createElement("div");
    container.id = CONTAINER_ID;

    if (isVideo) {
        const video = document.createElement("video");
        video.src = url;
        video.autoplay = !document.hidden;
        video.loop = true;
        video.muted = muted;
        video.volume = volume;
        video.playsInline = true;
        container.appendChild(video);
        if (document.hidden) video.pause();
    } else {
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        container.appendChild(img);
    }

    // Inject at the end of body (on top of everything)
    document.body.appendChild(container);
}

// ── Plugin ─────────────────────────────────────────────────────────────────────

export default definePlugin({
    id: "LiveWallpaper",
    name: "LiveWallpaper",
    description: "Global wallpaper for the entire Discord interface (image, gif, video). Compatible with ChannelWallpaper.",
    tags: ["Appearance", "Nightcord"],
    authors: [{ name: "Nightcord", id: 0n }],
    settings,

    _startTimer: null as ReturnType<typeof setTimeout> | null,

    start() {
        active = true;
        wallpaperGeneration++;
        document.addEventListener("visibilitychange", onVisibilityChange);
        // Small delay to let the DOM be ready
        this._startTimer = setTimeout(() => {
            this._startTimer = null;
            void applyWallpaper();
        }, 300);
    },

    stop() {
        active = false;
        wallpaperGeneration++;
        document.removeEventListener("visibilitychange", onVisibilityChange);
        if (this._startTimer) {
            clearTimeout(this._startTimer);
            this._startTimer = null;
        }
        removeWallpaperElements();
    },
});

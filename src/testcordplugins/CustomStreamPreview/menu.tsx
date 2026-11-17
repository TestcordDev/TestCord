/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { plugins } from "@api/PluginManager";
import { openPluginModal } from "@components/settings";
import { Logger } from "@utils/Logger";
import { Button, ContextMenuApi, Forms, Menu, React, showToast, Text, TextInput, Toasts, useState } from "@webpack/common";
import type { ReactNode, UIEvent } from "react";

import { closeModal, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "./modal";
import { applyChosenImage, clearSourceFile, hasAnyPreview } from "./pipeline";
import { isSendingPreview, requestNativePreview, requestPreviewNow, startSendingPreview, stopSendingPreview } from "./sender";
import { getConfig, resetPreviewTools, sanitizeSourceUrl, setSetting, settings } from "./settings";
import { chooseImageFile, getStreamingState } from "./utilities";

const logger = new Logger("CustomStreamPreviewPlus");

// NOTE: nothing from @webpack/common (Menu, React, Button, …) may be touched while this module is
// being evaluated: those exports only exist once Discord's own modules have loaded. Resolve them
// inside functions / on first use.

// Discord's menu has no guaranteed radio item in every build; fall back to a checkbox item.
const getRadioItem = () => (Menu.MenuRadioItem ?? Menu.MenuCheckboxItem) as typeof Menu.MenuRadioItem;

const RESOLUTIONS: Array<[number, number, string]> = [
    [1920, 1080, "1920 × 1080 (default)"],
    [1600, 900, "1600 × 900"],
    [1280, 720, "1280 × 720"],
    [960, 540, "960 × 540"],
    [640, 360, "640 × 360"],
    [512, 288, "512 × 288 (Discord's own size)"],
    [454, 256, "454 × 256 (original plugin size)"]
];
const QUALITIES = [100, 92, 85, 70, 50, 35, 10];
const CONTRASTS = [100, 112, 125, 150, 175];
const REFRESH_SECONDS = [30, 60, 120, 180, 300];
const RETRY_SECONDS = [3, 5, 15, 30, 60, 120];

const formatSeconds = (seconds: number) => seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;

// ── Image URL modal ───────────────────────────────────────────────────────────
function UrlModal({ modalProps, close }: { modalProps: any; close: () => void; }) {
    const [value, setValue] = useState<string>(String(settings.store.sourceUrl ?? ""));
    const [invalid, setInvalid] = useState(false);

    const save = () => {
        const clean = sanitizeSourceUrl(value);
        if (value.trim() && !clean) {
            setInvalid(true);
            return;
        }

        setSetting("sourceUrl", clean);
        showToast(clean ? "Preview image URL saved." : "Preview image URL cleared.", Toasts.Type.SUCCESS);
        if (clean && getStreamingState() && getConfig().useCustom) startSendingPreview();
        close();
    };

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>Preview image URL</Text>
                <ModalCloseButton onClick={close} />
            </ModalHeader>

            <ModalContent>
                <Forms.FormText>
                    Direct link to an image (https://…) or a data:image URL. A chosen image file always takes priority over the URL.
                    Some hosts block cross-origin loads. If the preview does not load, choose the image file instead.
                </Forms.FormText>
                <TextInput
                    style={{ marginTop: "1rem" }}
                    value={value}
                    placeholder="https://example.com/preview.png"
                    onChange={(next: string) => {
                        setValue(next);
                        setInvalid(false);
                    }}
                />
                {invalid && (
                    <Forms.FormText style={{ marginTop: "0.5rem", color: "var(--status-danger, #f23f43)" }}>
                        That is not a valid http(s) or data:image URL.
                    </Forms.FormText>
                )}
            </ModalContent>

            <ModalFooter>
                <Button onClick={save}>Save</Button>
                <Button
                    style={{ marginRight: "0.5rem" }}
                    color={Button.Colors.PRIMARY}
                    onClick={() => {
                        setValue("");
                        setInvalid(false);
                    }}
                >
                    Clear
                </Button>
                <Button style={{ marginRight: "auto" }} color={Button.Colors.PRIMARY} onClick={close}>Cancel</Button>
            </ModalFooter>
        </ModalRoot>
    );
}

export function openUrlModal(): void {
    const key = openModal((modalProps: any) => (
        <UrlModal modalProps={modalProps} close={() => closeModal(key)} />
    ));
}

// ── Actions ───────────────────────────────────────────────────────────────────
function pickImage(): void {
    chooseImageFile(async file => {
        try {
            await applyChosenImage(file);

            if (!getConfig().useCustom) {
                showToast("Preview saved, but \"Use my custom image\" is off: your real stream frame stays as the preview.", Toasts.Type.MESSAGE);
            } else if (getStreamingState()) {
                startSendingPreview();
                showToast("Preview saved and sent.", Toasts.Type.SUCCESS);
            } else {
                showToast("Preview saved. It will be sent when you start streaming.", Toasts.Type.SUCCESS);
            }
        } catch {
            showToast("Failed to process image.", Toasts.Type.FAILURE);
        }
    });
}

async function sendNow(): Promise<void> {
    if (!getStreamingState()) {
        showToast("You are not streaming right now.", Toasts.Type.FAILURE);
        return;
    }

    const cfg = getConfig();

    // Real-frame mode: no custom image, Discord's own uploader posts your stream frame at maximum quality.
    if (!cfg.useCustom) {
        if (!cfg.maxQuality) {
            showToast("Nothing to send: turn on \"Use my custom image\" or \"Maximum quality\" first.", Toasts.Type.MESSAGE);
            return;
        }

        if (requestNativePreview()) showToast("Requested a fresh preview (real stream frame, maximum quality).", Toasts.Type.SUCCESS);
        else showToast("Could not request a new preview right now. Try again in a moment.", Toasts.Type.FAILURE);
        return;
    }

    if (!await hasAnyPreview()) {
        showToast("Choose a preview image first.", Toasts.Type.FAILURE);
        return;
    }

    const wait = requestPreviewNow();
    if (wait > 1500) showToast(`Discord rate limit: the preview will be sent in ${Math.ceil(wait / 1000)} s.`, Toasts.Type.MESSAGE);
    else showToast("Sending preview…", Toasts.Type.SUCCESS);
}

async function clearFile(): Promise<void> {
    await clearSourceFile();
    setSetting("sourceFileName", "");
    showToast("Chosen image file cleared.", Toasts.Type.SUCCESS);
}

function openSettingsPage(): void {
    try {
        openPluginModal(plugins.CustomStreamPreview);
    } catch {
        showToast("Could not open the plugin settings.", Toasts.Type.FAILURE);
    }
}

// ── Menu ──────────────────────────────────────────────────────────────────────
function PreviewSettingsMenu() {
    // Subscribing re-renders the (open) menu whenever a value changes, so checkmarks stay live.
    settings.use([
        "useCustomImage", "maxQuality", "enhancedPipeline", "interceptNativeUploads", "sourceUrl", "sourceFileName", "fitMode", "flipX", "flipY",
        "uploadWidth", "uploadHeight", "jpegQuality", "filterEnabled", "filterContrast",
        "refreshIntervalSec", "retryIntervalSec", "stretchThumbnails"
    ]);

    const RadioItem = getRadioItem();
    const cfg = getConfig();
    const sending = isSendingPreview();

    const sourceLabel = cfg.sourceFileName
        ? `Image file: ${cfg.sourceFileName}`
        : cfg.sourceUrl
            ? `Image URL: ${cfg.sourceUrl.length > 36 ? `${cfg.sourceUrl.slice(0, 36)}…` : cfg.sourceUrl}`
            : "Using the saved preview (original format)";

    const customResolution = !RESOLUTIONS.some(([w, h]) => w === cfg.width && h === cfg.height);

    return (
        <Menu.Menu
            navId="vc-custom-stream-preview-plus"
            onClose={ContextMenuApi.closeContextMenu}
            aria-label="Custom Stream Preview settings"
        >
            <Menu.MenuGroup>
                <Menu.MenuItem
                    id="vc-cspp-send"
                    label="Send"
                    action={() => void sendNow()}
                />
                <Menu.MenuCheckboxItem
                    id="vc-cspp-use-custom"
                    label="Use my custom image"
                    checked={cfg.useCustom}
                    action={() => setSetting("useCustomImage", !cfg.useCustom)}
                />
                <Menu.MenuCheckboxItem
                    id="vc-cspp-max-quality"
                    label="Maximum quality"
                    checked={cfg.maxQuality}
                    action={() => setSetting("maxQuality", !cfg.maxQuality)}
                />
                <Menu.MenuCheckboxItem
                    id="vc-cspp-enhanced"
                    label="Enhanced pipeline (StreamEnhancer tools)"
                    checked={cfg.enhanced}
                    action={() => setSetting("enhancedPipeline", !cfg.enhanced)}
                />
                <Menu.MenuCheckboxItem
                    id="vc-cspp-intercept"
                    label="Keep my preview (block Discord's own frame upload)"
                    checked={cfg.interceptNative}
                    action={() => setSetting("interceptNativeUploads", !cfg.interceptNative)}
                />
                {sending ? (
                    <Menu.MenuItem
                        id="vc-cspp-stop"
                        label="Stop sending preview"
                        color="danger"
                        action={() => {
                            stopSendingPreview();
                            showToast("Stopped sending preview.", Toasts.Type.SUCCESS);
                        }}
                    />
                ) : null}
            </Menu.MenuGroup>

            <Menu.MenuSeparator />

            <Menu.MenuGroup>
                <Menu.MenuItem id="vc-cspp-source" label={sourceLabel} disabled />
                <Menu.MenuItem id="vc-cspp-choose-file" label="Choose image file…" action={pickImage} />
                <Menu.MenuItem id="vc-cspp-choose-url" label="Use image URL…" action={openUrlModal} />
                {cfg.sourceFileName ? (
                    <Menu.MenuItem id="vc-cspp-clear-file" label="Clear chosen image file" action={() => void clearFile()} />
                ) : null}
                {cfg.sourceUrl ? (
                    <Menu.MenuItem
                        id="vc-cspp-clear-url"
                        label="Clear image URL"
                        action={() => {
                            setSetting("sourceUrl", "");
                            showToast("Preview image URL cleared.", Toasts.Type.SUCCESS);
                        }}
                    />
                ) : null}
            </Menu.MenuGroup>

            <Menu.MenuSeparator />

            <Menu.MenuGroup>
                <Menu.MenuCheckboxItem
                    id="vc-cspp-flip-x"
                    label="Flip horizontally"
                    checked={cfg.flipX}
                    action={() => setSetting("flipX", !cfg.flipX)}
                />
                <Menu.MenuCheckboxItem
                    id="vc-cspp-flip-y"
                    label="Flip vertically"
                    checked={cfg.flipY}
                    action={() => setSetting("flipY", !cfg.flipY)}
                />

                <Menu.MenuItem id="vc-cspp-fit" label="Fit mode">
                    <RadioItem id="vc-cspp-fit-cover" group="vc-cspp-fit" label="Crop to fill (original)" checked={cfg.fit === "cover"} action={() => setSetting("fitMode", "cover")} />
                    <RadioItem id="vc-cspp-fit-stretch" group="vc-cspp-fit" label="Stretch to fill" checked={cfg.fit === "stretch"} action={() => setSetting("fitMode", "stretch")} />
                    <RadioItem id="vc-cspp-fit-contain" group="vc-cspp-fit" label="Fit inside (black bars)" checked={cfg.fit === "contain"} action={() => setSetting("fitMode", "contain")} />
                </Menu.MenuItem>

                <Menu.MenuItem id="vc-cspp-resolution" label={cfg.maxQuality ? "Upload resolution (ignored: maximum quality)" : "Upload resolution"}>
                    {RESOLUTIONS.map(([width, height, label]) => (
                        <RadioItem
                            key={`${width}x${height}`}
                            id={`vc-cspp-res-${width}x${height}`}
                            group="vc-cspp-res"
                            label={label}
                            checked={cfg.width === width && cfg.height === height}
                            action={() => {
                                setSetting("uploadWidth", width);
                                setSetting("uploadHeight", height);
                            }}
                        />
                    ))}
                    {customResolution ? (
                        <Menu.MenuItem id="vc-cspp-res-custom" label={`Custom: ${cfg.width} × ${cfg.height} (plugin settings)`} disabled />
                    ) : null}
                </Menu.MenuItem>

                <Menu.MenuItem id="vc-cspp-quality" label={cfg.maxQuality ? "JPEG quality (ignored: maximum quality)" : "JPEG quality"}>
                    {QUALITIES.map(quality => (
                        <RadioItem
                            key={quality}
                            id={`vc-cspp-quality-${quality}`}
                            group="vc-cspp-quality"
                            label={`${quality}%`}
                            checked={Math.round(cfg.quality * 100) === quality}
                            action={() => setSetting("jpegQuality", quality)}
                        />
                    ))}
                </Menu.MenuItem>

                <Menu.MenuCheckboxItem
                    id="vc-cspp-filter"
                    label="Boost contrast & saturation"
                    checked={cfg.filterEnabled}
                    action={() => setSetting("filterEnabled", !cfg.filterEnabled)}
                />
                <Menu.MenuItem id="vc-cspp-contrast" label="Boost strength (contrast)">
                    {CONTRASTS.map(contrast => (
                        <RadioItem
                            key={contrast}
                            id={`vc-cspp-contrast-${contrast}`}
                            group="vc-cspp-contrast"
                            label={`${contrast}%`}
                            checked={cfg.contrast === contrast}
                            action={() => setSetting("filterContrast", contrast)}
                        />
                    ))}
                </Menu.MenuItem>
            </Menu.MenuGroup>

            <Menu.MenuSeparator />

            <Menu.MenuGroup>
                <Menu.MenuItem id="vc-cspp-refresh" label="Refresh interval">
                    {REFRESH_SECONDS.map(seconds => (
                        <RadioItem
                            key={seconds}
                            id={`vc-cspp-refresh-${seconds}`}
                            group="vc-cspp-refresh"
                            label={formatSeconds(seconds)}
                            checked={cfg.refreshMs === seconds * 1000}
                            action={() => setSetting("refreshIntervalSec", seconds)}
                        />
                    ))}
                </Menu.MenuItem>
                <Menu.MenuItem id="vc-cspp-retry" label="Retry interval">
                    {RETRY_SECONDS.map(seconds => (
                        <RadioItem
                            key={seconds}
                            id={`vc-cspp-retry-${seconds}`}
                            group="vc-cspp-retry"
                            label={formatSeconds(seconds)}
                            checked={cfg.retryMs === seconds * 1000}
                            action={() => setSetting("retryIntervalSec", seconds)}
                        />
                    ))}
                </Menu.MenuItem>
                <Menu.MenuCheckboxItem
                    id="vc-cspp-thumbnails"
                    label="Stretch stream thumbnails (viewer side)"
                    checked={cfg.stretchThumbnails}
                    action={() => setSetting("stretchThumbnails", !cfg.stretchThumbnails)}
                />
            </Menu.MenuGroup>

            <Menu.MenuSeparator />

            <Menu.MenuGroup>
                <Menu.MenuItem id="vc-cspp-reset" label="Reset preview tools to defaults" action={() => {
                    resetPreviewTools();
                    showToast("Preview tools reset to defaults.", Toasts.Type.SUCCESS);
                }} />
                <Menu.MenuItem id="vc-cspp-open-settings" label="Open plugin settings…" action={openSettingsPage} />
            </Menu.MenuGroup>
        </Menu.Menu>
    );
}

// ── Simple fallback menu ──────────────────────────────────────────────────────
// Only plain items and checkboxes (no submenus / radios / groups), shown if the full menu ever
// fails to render in some Discord build. Entries with several values cycle on click.
function cycle<T>(list: readonly T[], isCurrent: (value: T) => boolean): T {
    const index = list.findIndex(isCurrent);
    return list[(index + 1) % list.length];
}

function SimpleMenu() {
    settings.use(["useCustomImage", "maxQuality", "enhancedPipeline", "interceptNativeUploads", "fitMode", "flipX", "flipY", "uploadWidth", "uploadHeight", "jpegQuality", "filterEnabled", "refreshIntervalSec", "retryIntervalSec", "stretchThumbnails"]);
    const cfg = getConfig();
    const fits = ["cover", "stretch", "contain"] as const;
    const fitLabel = { cover: "crop to fill", stretch: "stretch", contain: "fit inside" }[cfg.fit];

    return (
        <Menu.Menu
            navId="vc-custom-stream-preview-plus-simple"
            onClose={ContextMenuApi.closeContextMenu}
            aria-label="Custom Stream Preview settings"
        >
            <Menu.MenuItem id="vc-cspp-s-send" label="Send" action={() => void sendNow()} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-use-custom" label="Use my custom image" checked={cfg.useCustom} action={() => setSetting("useCustomImage", !cfg.useCustom)} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-max" label="Maximum quality" checked={cfg.maxQuality} action={() => setSetting("maxQuality", !cfg.maxQuality)} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-enhanced" label="Enhanced pipeline" checked={cfg.enhanced} action={() => setSetting("enhancedPipeline", !cfg.enhanced)} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-intercept" label="Keep my preview (block Discord's own frame upload)" checked={cfg.interceptNative} action={() => setSetting("interceptNativeUploads", !cfg.interceptNative)} />
            <Menu.MenuItem id="vc-cspp-s-stop" label="Stop sending preview" action={() => {
                stopSendingPreview();
                showToast("Stopped sending preview.", Toasts.Type.SUCCESS);
            }} />
            <Menu.MenuItem id="vc-cspp-s-file" label="Choose image file…" action={pickImage} />
            <Menu.MenuItem id="vc-cspp-s-url" label="Use image URL…" action={openUrlModal} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-flipx" label="Flip horizontally" checked={cfg.flipX} action={() => setSetting("flipX", !cfg.flipX)} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-flipy" label="Flip vertically" checked={cfg.flipY} action={() => setSetting("flipY", !cfg.flipY)} />
            <Menu.MenuItem id="vc-cspp-s-fit" label={`Fit mode: ${fitLabel} (click to change)`} action={() => setSetting("fitMode", cycle(fits, value => value === cfg.fit))} />
            <Menu.MenuItem id="vc-cspp-s-res" label={`Upload resolution: ${cfg.width} × ${cfg.height} (click to change)`} action={() => {
                const [width, height] = cycle(RESOLUTIONS, ([w, h]) => w === cfg.width && h === cfg.height);
                setSetting("uploadWidth", width);
                setSetting("uploadHeight", height);
            }} />
            <Menu.MenuItem id="vc-cspp-s-quality" label={`JPEG quality: ${Math.round(cfg.quality * 100)}% (click to change)`} action={() => setSetting("jpegQuality", cycle(QUALITIES, value => value === Math.round(cfg.quality * 100)))} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-filter" label="Boost contrast & saturation" checked={cfg.filterEnabled} action={() => setSetting("filterEnabled", !cfg.filterEnabled)} />
            <Menu.MenuItem id="vc-cspp-s-refresh" label={`Refresh interval: ${formatSeconds(cfg.refreshMs / 1000)} (click to change)`} action={() => setSetting("refreshIntervalSec", cycle(REFRESH_SECONDS, value => value * 1000 === cfg.refreshMs))} />
            <Menu.MenuItem id="vc-cspp-s-retry" label={`Retry interval: ${formatSeconds(cfg.retryMs / 1000)} (click to change)`} action={() => setSetting("retryIntervalSec", cycle(RETRY_SECONDS, value => value * 1000 === cfg.retryMs))} />
            <Menu.MenuCheckboxItem id="vc-cspp-s-thumbs" label="Stretch stream thumbnails (viewer side)" checked={cfg.stretchThumbnails} action={() => setSetting("stretchThumbnails", !cfg.stretchThumbnails)} />
            <Menu.MenuItem id="vc-cspp-s-reset" label="Reset preview tools to defaults" action={() => {
                resetPreviewTools();
                showToast("Preview tools reset to defaults.", Toasts.Type.SUCCESS);
            }} />
            <Menu.MenuItem id="vc-cspp-s-settings" label="Open plugin settings…" action={openSettingsPage} />
        </Menu.Menu>
    );
}

type MenuBoundaryComponent = React.ComponentType<{ children?: ReactNode; }>;
let menuBoundary: MenuBoundaryComponent | null = null;

/**
 * Falls back to the simple menu if anything in the full menu throws while rendering.
 * Created on first use: `React` does not exist yet while this module is evaluated, so a top-level
 * `class … extends React.Component` would throw and take the whole client bundle down with it.
 */
function getMenuBoundary(): MenuBoundaryComponent {
    return menuBoundary ??= class MenuBoundary extends React.Component<{ children?: ReactNode; }, { failed: boolean; }> {
        state = { failed: false };

        static getDerivedStateFromError() {
            return { failed: true };
        }

        componentDidCatch(error: unknown) {
            logger.error("The preview settings menu failed to render; showing the simple menu instead.", error);
        }

        render() {
            return this.state.failed ? <SimpleMenu /> : this.props.children;
        }
    };
}

// ── Opening the menu ──────────────────────────────────────────────────────────
type AnyEvent = UIEvent | Event;

/** React synthetic events wrap the native one; the native event is what identifies "this right-click". */
const rawEvent = (event: AnyEvent): object => ((event as { nativeEvent?: object; }).nativeEvent ?? event);

// The right-click can reach us through several paths (the button's own prop, the wrapper, a native
// fallback listener). Whichever comes first opens the menu; the rest see the event as handled.
const handled = new WeakSet<object>();

export const wasHandled = (event: AnyEvent): boolean => handled.has(rawEvent(event));

/**
 * Discord positions/anchors a context menu from the event. Our wrapper element is `display: contents`
 * (it has no box), so make `currentTarget` point at the element that was really clicked, and give
 * native events the few React-only members Discord may call.
 */
const withRealTarget = (event: AnyEvent): UIEvent => new Proxy(event as object, {
    get(target, key) {
        if (key === "currentTarget") return (target as Event).target;

        const value = Reflect.get(target, key);
        if (typeof value === "function") return value.bind(target);
        if (value !== undefined) return value;

        if (key === "nativeEvent") return target;
        if (key === "persist") return () => { };
        if (key === "isPropagationStopped" || key === "isDefaultPrevented") return () => false;
        return undefined;
    }
}) as unknown as UIEvent;

export function openPreviewSettingsMenu(event: AnyEvent): void {
    const raw = rawEvent(event);
    if (handled.has(raw)) return;
    handled.add(raw);

    try {
        event.preventDefault?.();
    } catch {
        // already dispatched, nothing to prevent
    }

    try {
        ContextMenuApi.openContextMenu(withRealTarget(event), () => {
            const Boundary = getMenuBoundary();
            return (
                <Boundary>
                    <PreviewSettingsMenu />
                </Boundary>
            );
        });
    } catch (error) {
        logger.error("Could not open the preview settings menu.", error);
        showToast("Could not open the preview settings menu (details in the console).", Toasts.Type.FAILURE);
    }
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { migratePluginSettings } from "@api/Settings";
import { UserAreaButton, UserAreaRenderProps } from "@api/UserArea";
import { Divider } from "@components/Divider";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { RenderModalProps } from "@vencord/discord-types";
import { ApplicationStreamingStore, Button, Forms, React, showToast, Text, Toasts, useEffect, useRef, UserStore, useState, useStateFromStores } from "@webpack/common";

import { openPreviewSettingsMenu, wasHandled } from "./menu";
import { closeModal, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "./modal";
import { applyChosenImage, describePayload, getPayload, hasAnyPreview, type PreviewPayload, releasePipeline } from "./pipeline";
import { captureUploadTrigger, getCaptureHeight, getCaptureWidth, getNativeRefreshMs, getNativeRetryMs, getNativeUploadDataUrl, isOwnStreamTracked, isSendingPreview, onOwnStreamCreated, onOwnStreamDeleted, requestPreviewResend, resetSender, resetSenderFallback, startSendingPreview, stopSendingPreview } from "./sender";
import { getConfig, setSettingsChangeHandler, settings } from "./settings";
import { StreamCreateEvent, StreamDeleteEvent } from "./types";
import { getStreamingState, parseStreamKey, setThumbnailStretch, t } from "./utilities";

const logger = new Logger("CustomStreamPreviewPlus");

const FILE_INPUT_ID = "custom-stream-preview-upload";

function PreviewIcon({ className }: { className?: string; }) {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className={className}>
            <path
                d="M22.0187 16.8203L18.8887 9.50027C18.3187 8.16027 17.4687 7.40027 16.4987 7.35027C15.5387 7.30027 14.6087 7.97027 13.8987 9.25027L11.9987 12.6603C11.5987 13.3803 11.0287 13.8103 10.4087 13.8603C9.77867 13.9203 9.14867 13.5903 8.63867 12.9403L8.41867 12.6603C7.70867 11.7703 6.82867 11.3403 5.92867 11.4303C5.02867 11.5203 4.25867 12.1403 3.74867 13.1503L2.01867 16.6003C1.39867 17.8503 1.45867 19.3003 2.18867 20.4803C2.91867 21.6603 4.18867 22.3703 5.57867 22.3703H18.3387C19.6787 22.3703 20.9287 21.7003 21.6687 20.5803C22.4287 19.4603 22.5487 18.0503 22.0187 16.8203Z"
                fill="currentColor"
            />
            <path
                d="M6.96984 8.38109C8.83657 8.38109 10.3498 6.86782 10.3498 5.00109C10.3498 3.13437 8.83657 1.62109 6.96984 1.62109C5.10312 1.62109 3.58984 3.13437 3.58984 5.00109C3.58984 6.86782 5.10312 8.38109 6.96984 8.38109Z"
                fill="currentColor"
            />
        </svg>
    );
}

function PreviewModal({ modalProps, close }: { modalProps: RenderModalProps; close: () => void; }) {
    const [preview, setPreview] = useState<PreviewPayload | null>(null);
    const [sending, setSending] = useState(isSendingPreview());

    useEffect(() => {
        let alive = true;
        getPayload()
            .then(payload => { if (alive) setPreview(payload); })
            .catch(error => logger.warn("Could not load the preview thumbnail.", error));
        return () => { alive = false; };
    }, []);

    const onPickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
            // Same as the original: convert + save in the original format. Additionally keeps the
            // full-size image so the enhanced pipeline can re-render it with the right-click settings.
            await applyChosenImage(file);
            setPreview(await getPayload());

            if (!getConfig().useCustom) {
                showToast("Preview saved, but \"Use my custom image\" is off in the plugin settings: your real stream frame stays as the preview.", Toasts.Type.MESSAGE);
            } else if (getStreamingState()) {
                startSendingPreview();
                setSending(true);
                showToast(t("تم حفظ المعاينة وإرسالها.", "Preview saved and sent."), Toasts.Type.SUCCESS);
            } else {
                showToast(t("تم حفظ المعاينة. ستُرسَل عند بدء البث.", "Preview saved. It will be sent when you start streaming."), Toasts.Type.SUCCESS);
            }
        } catch {
            showToast(t("فشل تحويل الصورة.", "Failed to process image."), Toasts.Type.FAILURE);
        }
    };

    const openFilePicker = () => {
        (document.getElementById(FILE_INPUT_ID) as HTMLInputElement | null)?.click();
    };

    const onStop = () => {
        stopSendingPreview();
        setSending(false);
        showToast(t("تم إيقاف إرسال المعاينة.", "Stopped sending preview."), Toasts.Type.SUCCESS);
    };

    const cfg = getConfig();

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>{t("معاينة البث المخصصة", "Custom Stream Preview")}</Text>
                <ModalCloseButton onClick={close} />
            </ModalHeader>

            <ModalContent>
                <Forms.FormText>
                    {t("اختر صورة من جهازك لاستخدامها كمعاينة لبثّك.", "Choose an image from your device to use as your stream preview.")}
                </Forms.FormText>
                <br />
                <Forms.FormText>
                    {cfg.maxQuality
                        ? `Maximum quality is on: your image is encoded at the best quality that fits Discord's 200 KB limit and re-sent about every ${Math.round(Math.max(cfg.refreshMs, 30_000) / 1000)} s while streaming. Right-click the button for all preview settings.`
                        : cfg.enhanced
                        ? `Enhanced pipeline is on: your image is rendered at ${cfg.width}×${cfg.height} and re-sent about every ${Math.round(Math.max(cfg.refreshMs, 30_000) / 1000)} s while streaming. Right-click the button for all preview settings.`
                        : t(
                            "ملاحظة: تُحدَّث المعاينة مرة واحدة كل 60 ثانية كحد أقصى (قيد Discord)، وتُعاد كل 5 دقائق أثناء البث.",
                            "Note: the preview updates at most once every 60s (Discord limit) and is resent every 5 minutes while streaming."
                        )}
                </Forms.FormText>

                <Button style={{ marginTop: "1rem" }} onClick={openFilePicker}>
                    {t("اختيار صورة", "Choose Image")}
                </Button>
                <input
                    id={FILE_INPUT_ID}
                    style={{ display: "none" }}
                    type="file"
                    accept="image/*"
                    onChange={onPickFile}
                />

                {preview && (
                    <>
                        <Divider style={{ marginTop: "1rem", marginBottom: "1rem" }} />
                        <img
                            src={preview.dataUrl}
                            alt={t("معاينة", "Preview")}
                            style={{ maxWidth: "100%", borderRadius: "8px", display: "block" }}
                        />
                        <Forms.FormText style={{ marginTop: "0.5rem" }}>
                            {describePayload(preview)}
                        </Forms.FormText>
                    </>
                )}
            </ModalContent>

            <ModalFooter>
                <Flex style={{ width: "100%", justifyContent: "space-between" }}>
                    <Flex style={{ gap: "0.5rem" }}>
                        {sending && (
                            <Button color={Button.Colors.RED} onClick={onStop}>
                                {t("إيقاف الإرسال", "Stop Sending")}
                            </Button>
                        )}
                        {/* Same menu as a right-click on the panel button. */}
                        <Button color={Button.Colors.PRIMARY} onClick={(event: any) => openPreviewSettingsMenu(event)}>
                            Preview settings…
                        </Button>
                    </Flex>
                    <Button style={{ marginLeft: "auto" }} onClick={close}>
                        {t("إغلاق", "Close")}
                    </Button>
                </Flex>
            </ModalFooter>
        </ModalRoot>
    );
}

function PreviewButton(props: UserAreaRenderProps) {
    // Only show the button while the current user is actively streaming;
    // it disappears as soon as the stream ends (the store re-renders this).
    const isStreaming = useStateFromStores([ApplicationStreamingStore], () => Boolean(ApplicationStreamingStore.getCurrentUserActiveStream()));
    const { alwaysShowButton } = settings.use(["alwaysShowButton"]);
    const visible = isStreaming || alwaysShowButton;
    const wrapperRef = useRef<HTMLDivElement>(null);

    // Safety net for the right-click menu. The normal path is React's onContextMenu (below). If no
    // React handler opened the menu once the event has finished dispatching (e.g. the button
    // swallows the event), open it from here.
    useEffect(() => {
        const element = wrapperRef.current;
        if (!element) return;

        const onNativeContextMenu = (event: MouseEvent) => {
            event.preventDefault();
            setTimeout(() => {
                if (!wasHandled(event)) openPreviewSettingsMenu(event);
            }, 0);
        };

        element.addEventListener("contextmenu", onNativeContextMenu, true);
        return () => element.removeEventListener("contextmenu", onNativeContextMenu, true);
    }, [visible]);

    if (!visible) return null;

    const openPreviewModal = () => {
        const key = openModal(modalProps => (
            <PreviewModal modalProps={modalProps} close={() => closeModal(key)} />
        ));
    };

    return (
        <ErrorBoundary noop>
            {/* display: contents keeps the wrapper out of the layout, while right-clicks on the button bubble up to it. */}
            <div ref={wrapperRef} style={{ display: "contents" }} onContextMenu={openPreviewSettingsMenu}>
                <UserAreaButton
                    tooltipText={props.hideTooltips ? void 0 : t("معاينة البث المخصصة", "Custom Stream Preview (right-click: preview settings)")}
                    aria-label="Custom Stream Preview"
                    icon={<PreviewIcon className={props.iconForeground} />}
                    plated={props.nameplate != null}
                    onClick={openPreviewModal}
                    {...{ onContextMenu: openPreviewSettingsMenu }}
                />
            </div>
        </ErrorBoundary>
    );
}

/** Reacts to a changed setting, from the settings page or from the right-click menu. */
function handleSettingsChange(key: string, value: unknown): void {
    if (key === "stretchThumbnails") setThumbnailStretch(Boolean(value));
    if (key === "reset") setThumbnailStretch(getConfig().stretchThumbnails);

    // These two don't change what is uploaded.
    if (key === "alwaysShowButton" || key === "stretchThumbnails") return;

    // "Use my custom image" flipped: start or stop sending right away, depending on the new value.
    if (key === "useCustomImage") {
        if (!value) {
            stopSendingPreview();
        } else if (getStreamingState()) {
            void hasAnyPreview(true).then(has => {
                if (has) startSendingPreview();
            });
        }
        return;
    }

    resetSenderFallback();
    requestPreviewResend();
}

function warnAboutConflicts(): void {
    try {
        if (isPluginEnabled("StreamEnhancer")) {
            logger.warn("StreamEnhancer is enabled too. It patches the same line of Discord's preview uploader as this plugin; if the preview still alternates with real frames, disable StreamEnhancer.");
        }
    } catch {
        // PluginManager lookup is only a courtesy warning.
    }
}

// Regexes copied verbatim from StreamEnhancer's patches.ts (they target the same Discord module).
const CANVAS_MATCH = /(\i)\.width=512,\1\.height=288/;
const COPY_MATCH = /(\i)\.width=(\i)\.width,\1\.height=\2\.height/;
const SCALE_MATCH = /(\i)=512\/(\i)\.width,(\i)=Math\.min\(\1,288\/\2\.height\),(\i)=\2\.width\*\3,(\i)=\2\.height\*\3/;
const TIMER_MATCH = /(\i)===(\i)&&\((\i)\?(\i)\.start\(6e4,(\i)\):\4\.start\(3e5,\5\)\)/;

migratePluginSettings("CustomStreamPreview", "CustomStreamPreviewPlus");
export default definePlugin({
    id: "CustomStreamPreview",
    name: "CustomStreamPreview",
    description: "Set a custom image as your Discord stream preview with resolution, quality, flip, filter and timing controls.",
    tags: ["Voice", "Utility"],
    authors: [
        TestcordDevs.dsghwww_41599,
        { name: "omaw (StreamEnhancer)", id: 0n },
        { name: "DavidHiFi (StreamEnhancer fork)", id: 0n }
    ],
    dependencies: ["UserAreaAPI"],
    aliases: ["CustomScreenSharePreview", "CustomStreamPreviewPlus"],
    settings,

    patches: [
        {
            // Discord's own preview uploader posts a real frame of your stream every few minutes, which
            // overwrites the custom preview (the custom/real flip-flop). While this plugin is sending a
            // preview it posts the custom image instead; in real-frame mode it posts the real frame at
            // maximum quality. Same patch point StreamEnhancer uses.
            find: "ApplicationStreamPreviewUploadManager",
            replacement: {
                match: /let (\i)=(\i)\.toDataURL\("image\/jpeg"\);/,
                replace: "let $1=$self.getNativeUploadDataUrl($2);"
            }
        },
        // ── Real-frame mode only (custom image off + Maximum quality on) ───────────────────────────
        // The next three patches are StreamEnhancer's capture-size patches. The getCapture* functions hand
        // back Discord's own numbers (512 × 288, or the canvas size) unless real-frame mode is active.
        {
            find: "ApplicationStreamPreviewUploadManager",
            replacement: {
                match: CANVAS_MATCH,
                replace: "$1.width=$self.getCaptureWidth(512),$1.height=$self.getCaptureHeight(288)"
            }
        },
        {
            find: "ApplicationStreamPreviewUploadManager",
            replacement: {
                match: COPY_MATCH,
                replace: "$1.width=$self.getCaptureWidth($2.width),$1.height=$self.getCaptureHeight($2.height)"
            }
        },
        {
            find: "ApplicationStreamPreviewUploadManager",
            replacement: {
                match: SCALE_MATCH,
                replace: "$1=$self.getCaptureWidth(512)/$2.width,$3=Math.min($1,$self.getCaptureHeight(288)/$2.height),$4=$2.width*$3,$5=$2.height*$3"
            }
        },
        {
            // Discord's own upload timers (1 min retry / 5 min refresh) pass through unchanged, except in
            // real-frame mode. Also hands us Discord's capture-and-upload callback for the Send button.
            find: "Failed to post stream preview",
            replacement: {
                match: TIMER_MATCH,
                replace: "$1===$2&&($3?$4.start($self.getNativeRetryMs(6e4),$5):$4.start($self.getNativeRefreshMs(3e5),$5)),$self.captureUploadTrigger($5)"
            }
        }
    ],
    getNativeUploadDataUrl,
    getCaptureWidth,
    getCaptureHeight,
    getNativeRefreshMs,
    getNativeRetryMs,
    captureUploadTrigger,

    userAreaButton: {
        icon: PreviewIcon,
        render: PreviewButton
    },

    flux: {
        async STREAM_CREATE({ streamKey }: StreamCreateEvent) {
            const parsed = parseStreamKey(streamKey);
            if (!parsed || parsed.userId !== UserStore.getCurrentUser().id) return;

            onOwnStreamCreated(streamKey);

            if (!await hasAnyPreview()) return;
            // The stream may already be gone again while we were reading the saved image.
            if (!isOwnStreamTracked(streamKey)) return;

            startSendingPreview();
        },
        STREAM_DELETE({ streamKey }: StreamDeleteEvent) {
            const parsed = parseStreamKey(streamKey);
            if (!parsed || parsed.userId !== UserStore.getCurrentUser().id) return;

            onOwnStreamDeleted();
        }
    },

    start() {
        setSettingsChangeHandler(handleSettingsChange);
        setThumbnailStretch(getConfig().stretchThumbnails);
        warnAboutConflicts();
    },

    stop() {
        setSettingsChangeHandler(null);
        setThumbnailStretch(false);
        resetSender();
        releasePipeline();
    }
});

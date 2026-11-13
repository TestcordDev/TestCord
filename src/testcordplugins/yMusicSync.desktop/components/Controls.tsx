/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { BaseText } from "@components/BaseText";
import { makeLazy } from "@utils/lazy";
import { formatDurationMs } from "@utils/text";
import { Button, React, Slider, Tooltip, useEffect, useRef, useState } from "@webpack/common";
import type { ComponentProps, ComponentType } from "react";

import { ICONS, TEXT } from "../constants";
import { cl } from "../css";
import { YMusicSyncStore } from "../store";
import type { PlayerSnapshot } from "../types";

type ControlledSliderProps = ComponentProps<typeof Slider> & { value?: number; };
const ControlledSlider: ComponentType<ControlledSliderProps> = Slider;

export function Icon({ path }: { path: string; }) {
    return (
        <svg className={cl("icon")} viewBox="0 0 24 24" aria-hidden focusable={false}>
            <path d={path} fill="currentColor" />
        </svg>
    );
}

const blankLook = makeLazy(() => {
    const looks = Button.Looks as Record<string, string>;
    return looks.BLANK ?? looks.LINK;
});

interface PanelButtonProps {
    label: string;
    onClick(event: React.MouseEvent): void;
    children: React.ReactNode;
    active?: boolean;
    primary?: boolean;
    disabled?: boolean;
}

export function PanelButton({ label, onClick, children, active = false, primary = false, disabled = false }: PanelButtonProps) {
    return (
        <Tooltip text={label}>
            {tooltipProps => (
                <Button
                    {...tooltipProps}
                    aria-label={label}
                    size={Button.Sizes.NONE}
                    look={blankLook()}
                    color={Button.Colors.TRANSPARENT}
                    className={cl("btn", { "btn-primary": primary, "btn-active": active })}
                    disabled={disabled}
                    onClick={(event: React.MouseEvent) => {
                        tooltipProps.onClick?.();
                        onClick(event);
                    }}
                >
                    {children}
                </Button>
            )}
        </Tooltip>
    );
}

export function IconButton({ path, ...props }: { path: string; } & Omit<PanelButtonProps, "children">) {
    return (
        <PanelButton {...props}>
            <Icon path={path} />
        </PanelButton>
    );
}

export function ProgressSlider({ snapshot, disabled }: { snapshot: PlayerSnapshot; disabled: boolean; }) {
    const [, setTick] = useState(0);
    const [dragging, setDragging] = useState(false);
    const duration = Math.max(1, snapshot.durationMs);

    const dragPositionRef = useRef(YMusicSyncStore.positionMs);
    if (!dragging) dragPositionRef.current = YMusicSyncStore.positionMs;
    const position = Math.min(dragPositionRef.current, duration);

    useEffect(() => {
        if (!dragging) return;

        const finish = () => {
            window.setTimeout(() => setDragging(false), 0);
        };
        window.addEventListener("pointerup", finish, true);
        window.addEventListener("pointercancel", finish, true);
        return () => {
            window.removeEventListener("pointerup", finish, true);
            window.removeEventListener("pointercancel", finish, true);
        };
    }, [dragging]);

    useEffect(() => {
        if (!snapshot.isPlaying || dragging) return;

        let timer: number;
        const schedule = () => {
            const remainder = 1000 - (YMusicSyncStore.positionMs % 1000);
            timer = window.setTimeout(() => {
                if (!document.hidden) setTick(current => current + 1);
                schedule();
            }, Math.max(50, remainder));
        };

        schedule();
        return () => window.clearTimeout(timer);
    }, [snapshot.isPlaying, snapshot.positionMs, snapshot.trackId, dragging]);

    return (
        <div className={cl("progress")}>
            <div
                className={cl("progress-track")}
                onPointerDownCapture={() => setDragging(true)}
            >
                <ControlledSlider
                    key={snapshot.trackId}
                    aria-label={TEXT.trackPosition}
                    disabled={disabled}
                    mini
                    hideBubble
                    initialValue={position}
                    value={position}
                    minValue={0}
                    maxValue={duration}
                    keyboardStep={5000}
                    onValueRender={(value: number) => formatDurationMs(value)}
                    asValueChanges={(value: number) => {
                        dragPositionRef.current = value;
                        setDragging(true);
                        setTick(current => current + 1);
                    }}
                    onValueChange={(value: number) => {
                        dragPositionRef.current = value;
                        YMusicSyncStore.seek(value);
                        setDragging(false);
                    }}
                />
            </div>
            <div className={cl("progress-times")}>
                <BaseText size="xs" color="text-muted" className={cl("time")}>
                    {formatDurationMs(position)}
                </BaseText>
                <BaseText size="xs" color="text-muted" className={cl("time")}>
                    {snapshot.durationMs > 0 ? formatDurationMs(snapshot.durationMs) : "--:--"}
                </BaseText>
            </div>
        </div>
    );
}

function volumeIcon(volume: number): string {
    if (volume <= 0) return ICONS.volumeMuted;
    return volume < 50 ? ICONS.volumeLow : ICONS.volumeHigh;
}

export function VolumeSlider({ snapshot, disabled }: { snapshot: PlayerSnapshot; disabled: boolean; }) {
    const [, setTick] = useState(0);
    const [dragging, setDragging] = useState(false);
    const dragVolumeRef = useRef(snapshot.volume);
    if (!dragging) dragVolumeRef.current = snapshot.volume;

    useEffect(() => {
        if (!dragging) return;

        const finish = () => {
            window.setTimeout(() => setDragging(false), 0);
        };
        window.addEventListener("pointerup", finish, true);
        window.addEventListener("pointercancel", finish, true);
        return () => {
            window.removeEventListener("pointerup", finish, true);
            window.removeEventListener("pointercancel", finish, true);
        };
    }, [dragging]);

    return (
        <div
            className={cl("volume")}
            onPointerDownCapture={() => setDragging(true)}
        >
            <IconButton
                label={snapshot.volume <= 0 ? TEXT.unmute : TEXT.mute}
                path={volumeIcon(snapshot.volume)}
                onClick={() => YMusicSyncStore.toggleMute()}
                disabled={disabled}
            />
            <div className={cl("volume-track")}>
                <ControlledSlider
                    aria-label={TEXT.volume}
                    disabled={disabled}
                    mini
                    initialValue={dragVolumeRef.current}
                    value={dragVolumeRef.current}
                    minValue={0}
                    maxValue={100}
                    onValueRender={(value: number) => `${Math.round(value)}%`}
                    asValueChanges={(value: number) => {
                        dragVolumeRef.current = value;
                        setDragging(true);
                        setTick(current => current + 1);
                    }}
                    onValueChange={(value: number) => {
                        dragVolumeRef.current = value;
                        YMusicSyncStore.setVolume(value);
                        setDragging(false);
                    }}
                />
            </div>
        </div>
    );
}

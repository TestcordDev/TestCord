/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Microphone } from "@components/Icons";
import { classNameFactory } from "@utils/css";
import { formatDuration } from "@utils/text";
import { ChannelStore, SelectedChannelStore, Slider, Tooltip, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";
import type { ComponentProps, ComponentType, ReactNode } from "react";

import { channelLabel, nextSpeed, openOrigin, useCurrentSource } from "./core";
import { settings } from "./settings";

const cl = classNameFactory("vc-aib-");
const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

type ControlledSliderProps = ComponentProps<typeof Slider> & { value?: number; };
const ControlledSlider: ComponentType<ControlledSliderProps> = Slider;

export const AudioHeaderIcon = Microphone;

const Svg = ({ d, size = 18 }: { d: string; size?: number; }) => (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path fill="currentColor" d={d} />
    </svg>
);

const PLAY = "M8 5v14l11-7Z";
const PAUSE = "M6 5h4v14H6Zm8 0h4v14h-4Z";
const CLOSE = "m6.7 5.3 5.3 5.29 5.3-5.3 1.4 1.42-5.29 5.3 5.3 5.29-1.42 1.4-5.3-5.29-5.29 5.3-1.4-1.42 5.29-5.3-5.3-5.29Z";
const NOTE = "M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z";
const VOLUME = "M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4Z";
const MUTED = "M3 9v6h4l5 5V4L7 9H3Zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4-2.7-2.7Z";

function time(seconds: number) {
    return formatDuration(Math.max(0, seconds) * 1000);
}

interface IconButtonProps {
    label: string;
    onClick(): void;
    className?: string;
    disabled?: boolean;
    children: ReactNode;
}

function IconButton({ label, onClick, className, disabled, children }: IconButtonProps) {
    return (
        <Tooltip text={label}>
            {tooltipProps => (
                <Button
                    {...tooltipProps}
                    aria-label={label}
                    className={className}
                    disabled={disabled}
                    size="iconOnly"
                    variant="none"
                    onClick={onClick}
                >
                    {children}
                </Button>
            )}
        </Tooltip>
    );
}

export function AudioInBackgroundPlayer() {
    const source = useCurrentSource();
    const { skipSeconds } = settings.use(["skipSeconds"]);
    const selectedChannelId = useStateFromStores([SelectedChannelStore], () => SelectedChannelStore.getChannelId());
    const channelId = source?.channelId;
    const channelName = useStateFromStores([ChannelStore, UserStore], () => channelLabel(channelId), [channelId]);
    const [, setTick] = useState(0);
    const [scrub, setScrub] = useState<number | null>(null);

    // Pure re-render pump for the timeline; paused seeks still need one refresh.
    useEffect(() => {
        if (!source) return;
        let lastPosition = source.read().position;
        const id = setInterval(() => {
            if (document.visibilityState === "hidden") return;
            const { paused, position } = source.read();
            if (!paused || position !== lastPosition) setTick(t => (t + 1) % 1_000_000);
            lastPosition = position;
        }, 250);
        return () => clearInterval(id);
    }, [source]);

    if (!source || !source.isVisible(selectedChannelId)) return null;

    const live = source.read();
    const duration = Math.max(live.duration, live.position, 1);
    const position = Math.min(scrub ?? live.position, duration);
    const skip = (delta: number) => {
        const { position: now, duration: total } = source.read();
        const target = now + delta;
        source.seek(Math.max(0, total > 0 ? Math.min(target, total) : target));
    };

    return (
        <div
            className={cx(cl("player"), !live.paused && cl("playing"), cl(source.kind))}
            aria-label="Audio in background player"
        >
            <div className={cl("kind-icon")}>
                {source.kind === "voice" ? <Microphone width={17} height={17} /> : <Svg d={NOTE} size={16} />}
            </div>

            <IconButton label={`Back ${skipSeconds}s`} className={cx(cl("control"), cl("skip"))} onClick={() => skip(-skipSeconds)}>
                <span className={cl("skip-label")}>−{skipSeconds}</span>
            </IconButton>
            <IconButton label={live.paused ? "Resume" : "Pause"} className={cl("control")} onClick={source.toggle}>
                <Svg d={live.paused ? PLAY : PAUSE} />
            </IconButton>
            <IconButton label={`Forward ${skipSeconds}s`} className={cx(cl("control"), cl("skip"))} onClick={() => skip(skipSeconds)}>
                <span className={cl("skip-label")}>+{skipSeconds}</span>
            </IconButton>

            <Button
                aria-label={`Go to ${channelName}`}
                className={cl("origin")}
                disabled={!source.channelId}
                size="min"
                variant="none"
                onClick={() => openOrigin(source)}
            >
                <span className={cl("origin-copy")}>
                    <span className={cl("title")}>{source.title}</span>
                    <span className={cl("channel")}>{channelName}</span>
                </span>
            </Button>

            <div className={cl("timeline")}>
                <span className={cl("time")}>{time(position)}</span>
                <ControlledSlider
                    key={source.key}
                    aria-label="Position"
                    asValueChanges={setScrub}
                    className={cl("seek")}
                    handleSize={10}
                    hideBubble
                    initialValue={position}
                    maxValue={duration}
                    minValue={0}
                    mini
                    onValueChange={(value: number) => {
                        source.seek(value);
                        setScrub(null);
                    }}
                    onValueRender={time}
                    value={position}
                />
                <span className={cl("time", "time-total")}>{live.duration > 0 ? time(live.duration) : "--:--"}</span>
            </div>

            {source.canVolume && (
                <div className={cl("volume")}>
                    <IconButton label={live.muted ? "Unmute" : "Mute"} className={cl("control")} onClick={source.toggleMute}>
                        <Svg d={live.muted || live.volume === 0 ? MUTED : VOLUME} size={16} />
                    </IconButton>
                    <ControlledSlider
                        key={`${source.key}-volume`}
                        aria-label="Volume"
                        className={cl("volume-slider")}
                        handleSize={10}
                        hideBubble
                        initialValue={live.muted ? 0 : live.volume}
                        maxValue={1}
                        minValue={0}
                        mini
                        onValueChange={(value: number) => source.setVolume(value)}
                        onValueRender={(v: number) => `${Math.round(v * 100)}%`}
                        value={live.muted ? 0 : live.volume}
                    />
                </div>
            )}

            <Tooltip text="Change playback speed">
                {tooltipProps => (
                    <Button
                        {...tooltipProps}
                        aria-label={`Playback speed ${live.speed} times`}
                        className={cl("speed")}
                        size="min"
                        variant="none"
                        onClick={() => source.setSpeed(nextSpeed(live.speed))}
                    >
                        {live.speed}×
                    </Button>
                )}
            </Tooltip>
            <IconButton label="Close player" className={cx(cl("control"), cl("close"))} onClick={source.stop}>
                <Svg d={CLOSE} size={16} />
            </IconButton>
        </div>
    );
}

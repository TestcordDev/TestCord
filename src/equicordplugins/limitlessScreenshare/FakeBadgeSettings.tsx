/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Paragraph } from "@components/Paragraph";
import { Slider } from "@webpack/common";

import { cl } from ".";
import { BADGE_FPS_PRESETS, BADGE_RESOLUTION_PRESETS, getBadgeConfig } from "./badge";
import { settings } from "./settings";

// Sliders snap to evenly spaced presets (same approach as StreamEnhancer's NumberEditor).
const nearestIndex = (value: number, choices: readonly number[]) =>
    choices.reduce((best, next, index) => Math.abs(next - value) < Math.abs(choices[best] - value) ? index : best, 0);

const choiceAt = (position: number, choices: readonly number[]) =>
    choices[Math.max(0, Math.min(choices.length - 1, Math.round(position)))];

// At most ~5 marker labels, so they never overlap.
const showLabel = (index: number, count: number) =>
    index === count - 1 || index % Math.max(1, Math.ceil((count - 1) / 4)) === 0;

type PresetSliderProps = {
    label: string;
    value: number;
    choices: readonly number[];
    format: (value: number) => string;
    onChange: (value: number) => void;
};

function PresetSlider({ label, value, choices, format, onChange }: PresetSliderProps) {
    const render = (position: number) => format(choiceAt(position, choices));

    return (
        <div className={cl("badge-control")}>
            <Paragraph size="sm" weight="semibold" className={cl("badge-label")}>
                {label}: {format(value)}
            </Paragraph>
            <Slider
                minValue={0}
                maxValue={choices.length - 1}
                markers={choices.map((_, index) => index)}
                initialValue={nearestIndex(value, choices)}
                keyboardStep={1}
                stickToMarkers={true}
                onValueChange={(position: number) => onChange(choiceAt(position, choices))}
                onMarkerRender={(position: number) => (
                    <span className={cl("badge-slider-marker")}>{showLabel(position, choices.length) ? render(position) : ""}</span>
                )}
                onValueRender={render}
            />
        </div>
    );
}

export function FakeBadgeSettings() {
    const store = settings.use(["fakeBadgeEnabled", "fakeBadgeHeight", "fakeBadgeFps"]);
    const badge = getBadgeConfig(store);

    return (
        <section className={cl("badge-settings")}>
            <PresetSlider
                label="Fake badge resolution"
                value={badge.height}
                choices={BADGE_RESOLUTION_PRESETS}
                format={value => `${value}p`}
                onChange={value => { settings.store.fakeBadgeHeight = value; }}
            />
            <PresetSlider
                label="Fake badge FPS"
                value={badge.fps}
                choices={BADGE_FPS_PRESETS}
                format={value => `${value} FPS`}
                onChange={value => { settings.store.fakeBadgeFps = value; }}
            />
            <Paragraph size="sm" className={cl("badge-note")}>
                Only changes the resolution/FPS shown on your stream badge, for you and for viewers. The real capture quality, bitrate and the Limitless sliders are not affected. Takes effect for viewers when the stream starts or its quality changes, so restart the screen share after editing these values.
            </Paragraph>
        </section>
    );
}

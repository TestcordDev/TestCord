/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Fork of LimitlessScreenshare (KawaiianPizza) with the "fake badge" feature ported from
// StreamEnhancer (omaw / DavidHiFi). All original Limitless code paths are unchanged; the fake
// badge is additive and a pass-through while it is switched off.

import "./style.css";

import { migratePluginSettings } from "@api/Settings";
import { EquicordDevs, TestcordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { MediaEngineStore, Menu } from "@webpack/common";

import { advertiseBadge, applyBadgeFps, applyBadgeResolution, getBadgeConfig } from "./badge";
import { CustomRange } from "./CustomRange";
import { MIN_FPS, MIN_RESOLUTION, settings } from "./settings";

export const cl = classNameFactory("vc-limitlessScreenshare-");

let badgeErrorLogged = false;
const logger = new Logger("LimitlessScreenshareBadges");
const logBadgeError = (error: unknown) => {
    if (badgeErrorLogged) return;
    badgeErrorLogged = true;
    logger.error("Fake badge failed. Falling back to the real values.", error);
};

type CustomPresetListProps = {
    onChange: (value: number) => void,
    initialValue: number,
    group: string,
    id: string,
    list: {
        label: string;
        value: number;
    }[];
};

const CustomPresetList = ({ onChange, initialValue, group, id, list }: CustomPresetListProps) => {
    return list.map(({ label, value }, index) =>
        <Menu.MenuRadioItem
            key={index}
            group={`${group}`}
            id={`${id}-${value}`}
            action={() => onChange(value)}
            checked={initialValue === value}
            label={label}>
        </Menu.MenuRadioItem>
    );
};

migratePluginSettings("LimitlessScreenshare", "LimitlessScreenshareBadges");
export default definePlugin({
    id: "LimitlessScreenshare",
    name: "LimitlessScreenshare",
    description: "Adds a slider for screenshare resolution and fps, plus a fake resolution/FPS stream badge.",
    authors: [EquicordDevs.KawaiianPizza, TestcordDevs.dsghwww_41599],
    aliases: ["LimitlessScreenshareBadges"],
    tags: ["Utility", "Voice"],
    settings,
    patches: [
        {
            find: '"canStreamWithSettings"',
            replacement: {
                match: /canStreamWithSettings\([^)]*\)\{|(?=if\(\i===\i\.\i.PRESET_AUTO\))/,
                replace: "$&return !0;"
            }
        },
        {
            find: '"stream-option-notify"',
            replacement: [
                {
                    match: /(?<=#{intl::IG5n0X::raw}\),children:).{0,150}checked:(\i)===.{0,80}action:\(\)=>(\(function.{0,150}resolution:\i\}\)\}\)).{0,5}\i\)\}\)/,
                    replace: "[...$self.OptionsRange($2,$1,true)]"
                },
                {
                    match: /(?<=#{intl::SkkeIt::raw}\),children:).{0,90}checked:(\i)===.{0,200}action:\(\)=>(\(function.{0,500}fps:\i\}\)\}\)).{0,5}\i\)\)/,
                    replace: "[...$self.OptionsRange($2,$1,false)]"
                }
            ]
        },
        {
            find: '"stream-settings-audio-enable"',
            replacement: [
                {
                    match: /((\i)\((\i),\i,\i,(\i\.\i\.RESOLUTION)\)\}.{0,200}#{intl::SCREENSHARE_FRAME_RATE}\),children:)\i/,
                    replace: "$1[...$self.SettingsRange($2,[$3,$4],false)]"
                },
                {
                    match: /((\i)\((\i),\i,\i,(\i\.\i\.RESOLUTION)\)\}.{0,300}#{intl::STREAM_RESOLUTION}\),children:)\i/,
                    replace: "$1[...$self.SettingsRange($2,[$3,$4],true)]"
                },
            ]
        },
        // Fake badge (from StreamEnhancer): what viewers see in the stream badge
        {
            find: /sendVideo\(\i,\i,\i,\i\)\{let \i=this\._socket;/,
            replacement: {
                match: /this\._sentVideo&&(\i)\.video\((\i),(\i),(\i),(\i)\)/,
                replace: "this._sentVideo&&$1.video($2,$3,$4,$self.advertiseBadge(this,$5))"
            }
        },
        // Fake badge (from StreamEnhancer): the badge on your own stream tile
        {
            find: '"useMaxQuality"',
            replacement: {
                match: /(\i===\i\.user\.id\?)(\{maxFrameRate:)(\i)\.fps,maxResolution:(\(0,\i\.\i\)\("useMaxQuality",\i,\{[^{}]+\},\i\.fps\))(\})/,
                replace: "$1$2$self.getBadgeFps($3.fps),maxResolution:$self.getBadgeResolution($4)$5"
            }
        }
    ],
    OptionsRange(changeStream: (value: number) => void, initialValue: number, isResolution: boolean) {
        const { maxFPS, maxResolution, roundResolution, resolutions, fpss } = settings.store;
        const step = roundResolution ? 10 : 1;

        return [
            CustomRange(isResolution ? {
                onChange: (value: number) => changeStream(value),
                initialValue: initialValue / step,
                minMax: [MIN_RESOLUTION, maxResolution],
                step,
                group: "resolution",
                id: "stream-option-resolution",
                suffix: "p"
            } : {
                onChange: (value: number) => changeStream(value),
                initialValue,
                minMax: [MIN_FPS, maxFPS],
                group: "frame-rate",
                id: "stream-option-frame-rate",
                suffix: "fps"
            }),
            ...CustomPresetList({
                onChange: (value: number) => changeStream(value),
                initialValue,
                group: isResolution ? "resolution" : "frame-rate",
                id: isResolution ? "stream-option-resolution" : "stream-option-frame-rate",
                list: isResolution ? resolutions : fpss
            })
        ];
    },
    SettingsRange(changeStream: (boolean: boolean, resolution: number, fps: number, analyticsType: string) => void, params: [boolean, string], isResolution: boolean) {
        const { maxFPS, maxResolution, roundResolution, resolutions, fpss } = settings.store;
        const step = roundResolution ? 10 : 1;
        const [p1, p2] = params;
        const getGoLiveSource = () =>
            MediaEngineStore.getGoLiveSource?.()
            ?? (MediaEngineStore as any).getState?.()?.goLiveSource
            ?? (MediaEngineStore as any).goLiveSource;
        const getResolution = () => getGoLiveSource()?.quality?.resolution || 720;
        const getFPS = () => getGoLiveSource()?.quality?.frameRate || 30;

        return [
            CustomRange(isResolution ? {
                onChange: (value: number) => changeStream(p1, value, getFPS(), p2),
                initialValue: getResolution() / step,
                minMax: [MIN_RESOLUTION, maxResolution],
                step,
                group: "stream-settings-resolution",
                id: "stream-settings-resolution",
                suffix: "p"
            } : {
                onChange: (value: number) => changeStream(p1, getResolution(), value, p2),
                initialValue: getFPS(),
                minMax: [MIN_FPS, maxFPS],
                group: "stream-settings-fps",
                id: "stream-settings-fps",
                suffix: " FPS"
            }),
            ...CustomPresetList(isResolution ? {
                onChange: (value: number) => changeStream(p1, value, getFPS(), p2),
                initialValue: getResolution(),
                group: "stream-settings-resolution",
                id: "stream-settings-resolution",
                list: resolutions
            } : {
                onChange: (value: number) => changeStream(p1, getResolution(), value, p2),
                initialValue: getFPS(),
                group: "stream-settings-fps",
                id: "stream-settings-fps",
                list: fpss
            })
        ];
    },
    // Fake badge hooks, called from the patches above. They never throw: on any error the
    // original value is returned, so the real stream is never affected.
    advertiseBadge(rtc: { context?: string; } | null | undefined, streams: unknown) {
        try {
            return advertiseBadge(rtc, streams, getBadgeConfig(settings.store));
        } catch (e) {
            logBadgeError(e);
            return streams;
        }
    },
    getBadgeFps(fps: number) {
        try {
            return applyBadgeFps(fps, getBadgeConfig(settings.store));
        } catch (e) {
            logBadgeError(e);
            return fps;
        }
    },
    getBadgeResolution(resolution: { width: number; height: number; type: unknown; }) {
        try {
            return applyBadgeResolution(resolution, getBadgeConfig(settings.store));
        } catch (e) {
            logBadgeError(e);
            return resolution;
        }
    },
});

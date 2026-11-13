/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled } from "@api/PluginManager";
import { Activity } from "@vencord/discord-types";
import { React, UserStore, useStateFromStores } from "@webpack/common";

import { isModuleEnabled } from "../../state";
import { LocalActivityStore, PresenceStore, RunningGameStore, SelfPresenceStore } from "../index";
import { ActivityIconProps, ActivityInfoProps } from "../types";
import { formatDuration, resolveActivityData } from "../utils";

let activeCarouselIndex = 0;
const carouselListeners = new Set<() => void>();

function setCarouselIndex(newIndex: number) {
    activeCarouselIndex = newIndex;
    carouselListeners.forEach(fn => fn());
}

function useCarouselIndex(maxCount: number): [number, (dir: number) => void] {
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);

    React.useEffect(() => {
        carouselListeners.add(forceUpdate);
        return () => void carouselListeners.delete(forceUpdate);
    }, []);

    const safeIndex = maxCount > 0 ? ((activeCarouselIndex % maxCount) + maxCount) % maxCount : 0;

    const step = (dir: number) => {
        if (maxCount <= 1) return;
        setCarouselIndex(((safeIndex + dir) % maxCount + maxCount) % maxCount);
    };

    return [safeIndex, step];
}

function useTimerTick(hasTimer: boolean): void {
    const [, forceUpdate] = React.useReducer(x => x + 1, 0);

    React.useEffect(() => {
        if (!hasTimer) return;
        const interval = setInterval(() => forceUpdate(), 1000);
        return () => clearInterval(interval);
    }, [hasTimer]);
}

function isSongActivity(act: Activity): boolean {
    return (
        act.type === 2 ||
        act.name?.toLowerCase() === "spotify" ||
        act.name?.toLowerCase() === "tidal" ||
        Boolean((act as { sync_id?: string; }).sync_id) ||
        Boolean(act.party?.id?.startsWith("spotify:"))
    );
}

export function getUserActivities(): Activity[] {
    const currentUser = UserStore.getCurrentUser();
    const selfPres: Activity[] = SelfPresenceStore?.getActivities?.() ?? [];
    const localActs: Activity[] = LocalActivityStore?.getActivities?.() ?? [];
    const presenceActs: Activity[] = currentUser ? (PresenceStore?.getActivities?.(currentUser.id) ?? []) : [];

    const combined = [...selfPres, ...localActs, ...presenceActs];
    const seen = new Set<string>();
    const unique: Activity[] = [];
    const musicControlsOn = isPluginEnabled("MusicControls") || isModuleEnabled("music-controls");

    for (const act of combined) {
        if (!act || act.type === 4) continue;
        if (musicControlsOn && isSongActivity(act)) continue;
        const key = `${act.application_id ?? ""}:${act.name}`;
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(act);
        }
    }

    const visibleGame = RunningGameStore?.getVisibleGame?.();
    if (visibleGame && !(musicControlsOn && visibleGame.name?.toLowerCase() === "spotify")) {
        const gameStart = (visibleGame as { start?: number; }).start ?? visibleGame.lastLaunched;
        const gameIdx = unique.findIndex(a =>
            (visibleGame.id && a.application_id === visibleGame.id) ||
            a.name?.toLowerCase() === visibleGame.name?.toLowerCase()
        );
        if (gameIdx > 0) {
            const [gameAct] = unique.splice(gameIdx, 1);
            unique.unshift(gameAct);
        } else if (gameIdx === -1) {
            unique.unshift({
                type: 0,
                name: visibleGame.name,
                application_id: visibleGame.id,
                timestamps: gameStart ? { start: gameStart } : undefined
            } as Activity);
        }
    }

    return unique;
}

function ActivitySwitcher({
    index,
    count,
    step
}: {
    index: number;
    count: number;
    step: (dir: number) => void;
}) {
    if (count <= 1) return null;

    const stop = (e: React.SyntheticEvent) => e.stopPropagation();

    return (
        <div
            className="vc-actbanner-carousel"
            onClick={stop}
            onMouseDown={stop}
            role="toolbar"
            aria-label="Activity switcher"
        >
            <button
                type="button"
                className="vc-actbanner-carousel-btn"
                onClick={e => {
                    stop(e);
                    step(-1);
                }}
                onMouseDown={stop}
                aria-label="Previous activity"
                title="Previous activity"
            >
                ◀
            </button>
            <span className="vc-actbanner-carousel-count">
                {index + 1}/{count}
            </span>
            <button
                type="button"
                className="vc-actbanner-carousel-btn"
                onClick={e => {
                    stop(e);
                    step(1);
                }}
                onMouseDown={stop}
                aria-label="Next activity"
                title="Next activity"
            >
                ▶
            </button>
        </div>
    );
}

export function ActivityIcon({
    name,
    IconComponent,
    defaultIcon
}: Partial<ActivityIconProps> = {}) {
    const activities = useStateFromStores([LocalActivityStore, SelfPresenceStore, PresenceStore, RunningGameStore].filter(Boolean), getUserActivities);
    const [carouselIndex, stepCarousel] = useCarouselIndex(activities.length);

    if (activities.length === 0) {
        return <>{defaultIcon}</>;
    }

    const currentActivity = activities[carouselIndex] ?? activities[0];
    const data = resolveActivityData(currentActivity);

    let icon: React.ReactNode;

    if (!data.largeImage?.src) {
        icon = IconComponent && currentActivity.name?.toLowerCase() !== name?.toLowerCase() ? (
            <IconComponent
                name={currentActivity.name}
                application={data.application}
                game={{ id: currentActivity.application_id, name: currentActivity.name }}
                isStreaming={false}
            />
        ) : (
            <>{defaultIcon}</>
        );
    } else {
        icon = (
            <div
                className="vc-actbanner-icon-slot"
                title={data.largeImage.tooltip ?? data.name}
                style={{ position: "relative", width: 40, height: 40, minWidth: 40, minHeight: 40, maxWidth: 40, maxHeight: 40, flexShrink: 0 }}
            >
                <img
                    className="vc-actbanner-large-cover"
                    src={data.largeImage.src}
                    alt={data.largeImage.alt ?? data.name}
                    style={{ width: 40, height: 40, borderRadius: 8, objectFit: "cover", display: "block" }}
                    onError={e => {
                        (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                />
                {data.smallImage?.src && (
                    <img
                        className="vc-actbanner-small-badge"
                        src={data.smallImage.src}
                        alt={data.smallImage.alt ?? ""}
                        title={data.smallImage.tooltip}
                        style={{
                            position: "absolute",
                            bottom: -2,
                            right: -2,
                            width: 16,
                            height: 16,
                            borderRadius: "50%",
                            border: "2px solid var(--background-secondary-alt, #232428)",
                            objectFit: "cover"
                        }}
                        onError={e => {
                            (e.currentTarget as HTMLImageElement).style.display = "none";
                        }}
                    />
                )}
            </div>
        );
    }

    // Single activity: nothing to switch, render the icon exactly as before
    if (activities.length <= 1) return <>{icon}</>;

    // Switcher on top, icon below
    return (
        <div className="vc-actbanner-icon-column">
            <ActivitySwitcher index={carouselIndex} count={activities.length} step={stepCarousel} />
            {icon}
        </div>
    );
}

export function ActivityInfo({
    name,
    TitleComponent,
    defaultTitle,
    defaultStatus
}: Partial<ActivityInfoProps> = {}) {
    const activities = useStateFromStores([LocalActivityStore, SelfPresenceStore, PresenceStore, RunningGameStore].filter(Boolean), getUserActivities);
    const visibleGame = useStateFromStores([RunningGameStore].filter(Boolean), () => RunningGameStore?.getVisibleGame?.());
    // Subscribes to carousel changes so the text updates when the switcher is used
    const [carouselIndex] = useCarouselIndex(activities.length);

    const currentActivity = activities[carouselIndex] ?? activities[0];
    const data = currentActivity ? resolveActivityData(currentActivity) : undefined;
    const visibleGameStart = (visibleGame as { start?: number; } | null | undefined)?.start ?? visibleGame?.lastLaunched;
    const hasTimestamps = Boolean(data?.timestamps?.start || data?.timestamps?.end || visibleGameStart);
    useTimerTick(hasTimestamps);

    if (!data) {
        const gameElapsed = visibleGameStart ? formatDuration(visibleGameStart) : undefined;
        return (
            <>
                <div className="vc-actbanner-header-row">
                    <div className="vc-actbanner-title-wrapper">
                        {defaultTitle}
                    </div>
                </div>
                {gameElapsed && (
                    <div className="vc-actbanner-line vc-actbanner-timer">
                        {gameElapsed}
                    </div>
                )}
                {defaultStatus}
            </>
        );
    }

    const isRunningGame = Boolean(name && currentActivity.name?.toLowerCase() === name.toLowerCase());
    const formattedTime = (data.timestamps?.start || data.timestamps?.end)
        ? formatDuration(data.timestamps.start, data.timestamps.end)
        : (isRunningGame && visibleGameStart ? formatDuration(visibleGameStart) : undefined);

    const titleElement = TitleComponent ? (
        <TitleComponent name={currentActivity.name} applicationId={currentActivity.application_id} />
    ) : (
        isRunningGame ? (defaultTitle ?? <span>{currentActivity.name}</span>) : <span>{currentActivity.name}</span>
    );

    return (
        <>
            <div className="vc-actbanner-header-row">
                <div className="vc-actbanner-title-wrapper">
                    {titleElement}
                </div>
            </div>

            {data.details && (
                <div className="vc-actbanner-line vc-actbanner-details" title={data.details}>
                    {data.details}
                </div>
            )}

            {data.state && (
                <div className="vc-actbanner-line vc-actbanner-state" title={data.state}>
                    {data.state}
                </div>
            )}

            {formattedTime && (
                <div className="vc-actbanner-line vc-actbanner-timer">
                    {formattedTime}
                </div>
            )}

            {isRunningGame && defaultStatus}
        </>
    );
}

export function ActivityBannerWidget() {
    return null;
}

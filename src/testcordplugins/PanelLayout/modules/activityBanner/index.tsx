/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { isPluginEnabled } from "@api/PluginManager";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import { filters, waitFor } from "@webpack";
import { PresenceStore, React, RunningGameStore, SelfPresenceStore } from "@webpack/common";

import { isModuleEnabled } from "../state";
import type { UserAreaModule } from "../types";
import { ActivityBannerWidget, ActivityIcon, ActivityInfo, getUserActivities } from "./components/ActivityCard";
import { ActivityIconProps, ActivityInfoProps } from "./types";

interface SyntheticGame {
    id: string;
    name: string;
    origGameName: string;
    processName: string;
    isRpc: boolean;
}

export let LocalActivityStore: any;
waitFor(filters.byStoreName("LocalActivityStore"), m => { LocalActivityStore = m; }, { isIndirect: true });

export { PresenceStore, RunningGameStore, SelfPresenceStore };

export function getExtraActivityStores() {
    return [LocalActivityStore, SelfPresenceStore, PresenceStore].filter(Boolean);
}

let cardRenderer: ((app: unknown, game: unknown, opts: { isGameRunning: boolean }) => React.ReactNode) | null = null;
let wasRenderedInEI = false;

export function saveRenderer(fn: (app: unknown, game: unknown, opts: { isGameRunning: boolean }) => React.ReactNode) {
    cardRenderer = fn;
    wasRenderedInEI = false;
}

export function markRenderedInEI() {
    wasRenderedInEI = true;
}

export function renderStreamingGame(app: unknown, game: unknown) {
    if (!isModuleEnabled("activity-banner")) return null;
    if (wasRenderedInEI) return null;
    return cardRenderer?.(app, game, { isGameRunning: true });
}

export function getVisibleGameOrRpc(game: unknown): unknown {
    if (!isModuleEnabled("activity-banner")) return game;
    const musicControlsOn = isPluginEnabled("MusicControls") || isModuleEnabled("music-controls");
    if (musicControlsOn && game && (game as { name?: string; }).name?.toLowerCase() === "spotify") {
        game = null;
    }
    if (game) return game;
    const activities = getUserActivities();
    if (activities.length === 0) return null;
    const first = activities[0];
    const synthetic: SyntheticGame = {
        id: first.application_id ?? "0",
        name: first.name,
        origGameName: first.name,
        processName: first.name,
        isRpc: true
    };
    return synthetic;
}

export const renderActivityInfo = ErrorBoundary.wrap((props: ActivityInfoProps) => {
    if (!isModuleEnabled("activity-banner")) {
        return (
            <>
                {props.defaultTitle}
                {props.defaultStatus}
            </>
        );
    }
    return <ActivityInfo {...props} />;
}, {
    fallback: ({ wrappedProps }: { wrappedProps: ActivityInfoProps; }) => (
        <>
            {wrappedProps.defaultTitle}
            {wrappedProps.defaultStatus}
        </>
    )
});

export const renderActivityIcon = ErrorBoundary.wrap((props: ActivityIconProps) => {
    if (!isModuleEnabled("activity-banner")) {
        return <>{props.defaultIcon}</>;
    }
    return <ActivityIcon {...props} />;
}, {
    fallback: ({ wrappedProps }: { wrappedProps: ActivityIconProps; }) => <>{wrappedProps.defaultIcon}</>
});

export const activityBannerPatches = [
    {
        find: "isForceShowSharingPopout",
        replacement: [
            {
                match: /children:\[null!=(\i)\?\(0,(\i)\.jsx\)\((\i),{name:\1,applicationId:(\i)\?\.id}\):null,\(0,\2\.jsx\)\((\i),({isCurrentlyRunningGame:(\i),(?:gamePid:\i\?\.pid,)?onClickNotSharing:(\i),isSharingPopoutOpen:\i})\)]/,
                replace: "children:$self.renderActivityInfo({name:$1,application:$4,isCurrentlyRunningGame:$7,onClickNotSharing:$8,TitleComponent:$3,defaultTitle:null!=$1?(0,$2.jsx)($3,{name:$1,applicationId:$4?.id}):null,defaultStatus:(0,$2.jsx)($5,$6)})"
            },
            {
                match: /getId\(\)\),(\i)=\(0,(\i\.\i)\)\(\[(\i\.\i),(\i\.\i)\],\(\)=>(\(0,\i\.\i\)\([^)]+\))\)/,
                replace: "getId()),$1=(0,$2)([$3,$4,...$self.getExtraActivityStores()],()=>$self.getVisibleGameOrRpc($5))"
            },
            {
                match: /\(0,(\i)\.jsx\)\((\i),({(?:gameRecord:\i,)?name:(\i),(?:gameRecord:\i,)?application:(\i),game:(\i),isStreaming:(\i),ref:(\i)})\)/,
                replace: "$self.renderActivityIcon({name:$4,application:$5,game:$6,isStreaming:$7,ref:$8,IconComponent:$2,defaultIcon:(0,$1.jsx)($2,$3)})"
            },
            {
                match: /(\i)\?(\i)\((\i),(\i),{isGameRunning:!0}\)/,
                replace: "($self.saveRenderer($2),$1)?($self.markRenderedInEI(),$2($3,$4,{isGameRunning:!0}))"
            },
            {
                match: /children:\[(\i),\(0,(\i)\.jsx\)\((\i),{stream:(\i),canGoLive:(\i),(?:canGoLiveActivity:\i,)?isStreaming:(\i),channel:(\i),canStream:(\i),runningGame:(\i),activity:(\i),application:(\i),/,
                replace: "children:[$1,($6&&null!=$9?$self.renderStreamingGame($11,$9):null),(0,$2.jsx)($3,{stream:$4,canGoLive:$5,isStreaming:$6,channel:$7,canStream:$8,runningGame:$9,activity:$10,application:$11,"
            }
        ]
    }
];

export const activityBannerModule: Omit<UserAreaModule, "order" | "enabled"> = {
    id: "activity-banner",
    name: "Activity Banner",
    description: "Displays rich presence details, custom game icons, elapsed timer, and carousel switcher.",
    authors: [TestcordDevs.sirphantom89],
    version: "1.0.0",
    tags: ["Utility", "Activity", "Rich Presence"],
    position: "above",
    render: ActivityBannerWidget,
};

export { ActivityBannerWidget };
export * from "./components/ActivityCard";
export * from "./types";
export * from "./utils";

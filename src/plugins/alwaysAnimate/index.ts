/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { classNameToSelector } from "@utils/css";
import definePlugin, { OptionType } from "@utils/types";
import { findCssClassesLazy } from "@webpack";

const MemberListClasses = findCssClassesLazy("members", "membersWrap");

let memberFreezeEl: HTMLStyleElement | null = null;

function updateMemberListFreeze(enabled: boolean) {
    if (!enabled) {
        memberFreezeEl?.remove();
        memberFreezeEl = null;
        return;
    }
    const selectors: string[] = [];
    for (const key of ["members", "membersWrap"] as const) {
        const cls = (MemberListClasses as Record<string, unknown>)[key];
        if (typeof cls === "string" && cls) {
            try {
                const sel = classNameToSelector(cls);
                selectors.push(sel, `${sel} *`);
            } catch { /* class not resolved yet, skip */ }
        }
    }
    if (!selectors.length) return;
    // Pausing settles the compositor: gradient and nameplate art stays visible
    // but stops repainting every frame. Overrides Discord's infinite member
    // list keyframe animations.
    const css = `${selectors.join(",")} { animation-play-state: paused !important; }`;
    if (!memberFreezeEl) {
        memberFreezeEl = document.createElement("style");
        memberFreezeEl.id = "vc-always-animate-member-freeze";
        document.head?.appendChild(memberFreezeEl);
    }
    if (memberFreezeEl.textContent !== css) memberFreezeEl.textContent = css;
}

const NAMEPLATE_SRC_RE = /collectibles-shop\/[^/]+\/video|nameplates?\//i;
const NAMEPLATE_HOVER_HOST_SEL = '[class*="member_"], [class*="channel_"], [class*="panels_"], [role="listitem"]';

interface TrackedNameplateVideo {
    visible: boolean;
    isAccount: boolean;
    cleanup: () => void;
}

let nameplateGuardActive = false;
let nameplateIntersectionObserver: IntersectionObserver | null = null;
let nameplateMutationObserver: MutationObserver | null = null;
let nameplateVisibilityHandler: (() => void) | null = null;
const trackedNameplateVideos = new Map<HTMLVideoElement, TrackedNameplateVideo>();
const pendingSourceVideos = new WeakSet<HTMLVideoElement>();
let hoveredNameplateVideo: HTMLVideoElement | null = null;
let activeNameplateVideo: HTMLVideoElement | null = null;

function getVideoSourceUrl(video: HTMLVideoElement): string {
    if (video.currentSrc) return video.currentSrc;
    if (video.src) return video.src;
    const source = video.querySelector("source");
    return source?.getAttribute("src") ?? "";
}

function isNameplateVideo(video: HTMLVideoElement): boolean {
    const src = getVideoSourceUrl(video);
    return src.length > 0 && NAMEPLATE_SRC_RE.test(src);
}

function pauseNameplateVideo(video: HTMLVideoElement) {
    if (video.paused) return;
    if (video.readyState >= 2) {
        video.pause();
        return;
    }
    // Wait for first decoded frame before pausing so paused nameplates never render blank.
    const onFirstFrame = () => {
        if (nameplateGuardActive && video !== activeNameplateVideo && !video.paused) {
            video.pause();
        }
    };
    video.addEventListener("loadeddata", onFirstFrame, { once: true });
}

function pickActiveNameplateVideo(): HTMLVideoElement | null {
    if (typeof document !== "undefined" && document.hidden) return null;

    if (hoveredNameplateVideo && trackedNameplateVideos.get(hoveredNameplateVideo)?.visible) {
        return hoveredNameplateVideo;
    }

    let firstVisible: HTMLVideoElement | null = null;
    for (const [video, info] of trackedNameplateVideos) {
        if (!info.visible || !video.isConnected) continue;
        if (info.isAccount) return video;
        if (!firstVisible) firstVisible = video;
    }
    return firstVisible;
}

function reconcileNameplateVideos() {
    if (!nameplateGuardActive) return;

    const nextActive = pickActiveNameplateVideo();
    activeNameplateVideo = nextActive;

    for (const [video] of trackedNameplateVideos) {
        if (!video.isConnected) {
            untrackNameplateVideo(video);
            continue;
        }
        if (video === nextActive) {
            if (video.paused) video.play().catch(() => { /* autoplay/detach */ });
        } else {
            pauseNameplateVideo(video);
        }
    }
}

function untrackNameplateVideo(video: HTMLVideoElement) {
    const info = trackedNameplateVideos.get(video);
    if (!info) return;
    trackedNameplateVideos.delete(video);
    nameplateIntersectionObserver?.unobserve(video);
    info.cleanup();
    if (hoveredNameplateVideo === video) hoveredNameplateVideo = null;
    if (activeNameplateVideo === video) activeNameplateVideo = null;
}

function trackNameplateVideo(video: HTMLVideoElement) {
    if (!nameplateGuardActive || trackedNameplateVideos.has(video)) return;

    const src = getVideoSourceUrl(video);
    if (!src) {
        if (!pendingSourceVideos.has(video)) {
            pendingSourceVideos.add(video);
            video.addEventListener("loadeddata", () => {
                if (nameplateGuardActive && video.isConnected && isNameplateVideo(video)) {
                    trackNameplateVideo(video);
                    reconcileNameplateVideos();
                }
            }, { once: true });
        }
        return;
    }

    if (!NAMEPLATE_SRC_RE.test(src)) return;

    const cls = typeof video.className === "string" ? video.className : "";
    const isAccount = cls.includes("account_") || video.closest('[class*="panels_"]') !== null;
    const hoverHost = video.closest<HTMLElement>(NAMEPLATE_HOVER_HOST_SEL) ?? video.parentElement?.parentElement ?? video.parentElement;

    const onEnter = () => {
        const info = trackedNameplateVideos.get(video);
        if (info) info.visible = true;
        hoveredNameplateVideo = video;
        reconcileNameplateVideos();
    };
    const onLeave = () => {
        if (hoveredNameplateVideo === video) {
            hoveredNameplateVideo = null;
            reconcileNameplateVideos();
        }
    };
    const onPlay = () => {
        if (nameplateGuardActive && video !== activeNameplateVideo) {
            pauseNameplateVideo(video);
        }
    };

    hoverHost?.addEventListener("mouseenter", onEnter);
    hoverHost?.addEventListener("mouseleave", onLeave);
    video.addEventListener("play", onPlay);

    const initiallyVisible = nameplateIntersectionObserver ? isAccount : true;

    trackedNameplateVideos.set(video, {
        visible: initiallyVisible,
        isAccount,
        cleanup: () => {
            hoverHost?.removeEventListener("mouseenter", onEnter);
            hoverHost?.removeEventListener("mouseleave", onLeave);
            video.removeEventListener("play", onPlay);
        }
    });

    nameplateIntersectionObserver?.observe(video);
}

function updateNameplateVideoGuard(enabled: boolean) {
    if (!enabled) {
        if (!nameplateGuardActive) return;
        nameplateGuardActive = false;
        nameplateMutationObserver?.disconnect();
        nameplateMutationObserver = null;
        nameplateIntersectionObserver?.disconnect();
        nameplateIntersectionObserver = null;
        if (nameplateVisibilityHandler) {
            document.removeEventListener("visibilitychange", nameplateVisibilityHandler);
            nameplateVisibilityHandler = null;
        }
        const videosToResume = Array.from(trackedNameplateVideos.keys());
        for (const video of videosToResume) untrackNameplateVideo(video);
        hoveredNameplateVideo = null;
        activeNameplateVideo = null;
        for (const video of videosToResume) {
            if (video.isConnected && video.paused) video.play().catch(() => { /* ignore */ });
        }
        return;
    }

    if (nameplateGuardActive || typeof document === "undefined" || !document.body) return;
    nameplateGuardActive = true;

    if (typeof IntersectionObserver !== "undefined") {
        nameplateIntersectionObserver = new IntersectionObserver(entries => {
            let changed = false;
            for (const entry of entries) {
                const video = entry.target as HTMLVideoElement;
                const info = trackedNameplateVideos.get(video);
                if (!info) continue;
                if (info.visible !== entry.isIntersecting) {
                    info.visible = entry.isIntersecting;
                    changed = true;
                }
            }
            if (changed) reconcileNameplateVideos();
        }, { threshold: 0 });
    }

    const existingVideos = document.getElementsByTagName("video");
    for (let i = 0; i < existingVideos.length; i++) {
        trackNameplateVideo(existingVideos[i]);
    }
    reconcileNameplateVideos();

    if (typeof MutationObserver !== "undefined") {
        nameplateMutationObserver = new MutationObserver(records => {
            let changed = false;
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node instanceof HTMLVideoElement) {
                        trackNameplateVideo(node);
                        changed = true;
                    } else if (node instanceof Element && node.childElementCount > 0) {
                        const vids = node.getElementsByTagName("video");
                        for (let i = 0; i < vids.length; i++) {
                            trackNameplateVideo(vids[i]);
                            changed = true;
                        }
                    }
                }
                for (const node of record.removedNodes) {
                    if (node instanceof HTMLVideoElement) {
                        if (trackedNameplateVideos.has(node)) {
                            untrackNameplateVideo(node);
                            changed = true;
                        }
                    } else if (node instanceof Element && node.childElementCount > 0 && trackedNameplateVideos.size > 0) {
                        const vids = node.getElementsByTagName("video");
                        for (let i = 0; i < vids.length; i++) {
                            if (trackedNameplateVideos.has(vids[i])) {
                                untrackNameplateVideo(vids[i]);
                                changed = true;
                            }
                        }
                    }
                }
            }
            if (changed) reconcileNameplateVideos();
        });
        nameplateMutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    nameplateVisibilityHandler = () => reconcileNameplateVideos();
    document.addEventListener("visibilitychange", nameplateVisibilityHandler);
}

const settings = definePluginSettings({
    icons: {
        type: OptionType.BOOLEAN,
        description: "Always animate server icons, avatars, decor and more",
        default: true,
    },
    statusEmojis: {
        type: OptionType.BOOLEAN,
        description: "Always animate status emojis",
        default: true,
    },
    serverBanners: {
        type: OptionType.BOOLEAN,
        description: "Always animate server banners",
        default: true,
    },
    nameplates: {
        type: OptionType.BOOLEAN,
        description: "Always animate nameplates",
        default: true,
        onChange: value => updateNameplateVideoGuard(value && settings.store.limitNameplateVideos)
    },
    limitNameplateVideos: {
        type: OptionType.BOOLEAN,
        description: "Play only one nameplate video at a time (hovered nameplate, or your own account nameplate) and pause offscreen ones. Prevents GPU compositor frame drops when many members have animated nameplates.",
        default: true,
        onChange: value => updateNameplateVideoGuard(value && settings.store.nameplates)
    },
    roleGradients: {
        type: OptionType.BOOLEAN,
        description: "Always animate role gradients",
        default: true,
    },
    excludeMemberList: {
        type: OptionType.BOOLEAN,
        description: "Leave the server member list out of this. Member list patches are skipped and its animations are paused, so large servers stay smooth. Chat and everything else keeps animating. Animated avatars there still follow the Icons toggle above. Needs a restart for the patch part, the pause applies instantly.",
        default: false,
        restartNeeded: true,
        onChange: value => updateMemberListFreeze(value)
    }
});

export default definePlugin({
    id: "AlwaysAnimate",
    name: "AlwaysAnimate",
    description: "Animates anything that can be animated",
    tags: ["Appearance", "Fun"],
    authors: [Devs.FieryFlames],
    isModified: true,
    settings,
    patches: [
        {
            find: /canAnimate:(?!\s*(?:!0|true|["']))[^,{}]+?(?=[,}](?!\s*=)(?![^;{}]*\}\s*=))/,
            predicate: () => settings.store.icons,
            all: true,
            replacement: {
                match: /canAnimate:(?!\s*(?:!0|true|["']))[^,{}]+?(?=[,}](?!\s*=)(?![^;{}]*\}\s*=))/g,
                replace: "canAnimate:!0"
            }
        },
        {
            // Status emojis
            find: "#{intl::GUILD_OWNER}),children:",
            predicate: () => settings.store.statusEmojis,
            replacement: {
                match: /(\.CUSTOM_STATUS.+?animateEmoji:)\i/,
                replace: "$1!0"
            }
        },
        {
            // Guild Banner
            find: "#{intl::DISCOVERABLE_GUILD_HEADER_PUBLIC_INFO}",
            predicate: () => settings.store.serverBanners,
            replacement: {
                match: /(guildBanner:\i,animate:)\i(?=}\):null)/,
                replace: "$1!0"
            }
        },
        {
            // Gradient roles in chat
            find: "contentOnly:",
            replacement: {
                match: /animate:\i/,
                replace: "animate:!0"
            }
        },
        {
            // Gradient roles in member list
            find: ".roleStyle);",
            predicate: () => !settings.store.excludeMemberList,
            replacement: {
                match: /,animateGradient:/,
                replace: ",animateGradient:!0,_oldAnimateGradient:"
            }
        },
        {
            // Nameplates
            find: ".MINI_PREVIEW,[",
            predicate: () => settings.store.nameplates,
            replacement: {
                match: /animate:\i,loop:!0===\i&&!0===\i/,
                replace: "animate:!0,loop:!0"
            },
        },
        {
            // Role Gradients
            find: "includeConvenienceGlow:r,animateGradient:",
            predicate: () => settings.store.roleGradients,
            replacement: {
                match: /(includeConvenienceGlow:\i,animateGradient:(\i)\}=e),(\i="username"===\i)/,
                replace: "$1;$2=!0;let $3"
            }
        },
    ],
    start() {
        if (settings.store.excludeMemberList) updateMemberListFreeze(true);
        if (settings.store.nameplates && settings.store.limitNameplateVideos) updateNameplateVideoGuard(true);
    },
    stop() {
        updateNameplateVideoGuard(false);
        updateMemberListFreeze(false);
    }
});

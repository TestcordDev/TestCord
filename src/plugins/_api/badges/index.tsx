/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { _getBadges, BadgePosition, BadgeRarity, BadgeUserArgs, DirectoryBadge, normalizeBadges,ProfileBadge } from "@api/Badges";
import { PlainSettings, SettingsStore } from "@api/Settings";
import { disableStyle, enableStyle, setStyleClassNames } from "@api/Styles";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { CopyIcon, LinkIcon, RestartIcon } from "@components/Icons";
import { openContributorModal } from "@components/settings/tabs";
import { getRawAssetUrls, getTbadgesAssetUrls, getTbadgesRawUrls, TESTCORD_TBADGES_GITLAB_RAW_BASE } from "@shared/repo";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { shouldShowContributorBadge, shouldShowEquicordContributorBadge } from "@utils/misc";
import { runAfterFirstRender } from "@utils/startup";
import { getTestcordLogoUrl } from "@utils/testcordIcons";
import definePlugin from "@utils/types";
import { filters, findCssClasses, waitFor } from "@webpack";
import { ContextMenuApi, DisplayProfileUtils, Menu, showToast, Toasts, Tooltip, UserProfileStore, UserStore, useState } from "@webpack/common";

import Plugins, { PluginMeta } from "~plugins";

import type { EncryptedBadgeRecord } from "./badgeCrypto";
import { BadgeDirectoryDetail } from "./BadgeDirectoryDetail";
import { type BadgeLayoutCandidate,openBadgeEditorChoice, openPersonalBadgeEditor } from "./BadgeLayoutEditor";
import {
    bindEncryptedBadgesState,
    enqueueEncryptedBadgeLookup,
    getEncryptedCustomBadgesSync,
    lookupUserBadgesNow,
    refetchEncryptedBadges,
    stopEncryptedBadges,
    warmUpEncryptedBadges
} from "./encryptedBadges";
import fixDiscordBadgePadding from "./fixDiscordBadgePadding.css?managed";
import { applyBadgeOrder, badgeLayoutKey, baseLayoutKey, buildFallbackNativeDirectoryBadge, type HydratableDirectoryBadge, hydrateSharedNativeDirectoryBadge, parseCosmeticDirectoryId, safeCosmeticIcon } from "./layoutModel";
import { TestCordDonorModal, TestcordTranslatorModal, VencordDonorModal } from "./modals";
import { resetOwnerSessions, restoreOwnerSessions } from "./ownerSessions";
import { getLayoutOwnerId, getPersonalBadgeLayout, getSharedCosmeticBadges, getVisibleBadgeLayoutCosmetics, loadLocalBadgeLayout, startPersonalBadgeLayouts, stopPersonalBadgeLayouts } from "./personalLayouts";
import { emitUserBadgeAuthChange, isVerifiedTestcordOG, isVerifiedTestcordUser, startUserBadgeAuth, stopUserBadgeAuth } from "./userBadgeAuth";
import { openUserBadgeAuthModal } from "./UserBadgeAuthModal";

const CONTRIBUTOR_BADGE = "https://cdn.discordapp.com/emojis/1092089799109775453.png?size=64";
const EQUICORD_CONTRIBUTOR_BADGE = "https://Equicord.org/assets/favicon.png";
const TESTCORD_CONTRIBUTOR_BADGE_URLS = getRawAssetUrls("browser/icon.png");
const TESTCORD_LEGACY_CONTRIBUTOR_BADGE_URLS = getRawAssetUrls("browser/TestCordLogo_Legacy.webp");
const USERPLUGIN_CONTRIBUTOR_BADGE = "https://Equicord.org/assets/icons/misc/userplugin.png";
const TESTCORD_ARTIST_BADGE_URLS = getRawAssetUrls("browser/TestcordArtist.png");

function getTestcordArtistBadgeUrl(): string {
    if (IS_WEB || IS_EXTENSION || IS_USERSCRIPT) {
        const mod: unknown = require("file://../../../../browser/TestcordArtist.png?base64");
        const b64 = typeof mod === "string" ? mod : (mod as { default: string; }).default;
        return `data:image/png;base64,${b64}`;
    }
    return "vencord:///assets/TestcordArtist.png";
}

const TESTCORD_ARTIST_BADGE = getTestcordArtistBadgeUrl();

const activeTbadgesRawBase = TESTCORD_TBADGES_GITLAB_RAW_BASE;

function withImageFallbackProps(urls: string[], style: React.CSSProperties) {
    return {
        style,
        onError: urls.length > 1
            ? (e: React.SyntheticEvent<HTMLImageElement>) => {
                const img = e.currentTarget;
                const currentIdx = Number(img.dataset.fallbackIdx ?? "0");
                const nextIdx = currentIdx + 1;
                if (nextIdx < urls.length) {
                    img.dataset.fallbackIdx = String(nextIdx);
                    img.src = urls[nextIdx];
                }
            }
            : undefined
    };
}

const HEART_BADGE_ICON = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path fill=\"#db61a2\" fill-rule=\"evenodd\" d=\"M4.25 2.5c-1.336 0-2.75 1.164-2.75 3 0 2.15 1.58 4.144 3.365 5.682A20.565 20.565 0 008 13.393a20.561 20.561 0 003.135-2.211C12.92 9.644 14.5 7.65 14.5 5.5c0-1.836-1.414-3-2.75-3-1.373 0-2.609.986-3.029 2.456a.75.75 0 01-1.442 0C6.859 3.486 5.623 2.5 4.25 2.5zM8 14.25l-.345.666-.002-.001-.006-.003-.018-.01a7.643 7.643 0 01-.31-.17 22.075 22.075 0 01-3.434-2.414C2.045 10.731 0 8.35 0 5.5 0 2.836 2.086 1 4.25 1 5.797 1 7.153 1.802 8 3.02 8.847 1.802 10.203 1 11.75 1 13.914 1 16 2.836 16 5.5c0 2.85-2.045 5.231-3.885 6.818a22.08 22.08 0 01-3.744 2.584l-.018.01-.006.003h-.002L8 14.25zm0 0l.345.666a.752.752 0 01-.69 0L8 14.25z\"/></svg>"
)}`;

const ContributorBadge: ProfileBadge = {
    id: "vencord_contributor_badge",
    description: "Vencord Contributor",
    infoLabel: "Vencord",
    rarity: BadgeRarity.MYTHIC,
    iconSrc: "https://cdn.discordapp.com/emojis/1562267648857997356.webp?size=128",
    largeIconSrc: "https://cdn.discordapp.com/emojis/1562267648857997356.webp?size=512",
    position: BadgePosition.START,
    shouldShow: ({ userId }) => shouldShowContributorBadge(userId),
    onClick: (_, { userId }) => openContributorModal(UserStore.getUser(userId))
};

const EquicordContributorBadge: ProfileBadge = {
    id: "equicord_contributor_badge",
    description: "Testcord Contributor",
    infoLabel: "Testcord",
    rarity: BadgeRarity.MYTHIC,
    iconSrc: "https://cdn.discordapp.com/emojis/1563740725726683167.webp?size=128",
    largeIconSrc: "https://cdn.discordapp.com/emojis/1563740725726683167.webp?size=512",
    position: BadgePosition.START,
    shouldShow: ({ userId }) => shouldShowEquicordContributorBadge(userId),
    onClick: (_, { userId }) => openContributorModal(UserStore.getUser(userId)),
    props: {
        style: {
            borderRadius: "50%",
            transform: "scale(0.9)"
        }
    },
};

const TestcordUserBadge: ProfileBadge = {
    id: "testcord_user",
    description: "Testcord User",
    iconSrc: HEART_BADGE_ICON,
    position: BadgePosition.START,
    // Only granted to accounts verified via identify-only OAuth with the Testcord bot.
    shouldShow: ({ userId }) => isVerifiedTestcordUser(userId),
    onClick: () => openUserBadgeAuthModal(),
    props: {
        style: {
            transform: "scale(0.9)"
        }
    },
};

const TESTCORD_OG_BADGE_URLS = getTbadgesRawUrls("ogbadge.png");
const TESTCORD_OG_BADGE = TESTCORD_OG_BADGE_URLS[0];

const TestcordOGBadge: ProfileBadge = {
    id: "testcord_og",
    description: "OG",
    name: "OG",
    infoLabel: "OG",
    rarity: BadgeRarity.MYTHIC,
    iconSrc: TESTCORD_OG_BADGE,
    position: BadgePosition.START,
    // Only granted to accounts verified via the Testcord bot whose first
    // server-recorded authorization predates the OG cutoff (2027-01-01 UTC).
    shouldShow: ({ userId }) => isVerifiedTestcordOG(userId),
    onClick: () => openUserBadgeAuthModal(),
    props: withImageFallbackProps(TESTCORD_OG_BADGE_URLS, {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }),
};

const UserPluginContributorBadge: ProfileBadge = {
    id: "user_plugin_contributor_badge",
    description: "User Plugin Contributor",
    infoLabel: "Testcord",
    rarity: BadgeRarity.MYTHIC,
    iconSrc: "https://cdn.discordapp.com/emojis/1419345679729295420.webp?size=128",
    largeIconSrc: "https://cdn.discordapp.com/emojis/1419345679729295420.webp?size=512",
    position: BadgePosition.START,
    shouldShow: ({ userId }) => {
        if (!IS_DEV) return false;
        const allPlugins = Object.values(Plugins);
        return allPlugins.some(p => {
            const pluginMeta = PluginMeta[p.name];
            return pluginMeta?.userPlugin && p.authors.some(a => a && a.id.toString() === userId);
        });
    },
    onClick: (_, { userId }) => openContributorModal(UserStore.getUser(userId)),
    props: {
        style: {
            borderRadius: "50%",
            transform: "scale(0.9)"
        }
    },
};

interface DonorBadge {
    tooltip?: string;
    badge: string;
    "2"?: 1;
}

let DonorBadges = {} as Record<string, Array<DonorBadge>>;
let EquicordDonorBadges = {} as Record<string, Array<Record<"tooltip" | "badge", string>>>;
const TestcordCustomBadges: Record<string, EncryptedBadgeRecord[]> = {};
let DirectoryBadges = {} as Record<string, DirectoryBadge>;
const HydratedNativeDirectoryBadges = new Map<string, LayoutDirectoryBadge>();
const NativeCatalogTemplates = new Map<number, LayoutDirectoryBadge>();
const directoryOwners = new WeakMap<object, string>();

type LayoutDirectoryBadge = HydratableDirectoryBadge;

let nativeDirectoryStore: {
    getBadges(userId?: string): LayoutDirectoryBadge[];
    getBadgeById?(id: number, userId?: string): LayoutDirectoryBadge | undefined;
    emitChange(): void;
} | undefined;
let layoutGeneration = 0;
let cancelBadgeStartupLoad: (() => void) | null = null;

function updateBadgeLayoutViews() {
    DirectoryBadges = {};
    HydratedNativeDirectoryBadges.clear();
    tickBadgesCache.clear();
    tickDirectoryIdCache.clear();
    UserProfileStore.emitChange();
    nativeDirectoryStore?.emitChange();
}

const EMPTY_BADGES: ProfileBadge[] = [];

export function invalidateBadgeViews() {
    updateBadgeLayoutViews();
}

// Other users' shared badge cosmetics are opt-in.
function globalSpoofsVisible(userId: string): boolean {
    if (userId === UserStore.getCurrentUser()?.id) return true;
    if (userId === getLayoutOwnerId()) return true;
    return PlainSettings.plugins.TestcordHelper?.showGlobalSpoofedBadges === true;
}

function sharedCosmeticsFor(userId: string) {
    return globalSpoofsVisible(userId) ? getSharedCosmeticBadges(userId) : EMPTY_BADGES;
}

function getCurrentBadgeCandidates(): BadgeLayoutCandidate[] {
    const userId = getLayoutOwnerId();
    const native = (nativeDirectoryStore?.getBadges(userId) ?? []).filter(badge => badge.owned === true);
    const directory = new Map<string, LayoutDirectoryBadge>();
    for (const badge of native) {
        const key = badgeLayoutKey(badge);
        directory.set(key, badge);
        const base = baseLayoutKey(key);
        if (!directory.has(base)) directory.set(base, badge);
    }
    const profile: ProfileBadge[] = DisplayProfileUtils.getDisplayProfile(userId)?.getBadges() ?? [];
    const candidates = new Map<string, BadgeLayoutCandidate>();
    const seenBase = new Set<string>();
    for (const badge of profile) {
        const layoutKey = badgeLayoutKey(badge);
        const baseKey = baseLayoutKey(layoutKey);
        if (candidates.has(layoutKey) || seenBase.has(baseKey)) continue;
        const metadata = directory.get(layoutKey) ?? directory.get(baseKey);
        const rawIcon = (badge as ProfileBadge & { icon?: unknown }).icon;
        const nativeIconHash = typeof rawIcon === "string" ? rawIcon : undefined;
        const iconSrc = badge.iconSrc
            ?? metadata?.simple_icon_raster_url
            ?? metadata?.simple_icon_url
            ?? (nativeIconHash ? `https://cdn.discordapp.com/badge-icons/${nativeIconHash}.png` : undefined);
        if (typeof badge.component === "function" && !iconSrc) continue;
        seenBase.add(baseKey);
        candidates.set(layoutKey, {
            layoutKey,
            name: badge.name ?? metadata?.name ?? badge.description ?? badge.id,
            iconSrc,
            shareIconSrc: badge.shareIconSrc,
            largeIconSrc: badge.largeIconSrc ?? metadata?.complex_icon_static_url,
            detail: badge.detail ?? metadata?.description,
            description: badge.description,
            infoLabel: badge.infoLabel ?? metadata?.info_label,
            rarity: badge.rarity ?? metadata?.rarity,
            currentTier: metadata?.current_tier,
            nextTier: metadata?.next_tier,
            obtainedAt: badge.obtainedAt ?? metadata?.obtained_at ?? undefined,
            cosmetic: badge.cosmetic,
        });
    }
    for (const badge of native) {
        const layoutKey = badgeLayoutKey(badge);
        const baseKey = baseLayoutKey(layoutKey);
        if (!candidates.has(layoutKey) && !seenBase.has(baseKey)) {
            seenBase.add(baseKey);
            candidates.set(layoutKey, {
                layoutKey,
                name: badge.name ?? badge.description ?? String(badge.badge_id),
                iconSrc: badge.simple_icon_raster_url ?? badge.simple_icon_url,
                largeIconSrc: badge.complex_icon_static_url,
                detail: badge.description,
                infoLabel: badge.info_label,
                rarity: badge.rarity,
                currentTier: badge.current_tier,
                nextTier: badge.next_tier,
                obtainedAt: badge.obtained_at ?? undefined,
                cosmetic: badge.cosmetic,
            });
        }
    }
    return applyBadgeOrder([...candidates.values()], getPersonalBadgeLayout(userId)?.order ?? []);
}

let directoryState = {} as {
    badge?: DirectoryBadge;
    userId?: string;
    isViewingOtherUser?: boolean;
};

async function loadBadges(url: string, noCache = false) {
    const init = {} as RequestInit;
    if (noCache) init.cache = "no-cache";
    return await fetch(url, init).then(r => r.ok ? r.json() : null).catch(() => null);
}

async function loadAllBadges(noCache = false) {
    const urls = [
        { key: "vencord", loader: () => loadBadges("https://badges.vencord.dev/badges.json", noCache) },
        { key: "equicord", loader: () => loadBadges("https://badge.equicord.org/badges.json", noCache) }
    ];

    const results = await Promise.allSettled(urls.map(({ loader }) => loader()));
    const logger = new Logger("BadgeAPI#loadAllBadges");
    let staticUpdated = false;

    results.forEach((result, index) => {
        const { key } = urls[index];
        if (result.status === "fulfilled") {
            if (result.value && typeof result.value === "object") {
                if (key === "vencord") {
                    DonorBadges = result.value;
                    staticUpdated = true;
                } else if (key === "equicord") {
                    EquicordDonorBadges = result.value;
                    staticUpdated = true;
                }
            }
        } else {
            logger.error(`Failed to fetch ${key} badges:`, result.reason);
        }
    });

    // Matches upstream's cache invalidation: catalog data may have changed.
    if (staticUpdated) {
        updateBadgeLayoutViews();
    } else {
        DirectoryBadges = {};
    }

    const selfId = getLayoutOwnerId() || UserStore.getCurrentUser()?.id;
    if (noCache) {
        return await refetchEncryptedBadges(selfId);
    }
    await warmUpEncryptedBadges(selfId);
    return true;
}

let intervalId: any;

const tickBadgesCache = new Map<string, ProfileBadge[]>();
const tickDirectoryIdCache = new Map<string, Map<string, string | number>>();
let tickBadgeCacheScheduled = false;

function scheduleTickBadgeCacheClear() {
    if (tickBadgeCacheScheduled) return;
    tickBadgeCacheScheduled = true;
    queueMicrotask(() => {
        tickBadgeCacheScheduled = false;
        tickBadgesCache.clear();
        tickDirectoryIdCache.clear();
    });
}

function toDirectoryBadge(b: ProfileBadge, userId: string): DirectoryBadge {
    const id = `vc-${userId}-${b.id}`;

    return DirectoryBadges[id] ??= {
        badge_id: id,
        layoutKey: badgeLayoutKey(b),
        cosmetic: b.cosmetic,
        name: b.name ?? b.description ?? "",
        description: b.detail ?? b.description ?? b.name ?? "",
        info_label: b.infoLabel ?? "Testcord",
        rarity: b.rarity ?? BadgeRarity.COMMON,
        simple_icon_url: b.iconSrc!,
        complex_icon_static_url: b.largeIconSrc ?? b.iconSrc!,
        obtained_at: b.obtainedAt,
        is_earnable: false,
        owned: true,
        hidden: false,
        tiers: [],
        userId,
        originalBadgeId: b.id
    };
}

export function BadgeContextMenu({ badge }: { badge: Omit<ProfileBadge, "id"> & BadgeUserArgs; }) {
    return (
        <Menu.Menu
            navId="vc-badge-context"
            onClose={ContextMenuApi.closeContextMenu}
            aria-label="Badge Options"
        >
            {badge.description && (
                <Menu.MenuItem
                    id="vc-badge-copy-name"
                    label="Copy Badge Name"
                    action={() => copyWithToast(badge.description!)}
                    leadingAccessory={{ type: "icon", icon: CopyIcon }}
                />
            )}
            {badge.iconSrc && (
                <Menu.MenuItem
                    id="vc-badge-copy-link"
                    label="Copy Badge Image Link"
                    action={() => copyWithToast(badge.link ?? badge.iconSrc!)}
                    leadingAccessory={{ type: "icon", icon: LinkIcon }}
                />
            )}
            {badge.userId === getLayoutOwnerId() && <Menu.MenuItem id="tc-arrange-my-badges" label="Arrange My Badges" action={() => openPersonalBadgeEditor(() => getCurrentBadgeCandidates())} />}
        </Menu.Menu>
    );
}

interface BadgeDirectoryRefreshButtonProps {
    userId: string;
}

const BadgeDirectoryRefreshButton = ErrorBoundary.wrap(function BadgeDirectoryRefreshButton({ userId }: BadgeDirectoryRefreshButtonProps) {
    const [refreshing, setRefreshing] = useState(false);

    async function refresh() {
        setRefreshing(true);
        const refreshed = await lookupUserBadgesNow(userId, true).catch(() => false);
        setRefreshing(false);
        if (refreshed) updateBadgeLayoutViews();
        showToast(
            refreshed ? "Testcord badges refreshed." : "Couldn't refresh Testcord badges. Try again shortly.",
            refreshed ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE
        );
    }

    const label = "Refresh Testcord Badges";
    return (
        <Tooltip text={label}>
            {tooltipProps => (
                <Button
                    {...tooltipProps}
                    className="vc-badge-directory-refresh"
                    type="button"
                    variant="none"
                    size="iconOnly"
                    aria-label={label}
                    aria-busy={refreshing}
                    disabled={refreshing}
                    onClick={refresh}
                >
                    <RestartIcon width={18} height={18} aria-hidden />
                </Button>
            )}
        </Tooltip>
    );
}, { noop: true });

interface BadgeDirectoryViewer {
    displayedUserId?: string;
    targetUserId?: string;
    viewingCurrentUserBadges?: boolean;
}

export default definePlugin({
    id: "BadgeAPI",
    name: "BadgeAPI",
    description: "API to add badges to users",
    authors: [Devs.Megu, Devs.Ven, Devs.TheSun, Devs.kaxtusik],
    required: true,
    patches: [
        {
            find: "#{intl::PROFILE_USER_BADGES}",
            replacement: [
                {
                    match: /alt:" ","aria-hidden":!0,src:.{0,50}(\i).iconSrc/,
                    replace: "...$1.props,$&"
                },
                {
                    match: /(?<=fallbackIconSrc:.{0,75}?)children:(?=.{0,50}?(\i)\.id)/,
                    replace: "children:$1.component?$self.renderBadgeComponent({...$1}):"
                },
                // handle onClick and onContextMenu
                {
                    match: /href:(\i)\.link/,
                    replace: "...$self.getBadgeMouseEventHandlers($1),$&"
                },
                {
                    match: /legacyBadgeId:(\i),userId:(\i),.{0,100}?=\i,\i=\(0,\i\.\i\)\(\1\)/,
                    replace: "$&??$self.getDirectoryBadgeId($1,$2)"
                }
            ]
        },
        {
            find: "getLegacyUsername(){",
            replacement: {
                match: /getBadges\(\)\{return(\[.{0,300}?\])\}/,
                replace: "getBadges(){return $self.applyProfileLayout([...$self.getBadges(this),...$1],this.userId)}"
            }
        },
        {
            find: '"BadgeDirectoryStore"',
            replacement: {
                match: /getBadgeById\((\i),(\i)\)\{/,
                replace: "$&const vencordBadge=$self.getDirectoryBadge($1,$2);if(vencordBadge)return vencordBadge;"
            }
        },
        {
            find: '"BadgeDirectoryPanel"',
            replacement: [
                {
                    match: /(\i\.\i\.getBadges\((\i)\))(?=(?:,\2\))?:\[\],\[\2\]\))/g,
                    replace: "$self.getCombinedDirectoryBadges($1,$2)"
                },
                {
                    match: /(?<=\{earnable:\i,owned:\i\}=\i\.useMemo\(\(\)=>)(\(0,\i\.\i\)\((\i)\))(?=,\[\2\]\))/,
                    replace: "$self.applyDirectoryGroups($1,$2)"
                },
                {
                    match: /(\i)\(\),(\i\.\i)\.setState\(\{isOpen:!0\}\),((?:\(0,\i\.\i\)\(\i\)\|\|)?\(0,\i\.\i\)\(\{userId:\i\}\))/,
                    replace: "$1(),$self.openBadgeEditorChooser(()=>{$2.setState({isOpen:!0});$3})"
                },
                {
                    match: /(?<=\}\),)(?=null!=(\i)&&(?:\(\i\?)?\(0,\i\.jsx\)\(\i,\{badge:\1,.{0,100}?isViewingOtherUser:(\i),.{0,100}?displayedUserId:(\i))/,
                    replace: "$self.setDirectoryBadgeState($1,$3,$2),"
                },
                {
                    match: /(?<=!\i&&\i)(?=\]\}\))/,
                    replace: ",$self.renderDirectoryBadgeContent()"
                },
                {
                    match: /(?<=(?:role:"tabpanel".{0,150}?children:\[|children:\[\(\i\|\|\i\|\|null==\i\)&&)\(0,\i\.jsx\)\("div",\{className:\i\.\i,children:)\(0,\i\.jsx\)\(\i\.\i,\{(?=[^{}]{0,60}?onClick:)(?=[^{}]{0,60}?size:"sm")[^{}]{0,60}\}\)/g,
                    replace: "$self.renderDirectoryCloseControls($&,arguments[0])"
                }
            ]
        },
        {
            find: "BadgeCustomizationPopout",
            replacement: {
                match: /(\i\.\i)\.setState\(\{isOpen:(\i)\}\)/,
                replace: "$self.chooseBadgeEditorWhenOpening($1,$2)"
            }
        },
        {
            find: "BadgeCustomizationProfileCoachmark",
            replacement: {
                match: /(\i\.\i)\.setState\(\{isOpen:!0\}\)/,
                replace: "$self.chooseBadgeEditorWhenOpening($1,!0)"
            }
        }
    ],

    // for access from the console or other plugins
    get DonorBadges() {
        return DonorBadges;
    },

    get EquicordDonorBadges() {
        return EquicordDonorBadges;
    },

    get TestcordCustomBadges() {
        return TestcordCustomBadges;
    },

    toolboxActions: {
        "Arrange My Badges"() {
            openPersonalBadgeEditor(() => getCurrentBadgeCandidates());
        },
        "Testcord Badge Authorization"() {
            openUserBadgeAuthModal();
        },
        async "Refetch Badges"() {
            const ok = await loadAllBadges(true);
            showToast(
                ok ? "Successfully refetched badges!" : "Couldn't refetch badges.",
                ok ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE
            );
        }
    },

    flux: {
        LOGOUT({ isSwitchingAccount }: { isSwitchingAccount?: boolean; } = {}) {
            stopEncryptedBadges();
            resetOwnerSessions(!isSwitchingAccount);
            stopPersonalBadgeLayouts();
            startPersonalBadgeLayouts(updateBadgeLayoutViews);
            stopUserBadgeAuth();
            startUserBadgeAuth(updateBadgeLayoutViews);
        },
        CONNECTION_OPEN() {
            bindEncryptedBadgesState(TestcordCustomBadges, emitUserBadgeAuthChange);
            const userId = getLayoutOwnerId();
            if (userId) {
                enqueueEncryptedBadgeLookup(userId, false, true);
                void restoreOwnerSessions(userId);
                void loadLocalBadgeLayout(userId);
                void warmUpEncryptedBadges(userId);
            }
        },
        USER_PROFILE_FETCH_START({ userId }: { userId?: string; }) {
            if (userId && PlainSettings.plugins.TestcordHelper?.enableCustomBadges !== false) {
                enqueueEncryptedBadgeLookup(userId);
            }
        },
        USER_PROFILE_MODAL_OPEN({ userId }: { userId?: string; }) {
            if (userId && PlainSettings.plugins.TestcordHelper?.enableCustomBadges !== false) {
                enqueueEncryptedBadgeLookup(userId, true, true);
            }
        },
        BADGE_DIRECTORY_FETCH_START({ userId }: { userId?: string; }) {
            if (userId && PlainSettings.plugins.TestcordHelper?.enableCustomBadges !== false) {
                enqueueEncryptedBadgeLookup(userId, false, true);
            }
        }
    },

    userProfileBadges: [ContributorBadge, EquicordContributorBadge, TestcordUserBadge, TestcordOGBadge, UserPluginContributorBadge],

    async start() {
        const generation = ++layoutGeneration;
        const applyBadgePaddingStyle = (container?: string) => {
            if (generation !== layoutGeneration || !container) return;
            setStyleClassNames(fixDiscordBadgePadding, { container });
            enableStyle(fixDiscordBadgePadding);
        };
        const badgeContainerClasses = findCssClasses("container", "badge", "editButton");
        if (badgeContainerClasses?.container) {
            applyBadgePaddingStyle(badgeContainerClasses.container);
        } else {
            waitFor(filters.byClassNames("container", "badge", "editButton"), () => {
                applyBadgePaddingStyle(findCssClasses("container", "badge", "editButton")?.container);
            });
        }
        waitFor(["getBadgeById", "hasCatalogFor"], (store: NonNullable<typeof nativeDirectoryStore>) => {
            if (generation === layoutGeneration) nativeDirectoryStore = store;
        });
        startPersonalBadgeLayouts(updateBadgeLayoutViews);
        startUserBadgeAuth(updateBadgeLayoutViews);
        SettingsStore.addChangeListener("useLegacyTestcordIcons", updateBadgeLayoutViews);
        bindEncryptedBadgesState(TestcordCustomBadges, emitUserBadgeAuthChange);
        const initialOwnerId = getLayoutOwnerId() || UserStore.getCurrentUser()?.id;
        if (initialOwnerId) enqueueEncryptedBadgeLookup(initialOwnerId, false, true);
        cancelBadgeStartupLoad?.();
        cancelBadgeStartupLoad = runAfterFirstRender(() => {
            cancelBadgeStartupLoad = null;
            if (generation !== layoutGeneration) return;
            void (async () => {
                const ownerId = getLayoutOwnerId();
                if (ownerId) await Promise.all([loadLocalBadgeLayout(ownerId), restoreOwnerSessions(ownerId)]);
                if (generation !== layoutGeneration) return;
                await loadAllBadges();
                if (generation !== layoutGeneration) return;
                clearInterval(intervalId);
                intervalId = setInterval(() => {
                    void loadAllBadges().then(() => {
                        const selfId = getLayoutOwnerId() || UserStore.getCurrentUser()?.id;
                        if (selfId) enqueueEncryptedBadgeLookup(selfId, true, true);
                    });
                }, 1000 * 60 * 30); // 30 minutes
            })();
        }, { delayMs: 500, fallbackMs: 12_000 });
    },

    async stop() {
        layoutGeneration++;
        cancelBadgeStartupLoad?.();
        cancelBadgeStartupLoad = null;
        disableStyle(fixDiscordBadgePadding);
        nativeDirectoryStore = undefined;
        clearInterval(intervalId);
        stopEncryptedBadges();
        resetOwnerSessions();
        stopPersonalBadgeLayouts();
        stopUserBadgeAuth();
        SettingsStore.removeChangeListener("useLegacyTestcordIcons", updateBadgeLayoutViews);
        DirectoryBadges = {};
        HydratedNativeDirectoryBadges.clear();
        NativeCatalogTemplates.clear();
        directoryState = {};
    },

    getBadges(profile: { userId: string; guildId: string; }) {
        if (!profile) return [];
        const cacheKey = `${profile.userId}:${profile.guildId ?? ""}`;
        const cached = tickBadgesCache.get(cacheKey);
        if (cached !== undefined) return [...cached];
        try {
            const apiBadges = _getBadges(profile);
            // Include hardcoded Testcord badges (Admin, Owner, Dev, Artist, OG)
            // declared in userProfileBadges, filtered by shouldShow for this user.
            // Deduplicate against badges already returned by _getBadges (which
            // also reads userProfileBadges registered via addProfileBadge).
            const shown = new Set(apiBadges.map(b => b.description));
            const ownBadges = normalizeBadges(
                this.userProfileBadges.filter(b => {
                    if (shown.has(b.description)) return false;
                    if (!b.shouldShow) return true;
                    try {
                        return !!b.shouldShow(profile);
                    } catch (e) {
                        new Logger("BadgeAPI#getBadges").error("shouldShow threw for badge", b.id, e);
                        return false;
                    }
                }),
                profile,
                apiBadges.length
            );
            const result = [...apiBadges, ...ownBadges];
            tickBadgesCache.set(cacheKey, result);
            scheduleTickBadgeCacheClear();
            return [...result];
        } catch (e) {
            new Logger("BadgeAPI#getBadges").error(e);
            return [];
        }
    },

    getDirectoryBadge(id: string | number, userId?: string) {
        if (typeof id === "string") return DirectoryBadges[id];
        if (typeof id === "number" && userId && globalSpoofsVisible(userId)
            && getVisibleBadgeLayoutCosmetics(userId).some(b => parseCosmeticDirectoryId(b.key) === id)) {
            return HydratedNativeDirectoryBadges.get(`${userId}:${id}`);
        }
        return undefined;
    },

    getDirectoryBadges(userId: string) {
        const own = this.getBadges({ userId, guildId: "" }).filter(b => b.iconSrc);
        const seenBase = new Set(own.map(b => baseLayoutKey(badgeLayoutKey(b))));
        const sharedCustom = sharedCosmeticsFor(userId).filter(b => {
            if (!b.iconSrc) return false;
            const key = badgeLayoutKey(b);
            if (parseCosmeticDirectoryId(key) !== undefined) return false;
            const base = baseLayoutKey(key);
            if (seenBase.has(base)) return false;
            seenBase.add(base);
            return true;
        });
        return [...own, ...sharedCustom].map(b => toDirectoryBadge(b, userId));
    },

    openBadgeLayoutEditor() {
        openPersonalBadgeEditor(() => getCurrentBadgeCandidates());
    },

    async refetchBadges() {
        if (!await loadAllBadges(true)) {
            throw new Error("Could not connect to the Testcord badge service.");
        }
    },

    openBadgeEditorChooser(openDiscord: () => void) {
        openBadgeEditorChoice(openDiscord, () => this.openBadgeLayoutEditor());
    },

    chooseBadgeEditorWhenOpening(store: { setState(partial: { isOpen: boolean }): void }, isOpen: boolean) {
        if (!isOpen) {
            store.setState({ isOpen });
            return;
        }
        this.openBadgeEditorChooser(() => store.setState({ isOpen }));
    },

    applyProfileLayout(badges: ProfileBadge[], userId: string) {
        const sharedList = sharedCosmeticsFor(userId);
        const order = getPersonalBadgeLayout(userId)?.order;
        if (sharedList.length === 0) {
            return order && order.length > 0 ? applyBadgeOrder(badges, order) : badges;
        }

        const result = [...badges];
        const exactKeys = new Set<string>();
        const baseToIndex = new Map<string, number>();
        for (let i = 0; i < result.length; i++) {
            const key = badgeLayoutKey(result[i]);
            exactKeys.add(key);
            const base = baseLayoutKey(key);
            if (!baseToIndex.has(base)) baseToIndex.set(base, i);
        }
        for (const shared of sharedList) {
            const key = badgeLayoutKey(shared);
            if (exactKeys.has(key)) continue;
            const base = baseLayoutKey(key);
            const existingIndex = baseToIndex.get(base);
            if (existingIndex !== undefined) {
                if (base.startsWith("discord:") && !result[existingIndex].cosmetic) {
                    result[existingIndex] = shared;
                    exactKeys.add(key);
                }
                continue;
            }
            baseToIndex.set(base, result.length);
            exactKeys.add(key);
            result.push(shared);
        }
        return order && order.length > 0 ? applyBadgeOrder(result, order) : result;
    },

    getCombinedDirectoryBadges(nativeBadges: LayoutDirectoryBadge[], userId: string) {
        if (typeof enqueueEncryptedBadgeLookup === "function") {
            enqueueEncryptedBadgeLookup(userId, false, true);
        }
        const hydratedNative = [...nativeBadges];
        const templates = typeof NativeCatalogTemplates !== "undefined" ? NativeCatalogTemplates : undefined;
        if (templates) {
            for (const badge of nativeBadges) {
                const badgeId = Number(badge.badge_id);
                if (Number.isInteger(badgeId) && (badge.tiers?.length ?? 0) > 0 && (!badge.cosmetic || !templates.has(badgeId))) {
                    templates.set(badgeId, badge);
                }
            }
        }
        const fallbackSharedNative: DirectoryBadge[] = [];
        const cosmetics = globalSpoofsVisible(userId) ? getVisibleBadgeLayoutCosmetics(userId) : [];
        const sharedProfileByKey = new Map(sharedCosmeticsFor(userId).map(b => [badgeLayoutKey(b), b]));

        for (const shared of cosmetics) {
            const nativeId = parseCosmeticDirectoryId(shared.key);
            if (nativeId === undefined) continue;
            const idx = hydratedNative.findIndex(b => Number(b.badge_id) === nativeId);
            const existing = idx !== -1 ? hydratedNative[idx] : undefined;
            if (existing?.cosmetic === true && existing.owned === true) {
                HydratedNativeDirectoryBadges.delete(`${userId}:${nativeId}`);
                continue;
            }

            let catalogBase: LayoutDirectoryBadge | undefined =
                existing && (existing.tiers?.length ?? 0) > 0 ? existing : undefined;
            if (!catalogBase) {
                const store = typeof nativeDirectoryStore !== "undefined" ? nativeDirectoryStore : undefined;
                const selfId = typeof UserStore !== "undefined" ? UserStore.getCurrentUser()?.id : undefined;
                const candidates: Array<LayoutDirectoryBadge | undefined> = [
                    store?.getBadgeById?.(nativeId, userId),
                    store?.getBadgeById?.(nativeId),
                    selfId && selfId !== userId ? store?.getBadgeById?.(nativeId, selfId) : undefined,
                    store?.getBadges?.()?.find(b => Number(b.badge_id) === nativeId),
                    selfId && selfId !== userId ? store?.getBadges?.(selfId)?.find(b => Number(b.badge_id) === nativeId) : undefined,
                    templates?.get(nativeId),
                    existing,
                    buildFallbackNativeDirectoryBadge(nativeId, shared),
                ];
                catalogBase = candidates.find(b => b && (b.tiers?.length ?? 0) > 0)
                    ?? candidates.find((b): b is LayoutDirectoryBadge => !!b);
            }

            if (catalogBase) {
                const hydrated = hydrateSharedNativeDirectoryBadge(
                    catalogBase,
                    shared,
                    { clearForeignProgress: idx === -1 || catalogBase !== existing }
                );
                if (idx !== -1) hydratedNative[idx] = hydrated;
                else hydratedNative.push(hydrated);
                HydratedNativeDirectoryBadges.set(`${userId}:${nativeId}`, hydrated);
            } else {
                const fallbackProfile = sharedProfileByKey.get(shared.key);
                if (fallbackProfile?.iconSrc) fallbackSharedNative.push(toDirectoryBadge(fallbackProfile, userId));
            }
        }

        const ownedNativeBaseKeys = new Set(
            hydratedNative
                .filter(b => b.owned === true)
                .map(b => baseLayoutKey(badgeLayoutKey(b)))
        );
        const customSeen = new Set<string>();
        const customBadges = [...this.getDirectoryBadges(userId), ...fallbackSharedNative].filter(b => {
            const base = baseLayoutKey(badgeLayoutKey(b));
            if (ownedNativeBaseKeys.has(base) || customSeen.has(base)) return false;
            customSeen.add(base);
            return true;
        });

        const combined = [...hydratedNative, ...customBadges];
        directoryOwners.set(combined, userId);
        return combined;
    },

    applyDirectoryGroups<T extends { owned: LayoutDirectoryBadge[] }>(groups: T, source: LayoutDirectoryBadge[]): T {
        const userId = directoryOwners.get(source);
        if (!userId) return groups;
        const order = getPersonalBadgeLayout(userId)?.order ?? this.getDirectoryBadges(userId).map(badgeLayoutKey);
        const owned = applyBadgeOrder(groups.owned, order);
        // Keep referential identity when the order did not actually change: this runs inside
        // Discord's useMemo, and returning a fresh object every render makes any effect or
        // memo that depends on it re-run forever (React "Maximum update depth exceeded").
        if (owned.length === groups.owned.length && owned.every((badge, index) => badge === groups.owned[index])) return groups;
        return { ...groups, owned };
    },

    getDirectoryBadgeId(badgeId: string, userId?: string) {
        if (!userId) return;

        let map = tickDirectoryIdCache.get(userId);
        if (!map) {
            map = new Map<string, string | number>();
            const own = this.getBadges({ userId, guildId: "" });
            for (let i = 0; i < own.length; i++) {
                const b = own[i];
                if (b.id && b.iconSrc && !map.has(b.id)) {
                    map.set(b.id, toDirectoryBadge(b, userId).badge_id);
                }
            }
            const shared = sharedCosmeticsFor(userId);
            for (let i = 0; i < shared.length; i++) {
                const s = shared[i];
                if (s.id && s.iconSrc && !map.has(s.id)) {
                    const nativeId = parseCosmeticDirectoryId(badgeLayoutKey(s));
                    map.set(s.id, nativeId !== undefined ? nativeId : toDirectoryBadge(s, userId).badge_id);
                }
            }
            tickDirectoryIdCache.set(userId, map);
            scheduleTickBadgeCacheClear();
        }

        return map.get(badgeId);
    },

    renderBadgeComponent: ErrorBoundary.wrap((badge: ProfileBadge & BadgeUserArgs) => {
        const Component = badge.component!;
        return <Component {...badge} />;
    }, { noop: true }),

    setDirectoryBadgeState(badge?: DirectoryBadge, userId?: string, isViewingOtherUser?: boolean) {
        directoryState = { badge, userId, isViewingOtherUser };
        return null;
    },

    renderDirectoryBadgeContent() {
        const badgeId = typeof directoryState.badge?.badge_id === "string"
            ? directoryState.badge.badge_id
            : typeof directoryState.badge?.badge_id === "number"
                ? String(directoryState.badge.badge_id)
                : "";

        return (
            <ErrorBoundary key={badgeId} noop>
                <BadgeDirectoryDetail
                    badge={directoryState.badge}
                    userId={directoryState.userId}
                    isViewingOtherUser={directoryState.isViewingOtherUser}
                />
            </ErrorBoundary>
        );
    },

    renderDirectoryCloseControls(closeButton: React.ReactNode, { displayedUserId, targetUserId, viewingCurrentUserBadges }: BadgeDirectoryViewer) {
        const userId = displayedUserId ?? (viewingCurrentUserBadges ? undefined : targetUserId) ?? UserStore.getCurrentUser()?.id;
        if (!userId) return closeButton;
        return (
            <Flex alignItems="center" gap={4}>
                <BadgeDirectoryRefreshButton key={userId} userId={userId} />
                {closeButton}
            </Flex>
        );
    },

    getBadgeMouseEventHandlers(badge: ProfileBadge & BadgeUserArgs) {
        const handlers = {} as Record<string, (e: React.MouseEvent) => void>;

        if (!badge) return handlers; // sanity check
        const { onClick, onContextMenu } = badge;

        if (onClick) handlers.onClick = e => onClick(e, badge);
        if (onContextMenu) handlers.onContextMenu = e => onContextMenu(e, badge);

        return handlers;
    },

    getDonorBadges(userId: string) {
        return DonorBadges[userId]?.map((badge, idx) => {
            let largeIconSrc: string | undefined = undefined;
            if (badge["2"]) {
                const url = new URL(badge.badge);
                url.pathname = url.pathname.replace(/(\.[^/.]+)$/, "@2x$1");
                largeIconSrc = url.toString();
            }

            return {
                id: `vencord_donor_badge_${idx}`,
                iconSrc: badge.badge,
                largeIconSrc,
                description: badge.tooltip,
                name: badge.tooltip,
                infoLabel: "Vencord Donor",
                rarity: BadgeRarity.MYTHIC,
                position: BadgePosition.START,
                props: {
                    style: {
                        borderRadius: "50%",
                        transform: "scale(0.9)" // The image is a bit too big compared to default badges
                    }
                },
                onContextMenu(event, badge) {
                    ContextMenuApi.openContextMenu(event, () => <BadgeContextMenu badge={badge} />);
                },
                onClick() {
                    return VencordDonorModal();
                },
            } satisfies ProfileBadge;
        });
    },

    getEquicordDonorBadges(userId: string) {
        return EquicordDonorBadges[userId]?.map((badge, idx) => ({
            id: `equicord_donor_badge_${idx}`,
            iconSrc: badge.badge,
            description: badge.tooltip,
            name: badge.tooltip,
            infoLabel: badge.tooltip === "Equicord Translator" ? "Equicord" : "Testcord Donor",
            rarity: BadgeRarity.MYTHIC,
            position: BadgePosition.START,
            props: {
                style: {
                    borderRadius: "50%",
                    transform: "scale(0.9)"
                }
            },
            onContextMenu(event, badge) {
                ContextMenuApi.openContextMenu(event, () => <BadgeContextMenu badge={badge} />);
            },
            onClick() {
                return badge.tooltip === "Testcord Translator" ? TestcordTranslatorModal() : TestCordDonorModal();
            },
        } satisfies ProfileBadge));
    },

    // Get Zero-Snitch encrypted custom Testcord badges from api.testcord.dev
    getTestCordCustomBadges(userId: string) {
        if (PlainSettings.plugins.TestcordHelper?.enableCustomBadges === false) return [];

        const encryptedBadges = getEncryptedCustomBadgesSync(userId);
        let badgesArray: EncryptedBadgeRecord[];

        if (encryptedBadges.length > 0) {
            badgesArray = encryptedBadges;
        } else {
            const fallbackBadges = TestcordCustomBadges[userId];
            if (!fallbackBadges) return [];
            if (Array.isArray(fallbackBadges)) {
                badgesArray = fallbackBadges;
            } else if (typeof fallbackBadges === "object") {
                badgesArray = Object.values(fallbackBadges);
            } else {
                return [];
            }
        }

        return badgesArray.map(badge => {
            const isArtist = badge.tooltip === "Testcord Artist";
            const isContributor = badge.tooltip === "Testcord Contributor";
            const useLegacy = PlainSettings.useLegacyTestcordIcons === true;
            const assetUrls = isArtist
                ? [TESTCORD_ARTIST_BADGE, ...TESTCORD_ARTIST_BADGE_URLS]
                : isContributor
                    ? [
                        getTestcordLogoUrl(useLegacy),
                        ...(useLegacy ? TESTCORD_LEGACY_CONTRIBUTOR_BADGE_URLS : TESTCORD_CONTRIBUTOR_BADGE_URLS)
                    ]
                    : typeof badge.badge === "string"
                        ? getTbadgesAssetUrls(badge.badge, activeTbadgesRawBase)
                        : [];
            const iconSrc = assetUrls[0]
                ?? (typeof badge.badge === "string" && badge.badge.startsWith("http")
                    ? badge.badge
                    : `${activeTbadgesRawBase}/${badge.badge}`);

            return {
                id: `external_badge_${encodeURIComponent(JSON.stringify([badge.tooltip, badge.badge]))}`,
                iconSrc,
                shareIconSrc: assetUrls.find(safeCosmeticIcon),
                largeIconSrc: badge.largeIconSrc,
                description: badge.tooltip,
                name: badge.name ?? badge.tooltip,
                detail: badge.detail,
                infoLabel: badge.infoLabel ?? "Testcord",
                link: badge.link,
                obtainedAt: badge.obtainedAt,
                rarity: badge.rarity,
                position: BadgePosition.START,
                onClick: isContributor ? (_, { userId: uId }) => openContributorModal(UserStore.getUser(uId)) : undefined,
                onContextMenu(event, badgeProps) {
                    ContextMenuApi.openContextMenu(event, () => <BadgeContextMenu badge={badgeProps} />);
                },
                props: withImageFallbackProps(assetUrls, {
                    borderRadius: "50%",
                    transform: "scale(0.9)"
                })
            } satisfies ProfileBadge;
        });
    },

    // Alias for backward compatibility
    getTestcordDonorBadges: function (userId: string) {
        return this.getEquicordDonorBadges(userId);
    },
    getTestCordDonorBadges: function (userId: string) {
        return this.getEquicordDonorBadges(userId);
    }
});

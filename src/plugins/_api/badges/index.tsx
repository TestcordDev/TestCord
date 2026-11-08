/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./fixDiscordBadgePadding.css";

import { _getBadges, BadgePosition, BadgeRarity, BadgeUserArgs, DirectoryBadge, normalizeBadges,ProfileBadge } from "@api/Badges";
import { Settings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { CopyIcon, LinkIcon } from "@components/Icons";
import { openContributorModal } from "@components/settings/tabs";
import { getRawAssetUrls, getTbadgesAssetUrls, getTbadgesRawUrls, PRIMARY_FORGE } from "@shared/repo";
import { Devs } from "@utils/constants";
import { copyWithToast, fetchUserProfile } from "@utils/discord";
import { buildPronounsWithMarkers } from "@utils/installDate";
import { Logger } from "@utils/Logger";
import { isTestcordOG,shouldShowContributorBadge, shouldShowEquicordContributorBadge, shouldShowTestcordAdminBadge, shouldShowTestcordContributorBadge } from "@utils/misc";
import { isTestcordArtist, isTestcordDeveloper, isTestcordOwner } from "@utils/testcordAdmins";
import { ZWSP } from "@utils/text";
import definePlugin from "@utils/types";
import { Constants, ContextMenuApi, Menu, RestAPI, showToast, UserProfileStore, UserStore } from "@webpack/common";
import testcordArtistIconBase64 from "file://../../../../browser/TestcordArtist.png?base64";

import Plugins, { PluginMeta } from "~plugins";

import { TestCordDonorModal, TestcordTranslatorModal, VencordDonorModal } from "./modals";

const CONTRIBUTOR_BADGE = "https://cdn.discordapp.com/emojis/1092089799109775453.png?size=64";
const EQUICORD_CONTRIBUTOR_BADGE = "https://Equicord.org/assets/favicon.png";
const TESTCORD_CONTRIBUTOR_BADGE_URLS = getRawAssetUrls("browser/icon.png");
const TESTCORD_CONTRIBUTOR_BADGE = TESTCORD_CONTRIBUTOR_BADGE_URLS[0];
const USERPLUGIN_CONTRIBUTOR_BADGE = "https://Equicord.org/assets/icons/misc/userplugin.png";
const TESTCORD_ADMIN_BADGE_URLS = getTbadgesRawUrls("adm.png");
const TESTCORD_OWNER_BADGE_URLS = getTbadgesRawUrls("owner.png");
const TESTCORD_DEV_BADGE_URLS = getTbadgesRawUrls("dev.png");
const TESTCORD_ADMIN_BADGE = TESTCORD_ADMIN_BADGE_URLS[0];
const TESTCORD_OWNER_BADGE = TESTCORD_OWNER_BADGE_URLS[0];
const TESTCORD_DEV_BADGE = TESTCORD_DEV_BADGE_URLS[0];
const TESTCORD_ARTIST_BADGE_URLS = getRawAssetUrls("browser/TestcordArtist.png");
const TESTCORD_ARTIST_BADGE_URL = TESTCORD_ARTIST_BADGE_URLS[0];

const TESTCORD_ARTIST_BADGE = `data:image/png;base64,${testcordArtistIconBase64}`;

// URLs for custom testcord badges (managed by /badge command)
const TBADGES_JSON_URLS = getTbadgesRawUrls("badges.json");
let activeTbadgesRawBase = PRIMARY_FORGE.tbadgesRawBase;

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

function normalizeCustomBadgesMap(
    raw: Record<string, any>,
    preferredRawBase: string
): Record<string, Array<Record<"tooltip" | "badge", string>>> {
    if (!raw || typeof raw !== "object") return {};
    const normalized: Record<string, Array<Record<"tooltip" | "badge", string>>> = {};
    for (const [userId, userBadges] of Object.entries(raw)) {
        const list = Array.isArray(userBadges)
            ? userBadges
            : userBadges && typeof userBadges === "object"
                ? Object.values(userBadges)
                : [];
        normalized[userId] = list
            .filter((b): b is { tooltip: string; badge: string; } => !!b && typeof b === "object")
            .map(b => {
                const urls = typeof b.badge === "string"
                    ? getTbadgesAssetUrls(b.badge, preferredRawBase)
                    : [];
                return {
                    ...b,
                    badge: urls[0] ?? b.badge
                };
            });
    }
    return normalized;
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

const TestcordContributorBadge: ProfileBadge = {
    id: "testcord_contributor",
    description: "Testcord Contributor",
    iconSrc: TESTCORD_CONTRIBUTOR_BADGE,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => shouldShowTestcordContributorBadge(userId),
    onClick: (_, { userId }) => openContributorModal(UserStore.getUser(userId)),
    props: withImageFallbackProps(TESTCORD_CONTRIBUTOR_BADGE_URLS, {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }),
};

const TestcordUserBadge: ProfileBadge = {
    id: "testcord_user",
    description: "Testcord User",
    iconSrc: HEART_BADGE_ICON,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => !!UserProfileStore.getUserProfile(userId)?.pronouns?.includes(ZWSP),
    props: {
        style: {
            transform: "scale(0.9)"
        }
    },
};

const TestcordAdminBadge: ProfileBadge = {
    id: "testcord_admin",
    description: "Testcord Admin",
    iconSrc: TESTCORD_ADMIN_BADGE,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => shouldShowTestcordAdminBadge(userId),
    props: withImageFallbackProps(TESTCORD_ADMIN_BADGE_URLS, {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }),
};

const TestcordOwnerBadge: ProfileBadge = {
    id: "testcord_owner",
    description: "Testcord Owner",
    iconSrc: TESTCORD_OWNER_BADGE,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => isTestcordOwner(userId),
    props: withImageFallbackProps(TESTCORD_OWNER_BADGE_URLS, {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }),
};

const TestcordDevBadge: ProfileBadge = {
    id: "testcord_developer",
    description: "Testcord Dev",
    iconSrc: TESTCORD_DEV_BADGE,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => isTestcordDeveloper(userId),
    props: withImageFallbackProps(TESTCORD_DEV_BADGE_URLS, {
        borderRadius: "50%",
        transform: "scale(0.9)"
    }),
};

const TestcordArtistBadge: ProfileBadge = {
    id: "testcord_artist",
    description: "Testcord Artist",
    iconSrc: TESTCORD_ARTIST_BADGE,
    position: BadgePosition.START,
    shouldShow: ({ userId }) => isTestcordArtist(userId),
    props: {
        style: {
            borderRadius: "50%",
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
    // OG badge only for Testcord users (pronouns heart marker present) whose
    // stored Testcord join timestamp is before 2027. Non-Testcord users must not
    // get it even if a join timestamp leaked into localStorage.
    shouldShow: ({ userId }) => {
        const profile = UserProfileStore.getUserProfile(userId);
        if (!profile?.pronouns?.includes(ZWSP)) return false;
        return isTestcordOG(userId);
    },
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
let TestcordCustomBadges = {} as Record<string, Array<Record<"tooltip" | "badge", string>>>;
let DirectoryBadges = {} as Record<string, DirectoryBadge>;

async function loadBadges(url: string, noCache = false) {
    const init = {} as RequestInit;
    if (noCache) init.cache = "no-cache";
    return await fetch(url, init).then(r => r.ok ? r.json() : {}).catch(() => ({}));
}

async function loadTbadgesWithFallback(noCache = false) {
    for (const url of TBADGES_JSON_URLS) {
        const data = await loadBadges(url, noCache);
        if (data && typeof data === "object" && Object.keys(data).length > 0) {
            const resolvedBase = url.replace(/\/badges\.json$/, "");
            if (resolvedBase !== activeTbadgesRawBase) {
                activeTbadgesRawBase = resolvedBase;
                TestcordAdminBadge.iconSrc = getTbadgesRawUrls("adm.png", activeTbadgesRawBase)[0];
                TestcordOwnerBadge.iconSrc = getTbadgesRawUrls("owner.png", activeTbadgesRawBase)[0];
                TestcordDevBadge.iconSrc = getTbadgesRawUrls("dev.png", activeTbadgesRawBase)[0];
                DirectoryBadges = {};
            }
            return normalizeCustomBadgesMap(data, activeTbadgesRawBase);
        }
    }
    return {};
}

async function loadAllBadges(noCache = false) {
    const urls = [
        { key: "vencord", loader: () => loadBadges("https://badges.vencord.dev/badges.json", noCache) },
        { key: "equicord", loader: () => loadBadges("https://badge.equicord.org/badges.json", noCache) },
        { key: "testcord", loader: () => loadTbadgesWithFallback(noCache) }
    ];

    const results = await Promise.allSettled(urls.map(({ loader }) => loader()));
    const logger = new Logger("BadgeAPI#loadAllBadges");

    results.forEach((result, index) => {
        const { key } = urls[index];
        if (result.status === "fulfilled") {
            if (key === "vencord") {
                DonorBadges = result.value;
            } else if (key === "equicord") {
                EquicordDonorBadges = result.value;
            } else if (key === "testcord") {
                TestcordCustomBadges = result.value;
            }
        } else {
            logger.error(`Failed to fetch ${key} badges:`, result.reason);
        }
    });
}

let intervalId: any;

const badgeLogger = new Logger("BadgeAPI");

async function ensurePronounsMarker() {
    if ((Settings as any).plugins?.TestcordHelper?.pronounsBadge === false) return;

    const selfId = UserStore.getCurrentUser()?.id;
    if (!selfId) return;

    try {
        const profile = UserProfileStore.getUserProfile(selfId)
            ?? await fetchUserProfile(selfId, {}, false).catch(() => undefined);
        if (!profile) return;
        const current: string | undefined = profile.pronouns;
        const desired = buildPronounsWithMarkers(current, true);
        if (current === desired || desired.length > 40) return;

        await RestAPI.patch({
            url: Constants.Endpoints.USER_PROFILE("@me"),
            body: { pronouns: desired }
        });
        await fetchUserProfile(selfId, {}, false);
        badgeLogger.debug("Appended Testcord marker to pronouns");
    } catch (e) {
        badgeLogger.error("Failed to add Testcord marker to pronouns", e);
    }
}

function toDirectoryBadge(b: ProfileBadge, userId: string): DirectoryBadge {
    const id = `vc-${userId}-${b.id}`;

    return DirectoryBadges[id] ??= {
        badge_id: id,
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
        tiers: []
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
        </Menu.Menu>
    );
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
                // Path with 2026-04-badge-discovery OFF
                {
                    match: /(?<=forceOpen:.{0,40}?ariaHidden:!0,)children:(?=.{0,50}?(\i)\.id)/,
                    replace: "children:$1.component?$self.renderBadgeComponent({...$1}):"
                },
                // Path with 2026-04-badge-discovery ON
                {
                    match: /(?<=fallbackIconSrc:.{0,50}?)children:(?=.{0,50}?(\i)\.id)/,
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
                match: /getBadges\(\)\{.{0,100}?return\[/,
                replace: "$&...$self.getBadges(this),"
            }
        },
        {
            find: '"BadgeDirectoryStore"',
            replacement: {
                match: /getBadgeById\((\i),(\i)\)\{/,
                replace: "$&const vencordBadge=$self.getDirectoryBadge($1);if(vencordBadge)return vencordBadge;"
            }
        },
        {
            find: "badge_directory_closed",
            replacement: {
                match: /(\i\.\i\.getBadges\((\i)\))(?=:\[\],\[\2\]\))/,
                replace: "[...$1,...$self.getDirectoryBadges($2)]"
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
        async "Refetch Badges"() {
            await loadAllBadges(true);
            showToast({ text: "Successfully refetched badges!", variant: "success" });
        }
    },

    userProfileBadges: [ContributorBadge, EquicordContributorBadge, TestcordContributorBadge, TestcordUserBadge, TestcordAdminBadge, TestcordOwnerBadge, TestcordDevBadge, TestcordArtistBadge, TestcordOGBadge, UserPluginContributorBadge],

    async start() {
        setTimeout(() => ensurePronounsMarker(), 100);
        await loadAllBadges();
        clearInterval(intervalId);
        intervalId = setInterval(loadAllBadges, 1000 * 60 * 30); // 30 minutes
    },

    async stop() {
        clearInterval(intervalId);
        DirectoryBadges = {};
    },

    getBadges(profile: { userId: string; guildId: string; }) {
        if (!profile) return [];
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
            return [...apiBadges, ...ownBadges];
        } catch (e) {
            new Logger("BadgeAPI#getBadges").error(e);
            return [];
        }
    },

    getDirectoryBadge(id: string) {
        return DirectoryBadges[id];
    },

    getDirectoryBadges(userId: string) {
        return this.getBadges({ userId, guildId: "" })
            .filter(b => b.iconSrc)
            .map(b => toDirectoryBadge(b, userId));
    },

    getDirectoryBadgeId(badgeId: string, userId?: string) {
        if (!userId) return;

        const badge = this.getBadges({ userId, guildId: "" })
            .find(b => b.id === badgeId && b.iconSrc);

        if (badge) return toDirectoryBadge(badge, userId).badge_id;
    },

    renderBadgeComponent: ErrorBoundary.wrap((badge: ProfileBadge & BadgeUserArgs) => {
        const Component = badge.component!;
        return <Component {...badge} />;
    }, { noop: true }),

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
            infoLabel: "Testcord Donor",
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

    // Get custom testcord badges (managed by /badge command)
    getTestCordCustomBadges(userId: string) {
        if ((Settings as any).plugins?.TestcordHelper?.enableCustomBadges === false) return [];

        const userBadges = TestcordCustomBadges[userId];
        if (!userBadges) return [];

        // Handle both array format and object format (with numeric keys like "0", "1")
        let badgesArray: Array<{ tooltip: string; badge: string; }>;
        if (Array.isArray(userBadges)) {
            badgesArray = userBadges;
        } else if (typeof userBadges === "object") {
            // Convert object with numeric keys to array
            badgesArray = Object.values(userBadges);
        } else {
            return [];
        }

        return badgesArray.map(badge => {
            const assetUrls = typeof badge.badge === "string"
                ? getTbadgesAssetUrls(badge.badge, activeTbadgesRawBase)
                : [];
            const iconSrc = assetUrls[0]
                ?? (typeof badge.badge === "string" && badge.badge.startsWith("http")
                    ? badge.badge
                    : `${activeTbadgesRawBase}/${badge.badge}`);

            return {
                id: `external_badge_${badge.badge}`,
                iconSrc,
                description: badge.tooltip,
                position: BadgePosition.START,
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

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, sendBotMessage } from "@api/Commands";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { HeaderBarButton } from "@api/HeaderBar";
import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings, migratePluginSettings, migratePluginToSettings } from "@api/Settings";
import { FormSwitch } from "@components/FormSwitch";
import { ShieldIcon, WarningIcon } from "@components/Icons";
import customRPC from "@plugins/customRPC";
import { Devs, EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { StandingState } from "@vencord/discord-types/enums";
import { filters, find, findStoreLazy, mapMangledModuleLazy } from "@webpack";
import { ApplicationCommandIndexStore, Constants, ExpressionPickerStore, Menu, React, RestAPI, SafetyHubStore, SettingsRouter, UserGuildSettingsStore, UserStore, useStateFromStores, VoiceStateStore } from "@webpack/common";
import { ComponentType } from "react";

migratePluginSettings("EquiTweaks", "EquicordHelper");
migratePluginToSettings(true, "EquiTweaks", "NoBulletPoints", "noBulletPoints");
migratePluginToSettings(true, "EquiTweaks", "NoModalAnimation", "noModalAnimation");
migratePluginToSettings(true, "EquiTweaks", "GuildTagSettings", "disableAdoptTagPrompt");
migratePluginToSettings(true, "EquiTweaks", "ShowAllBadges", "showAllBadges");
migratePluginToSettings(true, "EquiTweaks", "GifPickerTyping", "gifPickerTyping");

let _fetchSafetyHub: (() => Promise<void>) | undefined;
let _fetchSafetyHubTries = 0;
function fetchSafetyHub(): Promise<void> {
    if (_fetchSafetyHub) return _fetchSafetyHub();
    if (_fetchSafetyHubTries >= 5) {
        // Fallback: dispatch the flux action directly — works even when the helper module moved.
        try {
            const { FluxDispatcher } = require("@webpack/common") as typeof import("@webpack/common");
            FluxDispatcher.dispatch({ type: "SAFETY_HUB_FETCH_START" } as any);
        } catch { }
        return Promise.resolve();
    }
    _fetchSafetyHubTries++;
    try {
        // Use isIndirect find so a miss doesn't log an error — Discord renames this module often.
        const mod: any = find(filters.byCode("SAFETY_HUB_FETCH_START", "getSuspendedUserToken"), { isIndirect: true });
        if (typeof mod === "function") {
            _fetchSafetyHub = mod;
            return mod();
        }
        if (mod && typeof mod === "object") {
            const fn = Object.values(mod).find(v => typeof v === "function") as (() => Promise<void>) | undefined;
            if (fn) {
                _fetchSafetyHub = fn;
                return fn();
            }
        }
        // If module not found yet (chunk not loaded), try flux dispatch as fallback too
        try {
            const { FluxDispatcher } = require("@webpack/common") as typeof import("@webpack/common");
            FluxDispatcher.dispatch({ type: "SAFETY_HUB_FETCH_START" } as any);
            return Promise.resolve();
        } catch { }
    } catch { }
    return Promise.resolve();
}

const StandingConfig: Record<number, { label: string; hoverColor: string; Icon: ComponentType<any>; }> = {
    [StandingState.ALL_GOOD]: { label: "All good!", hoverColor: "var(--status-positive)", Icon: ShieldIcon },
    [StandingState.LIMITED]: { label: "Limited", hoverColor: "var(--status-warning)", Icon: WarningIcon },
    [StandingState.VERY_LIMITED]: { label: "Very limited", hoverColor: "var(--orange-345)", Icon: WarningIcon },
    [StandingState.AT_RISK]: { label: "At risk", hoverColor: "var(--status-danger)", Icon: WarningIcon },
    [StandingState.SUSPENDED]: { label: "Suspended", hoverColor: "var(--interactive-muted)", Icon: WarningIcon },
};

function StandingButton() {
    const deps = SafetyHubStore ? [SafetyHubStore] as const : [];
    const standing = useStateFromStores(deps as any, () => SafetyHubStore?.getAccountStanding?.());
    const isInitialized = useStateFromStores(deps as any, () => SafetyHubStore?.isInitialized?.() ?? false);
    const [hovered, setHovered] = React.useState(false);

    React.useEffect(() => {
        if (!SafetyHubStore) {
            // Store not loaded yet — try anyway via flux dispatch; waitForStore will populate SafetyHubStore and trigger re-render
            Promise.resolve(fetchSafetyHub()).catch(() => { });
            return;
        }
        if (!isInitialized) {
            try {
                Promise.resolve(fetchSafetyHub()).catch(() => { });
            } catch { }
            const t = setTimeout(() => {
                try {
                    if (!SafetyHubStore?.isInitialized?.()) Promise.resolve(fetchSafetyHub()).catch(() => { });
                } catch { }
            }, 1500);
            return () => clearTimeout(t);
        }
    }, [isInitialized]);

    React.useEffect(() => {
        if (standing === undefined) {
            Promise.resolve(fetchSafetyHub()).catch(() => { });
        }
    }, []);

    const config = StandingConfig[standing?.state] ?? StandingConfig[StandingState.ALL_GOOD];

    return (
        <div style={{ display: "contents" }} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
            <HeaderBarButton
                tooltip={config.label}
                position="bottom"
                icon={props => <config.Icon {...props} color={hovered ? config.hoverColor : "currentColor"} />}
                onClick={() => SettingsRouter.openUserSettings("account_standing_panel")}
            />
        </div>
    );
}

const addAutoCorrectMenuItem: NavContextMenuPatchCallback = children => {
    const { enableAutoCorrect, autoCorrect } = settings.store;
    if (!enableAutoCorrect) return;

    const group = findGroupChildrenByChildId("spellcheck-enabled", children, true);
    if (!group) return;

    const idx = group.findIndex(c => c?.props?.id?.includes("spellcheck-enabled"));
    group.splice(idx + 1, 0,
        <Menu.MenuCheckboxItem
            id="vc-enable-autocorrect"
            label="Enable Autocorrect"
            checked={autoCorrect}
            action={() => settings.store.autoCorrect = !settings.store.autoCorrect}
        />
    );
};

const listener = async (channelId, msg) => {
    if (!settings.store.noBulletPoints) return;
    msg.content = textProcessing(msg.content);
};

interface VisibleBadge {
    id?: string;
    badge_id?: string | number;
    originalBadgeId?: string;
}

interface CatalogBadge extends VisibleBadge {
    name?: string;
}

const badgeDirectory = findStoreLazy("BadgeDirectoryStore") as {
    getBadges(userId?: string): CatalogBadge[];
    emitChange(): void;
};
const badgeIds = mapMangledModuleLazy(["staff_hidden", "staff_personal", "guild_booster_lvl1"], {
    toBadgeId: filters.byCode(/\i\.get\(\i\)\?\?\(0,\i\.\i\)\(\i\)/),
    toNumericId: filters.byCode(/\[\i\.toUpperCase\(\)\];return"number"==typeof/)
}) as { toBadgeId(id: number): string | undefined; toNumericId(id: string): number | undefined; };
const BADGE_VISIBILITY_KEYS = ["filterMemberBadges", "badgeVisibility"] as const;
let badgeCatalog: { userId: string; request: Promise<CatalogBadge[]>; } | undefined;

function numericBadgeId(id: string | number): number | undefined {
    if (typeof id === "number" || /^\d+$/.test(id)) {
        const numeric = Number(id);
        return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
    }
    try {
        const numeric = badgeIds.toNumericId(id);
        return typeof numeric === "number" && Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
    } catch { return; }
}

function BadgeVisibilitySettings() {
    const { filterMemberBadges, badgeVisibility } = settings.use(BADGE_VISIBILITY_KEYS);
    const userId = UserStore.getCurrentUser()?.id;
    const [badges, setBadges] = React.useState<CatalogBadge[]>([]);
    const [error, setError] = React.useState(false);
    React.useEffect(() => {
        if (!filterMemberBadges || !userId) return;
        let active = true;
        const cached = badgeDirectory.getBadges(userId);
        if (cached.length) {
            setBadges(cached);
            return;
        }
        if (badgeCatalog?.userId !== userId) {
            badgeCatalog = {
                userId,
                request: RestAPI.get({ url: "/users/@me/badges" }).then(({ body }) =>
                    Array.isArray(body?.badges) ? body.badges.filter((badge: CatalogBadge) =>
                        badge && (typeof badge.badge_id === "number" || typeof badge.badge_id === "string") && typeof badge.name === "string"
                    ) : []
                )
            };
        }
        badgeCatalog.request.then(result => { if (active) setBadges(result); }, () => { if (active) setError(true); });
        return () => { active = false; };
    }, [filterMemberBadges, userId]);
    if (!filterMemberBadges) return null;
    if (error) return <div>Could not load the badge catalog. Reopen settings after restarting the plugin to retry.</div>;
    if (!badges.length) return <div>No cached badge catalog yet. Loading available badges.</div>;
    return <>{badges.map(badge => {
        const id = String(badge.badge_id ?? badge.id);
        return <FormSwitch
            key={id}
            title={`Show ${badge.name ?? id}`}
            value={badgeVisibility[id] !== false}
            onChange={visible => {
                settings.store.badgeVisibility = { ...badgeVisibility, [id]: visible };
                badgeDirectory.emitChange();
            }}
        />;
    })}</>;
}

const settings = definePluginSettings({
    noMirroredCamera: {
        type: OptionType.BOOLEAN,
        description: "Prevents the camera from being mirrored on your screen",
        restartNeeded: true,
        default: false,
    },
    removeActivitySection: {
        type: OptionType.BOOLEAN,
        description: "Removes the activity section above member list",
        restartNeeded: true,
        default: false,
    },
    showYourOwnActivityButtons: {
        type: OptionType.BOOLEAN,
        description: "Discord hides your own activity buttons for some reason",
        restartNeeded: true,
        default: false,
    },
    refreshSlashCommands: {
        type: OptionType.BOOLEAN,
        description: "Refreshes Slash Commands to show newly added commands without restarting your client.",
        default: false,
    },
    forceRoleIcon: {
        type: OptionType.BOOLEAN,
        description: "Forces role icons to display next to messages in compact mode",
        restartNeeded: true,
        default: false
    },
    accountStandingButton: {
        type: OptionType.BOOLEAN,
        description: "Show an account standing button in the header bar",
        restartNeeded: true,
        default: false,
    },
    restoreFileDownloadButton: {
        type: OptionType.BOOLEAN,
        description: "Adds back the Download button at the top right corner of files",
        restartNeeded: true,
        default: false
    },
    noBulletPoints: {
        type: OptionType.BOOLEAN,
        description: "Stops you from typing markdown bullet points (stinky)",
        restartNeeded: true,
        default: false
    },
    noModalAnimation: {
        type: OptionType.BOOLEAN,
        description: "Remove the 300ms long animation when opening or closing modals",
        restartNeeded: true,
        default: false
    },
    disableAdoptTagPrompt: {
        type: OptionType.BOOLEAN,
        description: "Disable the prompt to adopt tags",
        restartNeeded: true,
        default: false,
    },
    disableHolidayNotifications: {
        type: OptionType.BOOLEAN,
        description: "Always use Discord's default notification sounds",
        restartNeeded: true,
        default: false,
    },
    jsonGateway: {
        type: OptionType.BOOLEAN,
        description: "Forces JSON on gateway reconnect",
        restartNeeded: true,
        default: false,
    },
    hideVoiceIndicatorForMutedChannels: {
        type: OptionType.BOOLEAN,
        description: "Hide voice indicator in server list when only active channels are muted",
        restartNeeded: true,
        default: false,
    },
    noOnboarding: {
        type: OptionType.BOOLEAN,
        description: "Skips the server onboarding by gaslighting it",
        restartNeeded: true,
        default: false,
    },
    removeChannelSuggestions: {
        type: OptionType.BOOLEAN,
        description: "Removes the Suggested channels category from the server sidebar",
        restartNeeded: true,
        default: false,
    },
    showAllBadges: {
        type: OptionType.BOOLEAN,
        description: "Shows every profile badge instead of collapsing the rest behind +n",
        restartNeeded: true,
        default: false,
    },
    filterMemberBadges: {
        type: OptionType.BOOLEAN,
        description: "Filter selected badges on other users' profiles and badge directories. Your own badges are unchanged.",
        default: false,
        onChange: () => badgeDirectory.emitChange()
    },
    badgeVisibility: {
        type: OptionType.CUSTOM,
        description: "Per-badge visibility map used by the controls below.",
        default: {} as Record<string, boolean>,
        onChange: () => badgeDirectory.emitChange()
    },
    memberBadgeControls: {
        type: OptionType.COMPONENT,
        component: BadgeVisibilitySettings
    },
    gifPickerTyping: {
        type: OptionType.BOOLEAN,
        description: "Shows you as typing while the GIF picker is open",
        restartNeeded: true,
        default: false,
    },
    enableAutoCorrect: {
        type: OptionType.BOOLEAN,
        description: "Adds a chat box context menu toggle for native autocorrection and text replacements",
        restartNeeded: true,
        default: false
    },
    autoCorrect: {
        type: OptionType.BOOLEAN,
        description: "Use native autocorrection and text replacements in message editors",
        hidden: true,
        default: false
    }
});

export default definePlugin({
    id: "EquiTweaks",
    name: "EquiTweaks",
    description: "A collection of small tweaks and fixes for Discord.",
    tags: ["Appearance", "Commands", "Utility"],
    dependencies: ["CommandsAPI", "HeaderBarAPI"],
    authors: [
        Devs.thororen,
        Devs.nyx,
        EquicordDevs.Naibuu,
        EquicordDevs.keircn,
        Devs.SerStars,
        EquicordDevs.mart,
        EquicordDevs.omaw,
        Devs.Samwich,
        Devs.AutumnVN,
        EquicordDevs.auggeeo,
        EquicordDevs.secp192k1,
        EquicordDevs.tie,
        EquicordDevs.itzmeshadow999,
        EquicordDevs.luqenov,
        EquicordDevs.lethied
    ],
    settings,
    contextMenus: {
        "textarea-context": addAutoCorrectMenuItem
    },
    headerBarButton: {
        icon: ShieldIcon,
        render: () => (settings.store.accountStandingButton ? <StandingButton /> : null),
    },
    patches: [
        // When focused on voice channel or group chat voice call
        {
            find: ".STATUS_WARNING_BACKGROUND})})",
            predicate: () => settings.store.noMirroredCamera,
            replacement: {
                match: /mirror:\i/,
                replace: "mirror:!1"
            },
        },
        // Popout camera when not focused on voice channel
        {
            find: "this.handleReady})",
            all: true,
            predicate: () => settings.store.noMirroredCamera,
            replacement: {
                match: /(\[\i\.\i\]:)\i/,
                replace: "$1!1"
            },
        },
        // Overriding css on Preview Camera/Change Video Background popup
        {
            find: ".PREVIEW_CAMERA_MODAL,",
            replacement: {
                match: /className:\i.\i,(?=children:\()/,
                replace: "$&style:{transform: \"scalex(1)\"},"
            },
            predicate: () => settings.store.noMirroredCamera
        },
        // Remove Activity Section above Member List
        {
            find: ".getDebugImpressionCappingDisabled();",
            predicate: () => settings.store.removeActivitySection,
            replacement: {
                match: /null==\i\|\|0.{0,100}VIEW_CHANNEL\)&&/,
                replace: "true||$&"
            },
        },
        // Show your own activity buttons because discord removes them for who knows why
        {
            find: ".USER_PROFILE_ACTIVITY_BUTTONS),",
            predicate: () => settings.store.showYourOwnActivityButtons && !isPluginEnabled(customRPC.name),
            replacement: {
                match: /.getId\(\)===\i.id/,
                replace: "$& && false"
            }
        },
        // Force Role Icon
        {
            find: "#{intl::GUILD_COMMUNICATION_DISABLED_ICON_TOOLTIP_BODY}",
            predicate: () => settings.store.forceRoleIcon,
            replacement: {
                match: /(?<=\}\):null\].{0,150}\?2:)0(?=\})/,
                replace: "1"
            }
        },
        // Restore File Download Button
        {
            find: '"VISUAL_PLACEHOLDER":',
            predicate: () => settings.store.restoreFileDownloadButton,
            replacement: {
                match: /(\.downloadUrl,showDownload:)\i/,
                replace: "$1!0"
            }
        },
        // Removes Modal Animation
        {
            find: "DURATION_IN:",
            predicate: () => settings.store.noModalAnimation,
            replacement: {
                match: /300,/,
                replace: "0,",
            }
        },
        // Removes Modal Animation
        {
            find: '="ABOVE"',
            predicate: () => settings.store.noModalAnimation,
            replacement: {
                match: /\?\?300/,
                replace: "??0",
            }
        },
        // Removes Modal Animation
        {
            find: ".SWITCH_THUMB_BACKGROUND_SELECTED_DEFAULT)",
            predicate: () => settings.store.noModalAnimation,
            replacement: {
                match: /200:300/g,
                replace: "0:0",
            },
        },
        {
            find: "GuildTagAvailableCoachmark",
            replacement: {
                match: /return.{0,200}GUILD_TAG_COACHMARK_ASSET/g,
                replace: "return null;$&"
            },
            predicate: () => settings.store.disableAdoptTagPrompt
        },
        {
            find: 'persistKey="SoundpackStore"',
            predicate: () => settings.store.disableHolidayNotifications,
            replacement: {
                match: /(?<=getSoundpack\(\)\{return )\i\.soundpack/,
                replace: '"classic"'
            }
        },
        {
            find: "JSONEncoding",
            replacement: {
                match: /void 0!==\i\?\i:/,
                replace: ""
            },
            predicate: () => settings.store.jsonGateway
        },
        {
            find: "getRecipientId()):null;",
            replacement: [
                {
                    match: /("data-drop-hovering".{0,100}selected:(?:\i|!0),upperBadge:)(\i)(?=,lowerBadge:\i)/g,
                    replace: "$1$self.hasUnmutedVoiceChannel(arguments[0]?.guild?.id)?$2:null"
                },
                {
                    match: /return (\i)\.type===\i\.\i\.GUILD_VOICE/,
                    replace: "$&&&!$self.isChannelMuted($1?.guildId,$1?.id)"
                },
                {
                    match: /\.afkChannelId\).{0,80}.filter\((\i)=>\i\.type===\i\.\i\.VOICE/,
                    replace: "$&&&!$self.isChannelMuted($1?.guildId,$1?.channelId)"
                },
                {
                    match: /\.getAllApplicationStreams\(\).filter\((\i)=>\i\.guildId===\i/,
                    replace: "$&&&!$self.isChannelMuted($1?.guildId,$1?.channelId)"
                },
                {
                    match: /\.getEmbeddedActivitiesForGuild\((\i)\)(?=.{0,100}\.flatMap\(\i=>)/,
                    replace: "$&.filter(e=>!$self.isChannelMuted($1?.guildId,e?.channelId))"
                }
            ],
            predicate: () => settings.store.hideVoiceIndicatorForMutedChannels,
        },
        {
            find: 'type:"GUILD_ONBOARDING_PROMPTS_FETCH_START"',
            replacement: {
                match: /(?<="GUILD_ONBOARDING_PROMPTS_FETCH_SUCCESS",guildId:\i,\.\.\.\i)(?=\})/,
                replace: ",enabled:!1"
            },
            predicate: () => settings.store.noOnboarding
        },
        {
            find: '"placeholder-channel-id"',
            replacement: {
                match: /let\{selectedChannel:\i,activeJoinedRelevantThreads:\i\}.{0,30}\.GUILD_DIRECTORY\|\|/,
                replace: "return false;$&"
            },
            predicate: () => settings.store.removeChannelSuggestions
        },
        {
            find: '"UserProfileBadgeList"',
            replacement: {
                match: /(?<=let \i=)(\i)(\?0:Math\.max\(.{0,40}?return \i=)\1/,
                replace: "!0$2!0"
            },
            predicate: () => settings.store.showAllBadges
        },
        {
            find: "UserProfileBadgeListRows",
            replacement: {
                match: /(\},\[\i,\i,\i,\i,\i,\i\]\);)(?=if\(0===(\i)\.length)/,
                replace: "$1$self.useBadgeVisibility();$2=$self.filterBadges($2,arguments[0]?.displayProfile?.userId);"
            }
        },
        {
            find: "badge-directory-owned",
            replacement: [
                {
                    match: /(\(\[\i\.\i\],\(\)=>null!=(\i)\?)(.{0,160}?\.getBadges\(\2\)(?:,\2\))?)(?=:\[\],\[\2\]\))/g,
                    replace: "$1$self.filterBadges($3,$2)"
                },
                {
                    match: /(function \i\(\i\)\{)(?=let\s*(?:\i,)?\{(?:transitionState:|selectedBadgeId:))/g,
                    replace: "$1$self.useBadgeVisibility();"
                },
                {
                    match: /(?<=,)(\i)=(\i)\?\?(\i)(?=;n\.useLayoutEffect\(\(\)=>\{w\(\{badge:\1,displayedUserId:\i,isSociallyNavigated:\i\}\))/,
                    replace: "$1=$self.visibleDirectoryBadge($2,$3,arguments[0]?.targetUserId)"
                }
            ]
        },
        // Add opening profile functionality to some connections
        {
            find: "getPlatformUserUrl:",
            replacement: [
                {
                    match: /name:("(?:Xbox|Epic Games)").{0,180}enabled:!0/g,
                    replace: "$&,getPlatformUserUrl:e=>$self.getPlatformUrl($1, e)"
                }
            ]
        },
        {
            find: "getSlateEditor:()=>",
            replacement: {
                match: /spellCheck:\i(?=,autoFocus:)/,
                replace: "$&,autoCorrect:$self.useAutoCorrect()"
            },
            predicate: () => settings.store.enableAutoCorrect
        },
        {
            find: "onPasteCapture:this.handlePasteCapture",
            replacement: {
                match: /autoCorrect:"off"(?=,"data-can-focus":)/,
                replace: 'autoCorrect:this.props.autoCorrect??"off"'
            },
            predicate: () => settings.store.enableAutoCorrect
        },
        {
            find: "renderHeaderContent()",
            replacement: {
                match: /(?<=function \i\(\i\)\{let\{ref:\i,\.\.\.\i\}=\i;)(?=\i\.useEffect\(\(\)=>\(\i\.persistSearch)/,
                replace: "$self.useGifPickerTyping();"
            },
            predicate: () => settings.store.gifPickerTyping
        }
    ],
    commands: [
        {
            name: "refresh-commands",
            description: "Refresh Slash Commands",
            inputType: ApplicationCommandInputType.BUILT_IN,
            predicate: () => settings.store.refreshSlashCommands,
            execute: async (opts, ctx) => {
                try {
                    ApplicationCommandIndexStore.indices = {};
                    sendBotMessage(ctx.channel.id, { content: "Slash Commands refreshed successfully." });
                }
                catch (e) {
                    console.error("[refreshSlashCommands] Failed to refresh commands:", e);
                    sendBotMessage(ctx.channel.id, { content: "Failed to refresh commands. Check console for details." });
                }
            }
        }
    ],
    start() {
        if (settings.store.noBulletPoints) {
            addMessagePreSendListener(listener);
        }
    },
    stop() {
        badgeCatalog = undefined;
        if (settings.store.noBulletPoints) {
            removeMessagePreSendListener(listener);
        }
    },
    useBadgeVisibility() {
        settings.use(BADGE_VISIBILITY_KEYS);
    },
    shouldHideBadge(id?: string | number) {
        if (id == null) return false;
        const { badgeVisibility } = settings.store;
        if (badgeVisibility[id] === false) return true;
        const numeric = numericBadgeId(id);
        return numeric !== undefined && Object.keys(badgeVisibility).some(key => badgeVisibility[key] === false && numericBadgeId(key) === numeric);
    },
    filterBadges<T extends VisibleBadge>(badges: T[], userId?: string): T[] {
        if (!settings.store.filterMemberBadges || !userId || userId === UserStore.getCurrentUser()?.id) return badges;
        const filtered = badges.filter(badge => !this.shouldHideBadge(badge.originalBadgeId ?? badge.id ?? badge.badge_id));
        return filtered.length === badges.length ? badges : filtered;
    },
    visibleDirectoryBadge<T extends VisibleBadge>(selected: T | undefined, fallback: T | undefined, userId?: string): T | undefined {
        return this.filterBadges(selected ? [selected] : [], userId)[0] ?? fallback;
    },
    isChannelMuted(guildId: string, channelId: string) {
        const currentUserVoiceState = VoiceStateStore.getVoiceStateForUser(UserStore.getCurrentUser()?.id);
        if (currentUserVoiceState?.channelId === channelId) return false;
        return UserGuildSettingsStore.isChannelMuted(guildId, channelId);
    },
    hasUnmutedVoiceChannel(guildId: string) {
        const voiceStates = VoiceStateStore.getVoiceStates(guildId);
        const currentUserVoiceState = VoiceStateStore.getVoiceStateForUser(UserStore.getCurrentUser()?.id);

        return Object.values(voiceStates ?? {}).some(voiceState =>
            voiceState?.channelId === currentUserVoiceState?.channelId ||
            !UserGuildSettingsStore.isChannelMuted(guildId, voiceState?.channelId!)
        );
    },
    useAutoCorrect() {
        // Called from the patched getSlateEditor() factory, not from a React render.
        // settings.use() is a hook and would corrupt React's hook order here.
        return settings.store.autoCorrect ? "on" : "off";
    },
    useGifPickerTyping() {
        const channelId = ExpressionPickerStore.useExpressionPickerStore(state => state.activeChannelId);

        React.useEffect(() => {
            if (!channelId) return;

            const type = () => RestAPI.post({ url: Constants.Endpoints.TYPING(channelId) });
            type();

            const interval = setInterval(type, 8000);
            return () => clearInterval(interval);
        }, [channelId]);
    },
    getPlatformUrl(platform, args) {
        switch (platform) {
            case "Xbox":
                return `https://www.xbox.com/play/user/${encodeURIComponent(args.name)}`;
            case "Epic Games":
                return `https://store.epicgames.com/u/${encodeURIComponent(args.id)}`;
            default:
                return null;
        }
    }
});

function textProcessing(text: string): string {
    return text.replace(/(^|\n)(\s*)([*+-])\s+/g, "$1$2\\$3 ");
}

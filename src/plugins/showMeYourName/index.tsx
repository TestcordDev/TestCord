/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 rini
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { DataStore } from "@api/index";
import { isPluginEnabled } from "@api/PluginManager";
import { definePluginSettings, migratePluginSetting, SettingsStore } from "@api/Settings";
import { TextButton } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import ircColors from "@plugins/ircColors";
import mentionAvatars from "@plugins/mentionAvatars";
import { Devs, EquicordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { getCurrentChannel, getCurrentGuild } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { GuildMember, Message, RenderModalProps, User } from "@vencord/discord-types";
import { findByCodeLazy, findByPropsLazy, findComponentByCodeLazy } from "@webpack";
import { AccessibilityStore, ChannelStore, GuildMemberStore, GuildStore, Menu, MessageStore, Modal, openModal, RelationshipStore, StreamerModeStore, TextInput, useEffect, UsernameUtils, useReducer, UserStore, useState } from "@webpack/common";
import { JSX } from "react";

const SMYNC = classNameFactory();
const wrapEmojis = findByCodeLazy("lastIndex;return");

// wrapEmojis uses React.useMemo internally, so isolate it in a component
// rather than calling it inside renderUsername where early bailouts run.
function WrappedEmojiText({ text }: { text: string; }) {
    return <>{wrapEmojis(text)}</>;
}

function hasNonAscii(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
        if (text.charCodeAt(i) > 127) return true;
    }
    return false;
}

function wrapNameText(text: string | null | undefined, hookless: boolean): string | JSX.Element {
    if (!text) return "";
    if (hookless || !hasNonAscii(text)) return text;
    return <WrappedEmojiText text={text} />;
}

interface SearchUserResult {
    text: string;
    user: User;
}

interface UserAutocompleteResult {
    record: User;
}

interface UserAutocompleteUtils {
    queryUsers(options: {
        query: string;
        users: User[];
        limit: number;
    }): UserAutocompleteResult[];
}

const AutocompleteUtils: UserAutocompleteUtils = findByPropsLazy(
    "queryUsers",
    "queryGuildUsers",
    "queryChannelUsers"
);

interface DisplayNameStyles {
    colors: number[];
    effectId: number;
    fontId: number;
}

export const DISPLAY_NAME_STYLES_OVERRIDE_KEY = "__smynDisplayNameStylesOverride";

export function isDisplayNameStylesOverride(styles: DisplayNameStyles | null | undefined): boolean {
    return !!styles && (styles as unknown as Record<string, unknown>)[DISPLAY_NAME_STYLES_OVERRIDE_KEY] === true;
}

interface UserNameWithEffectsProps {
    userName: string;
    displayNameStyles: DisplayNameStyles;
    effectDisplayType: number;
    textClassName?: string;
    loop?: boolean;
    shouldWrap?: boolean;
}

const UserNameWithEffects = findComponentByCodeLazy<UserNameWithEffectsProps>(
    "UserNameWithEffects",
    "--custom-display-name-styles-prism-cycle"
);

const DisplayNameEffectDisplayTypes: Record<"PLAIN" | "STATIC" | "ANIMATED", number> = findByPropsLazy("PLAIN", "STATIC", "ANIMATED");
const DisplayNameEffects: Record<"SOLID" | "GRADIENT" | "GLOW" | "POP" | "GUMMY", number> = findByPropsLazy("SOLID", "GRADIENT", "NEON", "TOON", "POP", "GLOW", "PRISM", "GUMMY");
const DisplayNameFonts: Record<"DEFAULT", number> = findByPropsLazy("DEFAULT", "CHERRY_BOMB", "CHICLE", "MUSEO_MODERNO");

const roleColorPattern = /^role((?:\+|-)\d{0,4})?$/iu;
const symbolPattern = /^[\p{S}\p{P}]{1,3}$/iu;
const templatePattern = /(?:\{(?:custom|friend|nick|display|user)(?:,\s*(?:custom|friend|nick|display|user))*\})/iu;

type CustomNicknameData = Record<string, string>;
let customNicknames: CustomNicknameData = {};

let toCSSCache: Map<string, string | null> | null = null;
let toCSSProbe: HTMLDivElement | null = null;

function toCSS(color: string | number | null | undefined): string | null {
    if (color == null) return null;
    if (typeof color === "number") return `#${color.toString(16).padStart(6, "0")}`;
    if (!color) return null;

    const cached = toCSSCache?.get(color);
    if (cached !== undefined) return cached ?? null;

    if (!toCSSProbe) return null;

    toCSSProbe.style.color = "";
    toCSSProbe.style.color = color;
    const result = toCSSProbe.style.color !== "" ? color : null;
    toCSSCache?.set(color, result);
    return result;
}

let convertToRGBCanvas: HTMLCanvasElement | null = null;
let convertToRGBCtx: CanvasRenderingContext2D | null = null;
let convertToRGBCache: Map<string, [number, number, number] | null> | null = null;

function convertToRGB(color: string): [number, number, number] | null {
    const cached = convertToRGBCache?.get(color);
    if (cached !== undefined) return cached ?? null;

    if (!convertToRGBCanvas || !convertToRGBCtx) return null;

    convertToRGBCtx.fillStyle = "#000000";
    convertToRGBCtx.clearRect(0, 0, 1, 1);
    convertToRGBCtx.fillStyle = color;
    convertToRGBCtx.fillRect(0, 0, 1, 1);
    const [r, g, b] = convertToRGBCtx.getImageData(0, 0, 1, 1).data;
    const result: [number, number, number] = [r, g, b];
    convertToRGBCache?.set(color, result);
    return result;
}

function adjustBrightness(color: string, percent: number): string {
    const rgb = convertToRGB(color);
    if (!rgb) return color;

    let [r, g, b] = rgb;
    r = Math.max(0, Math.min(255, r + Math.round(r * (percent / 100))));
    g = Math.max(0, Math.min(255, g + Math.round(g * (percent / 100))));
    b = Math.max(0, Math.min(255, b + Math.round(b * (percent / 100))));

    const hex = `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
    if (hex === "#ffffff" || hex === "#000000") return color;

    return hex;
}

function validColor(color: string) {
    const trimmedColor = color.trim();

    if (!color) return true;
    if (trimmedColor.length !== color.length) return false;
    if (trimmedColor.toLowerCase() === "role") return true;

    if (color.toLowerCase().includes("role")) {
        const percentage = parseInt(roleColorPattern.exec(color)?.[1] || "");
        return !isNaN(percentage) && percentage <= 100 && percentage >= -100;
    }

    return !!toCSS(color);
}

// Only gradient names need `isolation: isolate` (so `.smyn-gradient::after` with z-index:-1
// stays behind its own text). Plain normal names and affixes have no z-index:-1 pseudo-element
// and previously created 4+ unnecessary stacking contexts per message author.
const baseNormalStyle = {};
const baseGradientStyle = {
    "background-clip": "text",
    "background-size": "100px auto",
    "-webkit-text-fill-color": "transparent",
    "-webkit-background-clip": "text",
    "isolation": "isolate"
};

let cachedDefaultColor: string | null = null;
const resolveColorCache = new Map<string, Record<string, any> | null>();
const RESOLVE_COLOR_CACHE_LIMIT = 256;

function resolveColor(
    colorStrings: colorStringsType,
    displayNameStyles: DisplayNameStyles | null | undefined,
    savedColor: string,
    canUseGradient: boolean,
    inGuild: boolean,
    ircColorsEnabled: boolean,
    shouldShowEffects: boolean,
): Record<string, any> | null {
    let defaultColor = cachedDefaultColor;
    if (defaultColor === null) {
        defaultColor = getComputedStyle(document.documentElement).getPropertyValue("--text-strong").trim() || null;
        cachedDefaultColor = defaultColor;
    }
    if (!defaultColor) return null;

    const customStylesWin = isDisplayNameStylesOverride(displayNameStyles);
    const hasCustomGradient = customStylesWin && Array.isArray(displayNameStyles?.colors) && displayNameStyles.colors.length >= 2;
    const cc0 = customStylesWin ? (displayNameStyles?.colors?.[0] ?? "") : "";
    const cc1 = customStylesWin ? (displayNameStyles?.colors?.[1] ?? "") : "";
    const cc2 = customStylesWin ? (displayNameStyles?.colors?.[2] ?? "") : "";
    const pc0 = colorStrings?.primaryColor ?? "";
    const pc1 = colorStrings?.secondaryColor ?? "";
    const pc2 = colorStrings?.tertiaryColor ?? "";
    const cacheKey = `${defaultColor}|${savedColor}|${canUseGradient ? 1 : 0}${inGuild ? 1 : 0}${ircColorsEnabled ? 1 : 0}${shouldShowEffects ? 1 : 0}${displayNameStyles ? 1 : 0}${customStylesWin ? 1 : 0}${hasCustomGradient ? 1 : 0}|${pc0}|${pc1}|${pc2}|${cc0}|${cc1}|${cc2}`;
    const cachedResult = resolveColorCache.get(cacheKey);
    if (cachedResult !== undefined) return cachedResult;

    savedColor = savedColor.trim() || defaultColor;
    const isRoleColor = savedColor.toLowerCase().includes("role");
    const forceDefault = !inGuild
        && !ircColorsEnabled
        && !displayNameStyles
        && isRoleColor
        && !shouldShowEffects;

    let gradient: any = null;
    let primaryColor: any = null;
    let secondaryColor: any = null;
    let tertiaryColor: any = null;
    let primaryAdjusted: any = null;
    let secondaryAdjusted: any = null;
    let tertiaryAdjusted: any = null;

    if (isRoleColor) {
        const percentage = roleColorPattern.exec(savedColor)?.[1] || "";
        if (percentage && isNaN(parseInt(percentage))) {
            resolveColorCache.set(cacheKey, null);
            return null;
        }

        // Discord's own styles never override a role colour; only injected ones do.
        const customColor1 = customStylesWin ? toCSS(displayNameStyles?.colors?.[0]) : null;
        const customColor2 = customStylesWin ? toCSS(displayNameStyles?.colors?.[1]) : null;
        const customColor3 = customStylesWin ? toCSS(displayNameStyles?.colors?.[2]) : null;

        primaryColor = forceDefault
            ? defaultColor
            : (customColor1 || toCSS(colorStrings?.primaryColor) || defaultColor);
        secondaryColor = forceDefault
            ? null
            : (customColor2 || toCSS(colorStrings?.secondaryColor) || null);
        tertiaryColor = forceDefault
            ? null
            : (customColor3 || toCSS(colorStrings?.tertiaryColor) || null);

        primaryAdjusted = percentage ? adjustBrightness(primaryColor, parseInt(percentage)) : primaryColor;
        secondaryAdjusted = secondaryColor && percentage ? adjustBrightness(secondaryColor, parseInt(percentage)) : secondaryColor;
        tertiaryAdjusted = tertiaryColor && percentage ? adjustBrightness(tertiaryColor, parseInt(percentage)) : tertiaryColor;
    } else {
        primaryColor = forceDefault ? defaultColor : toCSS(savedColor);
        primaryAdjusted = primaryColor;
    }

    gradient = (!canUseGradient && !hasCustomGradient) || !secondaryColor || forceDefault
        ? null
        : tertiaryColor
            ? "linear-gradient(to right,var(--custom-gradient-color-1),var(--custom-gradient-color-2),var(--custom-gradient-color-3),var(--custom-gradient-color-1))"
            : "linear-gradient(to right,var(--custom-gradient-color-1),var(--custom-gradient-color-2),var(--custom-gradient-color-1))";

    const resolved = {
        normal: {
            original: { ...baseNormalStyle, "color": primaryColor, "text-decoration-color": primaryColor, "-webkit-text-fill-color": primaryColor },
            adjusted: { ...baseNormalStyle, "color": primaryAdjusted, "text-decoration-color": primaryAdjusted, "-webkit-text-fill-color": primaryAdjusted },
        },
        gradient: gradient ? {
            animated: {
                ...baseGradientStyle,
                "color": primaryColor,
                "text-decoration-color": primaryColor,
                "--custom-gradient-color-1": primaryColor,
                "--custom-gradient-color-2": secondaryColor || primaryColor,
                "--custom-gradient-color-3": tertiaryColor || primaryColor,
                "background-image": gradient,
                "animation": "smyn-animation var(--smyn-gradient-duration) linear infinite"
            },
            static: {
                original: {
                    ...baseGradientStyle,
                    "color": primaryColor,
                    "text-decoration-color": primaryColor,
                    "--custom-gradient-color-1": primaryColor,
                    "--custom-gradient-color-2": secondaryColor || primaryColor,
                    "--custom-gradient-color-3": tertiaryColor || primaryColor,
                    "background-image": gradient,
                },
                adjusted: {
                    ...baseGradientStyle,
                    "color": primaryAdjusted,
                    "text-decoration-color": primaryAdjusted,
                    "--custom-gradient-color-1": primaryAdjusted,
                    "--custom-gradient-color-2": secondaryAdjusted || primaryAdjusted,
                    "--custom-gradient-color-3": tertiaryAdjusted || primaryAdjusted,
                    "background-image": gradient,
                },
            }
        } : null,
    };

    if (resolveColorCache.size >= RESOLVE_COLOR_CACHE_LIMIT) {
        const oldest = resolveColorCache.keys().next().value;
        if (oldest !== undefined) resolveColorCache.delete(oldest);
    }
    resolveColorCache.set(cacheKey, resolved);
    return resolved;
}

let cachedTemplate = "";
let cachedSplitResult: string[] = [];

function splitTemplate(template: string) {
    if (template === cachedTemplate) return cachedSplitResult;
    cachedTemplate = template;
    cachedSplitResult = template.trim().split(/(?<!,\s*)\s+/);
    return cachedSplitResult;
}

const parseTemplateCache = new Map<string, ReturnType<typeof parseTemplateItem>>();

function parseTemplateItem(entry: string) {
    const cached = parseTemplateCache.get(entry);
    if (cached) return cached;

    const [prefix, suffix] = entry.split(templatePattern);
    const names = entry.replace(prefix, "").replace(suffix, "").trim().replaceAll(/{|}/g, "").split(/,\s*/);

    const result = {
        prefix: prefix ? prefix.trim() : "",
        suffix: suffix ? suffix.trim() : "",
        targetProcessedNames: names.map(name => name.trim()).filter(name => name.length > 0)
    };
    parseTemplateCache.set(entry, result);
    return result;
}

function validTemplate(value: string) {
    const items = splitTemplate(value);

    if (items.length > 4 || !items.length) {
        return false;
    }

    const invalidOptions = items.some(item => {
        const { prefix, suffix, targetProcessedNames } = parseTemplateItem(item);

        return (
            prefix.length > 3 ||
            suffix.length > 3 ||
            (!!prefix && !symbolPattern.test(prefix)) ||
            (!!suffix && !symbolPattern.test(suffix)) ||
            targetProcessedNames.length > 5 ||
            targetProcessedNames.some(name => !["custom", "friend", "nick", "display", "user"].includes(name.trim()))
        );
    });

    if (invalidOptions) {
        return false;
    }

    return true;
}

function getProcessedNames(
    author: any,
    truncateAllNamesWithStreamerMode: boolean,
    discriminators: boolean,
    inGuild: boolean,
    friendNameOnlyInDirectMessages: boolean,
    customNameOnlyInDirectMessages: boolean
): {
    username: string | null;
    display: string | null;
    nick: string | null;
    friend: string | null;
    custom: string | null;
} {
    let discriminator: string | null = null;

    if (discriminators) {
        const userAuthor = author as User | null;

        if (userAuthor?.bot && !isNaN(userAuthor?.discriminator as any) && Number(userAuthor?.discriminator) !== 0) {
            discriminator = userAuthor.discriminator;

            if (!!userAuthor) {
                userAuthor.globalName = userAuthor.username;
            }
        }
    }

    const username: string | null = !author?.username ? null
        : StreamerModeStore.enabled
            ? author.username[0] + "..."
            : author.username as string + (discriminator ? `#${discriminator}` : "");

    const display: string | null = !author?.globalName ? null
        : StreamerModeStore.enabled && (truncateAllNamesWithStreamerMode || author.globalName.toLowerCase() === author.username.toLowerCase())
            ? author.globalName[0] + "..."
            : author.globalName as string;

    const nick: string | null = !author?.nick ? null
        : StreamerModeStore.enabled && (truncateAllNamesWithStreamerMode || author.nick.toLowerCase() === author.username.toLowerCase())
            ? author.nick[0] + "..."
            : author.nick as string;

    const friendName: string | null = (author && !(inGuild && friendNameOnlyInDirectMessages)) ? RelationshipStore.getNickname(author.id) || null : null;
    const friend: string | null = !friendName ? null
        : StreamerModeStore.enabled && (truncateAllNamesWithStreamerMode || friendName.toLowerCase() === author.username.toLowerCase())
            ? friendName[0] + "..."
            : friendName as string;

    const customName: string | null = (author && !(inGuild && customNameOnlyInDirectMessages)) ? customNicknames[author.id] || null : null;
    const custom: string | null = !customName ? null
        : StreamerModeStore.enabled && (truncateAllNamesWithStreamerMode || customName.toLowerCase() === author.username.toLowerCase())
            ? customName[0] + "..."
            : customName;

    return { username, display, nick, friend, custom };
}

interface SearchAutocompleteProps {
    currentToken?: {
        getFullMatch(): string | undefined;
    } | null;
    maxResults?: number;
    searchContext: {
        guildId: string;
    };
}

interface mentionProps {
    userId: string;
    channelId?: string;
    props?: {
        messageId?: string;
        groupId?: string;
    },
}

interface messageProps {
    message: Message | null | undefined;
    colorString?: string;
    colorStrings: colorStringsType;
    userOverride?: User;
    isRepliedMessage?: boolean;
    withMentionPrefix?: boolean;
}

interface memberListProfileReactionProps {
    user: User | null | undefined;
    type: "typingIndicator" | "membersList" | "profilesPopout" | "profilesTooltip" | "reactionsTooltip" | "reactionsPopout" | "voiceChannel" | "searchAutocomplete" | "searchAutocompleteDropdown";
    guildId?: string;
    tags?: any;
    isHovered?: boolean;
}

interface activeNowNameProps {
    user: User | null | undefined;
    guildId?: string;
    isHovered: boolean;
}

type colorStringsType = { primaryColor: string | null, secondaryColor: string | null, tertiaryColor: string | null; } | null | undefined;

function wrapFilterResults(options: { id: string, label: string; }[]) {
    return options.map(item => {
        const name = getTypingMemberListProfilesReactionsVoiceNameText({ user: UserStore.getUser(item.id), guildId: getCurrentGuild()?.id, type: "searchAutocompleteDropdown" });
        item.label = name ?? item.label;
        return item;
    });
}

function addCustomNameResults(
    results: SearchUserResult[],
    { currentToken, maxResults = 10, searchContext }: SearchAutocompleteProps
) {
    const query = currentToken?.getFullMatch()?.trim();
    if (!query) return results;

    const candidates = new Map(
        results.map(({ user }) => [user.id, user])
    );

    let hasCustomCandidates = false;

    for (const userId in customNicknames) {
        if (!matchableCustomName(userId)) continue;
        if (!GuildMemberStore.getMember(searchContext.guildId, userId)) continue;

        const user = UserStore.getUser(userId);
        if (!user || user.isNonUserBot()) continue;

        candidates.set(userId, user);
        hasCustomCandidates = true;
    }

    if (!hasCustomCandidates) return results;

    const ranked = AutocompleteUtils.queryUsers({
        query,
        users: [...candidates.values()],
        limit: maxResults
    });

    const rerankedResults: SearchUserResult[] = [];

    for (const { record: user } of ranked) {
        const text = UsernameUtils.getUserTag(user);
        if (text != null) rerankedResults.push({ text, user });
    }

    const rerankedIds = new Set(
        rerankedResults.map(({ user }) => user.id)
    );

    return [
        ...rerankedResults,
        ...results.filter(({ user }) => !rerankedIds.has(user.id))
    ].slice(0, maxResults);
}

const mergedAuthorCache = new WeakMap<object, WeakMap<object, { userDns: any; memberDns: any; merged: any; }>>();

function mergeAuthor(user: any, member: any) {
    if (!user) return member || null;
    if (!member) return user;
    let byMember = mergedAuthorCache.get(user);
    if (!byMember) {
        byMember = new WeakMap();
        mergedAuthorCache.set(user, byMember);
    }
    const userDns = user.displayNameStyles;
    const memberDns = member.displayNameStyles;
    const hit = byMember.get(member);
    if (hit && hit.userDns === userDns && hit.memberDns === memberDns) {
        return hit.merged;
    }
    const merged = { ...user, ...member };
    byMember.set(member, { userDns, memberDns, merged });
    return merged;
}

function getTypingMemberListProfilesReactionsVoiceName(
    props: memberListProfileReactionProps,
    forceHookless = false,
): [string | null, JSX.Element | null, string | null] {
    const { user, type } = props;
    // props.guildId for member list & preview profile, props.tags.props.displayProfile.guildId
    // for full guild profile and main profile, which is indicated by whether it is null or not.
    const guildId = props.guildId || props.tags?.props?.displayProfile?.guildId || null;
    const member = guildId && user ? GuildMemberStore.getMember(guildId, user.id) : null;
    const author = mergeAuthor(user, member);
    const shouldHookless = forceHookless || type === "typingIndicator" || type === "reactionsTooltip" || type === "profilesTooltip" || type === "searchAutocompleteDropdown";
    return renderUsername(author, null, null, type, "", shouldHookless, !!guildId, undefined, undefined, props.isHovered);
}

function getTypingMemberListProfilesReactionsVoiceNameText(props: memberListProfileReactionProps): string | null {
    return getTypingMemberListProfilesReactionsVoiceName(props, /* forceHookless */ true)[2];
}

function getTypingMemberListProfilesReactionsVoiceNameElement(props: memberListProfileReactionProps): JSX.Element | null {
    return getTypingMemberListProfilesReactionsVoiceName(props)[1];
}

function matchableCustomName(userId: string) {
    const custom = customNicknames[userId];
    if (!custom || (settings.plain.customNameOnlyInDirectMessages && getCurrentChannel()?.guild_id)) return "";
    return custom.toLocaleLowerCase();
}

function getActiveNowNameElement({ user, guildId, isHovered }: activeNowNameProps): JSX.Element | string | null {
    const name = getTypingMemberListProfilesReactionsVoiceNameText({ user, guildId, type: "membersList" });

    if (!name) return null;

    const displayNameStyles: DisplayNameStyles | null = (
        AccessibilityStore.displayNameStylesEnabled
        && (user as any)?.displayNameStyles
    ) || null;

    return displayNameStyles
        ? <DisplayNameEffectName
            name={name}
            styles={displayNameStyles}
            animate={shouldAnimateNameEffects(isHovered, settings.plain.styleActiveNow)}
            showStaticEffect={settings.plain.styleActiveNow}
        />
        : name;
}

function getMessageName(props: messageProps, hookless = false): [string | null, JSX.Element | null, string | null] {
    // renderUsername immediately subscribes to SETTINGS_KEYS (which includes hideDefaultAtSign and replies),
    // so reading settings.plain here avoids a redundant second useSettings hook per message row.
    const { hideDefaultAtSign, replies } = settings.plain;
    const { message, userOverride, isRepliedMessage, withMentionPrefix } = props;
    const isWebhook = !!message?.webhookId && !message?.interaction;
    const channel = message ? ChannelStore.getChannel(message.channel_id) || null : null;
    const target = userOverride || message?.author;
    const user = isWebhook ? target : target ? UserStore.getUser(target.id) : null;
    const member = isWebhook ? null : target && channel ? GuildMemberStore.getMember(channel.guild_id, target.id) : null;
    const author = mergeAuthor(user, member);
    const mentionSymbol = hideDefaultAtSign && (!isRepliedMessage || replies) ? "" : withMentionPrefix ? "@" : "";
    return renderUsername(author, channel?.id || null, message?.id || null, isRepliedMessage ? "replies" : "messages", mentionSymbol, hookless, !!channel?.guild_id, props.colorString, props.colorStrings, undefined, channel, message || null);
}

function getMessageNameElement(props: messageProps): JSX.Element | null {
    return getMessageName(props)[1];
}

function getMessageNameText(props: messageProps): string | null {
    return getMessageName(props, true)[0];
}

function getMentionNameElement(props: mentionProps): JSX.Element | null {
    const { hideDefaultAtSign, mentions } = settings.plain;
    const { channelId, userId, props: nestedProps } = props;
    const channel = channelId ? ChannelStore.getChannel(channelId) || null : null;
    const user = UserStore.getUser(userId);
    const member = channel ? GuildMemberStore.getMember(channel.guild_id, userId) : null;
    const author = mergeAuthor(user, member);
    const mentionSymbol = hideDefaultAtSign && mentions ? "" : "@";

    let colorString: string | undefined = undefined;
    let colorStrings: colorStringsType = undefined;

    if (isPluginEnabled(ircColors.name)) {
        const color = ircColors.calculateNameColorForMessageContext({ message: { author: author }, author: author, channel: channel });

        if (color) {
            colorString = color;
            colorStrings = { primaryColor: color, secondaryColor: null, tertiaryColor: null };
        }
    }

    return renderUsername(author, channelId || null, nestedProps?.messageId || null, "mentions", mentionSymbol, false, !!channel?.guild_id, colorString, colorStrings, undefined, channel)[1];
}

function getDisplayNameStyles(styles: DisplayNameStyles, ignoreFont: boolean): DisplayNameStyles {
    return ignoreFont
        ? { ...styles, fontId: DisplayNameFonts.DEFAULT }
        : styles;
}

let cachedTextMuted: string | null = null;
let cachedTextMutedAt = 0;
let cachedAffixStyle: React.CSSProperties | null = null;

function getCachedAffixStyle(): React.CSSProperties {
    const now = Date.now();
    if (cachedTextMuted === null || now - cachedTextMutedAt > 5000) {
        const next = getComputedStyle(document.documentElement)?.getPropertyValue("--text-muted")?.trim() || "#72767d";
        if (next !== cachedTextMuted || cachedAffixStyle === null) {
            cachedTextMuted = next;
            cachedAffixStyle = {
                color: next,
                "-webkit-text-fill-color": next,
                "white-space": "pre",
                "font-family": "var(--font-primary)",
                "letter-spacing": "normal"
            } as React.CSSProperties;
        }
        cachedTextMutedAt = now;
    }
    return cachedAffixStyle!;
}

const guildGradientCache = new Map<string, { value: boolean; at: number; }>();

function canUseGuildGradient(guildId: string | null | undefined, inGuild: boolean): boolean {
    if (!guildId) return !inGuild;
    const now = Date.now();
    const hit = guildGradientCache.get(guildId);
    if (hit && now - hit.at < 60_000) return hit.value;
    const value = (GuildStore.getGuild(guildId) ?? {}).premiumFeatures?.features.includes("ENHANCED_ROLE_COLORS") ?? false;
    guildGradientCache.set(guildId, { value, at: now });
    if (guildGradientCache.size > 200) {
        const oldest = guildGradientCache.keys().next().value;
        if (oldest !== undefined) guildGradientCache.delete(oldest);
    }
    return value;
}

function getDisplayNameEffectDisplayType(isHovered: boolean, showStaticEffect = true): number {
    if (shouldAnimateNameEffects(isHovered, showStaticEffect)) return DisplayNameEffectDisplayTypes.ANIMATED;

    return showStaticEffect
        ? DisplayNameEffectDisplayTypes.STATIC
        : DisplayNameEffectDisplayTypes.PLAIN;
}

function shouldAnimateNameEffects(isHovered: boolean, isEffectVisible = true): boolean {
    return isHovered || (isEffectVisible && settings.plain.alwaysAnimateEffects);
}

function isNativeGradientGlowActive(
    styles: DisplayNameStyles | null | undefined,
    animate: boolean,
): boolean {
    return AccessibilityStore.displayNameStylesEnabled
        && animate
        && styles?.effectId === DisplayNameEffects.GRADIENT
        && settings.plain.gradientGlow
        && !AccessibilityStore.useReducedMotion;
}

function getNativeGradientGlowOverflowClassName(
    styles: DisplayNameStyles | null | undefined,
    effectDisplayType: number,
    className: string,
): string {
    return SMYNC(className, {
        "smyn-native-gradient-glow-overflow": isNativeGradientGlowActive(
            styles,
            effectDisplayType === DisplayNameEffectDisplayTypes.ANIMATED,
        ),
    });
}

function getDisplayNameEffectClassName(
    styles: DisplayNameStyles | null | undefined,
    effectDisplayType: number,
): string {
    const isGradient = styles?.effectId === DisplayNameEffects.GRADIENT;
    const useGradientAnimationOverride = needsGradientAnimationOverride(styles)
        && effectDisplayType === DisplayNameEffectDisplayTypes.ANIMATED
        && !AccessibilityStore.useReducedMotion;
    const nativeGradientGlowActive = isNativeGradientGlowActive(
        styles,
        effectDisplayType === DisplayNameEffectDisplayTypes.ANIMATED,
    );

    return [
        "smyn-native-effect",
        isGradient && "smyn-native-gradient",
        useGradientAnimationOverride && "smyn-native-gradient-animated",
        isGradient && settings.plain.gradientGlow && "smyn-native-gradient-glow",
        nativeGradientGlowActive && "smyn-native-gradient-glow-active",
        styles?.effectId === DisplayNameEffects.POP && "smyn-native-pop",
        styles?.effectId === DisplayNameEffects.GUMMY && "smyn-native-gummy",
        styles?.effectId === DisplayNameEffects.GUMMY
        && effectDisplayType === DisplayNameEffectDisplayTypes.ANIMATED
        && !AccessibilityStore.useReducedMotion
        && "smyn-native-gummy-animated",
    ].filter(Boolean).join(" ");
}

function DisplayNameEffectName({ name, styles, animate, ignoreFont = false, showStaticEffect = true, useMessageLayout = false }: {
    name: string;
    styles: DisplayNameStyles;
    animate: boolean;
    ignoreFont?: boolean;
    showStaticEffect?: boolean;
    useMessageLayout?: boolean;
}) {
    const effectDisplayType = animate
        ? DisplayNameEffectDisplayTypes.ANIMATED
        : showStaticEffect
            ? DisplayNameEffectDisplayTypes.STATIC
            : DisplayNameEffectDisplayTypes.PLAIN;

    const isGradient = styles?.effectId === DisplayNameEffects.GRADIENT;
    const hasColors = Array.isArray(styles?.colors) && styles.colors.length > 0;
    const c1 = hasColors ? toCSS(styles.colors[0]) : null;
    const c2 = (hasColors && styles.colors.length >= 2) ? toCSS(styles.colors[1]) : c1;

    const isSolid = styles?.effectId === DisplayNameEffects.SOLID;

    const styleVariables: Record<string, any> = {
        ...(c1 && c2 ? {
            "--custom-display-name-styles-gradient-stops": `${c1} 0%, ${c2} 100%`,
            "--custom-display-name-styles-main-color": c1,
            "--custom-gradient-color-1": c1,
            "--custom-gradient-color-2": c2,
        } : {}),
        // -webkit-text-fill-color inherits, so only force it for SOLID. Every
        // other effect paints its own fill on the inner element, and setting it
        // here would flatten it.
        ...(hasColors && isSolid && c1 ? {
            color: c1,
            WebkitTextFillColor: c1,
        } : {})
    };

    return (
        <span style={styleVariables} className={isGradient ? "smyn-native-gradient" : undefined}>
            <UserNameWithEffects
                userName={name}
                displayNameStyles={getDisplayNameStyles(styles, ignoreFont)}
                effectDisplayType={effectDisplayType}
                textClassName={SMYNC(getDisplayNameEffectClassName(styles, effectDisplayType), {
                    "smyn-native-message-effect": useMessageLayout,
                })}
                loop
            />
        </span>
    );
}

function needsGradientAnimationOverride(styles: DisplayNameStyles | null | undefined): boolean {
    return styles?.effectId === DisplayNameEffects.GRADIENT
        || styles?.effectId === DisplayNameEffects.GLOW;
}

function getSecondaryNameStyle(
    style: Record<string, any> | null,
    useNativeEffect: boolean,
    ignoreEffects: boolean,
    animateGradient: boolean,
    showGradientGlow: boolean,
): Record<string, any> {
    if (!style) return {};

    if (useNativeEffect) {
        if (!showGradientGlow || !style.gradient) return {};
        return animateGradient ? style.gradient.animated : style.gradient.static.original;
    }

    if (ignoreEffects) return style.normal.adjusted;
    if (animateGradient && style.gradient) return style.gradient.animated;

    return style.gradient?.static.original ?? style.normal.adjusted;
}

function renderUsername(
    author: User | GuildMember | null,
    channelId: string | null,
    messageId: string | null,
    type: "messages" | "replies" | "typingIndicator" | "mentions" | "membersList" | "profilesPopout" | "profilesTooltip" | "reactionsTooltip" | "reactionsPopout" | "voiceChannel" | "searchAutocomplete" | "searchAutocompleteDropdown",
    mentionSymbol: string,
    hookless: boolean,
    inGuild: boolean,
    colorString?: string,
    colorStrings?: { primaryColor: string | null, secondaryColor: string | null, tertiaryColor: string | null; } | null,
    isHoveredOverride?: boolean,
    preloadedChannel?: any,
    preloadedMessage?: any,
): [string | null, JSX.Element | null, string | null] {
    const isMessage = type === "messages";
    const isReply = type === "replies";
    const isMention = type === "mentions";
    const isTyping = type === "typingIndicator";
    const isMember = type === "membersList";
    const isAutocomplete = type === "searchAutocomplete" || type === "searchAutocompleteDropdown";
    const isProfile = type === "profilesPopout";
    const isReactionsPopout = type === "reactionsPopout";
    const isReactionsTooltip = type === "reactionsTooltip";
    const isReaction = isReactionsTooltip || isReactionsPopout;
    const isVoice = type === "voiceChannel";
    const isHoverable = isMessage || isMention || isReply;

    // Settings changes are broadcast via a single plugin-level SettingsStore
    // prefix listener in start() that drives useNameRefreshSignal below,
    // avoiding a second useEffect + SettingsStore subscription per message/member row.
    const { messages, replies, mentions, typingIndicator, memberList, searchAutocomplete, styleDirectMessagesMessages, profilePopout, reactions, voiceChannels, friendNameOnlyInDirectMessages, customNameOnlyInDirectMessages, discriminators, truncateAllNamesWithStreamerMode, removeDuplicates, ignoreEffects, ignoreFonts, animateEffects, includedNames, customNameColor, friendNameColor, nicknameColor, displayNameColor, usernameColor, nameSeparator } = settings.plain;
    const message = isHoverable && channelId && messageId
        ? (preloadedMessage !== undefined ? preloadedMessage : MessageStore.getMessage(channelId, messageId))
        : null;
    const groupId = (message as any)?.showMeYourNameGroupId || null;
    if (!hookless) useNameRefreshSignal(isHoverable ? messageId : null, isHoverable ? groupId : null);

    // Fast path: this surface is disabled. Bail before store lookups, color
    // resolution and template parsing — the dominant per-row cost in the
    // member list. Placed after the hooks above so subscribed renders keep a
    // stable hook count when a setting is toggled.
    if (
        !author ||
        (isMessage && !messages) ||
        (isReply && !replies) ||
        (isMention && !mentions) ||
        (isTyping && !typingIndicator) ||
        (isMember && !memberList) ||
        (isAutocomplete && !searchAutocomplete) ||
        (isProfile && !profilePopout) ||
        (isReaction && !reactions) ||
        (isVoice && !voiceChannels)
    ) {
        return [null, null, null];
    }

    const { username, display, nick, friend, custom } = getProcessedNames(author, truncateAllNamesWithStreamerMode, discriminators, inGuild, friendNameOnlyInDirectMessages, customNameOnlyInDirectMessages);

    if (!username) {
        return [null, null, null];
    }

    const channel = preloadedChannel !== undefined ? preloadedChannel : (channelId ? ChannelStore.getChannel(channelId) || null : null);
    const isDmChannel = Boolean(channel?.isDM() || channel?.isGroupDM());
    const showStaticDisplayNameEffect = !isMessage || !isDmChannel || styleDirectMessagesMessages;

    const isHovered = isHoveredOverride ?? ((isMessage || isMention)
        ? Boolean((messageId && hoveringMessageMap.has(messageId)) || (groupId && hoveringMessageMap.has(groupId)))
        : isReply
            ? Boolean((messageId && hoveringRepliesMap.has(messageId)) || (groupId && hoveringRepliesMap.has(groupId)))
            : false);
    const shouldShowHoverEffects = shouldAnimateNameEffects(isHovered, showStaticDisplayNameEffect);
    const shouldShowDisplayNameStyle = showStaticDisplayNameEffect || shouldShowHoverEffects;

    if (colorString && !colorStrings) {
        colorStrings = {
            primaryColor: colorString,
            secondaryColor: null,
            tertiaryColor: null
        };
    }

    const ircColorsEnabled = isPluginEnabled(ircColors.name);

    const authorColorStrings = colorStrings || (author as any)?.colorStrings || null;
    // Injected styles count in guilds too; Discord's own stay out-of-guild only.
    const allowDisplayNameStylesInGuild = isDisplayNameStylesOverride((author as any)?.displayNameStyles);
    const authorDisplayNameStyles: DisplayNameStyles | null = (
        (!inGuild || allowDisplayNameStylesInGuild)
        && !ircColorsEnabled
        && AccessibilityStore.displayNameStylesEnabled
        && (author as any)?.displayNameStyles
    ) || null;
    const shouldShowDisplayNameEffect = !!authorDisplayNameStyles;
    const usesGradientAnimationOverride = needsGradientAnimationOverride(authorDisplayNameStyles);

    const canUseGradient = canUseGuildGradient((author as GuildMember)?.guildId, inGuild);
    const useTopRoleStyle = isMention || isReactionsPopout || isDmChannel;
    const topRoleStyle = resolveColor(authorColorStrings, authorDisplayNameStyles, "Role", canUseGradient, inGuild, ircColorsEnabled, shouldShowHoverEffects);
    const hasGradient = Boolean(topRoleStyle?.gradient);

    const options = splitTemplate(includedNames);
    const resolveNamedColor = (c: string) => resolveColor(authorColorStrings, authorDisplayNameStyles, c, canUseGradient, inGuild, ircColorsEnabled, shouldShowHoverEffects);

    const nameValues: Record<string, string | null> = {
        user: username,
        display,
        nick,
        friend,
        custom,
    };
    const nameColors: Record<string, string> = {
        user: usernameColor,
        display: displayNameColor,
        nick: nicknameColor,
        friend: friendNameColor,
        custom: customNameColor,
    };

    const outputs: any[] = [];

    for (const option of options) {
        const { prefix, suffix, targetProcessedNames } = parseTemplateItem(option);
        let chosenName: string | null = null;
        let chosenType = "";

        for (const name of targetProcessedNames) {
            if (!(name in nameValues)) {
                continue;
            }

            chosenName = nameValues[name];
            chosenType = name;

            if (chosenName) {
                break;
            }
        }

        if (!chosenName) {
            continue;
        }

        outputs.push({
            prefix: prefix || "",
            name: chosenName,
            wrapped: chosenName,
            type: chosenType,
            suffix: suffix || "",
            style: outputs.length === 0 ? null : resolveNamedColor(nameColors[chosenType])
        });
    }

    if (!outputs.length) {
        outputs.push({
            prefix: "",
            name: username || "Unknown",
            wrapped: username || "Unknown",
            type: "user",
            suffix: "",
            style: null
        });
    }

    let first = outputs[0];
    let second = outputs[1];
    let third = outputs[2];
    let fourth = outputs[3];
    let fifth = outputs[4];

    if (removeDuplicates && outputs.length > 1) {
        const uniqueLower = new Set<string>();
        for (let i = 0; i < outputs.length; i++) uniqueLower.add(outputs[i].name.toLowerCase());
        const prioritizeUsername = uniqueLower.size > 1;
        // Remove duplicates from back to front. Prioritize the earlier name, unless it's the username and there's more than one unique option, then prioritize it.
        fifth && fourth && fifth.name.toLowerCase() === fourth.name.toLowerCase() ? fifth.type === "user" && prioritizeUsername ? fourth = null : fifth = null : null;
        fifth && third && fifth.name.toLowerCase() === third.name.toLowerCase() ? fifth.type === "user" && prioritizeUsername ? third = null : fifth = null : null;
        fifth && second && fifth.name.toLowerCase() === second.name.toLowerCase() ? fifth.type === "user" && prioritizeUsername ? second = null : fifth = null : null;
        fifth && first && fifth.name.toLowerCase() === first.name.toLowerCase() ? fifth.type === "user" && prioritizeUsername ? first = null : fifth = null : null;
        fourth && third && fourth.name.toLowerCase() === third.name.toLowerCase() ? fourth.type === "user" && prioritizeUsername ? third = null : fourth = null : null;
        fourth && second && fourth.name.toLowerCase() === second.name.toLowerCase() ? fourth.type === "user" && prioritizeUsername ? second = null : fourth = null : null;
        fourth && first && fourth.name.toLowerCase() === first.name.toLowerCase() ? fourth.type === "user" && prioritizeUsername ? first = null : fourth = null : null;
        third && second && third.name.toLowerCase() === second.name.toLowerCase() ? third.type === "user" && prioritizeUsername ? second = null : third = null : null;
        third && first && third.name.toLowerCase() === first.name.toLowerCase() ? third.type === "user" && prioritizeUsername ? first = null : third = null : null;
        second && first && second.name.toLowerCase() === first.name.toLowerCase() ? second.type === "user" && prioritizeUsername ? first = null : second = null : null;

        const remainingNames = [first, second, third, fourth, fifth].filter(Boolean);
        first = remainingNames[0];
        second = remainingNames[1];
        third = remainingNames[2];
        fourth = remainingNames[3];
        fifth = remainingNames[4];
    }

    first.wrapped = wrapNameText(first.name, hookless);
    if (second) {
        if (second.style === null && second.type) second.style = resolveNamedColor(nameColors[second.type]);
        second.wrapped = wrapNameText(second.name, hookless);
    }
    if (third) {
        if (third.style === null && third.type) third.style = resolveNamedColor(nameColors[third.type]);
        third.wrapped = wrapNameText(third.name, hookless);
    }
    if (fourth) {
        if (fourth.style === null && fourth.type) fourth.style = resolveNamedColor(nameColors[fourth.type]);
        fourth.wrapped = wrapNameText(fourth.name, hookless);
    }
    if (fifth) {
        if (fifth.style === null && fifth.type) fifth.style = resolveNamedColor(nameColors[fifth.type]);
        fifth.wrapped = wrapNameText(fifth.name, hookless);
    }

    const shouldShowGradientGlow = shouldShowHoverEffects
        && hasGradient
        && (!authorDisplayNameStyles || (usesGradientAnimationOverride && authorDisplayNameStyles.effectId !== DisplayNameEffects.GRADIENT));
    const shouldAnimatePrimaryGradient = shouldShowGradientGlow && !AccessibilityStore.useReducedMotion;
    const shouldAnimateSecondaryEffects = shouldShowHoverEffects && animateEffects && !ignoreEffects;
    const shouldShowSecondaryDisplayNameEffect = shouldShowDisplayNameEffect && !ignoreEffects;
    const nativeGradientGlowActive = isNativeGradientGlowActive(authorDisplayNameStyles, shouldShowHoverEffects);

    const firstDataText = mentionSymbol + first.name;
    const secondDataText = second && shouldAnimateSecondaryEffects ? second.name : "";
    const thirdDataText = third && shouldAnimateSecondaryEffects ? third.name : "";
    const fourthDataText = fourth && shouldAnimateSecondaryEffects ? fourth.name : "";
    const fifthDataText = fifth && shouldAnimateSecondaryEffects ? fifth.name : "";
    const allDataText = second
        ? [firstDataText, secondDataText, thirdDataText, fourthDataText, fifthDataText].filter(Boolean).join(nameSeparator).trim()
        : firstDataText.trim();

    // Only mentions and reactions popouts should patch in the gradient glow or else a double glow will appear on messages.
    const hoveringClass = (shouldShowHoverEffects ? " smyn-gradient-hovered" : "");
    const gradientClasses = useTopRoleStyle
        ? "smyn-gradient smyn-gradient-inherit-bg" + hoveringClass
        : "smyn-gradient smyn-gradient-unset-bg" + hoveringClass;

    const firstGroupClasses = "smyn-name-group smyn-first-name-group";
    const firstNameClasses = "smyn-name smyn-first-name";

    const topLevelStyle = {
        // Allows names to wrap in reaction popouts.
        ...(isReactionsPopout
            ? { display: "flex", flexWrap: "wrap", lineHeight: "1.1em", fontSize: "0.9em" }
            : undefined),
        ...(hasGradient ? { "--smyn-gradient-duration": `${Math.max(1, 1.5 * (first.name.length / 12))}s` } : undefined),
        "--smyn-underline-color": topRoleStyle?.normal.original?.["text-decoration-color"],
        ...(shouldShowDisplayNameEffect ? undefined : topRoleStyle?.normal.original)
    } as React.CSSProperties;

    let secondaryNodes: JSX.Element[] | null = null;
    if (second) {
        const affixColor = getCachedAffixStyle();
        const secondaryEntries = [
            { name: second, dataText: secondDataText, groupClass: "smyn-name-group smyn-second-name-group", nameClass: "smyn-name smyn-second-name", position: "second" },
            third && { name: third, dataText: thirdDataText, groupClass: "smyn-name-group smyn-third-name-group", nameClass: "smyn-name smyn-third-name", position: "third" },
            fourth && { name: fourth, dataText: fourthDataText, groupClass: "smyn-name-group smyn-fourth-name-group", nameClass: "smyn-name smyn-fourth-name", position: "fourth" },
            fifth && { name: fifth, dataText: fifthDataText, groupClass: "smyn-name-group smyn-fifth-name-group", nameClass: "smyn-name smyn-fifth-name", position: "fifth" }
        ];
        secondaryNodes = [];
        for (const item of secondaryEntries) {
            if (!item) continue;
            const { name, dataText, groupClass, nameClass, position } = item;
            secondaryNodes.push(
                <span
                    key={position}
                    className={SMYNC(groupClass)}
                >
                    <span style={affixColor} className="smyn-affix smyn-prefix">
                        <span>{nameSeparator}</span>
                        {name.prefix}</span>
                    <span
                        // On non-primary names, allow disabling the effects completely, or just their animation & glow.
                        className={SMYNC(nameClass, {
                            [gradientClasses]: shouldShowGradientGlow && shouldAnimateSecondaryEffects,
                        })}
                        data-text={shouldShowGradientGlow && dataText ? dataText : undefined}
                        style={{
                            ...(ignoreFonts ? { fontFamily: "var(--font-primary)", letterSpacing: "normal" } : {}),
                            ...getSecondaryNameStyle(
                                shouldShowDisplayNameStyle ? name.style : null,
                                shouldShowSecondaryDisplayNameEffect,
                                ignoreEffects,
                                shouldAnimatePrimaryGradient && shouldAnimateSecondaryEffects,
                                shouldShowGradientGlow && shouldAnimateSecondaryEffects,
                            )
                        }}>
                        {shouldShowSecondaryDisplayNameEffect && authorDisplayNameStyles
                            ? <DisplayNameEffectName
                                name={name.name}
                                styles={authorDisplayNameStyles}
                                animate={shouldAnimateSecondaryEffects}
                                ignoreFont={ignoreFonts}
                                showStaticEffect={showStaticDisplayNameEffect}
                                useMessageLayout={isMessage}
                            />
                            : name.wrapped}
                    </span>
                    <span style={affixColor} className="smyn-affix smyn-suffix">
                        {name.suffix}</span>
                </span>
            );
        }
    }

    const nameElement = (
        <span
            ref={(hasGradient || shouldShowDisplayNameEffect) ? observeGradientContainer : undefined}
            style={topLevelStyle}
            className={SMYNC("smyn-container", { "smyn-native-gradient-glow-overflow": nativeGradientGlowActive })}
        >
            {mentionSymbol && <span>{mentionSymbol}</span>}
            {(
                <span
                    className={SMYNC(firstGroupClasses, { [gradientClasses]: shouldShowGradientGlow })}
                    data-text={shouldShowGradientGlow ? firstDataText : undefined}
                    style={(shouldShowGradientGlow && useTopRoleStyle && topRoleStyle?.gradient
                        ? shouldAnimatePrimaryGradient
                            ? topRoleStyle.gradient.animated
                            : topRoleStyle.gradient.static.original
                        : undefined) as React.CSSProperties}
                >
                    <span
                        className={SMYNC(firstNameClasses)}
                        style={shouldShowDisplayNameEffect
                            ? undefined
                            : topRoleStyle ?
                                shouldAnimatePrimaryGradient && topRoleStyle.gradient
                                    ? topRoleStyle.gradient.animated
                                    : topRoleStyle.gradient
                                        ? topRoleStyle.gradient.static.original
                                        : topRoleStyle.normal.original
                                : undefined
                        }>
                        {shouldShowDisplayNameEffect && authorDisplayNameStyles
                            ? <DisplayNameEffectName
                                name={first.name}
                                styles={authorDisplayNameStyles}
                                animate={shouldShowHoverEffects}
                                showStaticEffect={showStaticDisplayNameEffect}
                                useMessageLayout={isMessage}
                            />
                            : first.wrapped}
                    </span>
                </span>
            )}
            {secondaryNodes}
        </span>
    );

    return [allDataText, nameElement, first.name];
}

const hoveringMessageMap = new Map<string, number>();
const hoveringRepliesMap = new Map<string, number>();
let hoverNameRerenderQueued = false;

// Offscreen gradient pause. Every visible animated name runs an infinite
// background-position loop (+ a blurred glow copy), so paint cost grows with
// each scrolled-in batch and hover/click latency degrades the longer you
// scroll. One shared IntersectionObserver freezes the loop for names outside
// the viewport (+200px margin so re-entry is seamless). The loop is seamless,
// so freezing mid-cycle and resuming shows no jump — on-screen visuals are
// identical, offscreen names simply stop repainting.
//
// Hook-free module-level ref callback so every call site stays hook-count stable
// while avoiding a document.body MutationObserver scanning every DOM mutation in Discord.
let gradientObserver: IntersectionObserver | null = null;
let gradientTrackingActive = false;

function getGradientObserver(): Pick<IntersectionObserver, "observe" | "unobserve"> {
    if (!gradientObserver) {
        if (typeof IntersectionObserver === "undefined") {
            return { observe() { }, unobserve() { } };
        }
        gradientObserver = new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.target.isConnected) {
                    gradientObserver?.unobserve(entry.target);
                    continue;
                }
                (entry.target as HTMLElement).classList.toggle("smyn-offscreen", !entry.isIntersecting);
            }
        }, { rootMargin: "200px" });
    }
    return gradientObserver;
}

function observeGradientContainer(el: HTMLSpanElement | null) {
    if (el && gradientTrackingActive) {
        getGradientObserver().observe(el);
    }
}

function startGradientVisibilityTracking() {
    if (gradientTrackingActive) return;
    gradientTrackingActive = true;
    const io = getGradientObserver();
    // Initial sweep for names already mounted before start ran.
    for (const el of document.querySelectorAll(".smyn-container")) io.observe(el);
}

function stopGradientVisibilityTracking() {
    gradientTrackingActive = false;
    gradientObserver?.disconnect();
    gradientObserver = null;
    for (const el of document.querySelectorAll(".smyn-offscreen")) {
        el.classList.remove("smyn-offscreen");
    }
}

// Local refresh broadcast for name updates (hover in/out, nickname edits,
// relationship/display-style changes). This used to toggle a hidden setting,
// which woke every settings subscriber in the client — hundreds of components
// across all plugins — on each single message hover transition.
const nameRefreshListeners = new Set<() => void>();
const hoverIdListeners = new Map<string, Set<() => void>>();
const pendingHoverIds = new Set<string>();
let refreshScheduled = false;
let refreshBackup: ReturnType<typeof setTimeout> | null = null;

function addHoverIdListener(id: string, listener: () => void) {
    let set = hoverIdListeners.get(id);
    if (!set) {
        set = new Set();
        hoverIdListeners.set(id, set);
    }
    set.add(listener);
}

function removeHoverIdListener(id: string, listener: () => void) {
    const set = hoverIdListeners.get(id);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) hoverIdListeners.delete(id);
}

const incrementRefreshTick = (tick: number) => tick + 1;

function useNameRefreshSignal(hoverId1?: string | null, hoverId2?: string | null) {
    const [, forceUpdate] = useReducer(incrementRefreshTick, 0);
    useEffect(() => {
        nameRefreshListeners.add(forceUpdate);
        if (hoverId1) addHoverIdListener(hoverId1, forceUpdate);
        if (hoverId2 && hoverId2 !== hoverId1) addHoverIdListener(hoverId2, forceUpdate);
        return () => {
            nameRefreshListeners.delete(forceUpdate);
            if (hoverId1) removeHoverIdListener(hoverId1, forceUpdate);
            if (hoverId2 && hoverId2 !== hoverId1) removeHoverIdListener(hoverId2, forceUpdate);
        };
    }, [hoverId1, hoverId2]);
}

function handleHoveringMessage(message: any, isHovered: boolean) {
    const messageId = message?.id;
    const repliedId = message?.messageReference?.message_id;
    const groupId = message?.showMeYourNameGroupId ?? "";

    useEffect(() => {
        if (!message || !isHovered) return;

        addHoveringMessage(messageId);
        addHoveringMessage(groupId);
        addHoveringReply(repliedId);

        return () => {
            removeHoveringMessage(messageId);
            removeHoveringMessage(groupId);
            removeHoveringReply(repliedId);
        };
    }, [messageId, repliedId, groupId, isHovered]);
}

function addHoveringMessage(id: string) {
    if (!id) return;

    const currentCount = hoveringMessageMap.get(id) || 0;
    hoveringMessageMap.set(id, currentCount + 1);

    if (currentCount === 0) {
        queueHoverNameRerender(id);
    }
}

function removeHoveringMessage(id: string) {
    if (!id) return;

    const currentCount = hoveringMessageMap.get(id) || 0;

    if (currentCount <= 1) {
        hoveringMessageMap.delete(id);
        queueHoverNameRerender(id);
    } else {
        hoveringMessageMap.set(id, currentCount - 1);
    }
}

function addHoveringReply(id: string) {
    if (!id) return;

    const currentCount = hoveringRepliesMap.get(id) || 0;
    hoveringRepliesMap.set(id, currentCount + 1);

    if (currentCount === 0) {
        queueHoverNameRerender(id);
    }
}

function removeHoveringReply(id: string) {
    if (!id) return;

    const currentCount = hoveringRepliesMap.get(id) || 0;

    if (currentCount <= 1) {
        hoveringRepliesMap.delete(id);
        queueHoverNameRerender(id);
    } else {
        hoveringRepliesMap.set(id, currentCount - 1);
    }
}

function useNameHoverState() {
    return useState(false);
}

function queueHoverNameRerender(id?: string) {
    if (id) {
        if (!hoverIdListeners.has(id)) return;
        pendingHoverIds.add(id);
    }
    if (hoverNameRerenderQueued) return;
    hoverNameRerenderQueued = true;

    // Wait for name components to restore their settings subscriptions after effect cleanup.
    queueMicrotask(() => {
        hoverNameRerenderQueued = false;
        if (pendingHoverIds.size === 0) return;
        const notified = new Set<() => void>();
        for (const hoveredId of pendingHoverIds) {
            const set = hoverIdListeners.get(hoveredId);
            if (!set) continue;
            for (const listener of set) {
                if (notified.has(listener)) continue;
                notified.add(listener);
                try {
                    listener();
                } catch { /* a dead listener must not break the rest */ }
            }
        }
        pendingHoverIds.clear();
    });
}

function onPluginSettingsChange() {
    triggerNameRerender();
}

function onGlobalSettingsReset(_data: unknown, path: string) {
    if (path === "") triggerNameRerender();
}

function triggerNameRerender() {
    // Coalesced to one refresh per frame: sweeping the mouse across messages
    // fires dozens of hover transitions per second, and each one re-rendered
    // every name on screen. A single trailing refresh shows the same final
    // state. The timeout backup covers background tabs where rAF never fires.
    if (refreshScheduled) return;
    refreshScheduled = true;
    const run = () => {
        refreshScheduled = false;
        if (refreshBackup != null) {
            clearTimeout(refreshBackup);
            refreshBackup = null;
        }
        for (const listener of nameRefreshListeners) {
            try {
                listener();
            } catch { /* a dead listener must not break the rest */ }
        }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    refreshBackup = setTimeout(run, 100);
}

function CustomNicknameModal({ modalProps, user }: { modalProps: RenderModalProps; user: User; }) {
    const [value, setValue] = useState(customNicknames[user.id] ?? "");

    return (
        <Modal
            {...modalProps}
            size="sm"
            title={customNicknames[user.id] ? "Change SMYN Nickname" : "Add SMYN Nickname"}
            actions={[
                {
                    text: "Save",
                    variant: "primary",
                    onClick: async () => {
                        const trimmed = value.trim().slice(0, 32).trim();

                        if (trimmed) {
                            customNicknames[user.id] = trimmed;
                        } else {
                            delete customNicknames[user.id];
                        }

                        await DataStore.set("SMYNCustomNicknames", customNicknames);
                        triggerNameRerender();
                        modalProps.onClose();
                    }
                },
                {
                    text: "Cancel",
                    variant: "secondary",
                    onClick: modalProps.onClose
                }
            ]}
        >
            <Heading tag="h3" style={{ marginBottom: 8, fontSize: "16px", fontWeight: "400", lineHeight: "1.25", color: "var(--text-subtle)" }}>
                {"Set a custom SMYN nickname for this user. Make use of it by specifying {custom} in the SMYN template settings."}
            </Heading>
            <div style={{ paddingTop: "10px", flexGrow: 0 }}></div>
            <Heading tag="h3" style={{ marginBottom: 8, fontSize: "14px", fontWeight: 600 }}>
                SMYN Nickname
            </Heading>
            <TextInput
                value={value}
                maxLength={32}
                onChange={setValue}
                placeholder={user.globalName ?? user.username}
                style={{ width: "100%" }}
            />
            <TextButton
                className="smyn-reset-button"
                onClick={async () => {
                    setValue("");
                    delete customNicknames[user.id];
                    await DataStore.set("SMYNCustomNicknames", customNicknames);
                    triggerNameRerender();
                }}
            >
                Reset SMYN Nickname
            </TextButton>
            <div style={{ paddingTop: "10px", flexGrow: 0 }}></div>
        </Modal>
    );
}

const userContextPatch: NavContextMenuPatchCallback = (children, { user }) => {
    if (!user) return;

    const currentUser = UserStore.getCurrentUser();
    if (!currentUser || user.id === currentUser.id) return;

    const group = findGroupChildrenByChildId("user-profile", children);

    !group && children.push(<Menu.MenuSeparator />);
    (group || children).push(
        <Menu.MenuItem
            id="smyn-custom-nickname"
            label={customNicknames[user.id] ? "Change SMYN Nickname" : "Add SMYN Nickname"}
            action={() => openModal(props => (
                <ErrorBoundary>
                    <CustomNicknameModal modalProps={props} user={user} />
                </ErrorBoundary>
            ))}
        />
    );
};

migratePluginSetting("ShowMeYourName", "ignoreEffects", "ignoreGradients");
migratePluginSetting("ShowMeYourName", "animateEffects", "animateGradients");
migratePluginSetting("ShowMeYourName", "alwaysAnimateEffects", "alwaysShowEffects");

const settings = definePluginSettings({
    messages: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display custom name format in messages.",
    },
    replies: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display custom name format in replies.",
    },
    mentions: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display custom name format in mentions.",
    },
    typingIndicator: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in the typing indicator.",
    },
    memberList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in the members list, DMs list, friends list, and Active Now.",
    },
    searchAutocomplete: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in mention and search autocomplete.",
    },
    profilePopout: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in profile popouts.",
    },
    voiceChannels: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in voice channels.",
    },
    reactions: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Display the first available name listed in your custom name format in reaction tooltips, and the full name in reaction popouts.",
    },
    styleDirectMessagesList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show display name effects on unselected entries without requiring hover. Selected and hovered entries are still styled when disabled.",
    },
    styleDirectMessagesMessages: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show display name effects on message authors without requiring hover. Hovered names are still styled when disabled.",
    },
    styleFriendsList: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show display name effects without requiring hover. Hovered entries are still styled when disabled.",
    },
    styleActiveNow: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show display name effects without requiring hover. Hovered entries are still styled when disabled.",
    },
    discriminators: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Append discriminators to usernames for bots. Discriminators were deprecated for users, but are still used for bots. By default, a bot's username is equivalent to a user's global name, therefore multiple bots can have the same username. Appending discriminators makes them unique again.",
    },
    hideDefaultAtSign: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Hide the default \"@\" symbol before the name in mentions and replies. Only applied if either feature is enabled.",
    },
    truncateAllNamesWithStreamerMode: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Truncate all names, not just usernames, while in Streamer Mode.",
    },
    removeDuplicates: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "If any of the names are equivalent, remove them, leaving only the unique names.",
    },
    ignoreFonts: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "For the non-primary names, use Discord's default fonts regardless of the user's custom nitro font.",
    },
    ignoreEffects: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "For non-primary names, use only the primary role color and omit display name effects.",
    },
    animateEffects: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Animate role gradients and display name effects on non-primary names. This is disabled by \"Ignore Effects\" and reduced motion.",
    },
    alwaysAnimateEffects: {
        type: OptionType.BOOLEAN,
        default: false,
        displayName: "Always Animate Effects",
        description: "Force display name effects to animate when they would already be visible, even without hover.",
    },
    gradientGlow: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Add a glow to animated user gradients the same way server role gradients glow.",
    },
    nameSeparator: {
        type: OptionType.STRING,
        description: "The separator to use between names. The default is a single space.",
        default: " ",
    },
    friendNameOnlyInDirectMessages: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Only display friend names when in DMs, and not in servers.",
    },
    customNameOnlyInDirectMessages: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Only display custom names when in DMs, and not in servers.",
    },
    includedNames: {
        type: OptionType.STRING,
        description: "The order to display usernames, display names, nicknames, friend names, and custom names. Use the following placeholders: {user}, {display}, {nick}, {friend}, {custom}. You can provide multiple name options to use as fallbacks if one is unavailable by separating them with commas as such: {custom, friend, nick}. You can have up to three prefixes and three suffixes per name.",
        default: "{custom, friend, nick} [{display}] (@{user})",
        isValid: validTemplate,
    },
    customNameColor: {
        type: OptionType.STRING,
        description: "The color to use for the custom name you assigned a user if it's not the first displayed. Accepts any valid CSS input. Use \"Role\" to follow the user's top role colors, nitro effect colors, or IRCColors color if enabled. Use \"Role+-#\" to adjust the brightness by that percentage (ex: \"Role+15\")",
        default: "Role-25",
        isValid: validColor,
    },
    friendNameColor: {
        type: OptionType.STRING,
        description: "The color to use for a friend's nickname if it's not the first displayed. Accepts any valid CSS input. Use \"Role\" to follow the user's top role colors, nitro effect colors, or IRCColors color if enabled. Use \"Role+-#\" to adjust the brightness by that percentage (ex: \"Role+15\")",
        default: "Role-25",
        isValid: validColor,
    },
    nicknameColor: {
        type: OptionType.STRING,
        description: "The color to use for the nickname if it's not the first displayed. Accepts any valid CSS input. Use \"Role\" to follow the user's top role colors, nitro effect colors, or IRCColors color if enabled. Use \"Role+-#\" to adjust the brightness by that percentage (ex: \"Role+15\")",
        default: "Role-25",
        isValid: validColor,
    },
    displayNameColor: {
        type: OptionType.STRING,
        description: "The color to use for the display name if it's not the first displayed. Accepts any valid CSS input. Use \"Role\" to follow the user's top role colors, nitro effect colors, or IRCColors color if enabled. Use \"Role+-#\" to adjust the brightness by that percentage (ex: \"Role+15\")",
        default: "Role-25",
        isValid: validColor,
    },
    usernameColor: {
        type: OptionType.STRING,
        description: "The color to use for the username if it's not the first displayed. Accepts any valid CSS input. Use \"Role\" to follow the user's top role colors, nitro effect colors, or IRCColors color if enabled. Use \"Role+-#\" to adjust the brightness by that percentage (ex: \"Role+15\")",
        default: "Role-25",
        isValid: validColor,
    },
    triggerNameRerender: {
        type: OptionType.BOOLEAN,
        description: "Trigger a name rerender by toggling this setting.",
        default: false,
        hidden: true
    },
});

export default definePlugin({
    id: "ShowMeYourName",
    name: "ShowMeYourName",
    description: "Display any permutation of custom nicknames, friend nicknames, server nicknames, display names, and usernames in chat.",
    authors: [EquicordDevs.Etorix, Devs.Rini, Devs.TheKodeToad, Devs.sadan, Devs.prism, EquicordDevs.penguinwokrs],
    tags: ["Appearance", "Customisation"],
    searchTerms: ["SMYN", "Nicknames", "Custom Nicknames"],
    isModified: true,
    settings,

    // Read through a getter, not a plain value. Capturing the store in the object literal
    // resolved it at module-eval time, before webpack was ready, and the patch below then
    // called getUser on whatever that came back as.
    get UserStore() { return UserStore; },

    patches: [
        {
            // Replace message and reply names and expose their hover context.
            find: '="SYSTEM_TAG"',
            group: true,
            replacement: [
                {
                    // Replace names in messages and replies.
                    match: /(?<=colorString:(\i),colorStrings:(\i).{0,900}?)style:.{0,120}?,(onClick:\i,onContextMenu:\i,children:)(.{0,250}?),"data-text":(\i\+\i)/,
                    replace: "$3$self.getMessageNameElement({...arguments[0],colorString:$1,colorStrings:$2})??($4),\"data-text\":$self.getMessageNameText(arguments[0])??($5)"
                },
                {
                    // Expose the message object to SMYN's message-hover patch.
                    match: /(\(\{)(shouldSubscribe)/,
                    replace: "$1message:arguments[0].message,$2"
                }
            ]
        },
        {
            // Replace names in the typing indicator.
            find: "activityInviteEducationActivity:",
            replacement: {
                match: /(?=\i.\i.getName\((\i.guild_id),\i.id,(\i)\))/,
                replace: "$self.getTypingMemberListProfilesReactionsVoiceNameText({user:$2,type:\"typingIndicator\",guildId:$1})??"
            },
        },
        {
            // Replace names and preserve display name styles in the DMs list.
            find: "ImpressionNames.DM_LIST_RIGHT_CLICK_MENU_SHOWN",
            group: true,
            replacement: [
                {
                    // Replace the displayed DM name.
                    match: /(?<=getMentionCount\(\i.id\)>0\),\i=)/,
                    replace: "$self.getTypingMemberListProfilesReactionsVoiceNameText({...arguments[0],type:\"membersList\"})??"
                },
                {
                    // Keep fonts at rest and gate persistent effects behind the location setting.
                    match: /(?<=userName:\i,)displayNameStyles:(\i)\?\.displayNameStyles,effectDisplayType:(\i\|\|\i\|\|\i)\?\i\.\i\.ANIMATED:\i\.\i\.PLAIN,loop:\i(?=,boldFontOpacity:)/,
                    replace: "displayNameStyles:$1?.displayNameStyles,effectDisplayType:$self.getDisplayNameEffectDisplayType($2,$self.settings.store.styleDirectMessagesList),textClassName:$self.getDisplayNameEffectClassName($1?.displayNameStyles,$self.getDisplayNameEffectDisplayType($2,$self.settings.store.styleDirectMessagesList)),loop:$self.shouldAnimateNameEffects($2,$self.settings.store.styleDirectMessagesList)"
                }
            ],
        },
        {
            // Replace names in the friends list.
            find: "hasUniqueUsername()}),usernameClass",
            group: true,
            replacement: [
                {
                    // Pass the row hover state to Discord's native display-name component.
                    match: /(?<=\(0,\i\.jsx\)\(\i\.\i,\{user:\i,nick:\i,)(?=botClass:)/,
                    replace: "displayNameStylesType:$self.getDisplayNameEffectDisplayType(arguments[0].hovered,$self.settings.store.styleFriendsList),"
                },
                {
                    // Replace the displayed friend name.
                    match: /(?<=nick:)(\i)/,
                    replace: "$self.getTypingMemberListProfilesReactionsVoiceNameText({user:arguments[0].user,type:\"membersList\"})??$1"
                }
            ],
        },
        {
            // Set and expose Discord's existing friends-row hover state.
            find: "handleMouseEnter=()=>{let{isFocused:",
            group: true,
            replacement: [
                {
                    // Treat pointer entry as hover even when the row does not have keyboard focus.
                    match: /(?<=handleMouseEnter=\(\)=>\{let\{isFocused:\i,isActive:\i,onOtherHover:\i}=this.props,\{isContextMenuActive:\i}=this.state;this.setState\(\{hovered:)\i(?=}\),)/,
                    replace: "!0"
                },
                {
                    // Mark the active gradient row so its native glow can animate without :has().
                    match: /(?<=let\{role:\i,\.\.\.\i\}=\i,)(\i)=(\i\(\)\(\i,\i\.\i,null!=\i\?\{\[\i\]:\i\|\|\i\}:null,\{\[\i\.\i\]:\i\|\|\i\}\))(?=;return null!=\i\?)/,
                    replace: "$1=$self.getNativeGradientGlowOverflowClassName(this.props.user.displayNameStyles,$self.getDisplayNameEffectDisplayType(this.state.hovered||this.props.isActive||this.state.isContextMenuActive,$self.settings.store.styleFriendsList),$2)"
                }
            ],
        },
        {
            // Preserve display name styles when SMYN replaces the friends-list name.
            find: 'location:"DiscordTag"})',
            group: true,
            replacement: [
                {
                    // Keep the user's display name styles when SMYN supplies the name.
                    match: /(?<=showStreamerModeTooltip:\i&&\i\.\i\.isNameConcealed\(e\),displayNameStyles:)\i!==\i\?(\i\.displayNameStyles):null/,
                    replace: "!arguments[0].forceUsername?$1:null"
                },
                {
                    // Render native display name effects statically before hover.
                    match: /(?<=displayNameStylesType:\i=\i\.\i\.)PLAIN(?=,\.\.\.\i}=e)/,
                    replace: "STATIC"
                },
                {
                    // Attach SMYN's effect-specific classes.
                    match: /(?<=userName:\i,displayNameStyles:(\i),effectDisplayType:(\i))(?=}\):\i)/,
                    replace: ",textClassName:$self.getDisplayNameEffectClassName($1,$2)"
                }
            ],
        },
        {
            find: ".NOW_PLAYING_ITEM_GAME_SECTION)",
            group: true,
            replacement: [
                {
                    // Replace the card title and apply its propagated hover state.
                    match: /(?<=\.Header,\{priorityUser:(\i),guildId:(\i)\?\.id,title:)(\i)(?=,subtitle:.{0,200}?displayNameFont:1===\i\.length)/,
                    replace: "$self.getActiveNowNameElement({user:$1.user,guildId:$2?.id,isHovered:arguments[0].smynHovered})??$3"
                },
                {
                    // Add local hover state to each Active Now card.
                    match: /(hasStaffQuestActivityPanelOverride:\i}=\i,\i=(\i)\.useRef\(null\),\[\i,\i\]=\2\.useState\(null\))/,
                    replace: "$1,[smynHovered,setSmynHovered]=$2.useState(!1)"
                },
                {
                    // Pass the card hover state to its title renderer.
                    match: /(?<=\(0,\i\.jsx\)\(\i,\{party:\i,onUserContextMenu:\i,quest:\i)(?=}\))/,
                    replace: ",smynHovered"
                },
                {
                    // Update local hover state while preserving Discord's handlers.
                    match: /(?<=\{\.\.\.(\i),ref:\i,)onMouseEnter:(\i)(?=,"aria-haspopup":"menu",className:)/,
                    replace: "onMouseEnter:smynEvent=>{$2(smynEvent);setSmynHovered(!0)},onMouseLeave:smynEvent=>{$1.onMouseLeave?.(smynEvent);setSmynHovered(!1)}"
                }
            ],
        },
        {
            // Replace name in solo DM title bar and tooltip.
            find: "channel.isSystemDM(),",
            replacement: {
                match: /(?<=(\i\.\i\.getUser).{650,750}length>0,\i=\i&&null!=\i&&!\i,)(\i=)(.{0,125}?"aria-label":)(\i.\i.getName\(\i\).{0,1700}?text:)(?=\i,position)/,
                replace: "smynName=arguments[0].channel.recipients.length===1?$self.getTypingMemberListProfilesReactionsVoiceNameText({user:$1(arguments[0].channel.recipients[0]),type:\"profilesPopout\"})??null:null,$2smynName??$3smynName??$4smynName??"
            },
        },
        {
            // Track message hover to animate display name effects.
            // Attach the group ID so every name in a grouped message animates together.
            find: "CUSTOM_GIFT?\"\":",
            group: true,
            replacement: [
                {
                    match: /(handleMouseEnter:(\i),handleMouseLeave:(\i),hasHovered:\i,isHovered:(\i).{0,2000})(let \i=\i.id===\i,\i=)/,
                    replace: "$1const smynMessageHoverProps={onMouseMove:$2,onMouseLeave:$3};arguments[0].message.showMeYourNameGroupId=!!arguments[0].groupId?`g-${arguments[0].groupId}`:null;$self.handleHoveringMessage(arguments[0].message,$4);$5",
                },
                {
                    // Include fractional message boundaries in the shared animation hover state.
                    match: /("li",\{id:\i,)/,
                    replace: "$1...smynMessageHoverProps,",
                },
                {
                    match: /onMouseMove:\i,onMouseLeave:\i,(?=hasThread:)/,
                    replace: "",
                },
            ],
        },
        {
            // Replace names in mentions.
            find: ".USER_MENTION)",
            group: true,
            replacement: [
                {
                    match: /(?=function \i\(\i\){return\(0)/,
                    replace: "const showMeYourNameMention=$self.getMentionNameElement(arguments[0]);"
                },
                {
                    match: /(?<=onContextMenu:\i,\.\.\.\i,children:)/,
                    // ponytail: typeof guard — if declaration #1 stops matching (bundle drift),
                    // this falls through to the original render instead of ReferenceError-crashing.
                    replace: "(typeof showMeYourNameMention!==\"undefined\"?showMeYourNameMention:void 0)??",
                    predicate: () => !isPluginEnabled(mentionAvatars.name),
                }
            ]
        },
        {
            // Pass on the props to the mention renderer so that hovering second-level
            // message mentions can accurately be tracked based on props.messageId
            find: "noStyleAndInteraction},",
            replacement: {
                match: /(className:"mention",)/,
                replace: "$1props:arguments[2],"
            }
        },
        {
            // Replace names in the member list.
            find: "let{colorRoleName:",
            replacement: {
                match: /(let{colorRoleName:\i,colorString:\i,colorStrings:\i,)name:(\i)/,
                replace: "$1showMeYourNameName:$2=$self.getTypingMemberListProfilesReactionsVoiceNameText({...arguments[0],type:\"membersList\"})??(arguments[0].name)"
            }
        },
        {
            // Replace names in profile popouts.
            find: "shouldWrap:!0,loop:!0,inProfile:!0",
            replacement: {
                match: /displayName:(\i),(?=trailing:\i,|size:\i=|displayNameSize:\i)/g,
                replace: "showMeYourNameNickname:$1=$self.getTypingMemberListProfilesReactionsVoiceNameText({...arguments[0],type:\"profilesPopout\"})??(arguments[0].nickname),"
            },
        },
        {
            // Replace names in the profile tooltip for switching between guild and global profiles.
            // You must open a profile modal before the code this is patching will be searchable.
            find: 'id:"view-server-profile",',
            group: true,
            replacement: [
                {
                    match: /(displayName:)(\i.\i.getName\(void 0,void 0,\i\))/,
                    replace: "$1$self.getTypingMemberListProfilesReactionsVoiceNameText({user:arguments[0].user,guildId:null,type:\"profilesTooltip\"})??($2)"
                },
                {
                    match: /(displayName:)(\i.\i.getName\(\i,\i,\i\))/,
                    replace: "$1$self.getTypingMemberListProfilesReactionsVoiceNameText({user:arguments[0].user,guildId:arguments[0].guildId,type:\"profilesTooltip\"})??($2)"
                }
            ]
        },
        {
            // Replace names in reaction tooltips.
            find: "reactionTooltip1,",
            replacement: {
                match: /(\i.\i.getName\((\i),\i\?\.id,(\i)\))/,
                replace: "$self.getTypingMemberListProfilesReactionsVoiceNameText({user:$3,guildId:$2,type:\"reactionsTooltip\"})??($1)"
            }
        },
        {
            // Replace reaction-popout names and track hover per reactor row.
            find: ".MESSAGE,userId:",
            group: true,
            replacement: [
                {
                    // Add local hover state to each reactor row.
                    match: /(function \i\(\i\)\{let\{emoji:\i,user:\i,message:\i,channel:\i,guildId:\i,reactionType:\i,onRemoveReactor:\i\}=\i,)/,
                    replace: "$1[smynHovered,setSmynHovered]=$self.useNameHoverState(),"
                },
                {
                    // Update hover state from the full reactor row.
                    match: /(?<=\(0,\i.\i\)\(\i.\i,{className:\i.\i,)(?=(?:align:\i\.\i\.\i\.CENTER|onContextMenu:\i=>))/g,
                    replace: "onMouseEnter:()=>setSmynHovered(!0),onMouseLeave:()=>setSmynHovered(!1),"
                },
                {
                    // Replace names in reaction popouts.
                    match: /(?<=Child,{className:\i.\i,children:)/g,
                    replace: "($self.getTypingMemberListProfilesReactionsVoiceNameElement({user:arguments[0].user,guildId:arguments[0].guildId,type:\"reactionsPopout\",isHovered:smynHovered}))??"
                }
            ]
        },
        {
            // Replace names in voice channels.
            find: ",connectUserDragSource:",
            replacement: {
                match: /(serverDeaf:\i,)nick:(\i)/,
                replace: "$1showMeYourNameVoice:$2=$self.getTypingMemberListProfilesReactionsVoiceNameText({user:arguments[0].user,guildId:arguments[0].channel.guild_id,type:\"voiceChannel\"})??(arguments[0].nick)"
            }
        },
        {
            // Allow custom names to be considered in the mention auto complete.
            find: "queryGuildMentionResults(",
            group: true,
            replacement: [
                {
                    // Rank a leading match the same as friend names, global names, nicknames, and usernames.
                    match: /\i&&\i===(\i)\.id\|\|\i\.substring\(0,(\i)\.length\)===\2\|\|/,
                    replace: "$&$self.matchableCustomName($1.id).startsWith($2)||"
                },
                {
                    // Rank a looser match using the same matcher and tie breaker as friend names, global names, nicknames, and usernames.
                    match: /\i<50&&\((\i)\(\)\((\i),\i\).{0,120}?(?=\)&&\(\i\.push\(\{type:\i\.\i\.\i,record:(\i),)/,
                    replace: "$&||$1()($2,$self.matchableCustomName($3.id))"
                }
            ]
        },
        {
            // Allow custom names to be considered in the search autocomplete by
            // inserting custom names into the results and re-sorting them by rank.
            find: '="SearchAutocompleteStore"',
            replacement: {
                match: /(?<=&&!\i\)\i=)\i\(\i\)\.results/,
                replace: "$self.addCustomNameResults($&,arguments[0])"
            }
        },
        {
            // Replace names in the search filter suggestions.
            find: "hasOtherSearchFiltersVisible",
            replacement: {
                match: /(\i)=(\i\.\i\.useName\((\i),\i,(\i)\))/,
                replace: '$1=$self.getTypingMemberListProfilesReactionsVoiceNameText({user:$4,guildId:$3,type:"searchAutocomplete"})??$2'
            }
        },
        {
            // Replace names in the popup modal search filter suggestions.
            find: "selectionMode:\"single\",formatOption",
            replacement: {
                match: /(?<=trailing:\i}},options:)(\i)(,placeholder)/,
                replace: "$self.wrapFilterResults($1)$2"
            }
        },
        {
            // Replace names in the mention autocomplete.
            find: "#{intl::COMMANDS_OPTIONAL_COUNT}",
            replacement: {
                match: /(\i\?\?\i\?\?\i\.\i\.getName\(\i\))/,
                replace: '$self.getTypingMemberListProfilesReactionsVoiceNameText({user:this.props.user,guildId:this.props.guildId,type:"searchAutocomplete"})??$1'
            }
        }
    ],

    async start() {
        toCSSCache = new Map();
        toCSSProbe = document.createElement("div");
        convertToRGBCanvas = document.createElement("canvas");
        convertToRGBCanvas.width = convertToRGBCanvas.height = 1;
        convertToRGBCtx = convertToRGBCanvas.getContext("2d", { willReadFrequently: true });
        convertToRGBCache = new Map();
        startGradientVisibilityTracking();
        SettingsStore.addPrefixChangeListener("plugins.ShowMeYourName", onPluginSettingsChange);
        SettingsStore.addGlobalChangeListener(onGlobalSettingsReset);

        const data = await DataStore.get<CustomNicknameData>("SMYNCustomNicknames");
        customNicknames = data ?? {};
    },

    stop() {
        SettingsStore.removePrefixChangeListener("plugins.ShowMeYourName", onPluginSettingsChange);
        SettingsStore.removeGlobalChangeListener(onGlobalSettingsReset);
        stopGradientVisibilityTracking();
        toCSSCache?.clear();
        toCSSCache = null;
        toCSSProbe = null;
        convertToRGBCache?.clear();
        convertToRGBCache = null;
        convertToRGBCanvas = null;
        convertToRGBCtx = null;
        parseTemplateCache.clear();
        resolveColorCache.clear();
        hoverIdListeners.clear();
        pendingHoverIds.clear();
        cachedTemplate = "";
        cachedSplitResult = [];
        cachedDefaultColor = null;
        cachedTextMuted = null;
        cachedAffixStyle = null;
    },

    contextMenus: {
        "user-context": userContextPatch
    },

    flux: {
        RELATIONSHIP_UPDATE: triggerNameRerender,
        RUNNING_STREAMER_TOOLS_CHANGE: triggerNameRerender,
        ACCESSIBILITY_SET_DISPLAY_NAME_STYLES_ENABLED: triggerNameRerender,
        ACCESSIBILITY_SYSTEM_PREFERS_REDUCED_MOTION_CHANGED: triggerNameRerender,
        ACCESSIBILITY_SET_PREFERS_REDUCED_MOTION: triggerNameRerender,
    },

    addHoveringMessage,
    removeHoveringMessage,
    handleHoveringMessage,
    useNameHoverState,
    getMessageName,
    getMessageNameText,
    getMessageNameElement,
    getMentionNameElement,
    getActiveNowNameElement,
    getDisplayNameEffectClassName,
    getDisplayNameEffectDisplayType,
    getNativeGradientGlowOverflowClassName,
    shouldAnimateNameEffects,
    getTypingMemberListProfilesReactionsVoiceNameText,
    getTypingMemberListProfilesReactionsVoiceNameElement,
    matchableCustomName,
    addCustomNameResults,
    wrapFilterResults,
});

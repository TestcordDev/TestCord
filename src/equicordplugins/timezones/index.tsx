/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings, migratePluginSetting } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs } from "@utils/constants";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin, { OptionType } from "@utils/types";
import { Message, User } from "@vencord/discord-types";
import { findByPropsLazy, findCssClassesLazy } from "@webpack";
import { ChannelStore, Menu, openModal, showToast, Tooltip, useEffect, UserStore, useState } from "@webpack/common";

import { DatabaseUrlNotice, deleteTimezone, getTimezone, loadDatabaseTimezones, setUserDatabaseTimezone } from "./database";
import { SetTimezoneModal } from "./TimezoneModal";

export let timezones: Record<string, string | null> = {};
export const DATASTORE_KEY = "vencord-timezones";
let cancelTimezoneLoad: (() => void) | null = null;
let timezonesActive = false;

export function resolveUserTimezone(userId: string): string | null {
    const localTimezone = timezones[userId];
    const shouldUseDatabase =
        settings.store.useDatabase &&
        (settings.store.preferDatabaseOverLocal || !localTimezone);

    if (shouldUseDatabase) {
        return getTimezone(userId) ?? localTimezone;
    }
    return localTimezone;
}

let cachedSystemTimezone: string | null = null;
let cachedSystemTimezoneAt = 0;

export function getSystemTimezone(): string {
    const now = Date.now();
    if (cachedSystemTimezone === null || now - cachedSystemTimezoneAt > 60_000) {
        cachedSystemTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        cachedSystemTimezoneAt = now;
    }
    return cachedSystemTimezone;
}

const classes = findCssClassesLazy("timestamp", "compact", "contentOnly");
const locale = findByPropsLazy("getLocale");

export const settings = definePluginSettings({
    showOwnTimezone: {
        type: OptionType.BOOLEAN,
        description: "Show your own timezone in profiles and message headers",
        default: true
    },

    twentyFourHourFormat: {
        type: OptionType.BOOLEAN,
        displayName: "24h Time",
        description: "Show time in 24h format",
        default: false
    },

    showTimezoneInfo: {
        type: OptionType.BOOLEAN,
        description: "Show timezone info next to time",
        default: true
    },

    showMessageHeaderTime: {
        type: OptionType.BOOLEAN,
        description: "Show time in message headers",
        default: true
    },

    recipientTimezoneInDms: {
        type: OptionType.BOOLEAN,
        description: "In DMs, show the recipient's timezone on your messages",
        default: false
    },

    showProfileTime: {
        type: OptionType.BOOLEAN,
        description: "Show time in profiles",
        default: true
    },

    useDatabase: {
        type: OptionType.BOOLEAN,
        description: "Enable database for getting user timezones",
        default: true
    },

    preferDatabaseOverLocal: {
        type: OptionType.BOOLEAN,
        description: "Prefer database over local storage for timezones",
        default: true
    },

    showLocalTimezone: {
        type: OptionType.BOOLEAN,
        description: "Show Local Timezone instead of just local",
        default: false,
    },

    databaseUrl: {
        type: OptionType.STRING,
        description: "Database URL for timezone storage",
        default: "https://timezone.creations.works"
    },

    databaseUrlPermission: {
        type: OptionType.COMPONENT,
        component: () => <DatabaseUrlNotice />
    },

    setDatabaseTimezone: {
        description: "Set your timezone on the database",
        type: OptionType.COMPONENT,
        component: () => (
            <Button onClick={() => {
                openModal(modalProps => <SetTimezoneModal userId={UserStore.getCurrentUser().id} modalProps={modalProps} database={true} />);
            }}>
                Set Timezone on Database
            </Button>
        )
    },

    resetDatabaseTimezone: {
        description: "Reset your timezone on the database",
        type: OptionType.COMPONENT,
        component: () => (
            <Button
                variant="dangerPrimary"
                onClick={async () => {
                    try {
                        await setUserDatabaseTimezone(UserStore.getCurrentUser().id, null);
                        await deleteTimezone();
                    } catch (error) {
                        console.error("Error resetting database timezone:", error);
                        showToast({ text: "Failed to reset database timezone", variant: "critical" });
                    }
                }}
            >
                Reset Database Timezone
            </Button>
        )
    },

    askedTimezone: {
        type: OptionType.BOOLEAN,
        description: "Whether the user has been asked to set their timezone",
        hidden: true,
        default: false
    }
});

const SHORT_TIME_OPTS: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "numeric" };
const LONG_TIME_OPTS: Intl.DateTimeFormatOptions = {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "numeric"
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATTER_CACHE = 100;
function getCachedFormatter(timezone: string, optsKey: string, localeStr: string, hour12: boolean, props: Intl.DateTimeFormatOptions) {
    const key = `${localeStr}|${timezone}|${hour12 ? 1 : 0}|${optsKey}`;
    let f = formatterCache.get(key);
    if (f) return f;
    f = new Intl.DateTimeFormat(localeStr, { hour12, timeZone: timezone, ...props });
    if (formatterCache.size >= MAX_FORMATTER_CACHE) {
        const first = formatterCache.keys().next().value;
        if (first) formatterCache.delete(first);
    }
    formatterCache.set(key, f);
    return f;
}
function getTime(
    timezone: string,
    timestamp: string | number | Date,
    props: Intl.DateTimeFormatOptions = {},
    optsKey?: string,
    localeStr?: string
) {
    const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
    const resolvedLocale = localeStr ?? locale.getLocale() ?? "en-US";
    const hour12 = !settings.store.twentyFourHourFormat;
    const key = optsKey ?? JSON.stringify(props);
    return getCachedFormatter(timezone, key, resolvedLocale, hour12, props).format(date);
}

function getTimezoneAbbreviation(timezone: string, timestamp: string | number | Date, localeStr?: string) {
    const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
    const resolvedLocale = localeStr ?? locale.getLocale() ?? "en-US";
    const key = `${resolvedLocale}|${timezone}|abbr`;
    let f = formatterCache.get(key);
    if (!f) {
        f = new Intl.DateTimeFormat(resolvedLocale, { timeZone: timezone, timeZoneName: "short" });
        if (formatterCache.size >= MAX_FORMATTER_CACHE) {
            const first = formatterCache.keys().next().value;
            if (first) formatterCache.delete(first);
        }
        formatterCache.set(key, f);
    }
    const parts = f.formatToParts(date);
    const timeZonePart = parts.find(part => part.type === "timeZoneName");
    return timeZonePart ? timeZonePart.value : "";
}

interface Props {
    userId: string;
    timestamp?: string;
    type: "message" | "profile";
}

const TimestampComponent = ErrorBoundary.wrap(({ userId, timestamp, type }: Props) => {
    const [currentTime, setCurrentTime] = useState(timestamp || Date.now());
    const [timezone, setTimezone] = useState<string | null>(() => resolveUserTimezone(userId));

    useEffect(() => {
        const next = resolveUserTimezone(userId);
        setTimezone(prev => (prev === next ? prev : next));
    }, [userId, settings.store.useDatabase, settings.store.preferDatabaseOverLocal]);

    useEffect(() => {
        if (type !== "profile") return;

        setCurrentTime(Date.now());

        const now = new Date();
        const delay = (60 - now.getSeconds()) * 1000 + 1000 - now.getMilliseconds();
        const timer = setTimeout(() => {
            setCurrentTime(Date.now());
        }, delay);

        const interval = setInterval(() => {
            setCurrentTime(Date.now());
        }, 60000);

        return () => {
            clearTimeout(timer);
            clearInterval(interval);
        };
    }, [type]);

    if (!timezone) return null;

    const date = new Date(currentTime);
    const localeStr = locale.getLocale() ?? "en-US";
    const shortTime = getTime(timezone, date, SHORT_TIME_OPTS, "hm", localeStr);
    let displayTime = shortTime;
    let isLocal = false;

    if (settings.store.showTimezoneInfo) {
        const userTimezone = getSystemTimezone();
        isLocal = timezone === userTimezone && !settings.store.showLocalTimezone;
        if (isLocal) {
            displayTime = "local";
        } else {
            const timezoneInfo = getTimezoneAbbreviation(timezone, date, localeStr);
            const tz = timezoneInfo || timezone;
            const hideLocalTime = isLocal && type === "message";
            displayTime = hideLocalTime ? tz : `${shortTime} ${tz}`;
        }
    }

    const longTime = getTime(timezone, date, LONG_TIME_OPTS, "full", localeStr);

    const tooltipText = isLocal ? `${longTime} (Your local timezone)` : longTime;

    return (
        <Tooltip
            position="top"
            delay={750}
            allowOverflow={false}
            spacing={8}
            hideOnClick={true}
            tooltipClassName="timezone-tooltip"
            text={tooltipText}
        >
            {toolTipProps => (
                <span
                    {...toolTipProps}
                    className={`${type === "message" ? `timezone-message-item ${classes.timestamp}` : "timezone-profile-item"}${isLocal ? " timezone-local-text" : ""}`}
                >
                    {type === "message" ? `(${displayTime})` : displayTime}
                </span>
            )}
        </Tooltip>
    );
}, { noop: true });

const userContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: { user: User; }) => {
    if (user?.id == null) return;

    const setTimezoneItem = (
        <Menu.MenuItem
            label="Set Local Timezone"
            id="set-timezone"
            action={() => openModal(modalProps => <SetTimezoneModal userId={user.id} modalProps={modalProps} />)}
        />
    );

    children.push(<Menu.MenuSeparator />, setTimezoneItem);
};

migratePluginSetting("Timezones", "showOwnTimezone", "Show Own Timezone");
migratePluginSetting("Timezones", "twentyFourHourFormat", "24h Time");
export default definePlugin({
    id: "Timezones",
    name: "Timezones",
    authors: [Devs.Aria, Devs.creations],
    description: "Shows the local time of users in profiles and message headers",
    tags: ["Appearance", "Chat", "Utility"],
    contextMenus: {
        "user-context": userContextMenuPatch
    },

    patches: [
        // stolen from ViewIcons
        {
            find: 'backgroundColor:"COMPLETE"===',
            replacement: {
                match: /bannerSrc:\i,(?=backgroundColor:"COMPLETE")/,
                replace: "$&user:arguments[0].user,"
            }
        },
        {
            find: '"--custom-cutout-radius":',
            replacement: {
                match: /(?<=backgroundImage.+?children:)!\i.{0,100}className:\i\.\i\}\)/,
                replace: "[$self.renderProfileTimezone(arguments[0]),$&]",
                noWarn: true
            }
        },
        {
            find: "#{intl::GUILD_COMMUNICATION_DISABLED_ICON_TOOLTIP_BODY}",
            replacement: {
                // thanks https://github.com/Syncxv/vc-timezones/pull/4
                match: /(?<=isVisibleOnlyOnHover.+?)id:.{0,15},timestamp.{1,50}}\),/,
                replace: "$&$self.renderMessageTimezone(arguments[0]),"
            }
        }
    ],

    toolboxActions: {
        "Set Database Timezone": () => {
            openModal(modalProps => <SetTimezoneModal userId={UserStore.getCurrentUser().id} modalProps={modalProps} database={true} />);
        },
        "Refresh Database Timezones": async () => {
            try {
                const good = await loadDatabaseTimezones();

                if (good) {
                    showToast({ text: "Timezones refreshed successfully!", variant: "success" });
                } else {
                    showToast({ text: "Timezones Failed to refresh!", variant: "critical" });
                }
            }
            catch (error) {
                console.error("Failed to refresh timezone:", error);
                showToast({ text: "Failed to refresh timezones.", variant: "critical" });
            }
        }
    },

    start() {
        timezonesActive = true;
        cancelTimezoneLoad?.();
        cancelTimezoneLoad = runAfterFirstRender(() => {
            cancelTimezoneLoad = null;
            if (!timezonesActive) return;
            void (async () => {
                const stored = await DataStore.get<Record<string, string>>(DATASTORE_KEY) || {};
                if (!timezonesActive) return;
                timezones = stored;

                if (settings.store.useDatabase) {
                    await loadDatabaseTimezones();
                    if (!timezonesActive) return;

                    if (!settings.store.askedTimezone) {
                        showNotification({
                            title: "Timezones",
                            body: "Want to save your timezone to the database? Click here to set it.",
                            onClick: () => openModal(modalProps => <SetTimezoneModal userId={UserStore.getCurrentUser().id} modalProps={modalProps} database={true} />)
                        });
                        settings.store.askedTimezone = true;
                    }
                }
            })();
        }, { delayMs: 700, fallbackMs: 12_000 });
    },

    stop() {
        timezonesActive = false;
        cancelTimezoneLoad?.();
        cancelTimezoneLoad = null;
    },

    settings,
    getTime,

    renderProfileTimezone: props => {
        if (!settings.store.showProfileTime || !props?.user?.id) return null;

        const userId = props.user.id;
        const currentUserId = (UserStore.getCurrentUser() as User | null | undefined)?.id;
        if (userId === currentUserId && !settings.store.showOwnTimezone) return null;
        if (!resolveUserTimezone(userId)) return null;

        return <TimestampComponent userId={userId} type="profile" />;
    },

    renderMessageTimezone: (props?: { message?: Message; }) => {
        const { showMessageHeaderTime, recipientTimezoneInDms, showOwnTimezone } = settings.store;
        if (!showMessageHeaderTime || !props?.message?.author?.id) return null;

        const currentUser = UserStore.getCurrentUser() as User | null | undefined;
        if (!currentUser?.id) return null;

        let userId = props.message.author.id;

        if (userId === currentUser.id) {
            const channel = ChannelStore.getChannel(props.message.channel_id);
            const recipientId = channel?.isDM() ? channel.getRecipientId() : null;

            if (recipientTimezoneInDms && recipientId) {
                userId = recipientId;
            } else if (!showOwnTimezone) {
                return null;
            }
        }

        if (!resolveUserTimezone(userId)) return null;

        const rawTs: any = (props.message as any).timestamp;
        let iso: string | undefined;
        try {
            iso = typeof rawTs === "string" ? rawTs : rawTs?.toISOString?.() ?? new Date(rawTs).toISOString();
        } catch { return null; }
        if (!iso) return null;
        return <TimestampComponent userId={userId} timestamp={iso} type="message" />;
    }
});

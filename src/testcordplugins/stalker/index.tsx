/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import type { Message, User } from "@vencord/discord-types";
import { ChannelStore, GuildStore, Menu, NavigationRouter, React, Select, TextInput, Toasts, UserStore } from "@webpack/common";

import * as activity from "./activity";
import * as status from "./status";
import { bindStatusHistory, clearStatusHistory, type DeliveryMode, getHistoryAccount, getStatusHistory, getStatusTargets, historyReady, saveStatusTargets, subscribeHistory } from "./statusHistory";
import * as voice from "./voice";

export const logger = new Logger("Stalker");

const Native = VencordNative.pluginHelpers.Stalker as PluginNative<typeof import("./native")>;

if (!Native) {
    logger.warn("Stalker native module not available");
}

function OpenStalkingFolderButton() {
    return (
        <Button
            disabled={!Native?.openStalkerDataDir}
            onClick={() => void Native?.openStalkerDataDir?.()
                .then(error => {
                    if (error) logger.error("Failed to open Stalking folder:", error);
                })
                .catch(error => logger.error("Failed to open Stalking folder:", error))}
        >
            Open Stalking Folder
        </Button>
    );
}

export interface StalkerLogEntry {
    timestamp: string;
    userId: string;
    username: string;
    action: "activity_start" | "activity_stop" | "activity_update" | "client_status_change" | "custom_status_change" | "message_send" | "status_change" | "typing_start" | "voice_join" | "voice_leave" | "voice_update";
    details: string;
    channelName?: string;
    guildName?: string;
    metadata?: Record<string, string | number | boolean | null>;
}

interface UserLogCache {
    logs: StalkerLogEntry[];
    date: string;
}

const cachedLogsPerUser = new Map<string, UserLogCache>();
const writeLocks = new Map<string, Promise<void>>();
const typingNotificationCooldowns = new Map<string, number>();
const pendingWrites = new Map<string, StalkerLogEntry[]>();
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const WRITE_DEBOUNCE_MS = 2000;

function getTodayDate(): string {
    return new Date().toISOString().slice(0, 10);
}

async function getLogsFromFile(userId: string, username: string): Promise<StalkerLogEntry[]> {
    if (!Native?.readStalkerLog) return [];

    try {
        const account = getHistoryAccount();
        if (!account) return [];
        const fileContents = await Native.readStalkerLog(userId, username, account);
        const parsed = JSON.parse(fileContents);
        return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
        logger.error(`Failed to parse stalker log for user ${userId}, starting fresh:`, error);
        return [];
    }
}

function getCacheForUser(userId: string): UserLogCache | undefined {
    const cache = cachedLogsPerUser.get(userId);
    if (cache && cache.date !== getTodayDate()) {
        cachedLogsPerUser.delete(userId);
        return undefined;
    }
    return cache;
}

export function logStalkerEvent(entry: StalkerLogEntry) {
    if (!settings.store.enableLogging || !historyReady() || getHistoryAccount() !== UserStore.getCurrentUser()?.id) return;
    if (!Native?.writeStalkerLog) return;

    const pending = pendingWrites.get(entry.userId) ?? [];
    pending.push(entry);
    pendingWrites.set(entry.userId, pending);

    const existing = writeTimers.get(entry.userId);
    if (existing) return;

    writeTimers.set(entry.userId, setTimeout(async () => {
        writeTimers.delete(entry.userId);
        const entries = pendingWrites.get(entry.userId) ?? [];
        pendingWrites.delete(entry.userId);

        const account = getHistoryAccount();
        const token = accountGeneration;
        if (!account) return;
        const previousLock = writeLocks.get(entry.userId) ?? Promise.resolve();
        const newLock = previousLock.then(async () => {
            if (token !== accountGeneration) return;
            try {
                let cache = getCacheForUser(entry.userId);
                if (!cache) {
                    const logs = await getLogsFromFile(entry.userId, entry.username);
                    if (token !== accountGeneration) return;
                    cache = { logs, date: getTodayDate() };
                    if (cachedLogsPerUser.size >= 20 && !cachedLogsPerUser.has(entry.userId)) {
                        const oldest = cachedLogsPerUser.keys().next().value;
                        if (oldest !== undefined) cachedLogsPerUser.delete(oldest);
                    }
                    cachedLogsPerUser.set(entry.userId, cache);
                }
                if (token !== accountGeneration) return;
                cache.logs.push(...entries);
                await Native.writeStalkerLog(JSON.stringify(cache.logs), entry.userId, entry.username, account);
            } catch (error) {
                logger.error("Failed to write stalker log:", error);
            }
        }).finally(() => {
            if (writeLocks.get(entry.userId) === newLock) {
                writeLocks.delete(entry.userId);
            }
        });
        writeLocks.set(entry.userId, newLock);
        await newLock;
    }, WRITE_DEBOUNCE_MS));
}

export let targets: string[] = [];

const parseTargets = (parse: string): string[] => {
    if (!historyReady()) return [];
    const regex = /\s*(,?)\s*([0-9]+)/g;
    const matches = [...parse.matchAll(regex)].map(match => match.at(match.length - 1) as string);
    targets = [...new Set(matches)];
    saveStatusTargets(targets);
    return targets;
};

const notificationModes = [
    { label: "Use existing notification options", value: "auto", default: true },
    { label: "Disabled", value: "disabled" },
    { label: "Toast", value: "toast" },
    { label: "Desktop", value: "desktop" }
] as const;
interface StatusPreference { mode: DeliveryMode; template: string; }
export function getStatusPreference(key: string): StatusPreference {
    try {
        const preferences: Record<string, StatusPreference> = JSON.parse(settings.store.statusPreferences);
        const pref = preferences[key];
        return {
            mode: notificationModes.some(option => option.value === pref?.mode) ? pref.mode : "auto",
            template: typeof pref?.template === "string" ? pref.template : "$user changed status from $statusOld to $status"
        };
    } catch {
        return { mode: "auto", template: "$user changed status from $statusOld to $status" };
    }
}
const statusKeys = ["online", "offline", "idle", "dnd", "login"];
const historySettings = ["statusPreferences", "enableStatusHistory"] as const;
function StatusHistoryPanel() {
    settings.use(historySettings);
    const [key, setKey] = React.useState("online");
    const [mode, setMode] = React.useState<DeliveryMode>(getStatusPreference("online").mode);
    const [template, setTemplate] = React.useState(getStatusPreference("online").template);
    const [targetInput, setTargetInput] = React.useState(targets.join(","));
    const [query, setQuery] = React.useState("");
    const [, refresh] = React.useReducer(n => n + 1, 0);
    React.useEffect(() => {
        let previousTargets = getStatusTargets().join(",");
        return subscribeHistory(() => {
            const currentTargets = getStatusTargets().join(",");
            if (currentTargets !== previousTargets) { previousTargets = currentTargets; setTargetInput(currentTargets); }
            refresh();
        });
    }, []);
    const showError = () => Toasts.show({ id: Toasts.genId(), message: "Failed to save Stalker data.", type: Toasts.Type.FAILURE });
    const rows = getStatusHistory().filter(row => `${row.username} ${row.userId} ${row.body}`.toLowerCase().includes(query.toLowerCase()));
    return <section>
        <p>Watch only selected users using received presence data. Targets, status history and new local files are separated by your signed-in account. History is opt-in. Desktop delivery needs notification permission; otherwise a toast is used.</p>
        <label>Watched user IDs<TextInput value={targetInput} onChange={setTargetInput} /></label>
        <Button disabled={!historyReady()} onClick={() => parseTargets(targetInput)}>Save watchlist</Button>
        <Button variant="secondary" disabled={!historyReady()} onClick={() => { parseTargets(settings.store.targets); setTargetInput(targets.join(",")); }}>Import previous shared watchlist</Button>
        <label>Status<Select options={statusKeys.map(value => ({ label: value, value }))} select={value => { setKey(value); const pref = getStatusPreference(value); setMode(pref.mode); setTemplate(pref.template); }} isSelected={value => value === key} serialize={value => value} /></label>
        <label>Delivery<Select options={[...notificationModes]} select={setMode} isSelected={value => value === mode} serialize={value => value} /></label>
        <label>Template ($user, $status, $statusOld)<TextInput value={template} onChange={setTemplate} /></label>
        <Button onClick={() => {
            let prefs: Record<string, StatusPreference> = {};
            try { prefs = JSON.parse(settings.store.statusPreferences); } catch { /* Invalid preferences are replaced only on explicit save. */ }
            settings.store.statusPreferences = JSON.stringify({ ...prefs, [key]: { mode, template } });
        }}>Save status notification</Button>
        <h3>Timestamped status history</h3>
        <TextInput value={query} onChange={setQuery} placeholder="Filter status history by user or status" />
        <Button variant="dangerSecondary" onClick={() => void clearStatusHistory().catch(showError)}>Clear status history</Button>
        <div>{rows.slice(0, 100).map(row => <p key={`${row.timestamp}:${row.userId}:${row.to}`}><time>{new Date(row.timestamp).toLocaleString()}</time> · {row.body} · {row.delivery}</p>)}</div>
        <p>Showing {Math.min(100, rows.length)} of {rows.length} matching entries.</p>
    </section>;
}

export const settings = definePluginSettings({
    statusPreferences: { type: OptionType.STRING, hidden: true, default: "{}", description: "Saved status delivery modes and templates." },
    muteOnDND: { type: OptionType.BOOLEAN, default: false, description: "Mute status notifications while your own status is Do Not Disturb." },
    enableStatusHistory: { type: OptionType.BOOLEAN, default: false, description: "Save a local timestamped status history for this account." },
    statusHistoryLimit: { type: OptionType.NUMBER, default: 500, description: "Maximum status history entries, from 1 to 5000.", isValid: value => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5000 || "Choose a whole number from 1 to 5000." },
    statusManager: { type: OptionType.COMPONENT, description: "Watchlist, status notifications and history.", component: ErrorBoundary.wrap(StatusHistoryPanel, { noop: true }) },
    stalkContext: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Adds an option on the user context menu that enables stalking for users."
    },

    notifyCallJoin: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user joins a voice channel.",
    },

    notifyCallLeave: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user leaves a voice channel.",
    },

    notifyOffline: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user goes offline."
    },

    notifyOnline: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user goes online.",
    },

    notifyDnd: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user goes on Do Not Disturb.",
    },

    notifyIdle: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Send a notification when a user goes idle.",
    },

    notifyGoOnline: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a user logs onto Discord or leaves invisible, regardless of the 4 above options."
    },

    enableLogging: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Enable logging of stalker events to a local file."
    },

    openStalkingFolder: {
        type: OptionType.COMPONENT,
        description: "Open the Stalking data folder.",
        component: OpenStalkingFolderButton,
    },

    logMessages: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log when a user sends a message in any channel."
    },

    notifyOnMessage: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a stalked user sends a message."
    },

    logTyping: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log when a stalked user starts typing in a visible channel or DM."
    },

    notifyTyping: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Send a notification when a stalked user starts typing in a visible channel or DM."
    },

    logMessagePreview: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Include message previews in local message logs."
    },

    logActivities: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log when a user starts, stops, or changes an activity."
    },

    notifyActivities: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Send a notification when a user starts an activity."
    },

    logCustomStatus: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log custom status changes."
    },

    logClientStatus: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log whether a user is online from desktop, mobile, or web."
    },

    logVoiceStateChanges: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Log voice state changes like mute, deaf, video, and streaming."
    },

    targets: {
        hidden: true,
        type: OptionType.STRING,
        placeholder: "1234,5678",
        description: "List of user IDs to stalk, separate with a comma.",
        default: "",
        onChange: parseTargets,
    },
});

interface UserContextProps {
    user?: User;
}

const patchUserContext: NavContextMenuPatchCallback = (children, { user }: UserContextProps) => {
    if (!settings.store.stalkContext || !user) return;

    const stalked = targets.includes(user.id);
    const group = findGroupChildrenByChildId("apps", children) ?? children;
    let id = group.findLastIndex(child => child?.props?.id && child.props.id === "ignore");
    if (id < 0) id = group.length - 1;

    group.splice(id, 0,
        <Menu.MenuItem
            id="vc-st-stalk"
            label={stalked ? "Unstalk" : "Stalk"}
            action={() => {
                const currentTargets = new Set(targets);

                if (stalked) {
                    currentTargets.delete(user.id);
                    cachedLogsPerUser.delete(user.id);
                    writeLocks.delete(user.id);
                } else {
                    currentTargets.add(user.id);
                }

                parseTargets([...currentTargets].join(","));
            }}
        />
    );
};

function clearLogCaches() {
    for (const timer of writeTimers.values()) clearTimeout(timer);
    writeTimers.clear();
    pendingWrites.clear();
    cachedLogsPerUser.clear();
    writeLocks.clear();
    typingNotificationCooldowns.clear();
}
let running = false;
let watching = false;
let accountGeneration = 0;
async function restoreAccount(account?: string) {
    const token = ++accountGeneration;
    if (watching) { activity.deinit(); status.deinit(); voice.deinit(); watching = false; }
    clearLogCaches();
    targets = [];
    await bindStatusHistory(account);
    if (!running || token !== accountGeneration || !account) return;
    targets = [...getStatusTargets()];
    status.init();
    voice.init();
    activity.init();
    watching = true;
}

export default definePlugin({
    id: "Stalker",
    name: "Stalker",
    description: "Tracks selected users across status, voice, activity, client, custom status, and message events.",
    tags: ["Friends", "Utility"],
    authors: [
        { name: "Reycko", id: 1123725368004726794n },
        { name: "irritably", id: 928787166916640838n }
    ],

    contextMenus: {
        "user-context": patchUserContext,
    },

    start() {
        running = true;
        void restoreAccount(UserStore.getCurrentUser()?.id).catch(error => logger.error("Failed to load Stalker account data:", error));
    },

    stop() {
        running = false;
        void restoreAccount().catch(error => logger.error("Failed to stop Stalker:", error));
    },

    flux: {
        CONNECTION_OPEN() {
            if (getHistoryAccount() !== UserStore.getCurrentUser()?.id) void restoreAccount(UserStore.getCurrentUser()?.id).catch(console.error);
        },
        CURRENT_USER_UPDATE() {
            if (getHistoryAccount() !== UserStore.getCurrentUser()?.id) void restoreAccount(UserStore.getCurrentUser()?.id).catch(console.error);
        },
        LOGOUT() { void restoreAccount().catch(console.error); },
        MESSAGE_CREATE({ message, optimistic, type }: { message: Message; optimistic?: boolean; type?: string; }) {
            if (getHistoryAccount() !== UserStore.getCurrentUser()?.id) return;
            if (optimistic || type === "MESSAGE_CREATE" && message.state === "SENDING") return;
            if (!targets.includes(message.author.id)) return;

            const channel = ChannelStore.getChannel(message.channel_id);
            const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
            const user = UserStore.getUser(message.author.id) ?? message.author;
            const preview = settings.store.logMessagePreview
                ? message.content.length > 100
                    ? `${message.content.substring(0, 100)}...`
                    : message.content
                : null;

            if (settings.store.logMessages) {
                logStalkerEvent({
                    timestamp: new Date().toISOString(),
                    userId: message.author.id,
                    username: user.username,
                    action: "message_send",
                    details: preview ? `Sent message: ${preview}` : "Sent a message.",
                    channelName: channel?.name,
                    guildName: guild?.name,
                    metadata: {
                        channelId: message.channel_id,
                        guildId: channel?.guild_id ?? null,
                        messageId: message.id,
                        hasContent: message.content.length > 0
                    }
                });
            }

            if (settings.store.notifyOnMessage) {
                const channelName = channel
                    ? guild
                        ? `${guild.name} > #${channel.name}`
                        : `DM > ${channel.name}`
                    : "Unknown channel";
                const body = `${user.username} sent a message in ${channelName}:\n${message.content.substring(0, 80) || "(message hidden)"}`;

                showNotification({
                    title: "Stalker - New Message",
                    noPersist: true,
                    body,
                    icon: user.getAvatarURL(void 0, 128, true),
                    onClick: () => {
                        if (!channel) return;

                        const route = channel.guild_id
                            ? `/channels/${channel.guild_id}/${channel.id}`
                            : `/channels/@me/${channel.id}`;
                        NavigationRouter.transitionTo(route);
                    }
                });
            }
        },

        TYPING_START({ userId, channelId }: { userId: string; channelId: string; }) {
            if (getHistoryAccount() !== UserStore.getCurrentUser()?.id) return;
            if (!settings.store.logTyping && !settings.store.notifyTyping) return;
            if (!targets.includes(userId)) return;

            const user = UserStore.getUser(userId);
            if (!user) return;

            const channel = ChannelStore.getChannel(channelId);
            const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
            const channelName = channel
                ? guild
                    ? `${guild.name} > #${channel.name}`
                    : `DM > ${channel.name}`
                : "Unknown channel";

            if (settings.store.logTyping) {
                logStalkerEvent({
                    timestamp: new Date().toISOString(),
                    userId,
                    username: user.username,
                    action: "typing_start",
                    details: `Started typing in ${channelName}.`,
                    channelName: channel?.name,
                    guildName: guild?.name,
                    metadata: {
                        channelId,
                        guildId: channel?.guild_id ?? null
                    }
                });
            }

            if (!settings.store.notifyTyping) return;

            const now = Date.now();
            const cooldownKey = `${userId}:${channelId}`;
            const nextAllowed = typingNotificationCooldowns.get(cooldownKey) ?? 0;
            if (now < nextAllowed) return;

            typingNotificationCooldowns.set(cooldownKey, now + 10_000);

            showNotification({
                title: "Stalker - Typing",
                noPersist: true,
                body: `${user.username} is typing in ${channelName}`,
                icon: user.getAvatarURL(void 0, 128, true),
                onClick: () => {
                    if (!channel) return;

                    const route = channel.guild_id
                        ? `/channels/${channel.guild_id}/${channel.id}`
                        : `/channels/@me/${channel.id}`;
                    NavigationRouter.transitionTo(route);
                }
            });
        },
    },

    settings,
});

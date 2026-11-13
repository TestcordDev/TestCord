/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { HeaderBarButton } from "@api/HeaderBar";
import type { MessageObject, SendMessageOptions } from "@api/MessageEvents";
import { invalidatePluginEnabledCache, isPluginEnabled, plugins, stopPlugin } from "@api/PluginManager";
import { migratePluginSettings, Settings } from "@api/Settings";
import { Devs, TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import type { CommandArgument, CommandContext } from "@vencord/discord-types";
import { ChannelStore, PermissionsBits, PermissionStore, SelectedChannelStore, showToast, UserStore } from "@webpack/common";

import { isScheduleModeEnabled, ScheduledMessagesButton, setScheduleModeEnabled } from "./components/ChatBarButton";
import { openControlPanel } from "./components/ControlPanel";
import { CalendarIcon } from "./components/Icons";
import { MessageAccessory } from "./components/MessageAccessory";
import { settings } from "./settings";
import type { FluxReactionEvent } from "./types";
import {
    addEntry,
    forgetPhantom,
    getEntriesForChannel,
    handleReactionAdd,
    handleReactionRemove,
    isPhantomMessage,
    loadEntries,
    onAccountChange,
    parseDuration,
    parseWhen,
    phantomMessageMap,
    readAttachments,
    recreatePhantoms,
    removeEntry,
    resyncPhantomReactions,
    setPaused,
    startScheduler,
    stopScheduler
} from "./utils";

const logger = new Logger("MessageScheduler");
const LEGACY_PLUGIN = "ScheduledMessages";

migratePluginSettings("MessageScheduler", LEGACY_PLUGIN);

function commandError(channelId: string, message: string): void {
    sendBotMessage(channelId, { content: `❌ ${message}` });
}

async function addSchedule(channelId: string, content: string, when: string, repeatInterval?: number, count?: number): Promise<string | null> {
    const scheduledTime = parseWhen(when);
    if (scheduledTime === null || !Number.isFinite(scheduledTime) || scheduledTime <= Date.now()) {
        return "Use a future delay like 30m or a clock time like 15:30.";
    }

    const result = await addEntry({
        channelId,
        content,
        scheduledTime,
        repeatInterval,
        repeatRemaining: repeatInterval === undefined ? undefined : count
    });
    return result.ok ? null : result.error ?? "Could not save the schedule.";
}

const pendingReactionTimers = new Set<ReturnType<typeof setTimeout>>();

function handleReactionEvent(event: FluxReactionEvent): void {
    const { messageId, channelId, emoji } = event;
    if (!messageId || !channelId || !emoji || !isPhantomMessage(messageId)) return;
    if (event.optimistic) {
        if (event.type === "MESSAGE_REACTION_ADD") handleReactionAdd(messageId, channelId, emoji);
        else handleReactionRemove(messageId, channelId, emoji);
    } else {
        const timer = setTimeout(() => {
            pendingReactionTimers.delete(timer);
            resyncPhantomReactions(messageId, channelId);
        }, 50);
        pendingReactionTimers.add(timer);
    }
}

let currentAccount: string | undefined;
function syncAccount(): void {
    const id = UserStore.getCurrentUser()?.id;
    if (id === currentAccount) return;
    currentAccount = id;
    onAccountChange();
}

function openHeaderPanel() {
    return <HeaderBarButton icon={CalendarIcon} tooltip="Manage scheduled messages" onClick={() => openControlPanel()} />;
}

const commands = [
    {
        name: "schedule",
        description: "Schedule a message to send once.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            { name: "message", description: "Message to send.", type: ApplicationCommandOptionType.STRING, required: true },
            { name: "time", description: "Delay (30m, 1h) or clock time (15:30).", type: ApplicationCommandOptionType.STRING, required: true }
        ],
        execute: async (args: CommandArgument[], ctx: CommandContext) => {
            const message = findOption<string>(args, "message");
            const when = findOption<string>(args, "time");
            if (!message || !when) return commandError(ctx.channel.id, "Provide a message and a time.");
            const error = await addSchedule(ctx.channel.id, message, when);
            if (error) return commandError(ctx.channel.id, error);
            sendBotMessage(ctx.channel.id, { content: "✅ Message scheduled." });
        }
    },
    {
        name: "sendevery",
        description: "Keep sending the same message at an interval.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            { name: "message", description: "The message to repeat.", type: ApplicationCommandOptionType.STRING, required: true },
            { name: "time", description: "Time between sends (30s, 5m, 1h).", type: ApplicationCommandOptionType.STRING, required: true },
            { name: "start", description: "First send delay or clock time; defaults to the interval.", type: ApplicationCommandOptionType.STRING, required: false },
            { name: "count", description: "Total sends; omit to repeat until paused or cancelled.", type: ApplicationCommandOptionType.INTEGER, required: false }
        ],
        execute: async (args: CommandArgument[], ctx: CommandContext) => {
            const message = findOption<string>(args, "message");
            const timeText = findOption<string>(args, "time");
            const startText = findOption<string>(args, "start");
            const count = findOption<number>(args, "count");
            if (!message || !timeText) return commandError(ctx.channel.id, "Provide a message and an interval.");
            const interval = parseDuration(timeText);
            if (interval === null) return commandError(ctx.channel.id, "Use an interval like 30s, 5m, or 1h.");
            if (count !== undefined && (!Number.isSafeInteger(count) || count < 1)) return commandError(ctx.channel.id, "Count must be a positive whole number.");
            const error = await addSchedule(ctx.channel.id, message, startText ?? timeText, interval, count);
            if (error) return commandError(ctx.channel.id, error);
            sendBotMessage(ctx.channel.id, { content: `✅ Sending every ${timeText}${count ? `, ${count} times total` : ", until paused or cancelled"}.` });
        }
    },
    {
        name: "scheduled",
        description: "List scheduled messages in this channel.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        execute: (_args: CommandArgument[], ctx: CommandContext) => {
            const items = getEntriesForChannel(ctx.channel.id);
            if (!items.length) return sendBotMessage(ctx.channel.id, { content: "No scheduled messages here. Open the calendar in the header to manage all schedules." });
            const list = items.map((entry, index) => `${index + 1}. ${entry.paused ? "⏸ " : ""}${entry.content.slice(0, 100)} — ${new Date(entry.scheduledTime).toLocaleString()}${entry.repeatInterval ? ` · every ${Math.ceil(entry.repeatInterval / 1000)}s` : ""}`).join("\n");
            sendBotMessage(ctx.channel.id, { content: `**Scheduled messages:**\n${list}` });
        }
    },
    {
        name: "cancel-scheduled",
        description: "Cancel a scheduled message in this channel.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [{ name: "index", description: "The number shown by /scheduled.", type: ApplicationCommandOptionType.INTEGER, required: true }],
        execute: async (args: CommandArgument[], ctx: CommandContext) => {
            const index = findOption<number>(args, "index");
            const entry = index ? getEntriesForChannel(ctx.channel.id)[index - 1] : undefined;
            if (!entry) return commandError(ctx.channel.id, "No message at that index. Use /scheduled to see the list.");
            if (!await removeEntry(entry.id)) return commandError(ctx.channel.id, "Could not remove the schedule.");
            sendBotMessage(ctx.channel.id, { content: "✅ Scheduled message cancelled." });
        }
    },
    {
        name: "pause-scheduled",
        description: "Pause or resume a repeating message in this channel.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [{ name: "index", description: "The number shown by /scheduled.", type: ApplicationCommandOptionType.INTEGER, required: true }],
        execute: async (args: CommandArgument[], ctx: CommandContext) => {
            const index = findOption<number>(args, "index");
            const entry = index ? getEntriesForChannel(ctx.channel.id)[index - 1] : undefined;
            if (!entry) return commandError(ctx.channel.id, "No message at that index. Use /scheduled to see the list.");
            const paused = !entry.paused;
            if (!await setPaused(entry.id, paused)) return commandError(ctx.channel.id, "Could not update the schedule.");
            sendBotMessage(ctx.channel.id, { content: paused ? "⏸ Scheduled message paused." : "▶ Scheduled message resumed." });
        }
    }
];

export default definePlugin({
    id: "MessageScheduler",
    name: "MessageScheduler",
    description: "Schedule, repeat and manage messages from one queue.",
    tags: ["Chat", "Utility"],
    authors: [TestcordDevs.x2b, Devs.prism],
    dependencies: ["ChatInputButtonAPI", "HeaderBarAPI", "MessageAccessoriesAPI", "MessageEventsAPI"],
    settings,
    commands: commands,
    flux: {
        MESSAGE_REACTION_ADD: handleReactionEvent,
        MESSAGE_REACTION_REMOVE: handleReactionEvent,
        MESSAGE_DELETE({ id }: { id: string; }) {
            forgetPhantom(id);
        },
        MESSAGE_DELETE_BULK({ ids }: { ids?: string[]; }) {
            for (const id of ids ?? []) forgetPhantom(id);
        },
        CHANNEL_SELECT({ channelId }: { channelId: string; }) {
            recreatePhantoms(channelId);
        },
        CONNECTION_OPEN: syncAccount,
        LOGOUT() {
            currentAccount = undefined;
            onAccountChange();
        }
    },
    chatBarButton: { icon: CalendarIcon, render: ScheduledMessagesButton },
    headerBarButton: { icon: CalendarIcon, render: openHeaderPanel },
    toolboxActions: { "Manage scheduled messages": () => openControlPanel() },
    patches: [{
        find: "}addReaction(",
        replacement: { match: /this\.channel_id=(\i)\.channel_id,/, replace: "$&this.scheduledMessageData=$1.scheduledMessageData," }
    }],
    renderMessageAccessory(props: Record<string, any>) {
        const { message } = props;
        if ((phantomMessageMap.size === 0 || !phantomMessageMap.has(message?.id)) && !message?.scheduledMessageData) return null;
        return <MessageAccessory message={message} />;
    },
    async onBeforeMessageSend(channelId: string, messageObj: MessageObject, options: SendMessageOptions) {
        if (!isScheduleModeEnabled) return;
        try {
            const { content } = messageObj;
            const uploads = options.uploads ?? [];
            if (!content.trim() && !uploads.length) return { cancel: true };
            const channel = ChannelStore.getChannel(channelId);
            if (!channel || !channel.isPrivate() && !PermissionStore.can(channel.isThread() ? PermissionsBits.SEND_MESSAGES_IN_THREADS : PermissionsBits.SEND_MESSAGES, channel)) {
                showToast({ text: "You cannot send messages in this channel", variant: "critical" });
                return { cancel: true };
            }
            const attachments = await readAttachments(uploads.map(upload => ({ file: upload.item.file, filename: upload.filename || upload.item.file.name })));
            openControlPanel({ tab: "form", draft: { channelId, sourceChannelId: channelId, content, attachments } });
            setScheduleModeEnabled(false);
        } catch (error) {
            logger.error("Could not prepare a scheduled message", error);
            showToast({ text: error instanceof Error ? error.message : "Could not prepare that schedule. Your draft is unchanged.", variant: "critical" });
        }
        return { cancel: true };
    },
    async start() {
        const legacy = plugins[LEGACY_PLUGIN];
        if (isPluginEnabled(LEGACY_PLUGIN) && legacy) {
            Settings.plugins[LEGACY_PLUGIN].enabled = false;
            invalidatePluginEnabledCache();
            if (legacy.started) stopPlugin(legacy);
        }
        await loadEntries();
        startScheduler();
        recreatePhantoms(SelectedChannelStore.getChannelId());
        currentAccount = UserStore.getCurrentUser()?.id;
    },
    stop() {
        for (const timer of pendingReactionTimers) clearTimeout(timer);
        pendingReactionTimers.clear();
        stopScheduler();
        setScheduleModeEnabled(false);
    }
});

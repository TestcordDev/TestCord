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
import ErrorBoundary from "@components/ErrorBoundary";
import { Devs, TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import type { CommandArgument, CommandContext } from "@vencord/discord-types";
import { ChannelStore, FluxDispatcher, PermissionsBits, PermissionStore, SelectedChannelStore, showToast } from "@webpack/common";

import { isScheduleModeEnabled, ScheduledMessagesButton, setScheduleModeEnabled } from "./components/ChatBarButton";
import { ControlPanel, openControlPanel } from "./components/ControlPanel";
import { CalendarIcon } from "./components/Icons";
import { MessageAccessory } from "./components/MessageAccessory";
import { settings } from "./settings";
import type { FluxReactionEvent, ScheduledAttachment } from "./types";
import {
    addEntry,
    clearEntries,
    getEntries,
    getEntriesForChannel,
    handleReactionAdd,
    handleReactionRemove,
    isPhantomMessage,
    loadEntries,
    parseDuration,
    parseWhen,
    recreatePhantoms,
    removeEntry,
    resyncPhantomReactions,
    sendNow,
    setPaused,
    startScheduler,
    stopScheduler,
    updateEntry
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
    if (repeatInterval !== undefined && (!Number.isSafeInteger(repeatInterval) || repeatInterval < 1)) {
        return "Repeat delay must be at least 1 millisecond.";
    }
    if (count !== undefined && (!Number.isSafeInteger(count) || count < 1)) {
        return "Count must be a positive whole number.";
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

function handleReactionEvent(event: FluxReactionEvent): void {
    const { messageId, channelId, emoji } = event;
    if (!messageId || !channelId || !emoji || !isPhantomMessage(messageId)) return;
    if (event.optimistic) {
        if (event.type === "MESSAGE_REACTION_ADD") handleReactionAdd(messageId, channelId, emoji);
        else handleReactionRemove(messageId, channelId, emoji);
    } else {
        setTimeout(() => resyncPhantomReactions(messageId, channelId), 50);
    }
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
        description: "Repeat the same message at the delay you choose.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            { name: "message", description: "The message to repeat.", type: ApplicationCommandOptionType.STRING, required: true },
            { name: "delay", description: "Time between sends (30s, 5m, 1h).", type: ApplicationCommandOptionType.STRING, required: true },
            { name: "start", description: "First send delay or clock time; defaults to the interval.", type: ApplicationCommandOptionType.STRING, required: false },
            { name: "count", description: "Total sends; omit to repeat until paused or cancelled.", type: ApplicationCommandOptionType.INTEGER, required: false }
        ],
        execute: async (args: CommandArgument[], ctx: CommandContext) => {
            const message = findOption<string>(args, "message");
            const delayText = findOption<string>(args, "delay");
            const startText = findOption<string>(args, "start");
            const count = findOption<number>(args, "count");
            if (!message || !delayText) return commandError(ctx.channel.id, "Provide a message and repeat delay.");
            const delay = parseDuration(delayText);
            if (delay === null || delay < 1) return commandError(ctx.channel.id, "Use a delay like 30s, 5m, or 1h.");
            const error = await addSchedule(ctx.channel.id, message, startText ?? delayText, delay, count);
            if (error) return commandError(ctx.channel.id, error);
            sendBotMessage(ctx.channel.id, { content: `✅ Repeating message scheduled every ${delayText}${count ? `, ${count} sends total` : ", until paused or cancelled"}.` });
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
        description: "Pause a repeating message in this channel.",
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
    commands,
    flux: {
        MESSAGE_REACTION_ADD: handleReactionEvent,
        MESSAGE_REACTION_REMOVE: handleReactionEvent,
        CHANNEL_SELECT({ channelId }: { channelId: string; }) {
            recreatePhantoms(channelId);
        }
    },
    chatBarButton: { icon: CalendarIcon, render: ScheduledMessagesButton },
    headerBarButton: { icon: CalendarIcon, render: openHeaderPanel },
    toolboxActions: { "Manage scheduled messages": () => openControlPanel() },
    patches: [{
        find: "}addReaction(",
        replacement: { match: /this\.channel_id=(\i)\.channel_id,/, replace: "$&this.scheduledMessageData=$1.scheduledMessageData," }
    }],
    renderMessageAccessory: (props: Record<string, any>) => <MessageAccessory message={props.message} />,
    onBeforeMessageSend(channelId: string, messageObj: MessageObject, options: SendMessageOptions) {
        if (!isScheduleModeEnabled) return;
        if (!messageObj.content.trim() && !options.uploads?.length) return;

        const channel = ChannelStore.getChannel(channelId);
        const canSend = channel && (channel.isThread()
            ? PermissionStore.can(PermissionsBits.SEND_MESSAGES_IN_THREADS, channel)
            : PermissionStore.can(PermissionsBits.SEND_MESSAGES, channel));
        if (!canSend) {
            showToast({ text: "You cannot send messages in this channel", variant: "critical" });
            return { cancel: true };
        }

        setScheduleModeEnabled(false);
        const uploads = options.uploads ?? [];
        if (uploads.some(upload => upload.item.file.size > 24 * 1024 * 1024)) {
            showToast({ text: "Each attachment must be under 24 MB", variant: "critical" });
            return { cancel: true };
        }

        void Promise.all(uploads.map(upload => new Promise<ScheduledAttachment>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                if (typeof reader.result !== "string") return reject(new Error("Could not read attachment"));
                resolve({ filename: upload.filename, type: upload.item.file.type, data: reader.result.split(",")[1] ?? "" });
            };
            reader.onerror = () => reject(reader.error ?? new Error("Could not read attachment"));
            reader.readAsDataURL(upload.item.file);
        }))).then(attachments => {
            const total = attachments.reduce((size, attachment) => size + Math.ceil(attachment.data.length * 0.75), 0);
            if (total > 24 * 1024 * 1024) {
                showToast({ text: "Combined attachments must be under 24 MB", variant: "critical" });
                return;
            }
            openControlPanel({ tab: "form", draft: { channelId, content: messageObj.content, attachments }, clearComposer: true });
        }).catch(error => {
            logger.error("failed to prepare scheduled attachments", error);
            showToast({ text: "Could not read attachments; the message was not scheduled", variant: "critical" });
        });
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
    },
    stop() {
        stopScheduler();
        setScheduleModeEnabled(false);
    }
});

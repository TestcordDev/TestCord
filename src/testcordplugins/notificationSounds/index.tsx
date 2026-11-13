/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors, visiuun
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { defaultAudioNames, PreprocessAudioData } from "@api/AudioPlayer";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel, MessageJSON } from "@vencord/discord-types";
import { ApplicationStreamingStore, ChannelStore, FluxDispatcher, GuildMemberStore, SelectedChannelStore, SelfPresenceStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

import { loadFile, previewing, referencedFileIds, resolveSource, scaledVolume, stopAudio } from "./audio";
import { CATEGORIES, CategoryId, DEFAULT_CFG, settings, SoundConfig } from "./settings";
import style from "./styles.css?managed";

const logger = new Logger("NotificationSounds");
const MESSAGE_SOUND = /(?:^|_)(?:message[1-3]|mention[1-3])$/;
type NotificationMessage = Pick<MessageJSON, "author" | "channel_id" | "content" | "guild_id" | "mention_everyone" | "mention_roles" | "type"> & {
    mentions: readonly (string | { id: string; })[];
};
let pending: { category: CategoryId; } | null = null;

function classify(message: NotificationMessage, channel: Channel, myId: string): CategoryId {
    if (channel.type === 1) return "dm";
    if (channel.type === 3) return "groupdm";
    const guildId = message.guild_id ?? channel.guild_id;
    if (message.mentions.some(mention => (typeof mention === "string" ? mention : mention.id) === myId)) {
        const explicit = message.content.includes(`<@${myId}>`) || message.content.includes(`<@!${myId}>`);
        return message.type === 19 && !explicit ? "reply" : "mention";
    }
    if (guildId && !UserGuildSettingsStore.isSuppressRolesEnabled(guildId)
        && GuildMemberStore.getMember(guildId, myId)?.roles.some(role => message.mention_roles.includes(role))) return "role";
    if (message.mention_everyone && !(guildId && UserGuildSettingsStore.isSuppressEveryoneEnabled(guildId))) {
        return message.content.includes("@here") && !message.content.includes("@everyone") ? "here" : "everyone";
    }
    if (channel.id === SelectedChannelStore.getChannelId()) return "current";
    if (channel.isThread()) return "thread";
    return "server";
}

function interceptor(action: { type: string; message?: NotificationMessage; optimistic?: boolean; }) {
    if (action.type !== "MESSAGE_CREATE") return false;
    pending = null;
    try {
        const { message } = action;
        const me = UserStore.getCurrentUser();
        if (!message || action.optimistic || !me || message.author.id === me.id) return false;
        const channel = ChannelStore.getChannel(message.channel_id);
        if (!channel) return false;
        const current = { category: classify(message, channel, me.id) };
        pending = current;
        queueMicrotask(() => {
            if (pending === current) pending = null;
        });
    } catch (error) {
        logger.warn("Could not classify a notification.", error);
    }
    return false;
}

function baseSoundName(name: string) {
    const names = defaultAudioNames();
    const index = name.indexOf("_");
    if (index < 1) return name;
    const prefix = name.slice(0, index + 1);
    const base = name.slice(index + 1);
    return names.includes(base) && names.filter(sound => sound.startsWith(prefix)).length > 8 ? base : name;
}

function categoryDefault(category: CategoryId, playing: string) {
    const sound = CATEGORIES.find(item => item.id === category)?.def ?? "message1";
    const pack = playing.match(/^(.+)_(?:message|mention)\d$/)?.[1];
    const variant = pack ? `${pack}_${sound}` : sound;
    return defaultAudioNames().includes(variant) ? variant : playing;
}

function applyConfig(data: PreprocessAudioData, config: SoundConfig) {
    const status = SelfPresenceStore.getStatus();
    if ((config.muteStreaming && ApplicationStreamingStore.getCurrentUserActiveStream())
        || (config.muteInvisible && (status === "invisible" || status === "offline"))) {
        data.volume = 0;
        return;
    }
    const source = resolveSource(config.src);
    if (source === null) data.volume = 0;
    else {
        if (source) data.audio = source;
        data.volume = scaledVolume(data.volume, config);
    }
}

function processAudio(data: PreprocessAudioData) {
    if (previewing || !defaultAudioNames().includes(data.audio)) return;
    const original = { audio: data.audio, volume: data.volume };
    try {
        const category = MESSAGE_SOUND.test(data.audio) ? pending?.category : undefined;
        if (MESSAGE_SOUND.test(data.audio)) pending = null;
        const categoryConfig = category ? { ...DEFAULT_CFG, ...settings.store.categories[category] } : undefined;
        const override = settings.store.sounds[data.audio] ?? settings.store.sounds[baseSoundName(data.audio)];
        let config = override;
        if (category && categoryConfig && categoryConfig.src !== "keep") {
            config = categoryConfig.src ? categoryConfig : { ...categoryConfig, src: `d:${categoryDefault(category, data.audio)}` };
        } else if (categoryConfig && !override?.src) config = categoryConfig;
        if (config) applyConfig(data, config);
        if (settings.store.debug) logger.debug("Sound matched.", { sound: original.audio, category, source: config?.src });
    } catch (error) {
        data.audio = original.audio;
        data.volume = original.volume;
        logger.warn("Could not apply the notification sound.", error);
    }
}

export default definePlugin({
    id: "notificationSounds",
    name: "NotificationSounds",
    description: "Customize sounds for DMs, mentions, replies, role pings, threads, and other Discord events.",
    authors: [TestcordDevs.visiuun],
    tags: ["Notifications", "Customisation"],
    settings,
    managedStyle: style,
    audioProcessor: processAudio,

    start() {
        FluxDispatcher.addInterceptor(interceptor);
        for (const id of referencedFileIds()) void loadFile(id);
    },

    stop() {
        const interceptors: unknown[] = FluxDispatcher._interceptors;
        const index = interceptors.indexOf(interceptor);
        if (index !== -1) interceptors.splice(index, 1);
        pending = null;
        stopAudio();
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { filters, find, findStore } from "@webpack";
import { Button, React } from "@webpack/common";

import { type Corner, type Placement, safeImage, type Screen, type ToastAction, type ToastLabels, type ToastPayload } from "./shared";
import { t } from "./strings";

const Native = VencordNative.pluginHelpers["Pretty Notifications"] as PluginNative<typeof import("./native")>;
const logger = new Logger("Pretty Notifications");
let active = false;

interface HookContext {
    args: any[];
    self: any;
    original: (...args: any[]) => any;
    callOriginal: (...args: any[]) => any;
}

/**
 * Discord decides whether a notification happens (muted channels, Do Not Disturb, a focused chat,
 * its own notification settings) before it calls its low-level showNotification; this plugin only
 * changes how the ones that get through look. Whatever Discord would hold back at that last step
 * (streamer mode, a fullscreen game or Focus assist, notifications with buttons) goes to Discord's
 * own code untouched, and so does anything that fails on the way to the toast window.
 */

const settings = definePluginSettings({
    corner: {
        type: OptionType.SELECT,
        get displayName() { return t("settings.corner"); },
        get description() { return t("settings.corner.description"); },
        options: [
            { get label() { return t("corner.bottomRight"); }, value: "bottom-right" as Corner, default: true },
            { get label() { return t("corner.bottomLeft"); }, value: "bottom-left" as Corner },
            { get label() { return t("corner.topRight"); }, value: "top-right" as Corner },
            { get label() { return t("corner.topLeft"); }, value: "top-left" as Corner }
        ]
    },
    screen: {
        type: OptionType.SELECT,
        get displayName() { return t("settings.screen"); },
        get description() { return t("settings.screen.description"); },
        options: [
            { get label() { return t("screen.discord"); }, value: "discord" as Screen, default: true },
            { get label() { return t("screen.primary"); }, value: "primary" as Screen },
            { get label() { return t("screen.cursor"); }, value: "cursor" as Screen }
        ]
    },
    duration: {
        type: OptionType.NUMBER,
        get displayName() { return t("settings.duration"); },
        get description() { return t("settings.duration.description"); },
        default: 6,
        isValid: value => typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 30
    },
    maxVisible: {
        type: OptionType.NUMBER,
        get displayName() { return t("settings.maxVisible"); },
        get description() { return t("settings.maxVisible.description"); },
        default: 3,
        isValid: value => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6
    },
    showText: {
        type: OptionType.BOOLEAN,
        get displayName() { return t("settings.showText"); },
        get description() { return t("settings.showText.description"); },
        default: true
    },
    reply: {
        type: OptionType.BOOLEAN,
        get displayName() { return t("settings.reply"); },
        get description() { return t("settings.reply.description"); },
        default: true
    },
    others: {
        type: OptionType.BOOLEAN,
        get displayName() { return t("settings.others"); },
        get description() { return t("settings.others.description"); },
        default: true
    },
    overFullscreen: {
        type: OptionType.BOOLEAN,
        get displayName() { return t("settings.overFullscreen"); },
        get description() { return t("settings.overFullscreen.description"); },
        default: false
    }
});

// Keep the upstream renderer logic together; only its host bridge changes.
const ctx = {
    settings: { get: <K extends keyof typeof settings.store>(key: K) => settings.store[key] },
    logger,
    native: {
        call: <T = unknown>(method: keyof typeof Native, ...args: any[]): Promise<T> =>
            (Native[method] as (...args: any[]) => Promise<T>)(...args)
    }
};
type Ctx = typeof ctx;

/** What a shown toast needs once it's clicked or replied to */
interface Entry {
    options: Record<string, any>;
    channelId?: string;
    guildId?: string;
    messageId?: string;
    test?: boolean;
}

const MAX_ENTRIES = 100;
const entries = new Map<string, Entry>();
let generation = 0;
let seq = 0;

const notificationUtil = filters.byProps("showNotification", "playNotificationSound", "requestPermission");

const store = (name: string): any => findStore(name);

let nativeWrapper: any;
/** Discord's wrapper around its desktop app: shouldDisplayNotifications, flashFrame, focus... */
const desktop = (): any => nativeWrapper ??= find(filters.byProps("shouldDisplayNotifications", "flashFrame"));

const theme = () => document.documentElement.classList.contains("theme-light") ? "light" as const : "dark" as const;

/** Discord passes some icons as paths on its own host */
function absolute(url: unknown): string | undefined {
    if (typeof url !== "string" || !url) return undefined;
    try {
        return safeImage(new URL(url, "https://discord.com").href);
    } catch {
        return undefined;
    }
}

function labels(name: string): ToastLabels {
    return {
        open: t("label.open"),
        close: t("label.close"),
        reply: t("label.reply"),
        placeholder: t("label.placeholder", { name }),
        send: t("label.send"),
        sending: t("label.sending"),
        sent: t("label.sent"),
        failed: t("label.failed"),
    };
}

function placement(ctx: Ctx): Placement {
    return { corner: ctx.settings.get("corner"), screen: ctx.settings.get("screen"), maxVisible: ctx.settings.get("maxVisible") };
}

function displayName(user: any, guildId: string | undefined, fallback: string): string {
    if (!user) return fallback;
    return (guildId && store("GuildMemberStore")?.getNick?.(guildId, user.id))
        || store("RelationshipStore")?.getNickname?.(user.id)
        || user.globalName || user.global_name || user.username || fallback;
}

/** "#general · Server", "Direct message" or the group's name */
function contextLine(channel: any, guild: any): string | undefined {
    if (guild) return channel?.name ? `#${channel.name} · ${guild.name}` : guild.name;
    if (!channel) return undefined;
    if (channel.type === 3) return channel.name || t("context.group");
    return t("context.dm");
}

type Kind = "message" | "other";

/** Whether this one is ours to show, given everything Discord's own showNotification checks last */
function kindOf(ctx: Ctx, tracking: Record<string, any>, options: Record<string, any>): Kind | null {
    const kind: Kind | null = tracking.notif_type === "MESSAGE_CREATE" ? "message" : ctx.settings.get("others") ? "other" : null;
    if (!kind) return null;
    // Buttons on the notification (calls, for example) stay with Discord
    if (Array.isArray(options.actions) && options.actions.length) return null;
    if (store("StreamerModeStore")?.disableNotifications && options.overrideStreamerMode == null) return null;
    if (!ctx.settings.get("overFullscreen")) {
        const shouldShow = desktop()?.shouldDisplayNotifications;
        if (typeof shouldShow === "function" && shouldShow.call(desktop()) === false) return null;
    }
    return kind;
}

function buildToast(ctx: Ctx, kind: Kind, icon: unknown, title: string, body: string, tracking: Record<string, any>): { toast: ToastPayload; entry: Omit<Entry, "options">; } {
    const id = `${tracking.message_id ?? "n"}-${++seq}`;
    const duration = ctx.settings.get("duration") * 1000;
    const showText = ctx.settings.get("showText");

    if (kind === "other") {
        const name = String(title ?? "");
        return {
            toast: { id, avatar: absolute(icon), title: name, body: showText ? String(body ?? "") : t("body.hidden"), canReply: false, theme: theme(), duration, labels: labels(name) },
            entry: {},
        };
    }

    const channelId: string | undefined = tracking.channel_id;
    const channel = channelId ? store("ChannelStore")?.getChannel?.(channelId) : null;
    const guildId: string | undefined = channel?.guild_id ?? tracking.guild_id ?? undefined;
    const guild = guildId ? store("GuildStore")?.getGuild?.(guildId) : null;
    const user = tracking.notif_user_id ? store("UserStore")?.getUser?.(tracking.notif_user_id) : null;
    const name = displayName(user, guildId, String(title ?? ""));
    const text = String(body ?? "").trim();

    let badge: string | undefined;
    try {
        badge = absolute(guild?.getIconURL?.(64, false));
    } catch { }

    return {
        toast: {
            id,
            avatar: absolute(icon),
            badge,
            title: name,
            context: contextLine(channel, guild),
            body: !showText ? t("body.hidden") : text || t("body.attachment"),
            canReply: ctx.settings.get("reply") && !!channel && !!tracking.message_id,
            theme: theme(),
            duration,
            labels: labels(name),
        },
        entry: { channelId, guildId, messageId: tracking.message_id },
    };
}

function remember(id: string, entry: Entry) {
    entries.set(id, entry);
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}

function dismiss(ctx: Ctx, id: string) {
    entries.delete(id);
    ctx.native.call("dismiss", id).catch(() => { });
}

function intercept(ctx: Ctx, call: HookContext) {
    const [icon, title, body, tracking, options] = call.args as [unknown, string, string, Record<string, any> | undefined, Record<string, any> | undefined];
    const opts = options ?? {};
    let built: ReturnType<typeof buildToast> | null = null;
    try {
        const kind = kindOf(ctx, tracking ?? {}, opts);
        if (kind) built = buildToast(ctx, kind, icon, title, body, tracking ?? {});
    } catch (err) {
        ctx.logger.error("Couldn't build the notification, Discord shows its own", err);
    }
    if (!built) return call.callOriginal(...call.args);

    const { toast } = built;
    remember(toast.id, { ...built.entry, options: opts });

    // Discord's own sound and taskbar flash, the way its notification would have
    if (opts.sound != null) {
        try {
            void Promise.resolve(call.self?.playNotificationSound?.(opts.sound, opts.volume ?? 1, opts.soundpack)).catch(() => { });
        } catch { }
    }
    try {
        if (store("NotificationSettingsStore")?.taskbarFlash) desktop()?.flashFrame?.(true);
    } catch { }
    try {
        opts.onShown?.();
    } catch { }

    const fallback = (err?: unknown) => {
        if (err) ctx.logger.error("The notification window failed, Discord shows its own", err);
        entries.delete(toast.id);
        // The sound already played
        void Promise.resolve(call.original.call(call.self, icon, title, body, tracking, { ...opts, sound: undefined })).catch(() => { });
    };
    ctx.native.call<boolean>("show", toast, placement(ctx)).then(ok => ok || fallback()).catch(fallback);

    // What Discord's own showNotification resolves to: it closes the notification once you read the chat
    return Promise.resolve({ notification: { close: () => dismiss(ctx, toast.id) }, trackingProps: tracking });
}

let transition: ((path: string) => void) | undefined;
function navigate(path: string) {
    transition ??= find(filters.byCode("transitionTo - Transitioning to"));
    transition?.(path);
}

async function sendReply(entry: Entry, text: string) {
    const channel = store("ChannelStore")?.getChannel?.(entry.channelId);
    if (!channel || !entry.messageId) throw new Error("The chat isn't loaded");
    const actions = find(filters.byProps("sendMessage", "editMessage"));
    if (typeof actions?.sendMessage !== "function") throw new Error("Couldn't find Discord's message sending");
    // Discord's own parser turns :emoji: and mentions into what it would send from the chat bar
    const parser = find(filters.byProps("parse", "parsePreprocessor", "unparse"));
    const message = typeof parser?.parse === "function"
        ? parser.parse(channel, text)
        : { content: text, tts: false, invalidEmojis: [], validNonShortcutEmojis: [] };
    await actions.sendMessage(channel.id, message, false, {
        messageReference: { channel_id: channel.id, guild_id: channel.guild_id ?? undefined, message_id: entry.messageId },
        allowedMentions: { replied_user: true },
    });
}

async function handle(ctx: Ctx, action: ToastAction) {
    const entry = entries.get(action.id);
    if (action.kind === "closed") {
        entries.delete(action.id);
        return;
    }
    if (action.kind === "click") {
        entries.delete(action.id);
        if (!entry || entry.test) return;
        try {
            entry.options.onClick?.("");
        } catch (err) {
            ctx.logger.error("Discord's notification click failed", err);
        }
        // Straight to the message, not just its channel
        if (entry.channelId && entry.messageId) navigate(`/channels/${entry.guildId ?? "@me"}/${entry.channelId}/${entry.messageId}`);
        return;
    }
    // A reply
    let ok = false;
    if (entry?.test) ok = true;
    else if (entry) {
        try {
            await sendReply(entry, action.text);
            ok = true;
        } catch (err) {
            ctx.logger.error("Couldn't send the reply", err);
        }
    }
    if (ok) entries.delete(action.id);
    await ctx.native.call("replyResult", action.id, ok);
}

/** Clicks, replies and closes from the toast window, one at a time */
async function listen(ctx: Ctx, gen: number) {
    while (gen === generation) {
        let action: ToastAction | null;
        try {
            action = await ctx.native.call<ToastAction | null>("nextAction");
        } catch {
            if (gen !== generation) return;
            await new Promise(r => setTimeout(r, 3000));
            continue;
        }
        // null: the plugin stopped, or a newer copy of it took over
        if (!action || gen !== generation) return;
        try {
            await handle(ctx, action);
        } catch (err) {
            ctx.logger.error("Notification action failed", err);
        }
    }
}

async function showTest(ctx: Ctx): Promise<boolean> {
    const id = `test-${++seq}`;
    const name = t("test.title");
    remember(id, { options: {}, test: true });
    const toast: ToastPayload = {
        id,
        title: name,
        context: t("test.context"),
        body: t("test.body"),
        canReply: ctx.settings.get("reply"),
        theme: theme(),
        duration: ctx.settings.get("duration") * 1000,
        labels: labels(name),
    };
    try {
        return await ctx.native.call<boolean>("show", toast, placement(ctx));
    } catch (err) {
        ctx.logger.error("Test notification failed", err);
        return false;
    }
}

function TestPanel() {
    const [failed, setFailed] = React.useState(false);
    const onClick = () => void showTest(ctx).then(ok => setFailed(!ok));
    return (
        <div>
            <Button size={Button.Sizes.SMALL} onClick={onClick}>{t("panel.test")}</Button>
            {failed && <p role="alert">{t("panel.testFailed")}</p>}
        </div>
    );
}

const wrappers = new WeakMap<HookContext["original"], HookContext["original"]>();
const wrappedNotifications = new WeakSet<HookContext["original"]>();

/** Wrap the exported showNotification so every call goes through the toast window first */
function wrapNotification(original: HookContext["original"]) {
    if (wrappedNotifications.has(original)) return original;
    let wrapped = wrappers.get(original);
    if (!wrapped) {
        wrapped = function (this: any, ...args: any[]) {
            if (!active) return original.apply(this, args);
            const self = this ?? notificationModule;
            return intercept(ctx, { args, self, original, callOriginal: (...values) => original.apply(self, values) });
        };
        wrappers.set(original, wrapped);
        wrappedNotifications.add(wrapped);
    }
    return wrapped;
}

let notificationModule: any;
let originalShowNotification: HookContext["original"] | undefined;
let installedWrapper: HookContext["original"] | undefined;

export default definePlugin({
    name: "Pretty Notifications",
    description: "Replaces Discord's desktop notifications with native floating cards and inline replies, even outside Discord.",
    authors: [{ name: "Evi", id: 0n }],
    tags: ["Notifications", "Appearance"],
    settings,
    settingsAboutComponent: TestPanel,
    requiresRestart: true,
    // Webpack harmony exports are getters, so patch the real export instead of assigning through it.
    patches: [{
        find: "playNotificationSound:",
        replacement: {
            match: /(?<=showNotification:\(\)=>)(\i)/,
            replace: "$self.wrapNotification($1)"
        }
    }],
    wrapNotification,
    start() {
        const gen = ++generation;
        try {
            notificationModule = find(notificationUtil);
            originalShowNotification = notificationModule.showNotification;
            if (typeof originalShowNotification !== "function") {
                logger.error("Couldn't find Discord's notification export; leaving its notifications untouched.");
                return;
            }
            // The source patch handles read-only harmony exports; writable exports also work on enable.
            if (!wrappedNotifications.has(originalShowNotification)) {
                installedWrapper = wrapNotification(originalShowNotification);
                let written = false;
                try {
                    notificationModule.showNotification = installedWrapper;
                    written = notificationModule.showNotification === installedWrapper;
                } catch { }
                if (!written) {
                    logger.error("Discord's notification export is read-only and the source patch did not match; leaving its notifications untouched.");
                    return;
                }
            }
        } catch (err) {
            logger.error("Couldn't hook Discord's notifications", err);
            return;
        }
        void Native.start().then(ok => {
            if (gen !== generation) return;
            if (!ok) {
                logger.error("Couldn't initialize the notification window; Discord's notifications remain enabled.");
                return;
            }
            active = true;
            void listen(ctx, gen);
        }).catch(err => logger.error("Couldn't initialize Pretty Notifications", err));
    },
    stop() {
        active = false;
        generation++;
        entries.clear();
        if (notificationModule && originalShowNotification && installedWrapper && notificationModule.showNotification === installedWrapper) {
            try {
                notificationModule.showNotification = originalShowNotification;
            } catch (err) {
                logger.error("Couldn't restore Discord's notifications", err);
            }
        }
        installedWrapper = undefined;
        notificationModule = undefined;
        originalShowNotification = undefined;
        void Native.stop().catch(err => logger.error("Couldn't close the notification window", err));
    }
});

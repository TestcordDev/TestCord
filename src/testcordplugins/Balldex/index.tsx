/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { copyWithToast, insertTextIntoChatInputBox, sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Message, User } from "@vencord/discord-types";
import { filters, findByPropsLazy, mapMangledModuleLazy } from "@webpack";
import {
    ChannelStore,
    ContextMenuApi,
    GuildStore,
    Menu,
    NavigationRouter,
    React,
    RestAPI,
    showToast,
    SnowflakeUtils,
    Toasts,
    UserStore
} from "@webpack/common";

const logger = new Logger("Balldex");
const Native = VencordNative.pluginHelpers.Balldex as PluginNative<typeof import("./native")> | undefined;

// ─── Constants ─────────────────────────────────────────────────────────────────

const BALLSDEX_BOT_ID = "999736048596816014";

const KNOWN_DEX_BOT_IDS = new Set([
    BALLSDEX_BOT_ID,
    "1209093871828553839", // Legacy/custom
    "1392656950763982848", // Animaldex
    "1294582625352024175", // BrawlDex
    "1433097996030967828", // Countrycatdex
    "1298305915400884274", // HREdex
    "1442239875502969034", // NBAdex
    "1428438991203598467", // OnePieceDex
    "1422324366720499815", // RomanDex
    "1061145299927695400" // Empireballs
]);

const SPAWN_REGEX = /A wild .+ (?:has )?appeared!/i;
const CATCH_REGEX = /<@!?(\d+)>.*?caught \*\*(.+?)\*\*!/i;
const SETTINGS_KEYS = ["autoCatch", "quickCommands"] as const;

// ─── Webpack Internals ─────────────────────────────────────────────────────────

interface InteractionCallbackArgs {
    componentType: number;
    messageId: string;
    messageFlags: number;
    customId: string;
    componentId: string | number;
    applicationId: string;
    channelId: string;
    guildId: string | null;
    localState: unknown;
}

const { queueInteractionComponentCallback } = mapMangledModuleLazy(
    ["APPLICATION_COMMAND_EXECUTE_BAD_VERSION", "UNKNOWN_INTEGRATION"],
    {
        queueInteractionComponentCallback: filters.byCode("canQueueInteraction")
    }
) as { queueInteractionComponentCallback?: (args: InteractionCallbackArgs) => Promise<void> | void; };

const SessionStore = findByPropsLazy("getSessionId") as { getSessionId?: () => string; } | undefined;

// ─── Settings ──────────────────────────────────────────────────────────────────

const settings = definePluginSettings({
    autoCatch: {
        type: OptionType.BOOLEAN,
        description: "Automatically attempt to catch spawned countryballs.",
        default: false
    },
    autoCatchDelay: {
        type: OptionType.SLIDER,
        description: "Delay before auto-catching in milliseconds to appear natural.",
        markers: [0, 500, 1000, 2000, 3000],
        default: 1000
    },
    autoFillModal: {
        type: OptionType.BOOLEAN,
        description: "Automatically submit the catch modal with the identified countryball name.",
        default: true
    },
    copyNameToClipboard: {
        type: OptionType.BOOLEAN,
        description: "Copy identified countryball name to clipboard when spawned.",
        default: false
    },
    identificationThreshold: {
        type: OptionType.SLIDER,
        description: "Maximum difference distance to accept an image match (lower is stricter).",
        markers: [5, 8, 12, 16, 20],
        default: 12
    },
    notifySpawn: {
        type: OptionType.BOOLEAN,
        description: "Show desktop notification with identified name when a countryball spawns.",
        default: true
    },
    notifyRare: {
        type: OptionType.BOOLEAN,
        description: "Show desktop notification for special or rare catches.",
        default: true
    },
    notifyShiny: {
        type: OptionType.BOOLEAN,
        description: "Show desktop notification when a shiny countryball is caught.",
        default: true
    },
    allowedChannels: {
        type: OptionType.STRING,
        description: "Channel IDs where auto-catch works (comma-separated). Empty = all channels.",
        default: ""
    },
    ignoredChannels: {
        type: OptionType.STRING,
        description: "Channel IDs to ignore (comma-separated).",
        default: ""
    },
    quickCommands: {
        type: OptionType.BOOLEAN,
        description: "Show quick command buttons in chat bar.",
        default: true
    },
    supportAllDexBots: {
        type: OptionType.BOOLEAN,
        description: "Also track spawns from Dex bot clones (Animaldex, BrawlDex, etc.).",
        default: true
    },
    customBotIds: {
        type: OptionType.STRING,
        description: "Additional bot IDs to track (comma-separated).",
        default: ""
    }
});

// ─── Helpers ───────────────────────────────────────────────────────────────────

const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const pendingSpawns = new Map<string, { ballName: string; messageId: string; timestamp: number; }>();

function isTrackedBot(author: User | undefined): boolean {
    if (!author?.bot) return false;
    if (author.id === BALLSDEX_BOT_ID || KNOWN_DEX_BOT_IDS.has(author.id)) return true;

    const customIds = settings.store.customBotIds?.split(",").map(s => s.trim()).filter(Boolean);
    if (customIds?.includes(author.id)) return true;

    if (settings.store.supportAllDexBots) {
        const lower = author.username?.toLowerCase() ?? "";
        if (lower.includes("ball") || lower.includes("dex")) return true;
    }

    return false;
}

interface ComponentButton {
    type: number;
    id: number | string;
    custom_id?: string;
    label?: string;
    disabled?: boolean;
    style?: number;
}

function findCatchButton(components: unknown[] | undefined): ComponentButton | null {
    if (!components?.length) return null;

    for (const item of components) {
        if (!item || typeof item !== "object") continue;
        const comp = item as Record<string, unknown>;

        if (comp.type === 2) {
            const label = typeof comp.label === "string" ? comp.label.toLowerCase() : "";
            const customId = typeof comp.custom_id === "string" ? comp.custom_id.toLowerCase() : "";
            if (label.includes("catch") || customId.includes("catch") || label.length > 0) {
                return comp as unknown as ComponentButton;
            }
        }

        if (Array.isArray(comp.components)) {
            const found = findCatchButton(comp.components);
            if (found) return found;
        }
    }

    return null;
}

function findTextInput(components: unknown[] | undefined): { custom_id: string; } | null {
    if (!components?.length) return null;
    for (const item of components) {
        if (!item || typeof item !== "object") continue;
        const comp = item as Record<string, unknown>;
        if (comp.type === 4 && typeof comp.custom_id === "string") {
            return { custom_id: comp.custom_id };
        }
        if (Array.isArray(comp.components)) {
            const found = findTextInput(comp.components);
            if (found) return found;
        }
    }
    return null;
}

function getSpawnImageUrl(message: Message): string | null {
    if (Array.isArray(message.components)) {
        for (const comp of message.components as unknown as Array<Record<string, unknown>>) {
            if (comp.type === 12 && Array.isArray(comp.items)) {
                for (const item of comp.items as Array<Record<string, unknown>>) {
                    const media = item.media as Record<string, unknown> | undefined;
                    const url = typeof media?.proxy_url === "string" ? media.proxy_url : typeof media?.url === "string" ? media.url : null;
                    if (url) return url;
                }
            }
        }
    }

    if (message.embeds?.length) {
        for (const embed of message.embeds) {
            if (embed.image?.url) return embed.image.url;
            if (embed.thumbnail?.url) return embed.thumbnail.url;
        }
    }

    if (message.attachments?.length) {
        for (const att of message.attachments) {
            if (att.url) return att.url;
        }
    }

    return null;
}

function isBalldexSpawn(message: Message): boolean {
    if (!isTrackedBot(message.author)) return false;

    const catchBtn = findCatchButton(message.components as unknown as unknown[]);
    if (catchBtn && !catchBtn.disabled) return true;

    if (Array.isArray(message.components)) {
        for (const comp of message.components as unknown as Array<Record<string, unknown>>) {
            const content = typeof comp.content === "string" ? comp.content : "";
            if (SPAWN_REGEX.test(content)) return true;
        }
    }

    if (SPAWN_REGEX.test(message.content ?? "")) return true;

    if (message.embeds?.length) {
        for (const embed of message.embeds) {
            const title = embed.rawTitle ?? "";
            const desc = embed.rawDescription ?? "";
            if (SPAWN_REGEX.test(title) || SPAWN_REGEX.test(desc)) return true;
        }
    }

    return false;
}

interface CatchInfo {
    userId: string;
    ballName: string;
    isShiny: boolean;
    isSpecial: boolean;
}

function parseBalldexCatch(message: Message): CatchInfo | null {
    if (!isTrackedBot(message.author)) return null;

    const content = message.content ?? "";
    const match = content.match(CATCH_REGEX);
    if (match) {
        return {
            userId: match[1],
            ballName: match[2],
            isShiny: content.includes("✨") || content.toLowerCase().includes("shiny"),
            isSpecial: content.includes("Special card") || content.includes("event")
        };
    }

    if (message.embeds?.length) {
        for (const embed of message.embeds) {
            const text = `${embed.rawTitle ?? ""} ${embed.rawDescription ?? ""}`;
            const embedMatch = text.match(CATCH_REGEX);
            if (embedMatch) {
                return {
                    userId: embedMatch[1],
                    ballName: embedMatch[2],
                    isShiny: text.includes("✨") || text.toLowerCase().includes("shiny"),
                    isSpecial: text.includes("Special card") || text.includes("event")
                };
            }
        }
    }

    return null;
}

function isChannelAllowed(channelId: string): boolean {
    const allowed = settings.store.allowedChannels?.split(",").map(s => s.trim()).filter(Boolean) ?? [];
    const ignored = settings.store.ignoredChannels?.split(",").map(s => s.trim()).filter(Boolean) ?? [];

    if (ignored.includes(channelId)) return false;
    if (allowed.length > 0 && !allowed.includes(channelId)) return false;
    return true;
}

function executeCatch(message: Message): void {
    const button = findCatchButton(message.components as unknown as unknown[]);

    if (button && !button.disabled && typeof queueInteractionComponentCallback === "function") {
        const guildId = ChannelStore.getChannel(message.channel_id)?.guild_id ?? null;
        try {
            void queueInteractionComponentCallback({
                componentType: Number(button.type),
                messageId: message.id,
                messageFlags: message.flags ?? 0,
                customId: String(button.custom_id),
                componentId: button.id,
                applicationId: message.applicationId ?? message.author?.id ?? BALLSDEX_BOT_ID,
                channelId: message.channel_id,
                guildId,
                localState: undefined
            });
        } catch (error) {
            logger.error("Failed to execute button interaction catch:", error);
        }
        return;
    }

    // Fallback for text-based dex bots
    void sendMessage(message.channel_id, { content: "b! catch" });
}

async function submitCatchModal(modalPayload: Record<string, any>, ballName: string): Promise<void> {
    const textInput = findTextInput(modalPayload.components);
    if (!textInput) return;

    const channel = ChannelStore.getChannel(modalPayload.channelId);
    const nonce = SnowflakeUtils.fromTimestamp(Date.now());
    const sessionId = SessionStore?.getSessionId?.();

    try {
        await RestAPI.post({
            url: "/interactions",
            body: {
                type: 5, // MODAL_SUBMIT
                application_id: modalPayload.application?.id ?? BALLSDEX_BOT_ID,
                channel_id: modalPayload.channelId,
                guild_id: channel?.guild_id ?? null,
                data: {
                    id: modalPayload.id,
                    custom_id: modalPayload.customId,
                    components: [
                        {
                            type: 1, // Action row
                            components: [
                                {
                                    type: 4, // Text input
                                    custom_id: textInput.custom_id,
                                    value: ballName
                                }
                            ]
                        }
                    ]
                },
                session_id: sessionId,
                nonce
            }
        });
        logger.info(`Auto-submitted catch modal with "${ballName}"`);
        showToast(`Auto-catching ${ballName}...`, Toasts.Type.SUCCESS);
    } catch (err) {
        logger.error("Failed to submit modal interaction:", err);
    }
}

// ─── Icons ─────────────────────────────────────────────────────────────────────

function BalldexIcon({ active = false, height = 20, width = 20, className }: {
    active?: boolean;
    height?: string | number;
    width?: string | number;
    className?: string;
}) {
    return (
        <svg
            className={className}
            aria-hidden="true"
            role="img"
            xmlns="http://www.w3.org/2000/svg"
            width={width}
            height={height}
            fill="none"
            viewBox="0 0 24 24"
            style={{ color: active ? "var(--status-positive)" : "currentColor" }}
        >
            <circle cx={12} cy={12} r={9} stroke="currentColor" strokeWidth={2} fill="none" />
            <path d="M3 12h18M12 3a15.3 15.3 0 0 1 0 18M12 3a15.3 15.3 0 0 0 0 18" stroke="currentColor" strokeWidth={1.5} />
            <circle cx={12} cy={12} r={2} fill="currentColor" />
        </svg>
    );
}

// ─── Chat Bar Button & Menu ────────────────────────────────────────────────────

function openBalldexContextMenu(event: React.MouseEvent) {
    ContextMenuApi.openContextMenu(event, () => (
        <Menu.Menu navId="balldex-menu" onClose={ContextMenuApi.closeContextMenu} aria-label="Ballsdex Menu">
            <Menu.MenuGroup label="Ballsdex Quick Actions">
                <Menu.MenuCheckboxItem
                    id="balldex-toggle-autocatch"
                    label="Auto-catch"
                    checked={settings.store.autoCatch}
                    action={() => {
                        settings.store.autoCatch = !settings.store.autoCatch;
                        showToast(settings.store.autoCatch ? "Auto-catch enabled" : "Auto-catch disabled", Toasts.Type.MESSAGE);
                    }}
                />
            </Menu.MenuGroup>
            <Menu.MenuGroup label="Insert Command">
                <Menu.MenuItem
                    id="balldex-cmd-list"
                    label="/balls list"
                    action={() => insertTextIntoChatInputBox("/balls list ")}
                />
                <Menu.MenuItem
                    id="balldex-cmd-last"
                    label="/balls last"
                    action={() => insertTextIntoChatInputBox("/balls last ")}
                />
                <Menu.MenuItem
                    id="balldex-cmd-completion"
                    label="/balls completion"
                    action={() => insertTextIntoChatInputBox("/balls completion ")}
                />
                <Menu.MenuItem
                    id="balldex-cmd-info"
                    label="/balls info"
                    action={() => insertTextIntoChatInputBox("/balls info ")}
                />
            </Menu.MenuGroup>
        </Menu.Menu>
    ));
}

const BalldexButton: ChatBarButtonFactory = ({ isMainChat }) => {
    const { autoCatch, quickCommands } = settings.use(SETTINGS_KEYS);

    if (!isMainChat || !quickCommands) return null;

    function toggleAutoCatch() {
        settings.store.autoCatch = !settings.store.autoCatch;
        showToast(settings.store.autoCatch ? "Ballsdex: Auto-catch enabled" : "Ballsdex: Auto-catch disabled", Toasts.Type.MESSAGE);
    }

    return (
        <ChatBarButton
            tooltip={autoCatch ? "Ballsdex: Auto-catch ON (Right-click for menu)" : "Ballsdex: Auto-catch OFF (Right-click for menu)"}
            onClick={toggleAutoCatch}
            onContextMenu={openBalldexContextMenu}
        >
            <BalldexIcon active={autoCatch} />
        </ChatBarButton>
    );
};

// ─── Plugin ────────────────────────────────────────────────────────────────────

export default definePlugin({
    name: "Balldex",
    description: "Ballsdex integration: auto-catch countryballs, spawn notifications, and quick commands.",
    authors: [TestcordDevs.sirphantom89],
    tags: ["Utility", "Fun"],
    dependencies: ["ChatInputButtonAPI"],
    settings,

    chatBarButton: {
        icon: BalldexIcon,
        render: BalldexButton
    },

    stop() {
        for (const id of activeTimeouts) clearTimeout(id);
        activeTimeouts.clear();
        pendingSpawns.clear();
    },

    flux: {
        INTERACTION_MODAL_CREATE(modalPayload: any) {
            if (!settings.store.autoCatch || !settings.store.autoFillModal) return;
            const appId = modalPayload.application?.id;
            if (appId !== BALLSDEX_BOT_ID && !KNOWN_DEX_BOT_IDS.has(appId)) return;

            const pending = pendingSpawns.get(modalPayload.channelId);
            if (!pending?.ballName) return;
            if (Date.now() - pending.timestamp > 30000) {
                pendingSpawns.delete(modalPayload.channelId);
                return;
            }

            void submitCatchModal(modalPayload, pending.ballName);
            pendingSpawns.delete(modalPayload.channelId);
        },

        async MESSAGE_CREATE({ message, optimistic }: { message: Message; optimistic?: boolean }) {
            if (optimistic) return;
            if (!message?.channel_id || !message?.id) return;

            // Spawn detection and identification
            if (isBalldexSpawn(message)) {
                let matchedBallName: string | null = null;
                let matchRarity: number | undefined;
                let matchDist: number | undefined;

                const imageUrl = getSpawnImageUrl(message);
                if (imageUrl && Native?.identifyBallFromUrl) {
                    try {
                        const res = await Native.identifyBallFromUrl(imageUrl);
                        const threshold = settings.store.identificationThreshold ?? 12;
                        if (res?.success && res.name && (res.distance ?? 99) <= threshold) {
                            matchedBallName = res.name;
                            matchRarity = res.rarity;
                            matchDist = res.distance;
                            logger.info(`Identified spawn as ${matchedBallName} (distance: ${matchDist}, rarity: #${matchRarity})`);
                        }
                    } catch (err) {
                        logger.error("Error identifying spawn image:", err);
                    }
                }

                if (matchedBallName) {
                    pendingSpawns.set(message.channel_id, {
                        ballName: matchedBallName,
                        messageId: message.id,
                        timestamp: Date.now()
                    });

                    if (settings.store.copyNameToClipboard) {
                        copyWithToast(matchedBallName);
                    }
                }

                if (settings.store.notifySpawn) {
                    const channel = ChannelStore.getChannel(message.channel_id);
                    const channelName = channel?.name ? `#${channel.name}` : "chat";
                    const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
                    const serverName = guild?.name ? ` in ${guild.name}` : "";

                    const title = matchedBallName
                        ? `Ballsdex: ${matchedBallName} (#${matchRarity ?? "?"})`
                        : "Ballsdex Spawn!";
                    const body = matchedBallName
                        ? `A wild ${matchedBallName} appeared in ${channelName}${serverName}.`
                        : `A wild countryball appeared in ${channelName}${serverName}.`;

                    showNotification({
                        title,
                        body,
                        onClick() {
                            const guildId = channel?.guild_id ?? "@me";
                            NavigationRouter.transitionTo(`/channels/${guildId}/${message.channel_id}`);
                        }
                    });
                }

                if (settings.store.autoCatch && isChannelAllowed(message.channel_id)) {
                    const delay = (settings.store.autoCatchDelay ?? 1000) + Math.random() * 500;
                    const timeoutId = setTimeout(() => {
                        activeTimeouts.delete(timeoutId);
                        executeCatch(message);
                    }, delay);
                    activeTimeouts.add(timeoutId);
                }
            }

            // Catch detection and notifications
            const catchInfo = parseBalldexCatch(message);
            if (catchInfo) {
                const currentUserId = UserStore.getCurrentUser()?.id;
                const isMe = catchInfo.userId === currentUserId;

                if (isMe) {
                    showToast(`You caught ${catchInfo.ballName}!`, Toasts.Type.SUCCESS);
                    if (catchInfo.isShiny && settings.store.notifyShiny) {
                        showNotification({
                            title: "✨ Shiny Countryball!",
                            body: `You caught a shiny ${catchInfo.ballName}!`
                        });
                    }
                } else if (catchInfo.isShiny && settings.store.notifyShiny) {
                    showNotification({
                        title: "Shiny Countryball Caught",
                        body: `Someone caught a shiny ${catchInfo.ballName}!`
                    });
                } else if (catchInfo.isSpecial && settings.store.notifyRare) {
                    showNotification({
                        title: "Special Countryball Caught",
                        body: `Someone caught a special ${catchInfo.ballName}!`
                    });
                }
            }
        }
    }
});

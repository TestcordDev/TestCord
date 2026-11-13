/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import SettingsPlugin from "@plugins/_core/settings";
import { TestcordDevs } from "@utils/constants";
import { copyWithToast, insertTextIntoChatInputBox } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { removeFromArray } from "@utils/misc";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Message, User } from "@vencord/discord-types";
import { filters, findByPropsLazy, mapMangledModuleLazy } from "@webpack";
import {
    ChannelStore,
    ContextMenuApi,
    GuildStore,
    Menu,
    NavigationRouter,
    PermissionsBits,
    PermissionStore,
    React,
    RestAPI,
    SelectedChannelStore,
    showToast,
    SnowflakeUtils,
    Toasts,
    UserStore
} from "@webpack/common";

import { BALLS_DATA } from "./ballsData";
import { addCatch, loadCatches } from "./store";

const logger = new Logger("Balldex");
const Native = VencordNative?.pluginHelpers?.Balldex as PluginNative<typeof import("./native")> | undefined;

const SETTINGS_KEY = "balldex";
const BALLSDEX_BOT_ID = "999736048596816014";

const KNOWN_DEX_BOT_IDS = new Set([
    BALLSDEX_BOT_ID,
    "1209093871828553839",
    "1392656950763982848",
    "1294582625352024175",
    "1433097996030967828",
    "1298305915400884274",
    "1442239875502969034",
    "1428438991203598467",
    "1422324366720499815",
    "1061145299927695400"
]);

const SPAWN_REGEX = /A wild [^\r\n]{1,100}? (?:has )?appeared!/i;
const SETTINGS_KEYS = ["autoCatch", "quickCommands", "targetBot"] as const;

export const BOT_OPTIONS = [
    { label: "Ballsdex (Official)", value: BALLSDEX_BOT_ID, default: true },
    { label: "All Dex Bots", value: "all" },
    { label: "Animaldex", value: "1392656950763982848" },
    { label: "BrawlDex", value: "1294582625352024175" },
    { label: "Countrycatdex", value: "1433097996030967828" },
    { label: "Empireballs", value: "1061145299927695400" },
    { label: "HREdex", value: "1298305915400884274" },
    { label: "NBAdex", value: "1442239875502969034" },
    { label: "OnePieceDex", value: "1428438991203598467" },
    { label: "RomanDex", value: "1422324366720499815" },
    { label: "Custom Bot ID (below)", value: "custom" }
] as const;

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

const settings = definePluginSettings({
    targetBot: {
        type: OptionType.SELECT,
        description: "Bot to target: limits auto-catching and modal opening to just 1 bot to prevent simultaneous conflicts.",
        options: BOT_OPTIONS
    },
    autoCatch: {
        type: OptionType.BOOLEAN,
        description: "Automatically attempt to catch spawned countryballs.",
        default: false
    },
    autoCatchDelay: {
        type: OptionType.SLIDER,
        description: "Delay before auto-catching in milliseconds (0 = instant sniper mode).",
        markers: [0, 100, 250, 500, 1000, 2000, 3000],
        default: 0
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
        description: "Maximum hash distance to accept an image match (lower is stricter).",
        markers: [8, 16, 24, 32, 48],
        default: 24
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
        description: "Also track spawns from Dex bot clones when 'All Dex Bots' is selected.",
        default: true
    },
    customBotIds: {
        type: OptionType.STRING,
        description: "Additional bot IDs to track when 'Custom Bot ID' is selected (comma-separated).",
        default: ""
    }
});

const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const pendingSpawns = new Map<string, { ballName: string; messageId: string; timestamp: number; }>();

function isTrackedBot(author: User | undefined): boolean {
    if (!author?.bot) return false;

    const target = (settings.store.targetBot as string | undefined) ?? BALLSDEX_BOT_ID;

    if (target !== "all" && target !== "custom") {
        return author.id === target;
    }

    if (target === "custom") {
        const customIds = settings.store.customBotIds?.split(",").map(s => s.trim()).filter(Boolean);
        return Boolean(customIds?.includes(author.id));
    }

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
            if (label.includes("catch") || customId.includes("catch")) {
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

function hasSpawnContent(message: Message): boolean {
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

function isBalldexSpawn(message: Message): boolean {
    if (!isTrackedBot(message.author)) return false;

    const catchBtn = findCatchButton(message.components as unknown as unknown[]);
    if (!catchBtn || catchBtn.disabled) return false;

    const hasImage = Boolean(getSpawnImageUrl(message));
    const isSpawnText = hasSpawnContent(message);

    return isSpawnText || hasImage;
}

interface CatchSuccessInfo {
    success: true;
    userId: string;
    ballName: string;
    isShiny: boolean;
    isSpecial: boolean;
    cardStats?: string;
}

interface CatchFailInfo {
    success: false;
    userId: string;
    reason: string;
}

type CatchResult = CatchSuccessInfo | CatchFailInfo;

const CATCH_SUCCESS_PATTERNS = [
    /(?:<@!?(\d{15,25})>?,?\s*)?(?:[Yy]ou\s+caught|caught|claimed)\s+(?:the\s+|a\s+|an\s+)?\*\*(.+?)\*\*!?/i,
    /(?:<@!?(\d{15,25})>?,?\s*)?\*\*(.+?)\*\*\s+(?:has joined|joined|was added to|has been added to)\s+(?:your|the)\s+collection/i,
    /\*\*(.+?)\*\*\s+(?:has been|was|got)\s+caught by\s*<@!?(\d{15,25})>/i
];

function resolveLocalCatchUserId(message: Message): string | undefined {
    if (awaitingCatchModal?.channelId === message.channel_id) {
        return UserStore.getCurrentUser()?.id;
    }
    return undefined;
}

function parseBalldexCatchResult(message: Message): CatchResult | null {
    if (!isTrackedBot(message.author)) return null;

    const texts: string[] = [];
    if (typeof message.content === "string" && message.content) texts.push(message.content);
    for (const embed of message.embeds ?? []) {
        const text = `${embed.rawTitle ?? ""}\n${embed.rawDescription ?? ""}`;
        if (text.trim()) texts.push(text);
    }

    for (const text of texts) {
        const firstMention = text.match(/<@!?(\d{15,25})>/);
        if (firstMention) {
            const tail = text
                .slice((text.indexOf(firstMention[0]) + firstMention[0].length))
                .trim()
                .replace(/[\n\r]+/g, " ");

            const failTest = /^(?:,\s*)?(?:Sorry,|Wrong\s+name!?|Wrong\s+answer!?|You were too slow!?)/.test(tail)
                || /already\s+been\s+caught|was\s+caught\s+already|was\s+already\s+caught|I\s+was\s+already\s+caught/i.test(tail);
            if (failTest) {
                const reason = tail
                    .split(/[(`]/)[0]
                    .replace(/^[,\s]+/, "")
                    .trim() || tail.trim();
                return {
                    success: false,
                    userId: firstMention[1],
                    reason
                };
            }
        }

        for (let p = 0; p < CATCH_SUCCESS_PATTERNS.length; p++) {
            const match = text.match(CATCH_SUCCESS_PATTERNS[p]);
            if (!match) continue;

            const caughtByStyle = p === 2;
            const ballName = (caughtByStyle ? match[1] : match[2])?.trim();
            if (!ballName) continue;

            let userId = caughtByStyle ? match[2] : (match[1] && /^\d+$/.test(match[1]) ? match[1] : undefined);
            userId ??= text.match(/<@!?(\d{15,25})>/)?.[1];
            userId ??= resolveLocalCatchUserId(message);
            if (!userId) continue;

            const statsMatch = text.match(/#?[0-9A-F]+,\s*([+-]?\d+)%\/([+-]?\d+)%/i);
            const cardStats = statsMatch
                ? `${statsMatch[0].replace(/[()]/g, "")}`.replace("%%", "%")
                : undefined;

            return {
                success: true,
                userId,
                ballName,
                isShiny: text.includes("\u2728") || text.toLowerCase().includes("shiny"),
                isSpecial: text.includes("Special card") || text.toLowerCase().includes("event"),
                cardStats
            };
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

const blockedChannelToasts = new Set<string>();

function canCatchInChannel(channelId: string): boolean {
    if (!isChannelAllowed(channelId)) return false;
    const channel = ChannelStore.getChannel(channelId);
    if (!channel) return false;

    const check = (perm: bigint, label: string): boolean => {
        try {
            if (PermissionStore?.can?.(perm, channel) === false) {
                logger.info(`Blocked catching in ${channel.name ?? channelId}: missing ${label}.`);
                if (!blockedChannelToasts.has(channelId)) {
                    blockedChannelToasts.add(channelId);
                    showToast(`Ballsdex: missing ${label} in #${channel.name ?? "channel"} — not catching.`, Toasts.Type.FAILURE);
                }
                return false;
            }
            return true;
        } catch {
            return true;
        }
    };

    if (channel.guild_id && PermissionStore?.can != null) {
        if (PermissionsBits.VIEW_CHANNEL && !check(PermissionsBits.VIEW_CHANNEL, "view channel")) return false;
        if (PermissionsBits.SEND_MESSAGES && !check(PermissionsBits.SEND_MESSAGES, "send messages")) return false;
        if (PermissionsBits.USE_APPLICATION_COMMANDS && !check(PermissionsBits.USE_APPLICATION_COMMANDS, "use app commands")) return false;
    }

    return true;
}

async function fetchAndDecodeImage(imageUrl: string): Promise<ImageData | null> {
    let source: ImageBitmap | HTMLImageElement | null = null;

    try {
        const res = await fetch(imageUrl);
        if (res.ok) {
            source = await createImageBitmap(await res.blob());
        }
    } catch (e) {
        logger.warn("createImageBitmap failed, trying Image element fallback:", e);
    }

    if (!source) {
        try {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.src = imageUrl;
            await new Promise<void>((resolve, reject) => {
                img.onload = () => resolve();
                img.onerror = () => reject(new Error("Failed to load image"));
            });
            source = img;
        } catch (err) {
            logger.error("Failed to decode image in renderer:", err);
        }
    }

    if (!source) return null;

    try {
        const width = source instanceof ImageBitmap ? source.width : source.naturalWidth;
        const height = source instanceof ImageBitmap ? source.height : source.naturalHeight;
        if (!width || !height) return null;

        // decode at natural size so the block means match the reference hashes
        const scale = Math.min(1, 512 / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(source as CanvasImageSource, 0, 0, canvas.width, canvas.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } finally {
        if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
            source.close();
        }
    }
}

/** 128-bit block-mean hash; must stay in sync with ballsData.ts */
function computeBallHashFromImageData(imgData: ImageData): string {
    const { width, height, data } = imgData;
    const grid: number[][] = [];

    for (let gy = 0; gy < 9; gy++) {
        const row: number[] = [];
        const y0 = Math.floor(gy * height / 9);
        const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / 9));

        for (let gx = 0; gx < 9; gx++) {
            const x0 = Math.floor(gx * width / 9);
            const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / 9));
            let sum = 0, count = 0;
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const idx = (y * width + x) * 4;
                    const a = data[idx + 3] / 255;
                    const r = data[idx] * a + 255 * (1 - a);
                    const g = data[idx + 1] * a + 255 * (1 - a);
                    const b = data[idx + 2] * a + 255 * (1 - a);
                    sum += r * 0.299 + g * 0.587 + b * 0.114;
                    count++;
                }
            }
            row.push(sum / count);
        }
        grid.push(row);
    }

    let hash = "";
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y][x + 1] ? "1" : "0";
        }
    }
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y + 1][x] ? "1" : "0";
        }
    }

    let hex = "";
    for (let i = 0; i < 128; i += 4) {
        hex += parseInt(hash.slice(i, i + 4), 2).toString(16);
    }
    return hex;
}

function hexToBin(hex: string): string {
    let bin = "";
    for (let i = 0; i < hex.length; i++) {
        bin += parseInt(hex[i], 16).toString(2).padStart(4, "0");
    }
    return bin;
}

function hammingDistance(bin1: string, bin2: string): number {
    let dist = 0;
    const len = Math.min(bin1.length, bin2.length);
    for (let i = 0; i < len; i++) {
        if (bin1[i] !== bin2[i]) dist++;
    }
    dist += Math.abs(bin1.length - bin2.length);
    return dist;
}

function identifyBallFromImageData(imgData: ImageData): { name: string; rarity: number; distance: number; runnerUp: number; } | null {
    const hashBin = hexToBin(computeBallHashFromImageData(imgData));
    let bestMatch: { name: string; rarity: number; distance: number; runnerUp: number; } | null = null;
    let minDistance = Infinity;
    let runnerUp = Infinity;

    for (const ball of BALLS_DATA) {
        const ballBin = hexToBin(ball.hash);
        const dist = hammingDistance(hashBin, ballBin);
        if (dist < minDistance) {
            runnerUp = minDistance;
            minDistance = dist;
            bestMatch = {
                name: ball.name,
                rarity: ball.rarity,
                distance: dist,
                runnerUp: runnerUp
            };
        } else if (dist < runnerUp) {
            runnerUp = dist;
            if (bestMatch) bestMatch.runnerUp = dist;
        }
    }

    return bestMatch;
}

async function identifyBallFromUrl(imageUrl: string): Promise<{ name: string; rarity?: number; distance?: number; } | null> {

    try {
        const imgData = await fetchAndDecodeImage(imageUrl);
        if (imgData) {
            const match = identifyBallFromImageData(imgData);
            const threshold = settings.store.identificationThreshold ?? 24;
            if (match && match.distance <= threshold) {
                if (match.runnerUp - match.distance < 4) {
                    logger.warn(`Ambiguous match: ${match.name} (distance: ${match.distance}) is close to another ball (distance: ${match.runnerUp})`);
                }
                logger.info(`Renderer matched: ${match.name} (distance: ${match.distance}, rarity: #${match.rarity}, runner-up: ${match.runnerUp})`);
                return match;
            }
            if (match) {
                logger.warn(`Closest match was ${match.name} (distance: ${match.distance} > threshold: ${threshold})`);
            }
        }
    } catch (err) {
        logger.error("Renderer image identification error:", err);
    }

    if (Native?.identifyBallFromUrl) {
        try {
            const res = await Native.identifyBallFromUrl(imageUrl);
            const threshold = settings.store.identificationThreshold ?? 24;
            if (res?.success && res.name && (res.distance ?? 99) <= threshold) {
                return { name: res.name, rarity: res.rarity, distance: res.distance };
            }
        } catch (err) {
            logger.error("Native IPC identification error:", err);
        }
    }

    return null;
}

function setNativeInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    const proto = element instanceof HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");

    const tracker = (element as unknown as { _valueTracker?: { setValue: (v: string) => void; }; })._valueTracker;
    if (tracker) {
        tracker.setValue("");
    }

    if (desc?.set) {
        desc.set.call(element, value);
    } else {
        element.value = value;
    }

    const propsKey = Object.keys(element).find(k => k.startsWith("__reactProps$"));
    if (propsKey) {
        const props = (element as unknown as Record<string, unknown>)[propsKey] as {
            onChange?: (e: unknown) => void;
            onInput?: (e: unknown) => void;
        } | undefined;

        props?.onChange?.({
            currentTarget: element,
            target: element,
            bubbles: true,
            defaultPrevented: false,
            preventDefault() {},
            stopPropagation() {}
        });
        props?.onInput?.({
            currentTarget: element,
            target: element,
            bubbles: true,
            defaultPrevented: false,
            preventDefault() {},
            stopPropagation() {}
        });
    }

    element.dispatchEvent(new Event("focus", { bubbles: true }));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
}

interface AwaitingModalState {
    channelId: string;
    messageId: string;
    ballName: string;
    createdAt: number;
    expiresAt: number;
}

interface IdentifiedSpawn {
    ballName: string;
    channelId: string;
    messageId: string;
    timestamp: number;
    submitted?: boolean;
}

let lastIdentifiedSpawn: IdentifiedSpawn | null = null;
let awaitingCatchModal: AwaitingModalState | null = null;
let modalObserver: MutationObserver | null = null;
let modalPollTimer: ReturnType<typeof setInterval> | null = null;
let isSubmittingModal = false;
let submitResetTimer: ReturnType<typeof setTimeout> | null = null;

function setAwaitingModal(channelId: string, messageId: string, ballName: string, ttlMs = 30000): void {
    awaitingCatchModal = {
        channelId,
        messageId,
        ballName,
        createdAt: Date.now(),
        expiresAt: Date.now() + ttlMs
    };
    startModalObserver();
    startModalPolling();
}

function clearAwaitingModal(): void {
    awaitingCatchModal = null;
    modalObserver?.disconnect();
    modalObserver = null;
    if (modalPollTimer) {
        clearInterval(modalPollTimer);
        modalPollTimer = null;
    }
}

function getTargetBallName(): string | null {

    if (awaitingCatchModal && Date.now() <= awaitingCatchModal.expiresAt && awaitingCatchModal.ballName) {
        return awaitingCatchModal.ballName;
    }

    const currentChannelId = SelectedChannelStore?.getChannelId?.();
    if (currentChannelId) {
        const pending = pendingSpawns.get(currentChannelId);
        if (pending && Date.now() - pending.timestamp < 90000 && pending.ballName) {
            if (!lastIdentifiedSpawn || lastIdentifiedSpawn.messageId !== pending.messageId || !lastIdentifiedSpawn.submitted) {
                return pending.ballName;
            }
        }
    }

    if (lastIdentifiedSpawn && !lastIdentifiedSpawn.submitted && Date.now() - lastIdentifiedSpawn.timestamp < 90000 && lastIdentifiedSpawn.ballName) {
        return lastIdentifiedSpawn.ballName;
    }

    let mostRecent: { ballName: string; messageId: string; timestamp: number; } | null = null;
    for (const entry of pendingSpawns.values()) {
        if (Date.now() - entry.timestamp < 90000 && entry.ballName) {
            if (lastIdentifiedSpawn && lastIdentifiedSpawn.messageId === entry.messageId && lastIdentifiedSpawn.submitted) {
                continue;
            }
            if (!mostRecent || entry.timestamp > mostRecent.timestamp) {
                mostRecent = entry;
            }
        }
    }

    return mostRecent?.ballName ?? null;
}

const DEX_MODAL_BOT_KEYWORDS = [
    "ballsdex",
    "countryball",
    "animaldex",
    "brawldex",
    "countrycatdex",
    "empireballs",
    "hredex",
    "nbadex",
    "onepiecedex",
    "romandex"
];

function isCatchModalDialog(dialog: HTMLElement): boolean {
    const ariaLabel = (dialog.getAttribute("aria-label") ?? "").toLowerCase();
    const text = (dialog.textContent ?? "").toLowerCase();

    const forbiddenPhrases = [
        "setting", "profile", "account", "nitro", "billing", "voice & video",
        "keybind", "authorized app", "connection", "delete", "create channel",
        "create server", "edit channel", "edit role", "quick switcher", "search",
        "audit log", "integration", "member", "overview", "invite", "ban",
        "template", "upload", "create tag", "create thread", "notification setting",
        "soundboard", "sticker", "emoji", "custom status", "add friend",
        "server settings", "user settings", "channel settings", "role settings",
        "nickname", "report", "poll", "event", "webhook"
    ];

    for (const phrase of forbiddenPhrases) {
        if (ariaLabel.includes(phrase)) return false;
    }

    if (dialog.querySelector('input[type="password"], input[type="email"], input[type="search"]')) {
        return false;
    }

    if (dialog.closest('[class*="standardSidebarView"], [class*="layers_"] > [class*="layer_"]:not(:last-child)')) {
        return false;
    }

    const headerEl = dialog.querySelector("h1, h2, [class*='header'], [class*='title'], [class*='heading']");
    const headerText = (headerEl?.textContent ?? "").toLowerCase();

    for (const phrase of forbiddenPhrases) {
        if (headerText.includes(phrase)) return false;
    }

    const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input[type="text"], textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="submit"]):not([type="button"])'
    );
    if (!input) return false;

    const inputPlaceholder = (input.getAttribute("placeholder") ?? "").toLowerCase();
    const inputAria = (input.getAttribute("aria-label") ?? "").toLowerCase();

    const hasDexAttribution =
        (text.includes("submitted to") && (text.includes("dex") || text.includes("ball") || DEX_MODAL_BOT_KEYWORDS.some(k => text.includes(k)))) ||
        DEX_MODAL_BOT_KEYWORDS.some(k => headerText.includes(k) || ariaLabel.includes(k));

    const isActivelyAwaitingCatch = Boolean(awaitingCatchModal && Date.now() <= awaitingCatchModal.expiresAt);
    const isInteractionModal = text.includes("submitted to");

    if (!hasDexAttribution && !(isActivelyAwaitingCatch && isInteractionModal)) {
        return false;
    }

    const hasCatchTitle =
        ariaLabel.includes("catch") ||
        ariaLabel.includes("countryball") ||
        headerText.includes("catch") ||
        headerText.includes("countryball");

    const hasBallGuessInput =
        inputPlaceholder.includes("countryball") ||
        inputPlaceholder.includes("your guess") ||
        inputPlaceholder.includes("name of this") ||
        inputAria.includes("countryball") ||
        inputAria.includes("your guess") ||
        text.includes("name of this") ||
        text.includes("your guess") ||
        ((hasDexAttribution || hasCatchTitle) && (inputPlaceholder.includes("ball") || inputAria.includes("ball") || inputPlaceholder.includes("guess")));

    return hasCatchTitle || hasBallGuessInput;
}

function tryAutoFillModal(): boolean {
    if (!settings.store.autoCatch && !settings.store.autoFillModal) return false;
    if (isSubmittingModal) return false;

    const pendingModal = awaitingCatchModal && Date.now() <= awaitingCatchModal.expiresAt
        ? awaitingCatchModal
        : null;
    const ballName = pendingModal?.ballName;
    if (!ballName) return false;

    const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>('div[role="dialog"], [class*="modalRoot"]')
    );
    if (!dialogs.length) return false;

    for (const dialog of dialogs) {
        if (!isCatchModalDialog(dialog)) continue;

        const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(
            'input[type="text"], textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="submit"]):not([type="button"])'
        );
        if (!input) continue;

        if (dialog.querySelector('input[type="password"], input[type="search"]')) continue;

        if (input.value === ballName && isSubmittingModal) return true;

        logger.info(`Auto-filling catch modal with "${ballName}"`);
        showToast(`Auto-filling: ${ballName}...`, Toasts.Type.MESSAGE);

        input.focus();
        setNativeInputValue(input, ballName);

        clearAwaitingModal();

        if (lastIdentifiedSpawn && lastIdentifiedSpawn.messageId === pendingModal.messageId) {
            lastIdentifiedSpawn.submitted = true;
        }

        if (settings.store.autoCatch || settings.store.autoFillModal) {
            isSubmittingModal = true;
            setTimeout(() => { isSubmittingModal = false; }, 3000);

            const doSubmit = () => {
                const currentBtn = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(b => {
                    const bText = (b.textContent ?? "").trim().toLowerCase();
                    return bText === "submit" || bText.includes("submit") || bText.includes("catch") || bText.includes("claim");
                });

                if (currentBtn) {
                    const btnKey = Object.keys(currentBtn).find(k => k.startsWith("__reactProps$"));
                    const btnProps = btnKey ? (currentBtn as unknown as Record<string, unknown>)[btnKey] as { onClick?: (e: unknown) => void; } : undefined;
                    if (typeof btnProps?.onClick === "function") {
                        btnProps.onClick({
                            currentTarget: currentBtn,
                            target: currentBtn,
                            preventDefault() {},
                            stopPropagation() {}
                        });
                    } else {
                        currentBtn.click();
                    }
                    logger.info(`Auto-submitted catch modal with "${ballName}"`);
                    showToast(`Submitting: ${ballName}...`, Toasts.Type.MESSAGE);
                    return true;
                }

                const form = dialog.closest("form") ?? dialog.querySelector<HTMLFormElement>("form");
                if (form) {
                    if (typeof form.requestSubmit === "function") {
                        form.requestSubmit();
                    } else {
                        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
                    }
                    logger.info(`Auto-submitted catch modal form with "${ballName}"`);
                    showToast(`Submitting: ${ballName}...`, Toasts.Type.MESSAGE);
                    return true;
                }

                return false;
            };

            if (!doSubmit()) {
                setTimeout(doSubmit, 10);
                setTimeout(doSubmit, 40);
                setTimeout(doSubmit, 100);
            }
        }

        return true;
    }

    return false;
}

function startModalPolling(): void {
    if (modalPollTimer) return;
    let attempts = 0;
    modalPollTimer = setInterval(() => {
        attempts++;
        const filled = tryAutoFillModal();
        if (filled || attempts > 60 || !awaitingCatchModal || Date.now() > awaitingCatchModal.expiresAt) {
            if (modalPollTimer) {
                clearInterval(modalPollTimer);
                modalPollTimer = null;
            }
        }
    }, 50);
}

function startModalObserver(): void {
    if (modalObserver) return;
    modalObserver = new MutationObserver(mutations => {
        if (!(settings.store.autoCatch || settings.store.autoFillModal)) return;
        if (!awaitingCatchModal || Date.now() > awaitingCatchModal.expiresAt || isSubmittingModal) return;

        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType === 1) {
                    const el = node as HTMLElement;
                    if (
                        el.getAttribute("role") === "dialog" ||
                        el.querySelector?.('div[role="dialog"]') ||
                        el.className?.toString().includes("modal")
                    ) {
                        tryAutoFillModal();
                        return;
                    }
                }
            }
        }
    });

    modalObserver.observe(document.body, { childList: true, subtree: true });
}

function stopModalObserver(): void {
    modalObserver?.disconnect();
    modalObserver = null;
    if (modalPollTimer) {
        clearInterval(modalPollTimer);
        modalPollTimer = null;
    }
    if (submitResetTimer) {
        clearTimeout(submitResetTimer);
        submitResetTimer = null;
    }
    isSubmittingModal = false;
}

function onDocumentClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest("button");
    if (!btn) return;
    const btnText = (btn.textContent ?? "").toLowerCase();
    const btnAria = (btn.getAttribute("aria-label") ?? "").toLowerCase();
    if (!btnText.includes("catch") && !btnAria.includes("catch")) return;

    const ballName = getTargetBallName();
    if (ballName) {
        const currentChannelId = SelectedChannelStore?.getChannelId?.() ?? "";
        setAwaitingModal(currentChannelId, "", ballName, 30000);
    }
}

async function executeCatch(message: Message): Promise<void> {
    const button = findCatchButton(message.components as unknown as unknown[]);
    if (!button || button.disabled) return;

    if (!canCatchInChannel(message.channel_id)) {
        logger.info(`Cannot catch in channel ${message.channel_id} (missing permissions).`);
        return;
    }

    const pending = pendingSpawns.get(message.channel_id);
    if (!pending) return;

    setAwaitingModal(message.channel_id, message.id, pending.ballName, 30000);

    const guildId = ChannelStore.getChannel(message.channel_id)?.guild_id ?? null;

    if (typeof queueInteractionComponentCallback === "function") {
        try {
            await queueInteractionComponentCallback({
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
            return;
        } catch (error) {
            logger.warn("Interaction queue button catch failed, trying RestAPI fallback:", error);
        }
    }

    try {
        await RestAPI.post({
            url: "/interactions",
            body: {
                type: 3,
                nonce: SnowflakeUtils.fromTimestamp(Date.now()),
                guild_id: guildId,
                channel_id: message.channel_id,
                message_flags: message.flags ?? 0,
                message_id: message.id,
                application_id: message.applicationId ?? message.author?.id ?? BALLSDEX_BOT_ID,
                session_id: SessionStore?.getSessionId?.(),
                data: {
                    component_type: Number(button.type),
                    custom_id: String(button.custom_id)
                }
            }
        });
    } catch (err) {
        logger.warn("Failed to execute button interaction via RestAPI (keeping spawn data for manual catch):", err);
    }
}

async function submitCatchModal(modalPayload: Record<string, any>, ballName: string): Promise<boolean> {
    const textInput = findTextInput(modalPayload.components);
    if (!textInput) return false;

    const channel = ChannelStore.getChannel(modalPayload.channelId);
    const nonce = SnowflakeUtils.fromTimestamp(Date.now());
    const sessionId = SessionStore?.getSessionId?.();

    try {
        await RestAPI.post({
            url: "/interactions",
            body: {
                type: 5,
                application_id: modalPayload.application?.id ?? BALLSDEX_BOT_ID,
                channel_id: modalPayload.channelId,
                guild_id: channel?.guild_id ?? null,
                data: {
                    id: modalPayload.id,
                    custom_id: modalPayload.customId,
                    components: [
                        {
                            type: 1,
                            components: [
                                {
                                    type: 4,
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
        showToast(`Submitting: ${ballName}...`, Toasts.Type.MESSAGE);
        return true;
    } catch (err) {
        logger.error("Failed to submit modal interaction:", err);
        return false;
    }
}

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

function openBalldexContextMenu(event: React.MouseEvent) {
    const currentTarget = (settings.store.targetBot as string | undefined) ?? BALLSDEX_BOT_ID;
    const currentLabel = BOT_OPTIONS.find(o => o.value === currentTarget)?.label ?? "Ballsdex";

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
                <Menu.MenuItem
                    id="balldex-target-bot-submenu"
                    label={`Target: ${currentLabel}`}
                >
                    {BOT_OPTIONS.map(opt => (
                        <Menu.MenuRadioItem
                            id={`balldex-target-${opt.value}`}
                            key={String(opt.value)}
                            group="balldex-target-group"
                            label={opt.label}
                            checked={currentTarget === opt.value}
                            action={() => {
                                settings.store.targetBot = opt.value as any;
                                showToast(`Target bot set to: ${opt.label}`, Toasts.Type.MESSAGE);
                            }}
                        />
                    ))}
                </Menu.MenuItem>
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

export default definePlugin({
    id: "Balldex",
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

    start() {
        void loadCatches();
        if (!SettingsPlugin.customEntries.some(e => e.key === SETTINGS_KEY)) {
            SettingsPlugin.customEntries.push({
                key: SETTINGS_KEY,
                title: "Ballsdex",
                Component: require("./components/BalldexPanel").default,
                Icon: BalldexIcon
            });
        }
        document.addEventListener("click", onDocumentClick, true);
    },

    stop() {
        for (const id of activeTimeouts) clearTimeout(id);
        activeTimeouts.clear();
        pendingSpawns.clear();
        lastIdentifiedSpawn = null;
        clearAwaitingModal();
        stopModalObserver();
        document.removeEventListener("click", onDocumentClick, true);
        removeFromArray(SettingsPlugin.customEntries, e => e.key === SETTINGS_KEY || e.key === "balldex_snipes" || e.key === "balldex_identifier");
        blockedChannelToasts.clear();
    },

    flux: {
        async INTERACTION_MODAL_CREATE(modalPayload: any) {
            if (!settings.store.autoCatch && !settings.store.autoFillModal) return;
            if (isSubmittingModal) return;
            const appId = modalPayload.application?.id;
            const customIds = settings.store.customBotIds?.split(",").map(s => s.trim()).filter(Boolean) ?? [];
            const target = (settings.store.targetBot as string | undefined) ?? BALLSDEX_BOT_ID;
            if (target === "custom") {
                if (!customIds.includes(appId)) return;
            } else if (target === "all") {
                if (!KNOWN_DEX_BOT_IDS.has(appId) && !customIds.includes(appId)) return;
            } else if (appId !== target) return;

            const title = typeof modalPayload.title === "string" ? modalPayload.title.toLowerCase() : "";
            const customId = typeof modalPayload.customId === "string" ? modalPayload.customId.toLowerCase() : "";
            if (!title.includes("catch") && !title.includes("countryball") && !customId.includes("catch") && !customId.includes("ball")) return;

            const pendingSpawn = modalPayload.channelId ? pendingSpawns.get(modalPayload.channelId) : undefined;
            const pendingModal = awaitingCatchModal && Date.now() <= awaitingCatchModal.expiresAt
                && (!modalPayload.channelId || awaitingCatchModal.channelId === modalPayload.channelId)
                ? awaitingCatchModal
                : null;
            const ballName = pendingModal?.ballName ?? pendingSpawn?.ballName;
            const messageId = pendingModal?.messageId || pendingSpawn?.messageId;
            if (!ballName) return;
            if (modalPayload.channelId && !canCatchInChannel(modalPayload.channelId)) return;

            isSubmittingModal = true;
            if (submitResetTimer) clearTimeout(submitResetTimer);

            const submitted = await submitCatchModal(modalPayload, ballName);
            if (submitted) {
                clearAwaitingModal();
                if (lastIdentifiedSpawn && lastIdentifiedSpawn.messageId === messageId) {
                    lastIdentifiedSpawn.submitted = true;
                }
                submitResetTimer = setTimeout(() => {
                    isSubmittingModal = false;
                    submitResetTimer = null;
                }, 3000);
                return;
            }

            isSubmittingModal = false;
            setAwaitingModal(modalPayload.channelId ?? "", messageId ?? "", ballName, 30000);
            setTimeout(tryAutoFillModal, 20);
        },

        async MESSAGE_CREATE({ message, optimistic }: { message: Message; optimistic?: boolean }) {
            if (optimistic) return;
            if (!message?.channel_id || !message?.id) return;

            if (isBalldexSpawn(message)) {
                let matchedBallName: string | null = null;
                let matchRarity: number | undefined;
                let matchDist: number | undefined;

                const imageUrl = getSpawnImageUrl(message);
                if (imageUrl) {
                    try {
                        const res = await identifyBallFromUrl(imageUrl);
                        if (res) {
                            matchedBallName = res.name;
                            matchRarity = res.rarity;
                            matchDist = res.distance;
                            logger.info(`Identified spawn as ${matchedBallName} (distance: ${matchDist}, rarity: #${matchRarity})`);
                            showToast(`Ballsdex: Identified ${matchedBallName}!`, Toasts.Type.SUCCESS);
                        } else {
                            logger.warn("Could not identify countryball from image URL:", imageUrl);
                            showToast("Ballsdex: Spawn appeared (could not match artwork)", Toasts.Type.MESSAGE);
                        }
                    } catch (err) {
                        logger.error("Error identifying spawn image:", err);
                    }
                }

                if (matchedBallName) {
                    const spawnData = {
                        ballName: matchedBallName,
                        channelId: message.channel_id,
                        messageId: message.id,
                        timestamp: Date.now()
                    };
                    pendingSpawns.set(message.channel_id, spawnData);
                    lastIdentifiedSpawn = spawnData;

                    if (settings.store.copyNameToClipboard) {
                        void copyWithToast(matchedBallName, `Ballsdex: Copied ${matchedBallName} to clipboard!`);
                    }

                    tryAutoFillModal();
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

                if (settings.store.autoCatch && canCatchInChannel(message.channel_id)) {
                    const delay = settings.store.autoCatchDelay ?? 0;
                    if (delay <= 50) {
                        void executeCatch(message);
                    } else {
                        const randomJitter = Math.random() * Math.min(delay * 0.2, 100);
                        const timeoutId = setTimeout(() => {
                            activeTimeouts.delete(timeoutId);
                            void executeCatch(message);
                        }, delay + randomJitter);
                        activeTimeouts.add(timeoutId);
                    }
                }
            }

            const catchResult = parseBalldexCatchResult(message);
            if (catchResult) {
                const currentUserId = UserStore.getCurrentUser()?.id;
                const isMe = catchResult.userId === currentUserId;

                if (catchResult.success) {
                    pendingSpawns.delete(message.channel_id);
                    if (awaitingCatchModal?.channelId === message.channel_id) {
                        clearAwaitingModal();
                    }
                    if (lastIdentifiedSpawn?.channelId === message.channel_id) {
                        lastIdentifiedSpawn = null;
                    }

                    if (isMe) {
                        const channel = ChannelStore.getChannel(message.channel_id);
                        const guild = channel?.guild_id ? GuildStore.getGuild(channel.guild_id) : null;
                        const matchedRarity = BALLS_DATA.find(b => b.name.toLowerCase() === catchResult.ballName.toLowerCase())?.rarity;

                        addCatch({
                            ballName: catchResult.ballName,
                            isShiny: catchResult.isShiny,
                            isSpecial: catchResult.isSpecial,
                            cardStats: catchResult.cardStats,
                            rarity: matchedRarity,
                            channelId: message.channel_id,
                            messageId: message.id,
                            guildId: channel?.guild_id ?? null,
                            channelName: channel?.name ?? "unknown",
                            guildName: guild?.name ?? null
                        });

                        showToast(`You caught ${catchResult.ballName}!`, Toasts.Type.SUCCESS);
                        if (catchResult.isShiny && settings.store.notifyShiny) {
                            showNotification({
                                title: "Shiny Countryball!",
                                body: `You caught a shiny ${catchResult.ballName}!`
                            });
                        }
                    } else if (catchResult.isShiny && settings.store.notifyShiny) {
                        showNotification({
                            title: "Shiny Countryball Caught",
                            body: `Someone caught a shiny ${catchResult.ballName}!`
                        });
                    } else if (catchResult.isSpecial && settings.store.notifyRare) {
                        showNotification({
                            title: "Special Countryball Caught",
                            body: `Someone caught a special ${catchResult.ballName}!`
                        });
                    }
                } else {
                    if (isMe) {
                        showToast(`Catch failed: ${catchResult.reason}`, Toasts.Type.FAILURE);
                        logger.warn(`Ballsdex catch failed for user: ${catchResult.reason}`);
                        pendingSpawns.delete(message.channel_id);
                        if (awaitingCatchModal?.channelId === message.channel_id) {
                            clearAwaitingModal();
                        }
                        if (lastIdentifiedSpawn?.channelId === message.channel_id) {
                            lastIdentifiedSpawn = null;
                        }
                    } else if (
                        catchResult.reason.toLowerCase().includes("caught already") ||
                        catchResult.reason.toLowerCase().includes("already been caught") ||
                        catchResult.reason.toLowerCase().includes("already caught") ||
                        catchResult.reason.toLowerCase().includes("i was already caught")
                    ) {
                        pendingSpawns.delete(message.channel_id);
                        if (awaitingCatchModal?.channelId === message.channel_id) {
                            clearAwaitingModal();
                        }
                        if (lastIdentifiedSpawn?.channelId === message.channel_id) {
                            lastIdentifiedSpawn = null;
                        }
                    }
                }
            }
        }
    }
});

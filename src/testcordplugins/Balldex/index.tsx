/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { copyWithToast, insertTextIntoChatInputBox } from "@utils/discord";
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
    SelectedChannelStore,
    showToast,
    SnowflakeUtils,
    Toasts,
    UserStore
} from "@webpack/common";

import { BALLS_DATA } from "./ballsData";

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
        description: "Also track spawns from Dex bot clones when 'All Dex Bots' is selected.",
        default: true
    },
    customBotIds: {
        type: OptionType.STRING,
        description: "Additional bot IDs to track when 'Custom Bot ID' is selected (comma-separated).",
        default: ""
    }
});

// ─── Helpers ───────────────────────────────────────────────────────────────────

const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
const pendingSpawns = new Map<string, { ballName: string; messageId: string; timestamp: number; }>();

function isTrackedBot(author: User | undefined): boolean {
    if (!author?.bot) return false;

    const target = (settings.store.targetBot as string | undefined) ?? BALLSDEX_BOT_ID;

    // Single bot mode (selected from dropdown)
    if (target !== "all" && target !== "custom") {
        return author.id === target;
    }

    if (target === "custom") {
        const customIds = settings.store.customBotIds?.split(",").map(s => s.trim()).filter(Boolean);
        return Boolean(customIds?.includes(author.id));
    }

    // "All Dex Bots" mode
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

async function fetchAndDecodeImage(imageUrl: string): Promise<ImageData | null> {
    try {
        const res = await fetch(imageUrl);
        if (res.ok) {
            const blob = await res.blob();
            const bitmap = await createImageBitmap(blob);
            const canvas = document.createElement("canvas");
            canvas.width = 9;
            canvas.height = 8;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
                ctx.drawImage(bitmap, 0, 0, 9, 8);
                return ctx.getImageData(0, 0, 9, 8);
            }
        }
    } catch (e) {
        logger.warn("createImageBitmap failed, trying Image element fallback:", e);
    }

    try {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = imageUrl;
        await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error("Failed to load image"));
        });
        const canvas = document.createElement("canvas");
        canvas.width = 9;
        canvas.height = 8;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
            ctx.drawImage(img, 0, 0, 9, 8);
            return ctx.getImageData(0, 0, 9, 8);
        }
    } catch (err) {
        logger.error("Failed to decode image in renderer:", err);
    }

    return null;
}

function computeDHashFromImageData(imgData: ImageData): string {
    const { data } = imgData;
    const grid: number[][] = [];
    for (let y = 0; y < 8; y++) {
        const row: number[] = [];
        for (let x = 0; x < 9; x++) {
            const idx = (y * 9 + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const a = data[idx + 3] / 255;
            // Blend with white background (consistent with Ballsdex spawn cards)
            const gr = (r * a + 255 * (1 - a)) * 0.299 +
                       (g * a + 255 * (1 - a)) * 0.587 +
                       (b * a + 255 * (1 - a)) * 0.114;
            row.push(gr);
        }
        grid.push(row);
    }

    let hash = "";
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            hash += grid[y][x] > grid[y][x + 1] ? "1" : "0";
        }
    }

    let hex = "";
    for (let i = 0; i < hash.length; i += 4) {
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

function identifyBallFromImageData(imgData: ImageData): { name: string; rarity: number; distance: number; } | null {
    const hashHex = computeDHashFromImageData(imgData);
    const targetBin = hexToBin(hashHex);
    let bestMatch: { name: string; rarity: number; distance: number; } | null = null;
    let minDistance = Infinity;

    for (const ball of BALLS_DATA) {
        const ballBin = hexToBin(ball.hash);
        const dist = hammingDistance(targetBin, ballBin);
        if (dist < minDistance) {
            minDistance = dist;
            bestMatch = {
                name: ball.name,
                rarity: ball.rarity,
                distance: dist
            };
        }
    }

    return bestMatch;
}

async function identifyBallFromUrl(imageUrl: string): Promise<{ name: string; rarity?: number; distance?: number; } | null> {
    // 1. Direct in-renderer decode & match (fast, reliable, zero IPC dependencies)
    try {
        const imgData = await fetchAndDecodeImage(imageUrl);
        if (imgData) {
            const match = identifyBallFromImageData(imgData);
            const threshold = settings.store.identificationThreshold ?? 12;
            if (match && match.distance <= threshold) {
                logger.info(`Renderer matched: ${match.name} (distance: ${match.distance}, rarity: #${match.rarity})`);
                return match;
            }
            if (match) {
                logger.warn(`Closest match was ${match.name} (distance: ${match.distance} > threshold: ${threshold})`);
            }
        }
    } catch (err) {
        logger.error("Renderer image identification error:", err);
    }

    // 2. Native IPC fallback
    if (Native?.identifyBallFromUrl) {
        try {
            const res = await Native.identifyBallFromUrl(imageUrl);
            const threshold = settings.store.identificationThreshold ?? 12;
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

    // Force React value tracker to detect change
    const tracker = (element as unknown as { _valueTracker?: { setValue: (v: string) => void; }; })._valueTracker;
    if (tracker) {
        tracker.setValue("");
    }

    if (desc?.set) {
        desc.set.call(element, value);
    } else {
        element.value = value;
    }

    element.dispatchEvent(new Event("focus", { bubbles: true }));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    element.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
}

let modalObserver: MutationObserver | null = null;
let modalPollTimer: ReturnType<typeof setInterval> | null = null;

function tryAutoFillModal(): boolean {
    if (!settings.store.autoCatch && !settings.store.autoFillModal) return false;

    // Search for all modal dialog elements in the DOM
    const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>(
            'div[role="dialog"], [class*="modal_"], [class*="modalRoot"], [class*="root_"], [class*="focusLock_"]'
        )
    );
    if (!dialogs.length) return false;

    for (const dialog of dialogs) {
        // Find text input
        const input = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(
            'input[type="text"], textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="submit"]):not([type="button"])'
        );
        if (!input) continue;

        // Skip password inputs or unrelated settings modals
        if (dialog.querySelector('input[type="password"]')) continue;

        // Find the pending countryball name
        const currentChannelId = SelectedChannelStore?.getChannelId?.();
        let targetBallName: string | null = null;
        let matchedChannelId: string | null = null;

        if (currentChannelId && pendingSpawns.has(currentChannelId)) {
            targetBallName = pendingSpawns.get(currentChannelId)!.ballName;
            matchedChannelId = currentChannelId;
        } else {
            // Find the most recent pending spawn within 60 seconds
            const now = Date.now();
            let latestTime = 0;
            for (const [chId, p] of pendingSpawns.entries()) {
                if (now - p.timestamp < 60000 && p.timestamp > latestTime) {
                    latestTime = p.timestamp;
                    targetBallName = p.ballName;
                    matchedChannelId = chId;
                }
            }
        }

        if (!targetBallName) {
            continue;
        }

        // Avoid re-filling if already filled with this exact name
        if (input.value === targetBallName) continue;

        const ballName = targetBallName;
        logger.info(`Auto-filling catch modal with "${ballName}"`);
        showToast(`Auto-filling: ${ballName}...`, Toasts.Type.MESSAGE);

        // Focus & set value via native prototype setter so React state updates
        input.focus();
        setNativeInputValue(input, ballName);

        // Remove from pending spawns
        if (matchedChannelId) {
            pendingSpawns.delete(matchedChannelId);
        }

        // Auto submit if enabled
        if (settings.store.autoCatch || settings.store.autoFillModal) {
            let submitAttempts = 0;
            const submitInterval = setInterval(() => {
                submitAttempts++;
                const currentBtn = dialog.querySelector<HTMLButtonElement>("button[type='submit']")
                    ?? Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(b => {
                        const bText = (b.textContent ?? "").trim().toLowerCase();
                        return bText === "submit" || bText.includes("submit") || bText.includes("catch") || bText.includes("claim");
                    });

                if (currentBtn && !currentBtn.disabled) {
                    clearInterval(submitInterval);
                    currentBtn.click();
                    logger.info(`Auto-submitted catch modal with "${ballName}"`);
                    showToast(`Caught ${ballName}!`, Toasts.Type.SUCCESS);
                } else if (submitAttempts >= 12) {
                    clearInterval(submitInterval);
                    if (currentBtn) {
                        currentBtn.disabled = false;
                        currentBtn.click();
                    } else {
                        const form = dialog.querySelector<HTMLFormElement>("form");
                        if (form) {
                            if (typeof form.requestSubmit === "function") {
                                form.requestSubmit();
                            } else {
                                form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
                            }
                        }
                    }
                    logger.info(`Forced submission of catch modal with "${ballName}"`);
                    showToast(`Caught ${ballName}!`, Toasts.Type.SUCCESS);
                }
            }, 80);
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
        if (filled || attempts > 60) {
            if (modalPollTimer) {
                clearInterval(modalPollTimer);
                modalPollTimer = null;
            }
        }
    }, 50);
}

function setupModalObserver(): void {
    if (modalObserver) return;
    modalObserver = new MutationObserver(mutations => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType === 1) { // Node.ELEMENT_NODE
                    const el = node as HTMLElement;
                    if (
                        el.getAttribute("role") === "dialog" ||
                        el.querySelector('div[role="dialog"]') ||
                        el.className?.toString().includes("modal")
                    ) {
                        tryAutoFillModal();
                        startModalPolling();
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
}

async function executeCatch(message: Message): Promise<void> {
    const button = findCatchButton(message.components as unknown as unknown[]);
    if (!button || button.disabled) return;

    // Start polling immediately so the modal is captured the instant it mounts
    startModalPolling();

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
            logger.error("Failed to execute button interaction catch via queue:", error);
        }
    }

    // Direct REST API fallback for component button interaction
    try {
        await RestAPI.post({
            url: "/interactions",
            body: {
                type: 3, // MESSAGE_COMPONENT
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
        logger.error("Failed to execute button interaction via RestAPI:", err);
    }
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

    start() {
        setupModalObserver();
    },

    stop() {
        for (const id of activeTimeouts) clearTimeout(id);
        activeTimeouts.clear();
        pendingSpawns.clear();
        stopModalObserver();
    },

    flux: {
        INTERACTION_MODAL_CREATE(modalPayload: any) {
            if (!settings.store.autoCatch || !settings.store.autoFillModal) return;
            const appId = modalPayload.application?.id;
            if (appId !== BALLSDEX_BOT_ID && !KNOWN_DEX_BOT_IDS.has(appId)) return;

            // Only process catch modals (not trade, config, etc.)
            const title = typeof modalPayload.title === "string" ? modalPayload.title.toLowerCase() : "";
            const customId = typeof modalPayload.customId === "string" ? modalPayload.customId.toLowerCase() : "";
            if (!title.includes("catch") && !customId.includes("catch")) return;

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
                        void executeCatch(message);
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

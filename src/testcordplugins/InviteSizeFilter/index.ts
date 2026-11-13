/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Message } from "@vencord/discord-types";
import { FluxDispatcher, RestAPI } from "@webpack/common";

const logger = new Logger("InviteSizeFilter");

const settings = definePluginSettings({
    maxMembers: {
        type: OptionType.NUMBER,
        description: "Hide messages whose Discord invite leads to a server with at least this many members.",
        default: 1000
    },
    checkEmbeds: {
        type: OptionType.BOOLEAN,
        description: "Also check invite links inside embeds.",
        default: true
    }
});

const INVITE_REGEX = /(?:discord(?:app)?\.(?:com|gg)|discord\.me|dsc\.gg)\/(?:invite\/)?([a-zA-Z0-9-_]{2,})/gi;
const MAX_COUNTS_CACHE = 500;

/** code -> member count (undefined while unknown, null when it could not be resolved) */
const counts = new Map<string, number | null>();
const pending = new Set<string>();
const pendingMessages = new Map<string, Set<Message>>();
let pluginActive = false;

function cacheCount(code: string, value: number | null) {
    if (!counts.has(code) && counts.size >= MAX_COUNTS_CACHE) {
        const oldest = counts.keys().next().value;
        if (oldest !== undefined) counts.delete(oldest);
    }
    counts.set(code, value);
}

function extractCodes(text: string | null | undefined, out: Set<string>) {
    if (!text) return;
    for (const match of text.matchAll(INVITE_REGEX)) out.add(match[1]);
}

function collectCodes(message: Message): Set<string> {
    const codes = new Set<string>();
    extractCodes(message.content, codes);
    if (settings.store.checkEmbeds) {
        for (const embed of message.embeds ?? []) {
            extractCodes((embed as any).rawDescription, codes);
            extractCodes((embed as any).rawTitle, codes);
            extractCodes((embed as any).url, codes);
        }
    }
    return codes;
}

function fetchCount(code: string, message: Message) {
    if (!pluginActive) return;
    if (pending.has(code)) {
        pendingMessages.get(code)?.add(message);
        return;
    }
    pending.add(code);
    pendingMessages.set(code, new Set([message]));

    RestAPI.get({ url: `/invites/${code}?with_counts=true` })
        .then(({ body }) => {
            if (!pluginActive) return;
            const count = body?.approximate_member_count ?? body?.approximate_presence_count ?? null;
            cacheCount(code, typeof count === "number" ? count : null);
            recheck(code);
        })
        .catch(() => {
            if (!pluginActive) return;
            cacheCount(code, null);
            recheck(code);
        })
        .finally(() => {
            pending.delete(code);
        });
}

function recheck(code: string) {
    const count = counts.get(code);
    const msgs = pendingMessages.get(code);
    pendingMessages.delete(code);

    if (count == null || count < settings.store.maxMembers || !msgs) return;

    // Count is over the limit: re-emit each message so the commit patch blocks it.
    for (const message of msgs) {
        try {
            if (message?.blocked) continue;
            FluxDispatcher.dispatch({ type: "MESSAGE_UPDATE", message });
        } catch (e) {
            logger.error("Failed to re-evaluate message", e);
        }
    }
}

function shouldBlock(message: Message): boolean {
    const max = settings.store.maxMembers;
    if (!max || max <= 0) return false;

    const content = message.content ?? "";
    if (!/discord|dsc\.gg/i.test(content)) {
        // still check embeds if enabled
        if (!settings.store.checkEmbeds || !(message.embeds?.length)) return false;
    }

    for (const code of collectCodes(message)) {
        const count = counts.get(code);
        if (count == null) {
            if (!counts.has(code)) fetchCount(code, message);
            continue;
        }
        if (count >= max) return true;
    }
    return false;
}

export default definePlugin({
    id: "InviteSizeFilter",
    name: "InviteSizeFilter",
    description: "Hides messages containing Discord invites to servers above a member-count limit, so small/niche servers are easier to spot.",
    tags: ["Chat", "Utility", "Privacy"],
    authors: [TestcordDevs.x2b],
    settings,

    shouldBlock,

    start() {
        pluginActive = true;
    },

    stop() {
        pluginActive = false;
        counts.clear();
        pending.clear();
        pendingMessages.clear();
    },

    filterInvites(messageList: any) {
        return messageList.reset(messageList.map(
            (message: Message) => message.set("blocked", message.blocked || this.shouldBlock(message))
        ));
    },

    patches: [
        {
            find: "_channelMessages={}",
            predicate: () => settings.store.maxMembers > 0,
            replacement: {
                match: /static commit\((\i)\)\{/g,
                replace: "$&$1=$self.filterInvites($1);"
            }
        }
    ]
});

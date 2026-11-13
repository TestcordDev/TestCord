/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { Emoji as DiscordEmoji } from "@vencord/discord-types";
import { EmojiIntention } from "@vencord/discord-types/enums";
import { Button, EmojiStore, FluxDispatcher, Forms, IconUtils, Menu, React, RestAPI, ScrollerThin, showToast, TextArea, TextInput, Toasts, UserStore, useStateFromStores } from "@webpack/common";

import managedStyle from "./style.css?managed";

const logger = new Logger("AutoReact");

const cl = classNameFactory("vc-autoreact-");

type Emoji = { name: string; id: string | null; animated: boolean; };

interface UserReactRule {
    userId: string;
    username: string;
    reactions: Emoji[];
}

interface ContentRule {
    word: string;
    reactions: Emoji[];
}

interface ChannelRule {
    channelId: string;
    channelName: string;
    reactions: Emoji[];
}

const settings = definePluginSettings({
    rules: {
        type: OptionType.STRING,
        description: "User reaction rules (JSON format)",
        default: "[]",
    },
    isEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable AutoReact functionality",
        default: true,
    },
    contentRules: {
        type: OptionType.STRING,
        description: "Content word triggers. Format: word:emoji1,emoji2|word2:emoji3",
        default: "",
    },
    contentCaseSensitive: {
        type: OptionType.BOOLEAN,
        description: "Case sensitive word matching for content triggers",
        default: false,
    },
    channelRules: {
        type: OptionType.STRING,
        description: "Channel reaction rules (JSON format). Configure via the channel right-click menu.",
        default: "[]",
    },
    selfReactEnabled: {
        type: OptionType.BOOLEAN,
        description: "React to your own messages too. When off, your own messages are always skipped. Configure emojis with /selfreact.",
        default: false,
    },
    selfReactEmojis: {
        type: OptionType.STRING,
        description: "Emojis to react to your own messages with (JSON array). Set via /selfreact.",
        default: "[]",
    },
    selfReactTargetUserId: {
        type: OptionType.STRING,
        description: "When set, self-react applies to this user's messages instead of your own. Configure via the /selfreact user option. Empty = your own messages.",
        default: "",
    },
});

const SINGLE_CUSTOM_EMOJI_REGEX = /^<(a)?:(\w+):(\d+)>$/;
const CUSTOM_EMOJI_GLOBAL_REGEX = /<(a)?:(\w+):(\d+)>/g;
const UNICODE_EMOJI_ATOM = "(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation}|[^\\x00-\\x7F]\\uFE0F)";
const UNICODE_EMOJI_MOD = "(?:\\uFE0E|\\uFE0F|\\p{Emoji_Modifier}|[\\u{E0020}-\\u{E007F}])";
const UNICODE_EMOJI_TOKEN_REGEX = new RegExp(
    `^(?:[#*0-9]\\uFE0F?\\u20E3|[\\u{1F1E6}-\\u{1F1FF}]{2}|${UNICODE_EMOJI_ATOM}(?:${UNICODE_EMOJI_MOD}|\\u200D${UNICODE_EMOJI_ATOM})*)$`,
    "u"
);

let activeRunId = 0;
let rulesCache: { raw: string; parsed: UserReactRule[]; } | null = null;
let contentRulesCache: { raw: string; parsed: ContentRule[]; } | null = null;
let channelRulesCache: { raw: string; parsed: ChannelRule[]; } | null = null;
let selfReactEmojisCache: { raw: string; parsed: Emoji[]; } | null = null;

function emojiToString(emoji: { name: string; id: string | null; animated: boolean; }): string {
    if (emoji.id) {
        return `<${emoji.animated ? "a" : ""}:${emoji.name}:${emoji.id}>`;
    }
    return emoji.name;
}

function parseRules(rulesStr: string): UserReactRule[] {
    if (rulesCache?.raw === rulesStr) return rulesCache.parsed;
    try {
        const parsed = JSON.parse(rulesStr);
        const result = Array.isArray(parsed) ? parsed : [];
        rulesCache = { raw: rulesStr, parsed: result };
        return result;
    } catch {
        rulesCache = { raw: rulesStr, parsed: [] };
        return rulesCache.parsed;
    }
}

function saveRules(rules: UserReactRule[]) {
    const serialized = JSON.stringify(rules);
    rulesCache = { raw: serialized, parsed: rules };
    settings.store.rules = serialized;
}

function isUnicodeEmoji(token: string): boolean {
    return UNICODE_EMOJI_TOKEN_REGEX.test(token) && /\p{Emoji}/u.test(token);
}

function parseSingleEmoji(emojiStr: string): Emoji | null {
    const trimmed = emojiStr.trim();
    if (!trimmed) return null;
    const customMatch = trimmed.match(SINGLE_CUSTOM_EMOJI_REGEX);
    if (customMatch) {
        return { name: customMatch[2], id: customMatch[3], animated: customMatch[1] === "a" };
    }
    if (isUnicodeEmoji(trimmed)) {
        return { name: trimmed, id: null, animated: false };
    }
    return null;
}

// Parses a space-separated / pasted emoji string into emoji objects.
// Accepts custom <:name:id>/<a:name:id> tokens and unicode emoji (including keycap emojis like #️⃣).
function parseEmojiInput(input: string): Emoji[] {
    const emojis: Emoji[] = [];
    for (const match of input.matchAll(CUSTOM_EMOJI_GLOBAL_REGEX)) {
        emojis.push({ name: match[2], id: match[3], animated: match[1] === "a" });
    }
    const remaining = input.replace(CUSTOM_EMOJI_GLOBAL_REGEX, " ");
    const tokens = remaining.split(/\s+/).map(token => token.trim()).filter(Boolean);
    if (tokens.some(token => !isUnicodeEmoji(token))) return [];
    for (const token of tokens) {
        emojis.push({ name: token, id: null, animated: false });
    }
    return emojis;
}

function consumeCompleteModalEmojiInput(
    text: string,
    setInputValue: (value: string) => void,
    onEmoji: (emoji: Emoji) => void
) {
    setInputValue(text);
    const trimmed = text.trim();
    if (!trimmed) return;

    // Wait while the user is still typing a custom <:name:id> or :shortcode: token.
    const remainder = trimmed.replace(CUSTOM_EMOJI_GLOBAL_REGEX, " ").trim();
    if (remainder.includes("<") || remainder.startsWith(":")) return;

    const leftoverTokens = remainder ? remainder.split(/\s+/).filter(Boolean) : [];
    if (leftoverTokens.some(token => !isUnicodeEmoji(token))) return;

    const parsed = parseEmojiInput(trimmed);
    if (parsed.length === 0) return;

    for (const emoji of parsed) onEmoji(emoji);
    setInputValue("");
}

function parseContentRules(rulesStr: string): ContentRule[] {
    if (contentRulesCache?.raw === rulesStr) return contentRulesCache.parsed;
    if (!rulesStr?.trim()) {
        contentRulesCache = { raw: rulesStr, parsed: [] };
        return contentRulesCache.parsed;
    }
    const rules: ContentRule[] = [];
    for (const part of rulesStr.split("|")) {
        const colonIndex = part.indexOf(":");
        if (colonIndex === -1) continue;
        const word = part.substring(0, colonIndex).trim();
        const emojiPart = part.substring(colonIndex + 1).trim();
        if (!word || !emojiPart) continue;
        const reactions = emojiPart.split(",").map(parseSingleEmoji).filter((e): e is Emoji => e !== null);
        if (reactions.length > 0) rules.push({ word, reactions });
    }
    contentRulesCache = { raw: rulesStr, parsed: rules };
    return rules;
}

function parseChannelRules(rulesStr: string): ChannelRule[] {
    if (channelRulesCache?.raw === rulesStr) return channelRulesCache.parsed;
    try {
        const parsed = JSON.parse(rulesStr);
        const result = Array.isArray(parsed) ? parsed : [];
        channelRulesCache = { raw: rulesStr, parsed: result };
        return result;
    } catch {
        channelRulesCache = { raw: rulesStr, parsed: [] };
        return channelRulesCache.parsed;
    }
}

function saveChannelRules(rules: ChannelRule[]) {
    const serialized = JSON.stringify(rules);
    channelRulesCache = { raw: serialized, parsed: rules };
    settings.store.channelRules = serialized;
}

function parseSelfReactEmojis(emojisStr: string): Emoji[] {
    if (selfReactEmojisCache?.raw === emojisStr) return selfReactEmojisCache.parsed;
    try {
        const parsed = JSON.parse(emojisStr);
        const result = Array.isArray(parsed) ? parsed : [];
        selfReactEmojisCache = { raw: emojisStr, parsed: result };
        return result;
    } catch {
        selfReactEmojisCache = { raw: emojisStr, parsed: [] };
        return selfReactEmojisCache.parsed;
    }
}

async function addReactionsSequentially(
    channelId: string,
    messageId: string,
    reactions: Emoji[],
    runId: number
) {
    for (const emoji of reactions) {
        if (runId !== activeRunId || !settings.store.isEnabled) return;
        try {
            const delay = Math.floor(Math.random() * 2000) + 1;
            await sleep(delay);
            if (runId !== activeRunId || !settings.store.isEnabled) return;

            let emojiStr: string;
            if (emoji.id) {
                emojiStr = `${emoji.animated ? "a:" : ""}${emoji.name}:${emoji.id}`;
            } else {
                emojiStr = encodeURIComponent(emoji.name);
            }

            await RestAPI.put({
                url: `/channels/${channelId}/messages/${messageId}/reactions/${emojiStr}/@me`
            });
        } catch (e: any) {
            const status = e?.status ?? e?.httpStatus;
            if (status === 403 || status === 404) {
                break;
            }
            logger.error("Failed to add reaction:", e);
        }
    }
}

function handleMessageCreate(data: any) {
    if (!data || data.optimistic) return;
    const { message } = data;
    if (!message) return;

    if (!settings.store.isEnabled) return;

    const channelId = message.channel_id;
    const messageId = message.id;
    const authorId = message.author?.id;
    if (!channelId || !messageId || !authorId) return;

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId) return;

    const isOwnMessage = authorId === currentUserId;
    const collected: Emoji[] = [];

    // Self-react: react to your own messages, or to a configured target user's messages.
    if (settings.store.selfReactEnabled) {
        const target = settings.store.selfReactTargetUserId?.trim();
        const matchesSelfReact = target ? authorId === target : isOwnMessage;
        if (matchesSelfReact) {
            collected.push(...parseSelfReactEmojis(settings.store.selfReactEmojis));
        }
    }

    if (!isOwnMessage) {
        // User rules: react to every message from a configured user.
        const userRule = parseRules(settings.store.rules).find(r => r.userId === authorId);
        if (userRule && userRule.reactions.length > 0) {
            collected.push(...userRule.reactions);
        }

        // Content rules: react when the message content matches a configured word.
        const content: string = message.content || "";
        if (content) {
            const caseSensitive = settings.store.contentCaseSensitive;
            const haystack = caseSensitive ? content : content.toLowerCase();
            for (const rule of parseContentRules(settings.store.contentRules)) {
                const needle = caseSensitive ? rule.word : rule.word.toLowerCase();
                if (haystack.includes(needle)) collected.push(...rule.reactions);
            }
        }

        // Channel rules: react to every message in a configured channel.
        const channelRule = parseChannelRules(settings.store.channelRules).find(r => r.channelId === channelId);
        if (channelRule && channelRule.reactions.length > 0) {
            collected.push(...channelRule.reactions);
        }
    }

    if (collected.length === 0) return;

    const uniqueReactions: Emoji[] = [];
    const seen = new Set<string>();
    for (const emoji of collected) {
        const key = `${emoji.id ?? ""}:${emoji.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueReactions.push(emoji);
    }

    if (uniqueReactions.length > 0) {
        void addReactionsSequentially(channelId, messageId, uniqueReactions, activeRunId);
    }
}

// Emoji Picker Modal Component
// Discord ships a few thousand unicode emoji and a custom emoji set per guild, so the
// grid is capped and the search box is the way into the long tail.
const GRID_LIMIT = 150;
const SEARCH_LIMIT = 60;

const cellStyle: React.CSSProperties = {
    width: "36px",
    height: "36px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "22px",
    cursor: "pointer",
    borderRadius: "6px"
};

function toRuleEmoji(emoji: DiscordEmoji): Emoji {
    return emoji.type === 1
        ? { name: emoji.name, id: emoji.id, animated: emoji.animated }
        : { name: emoji.name, id: null, animated: false };
}

function sameEmoji(a: Emoji, b: Emoji) {
    return a.name === b.name && a.id === b.id;
}

function toggleEmojiIn(list: Emoji[], emoji: Emoji): Emoji[] {
    return list.some(e => sameEmoji(e, emoji))
        ? list.filter(e => !sameEmoji(e, emoji))
        : [...list, emoji];
}

function EmojiPicker({ selected, onToggle }: { selected: Emoji[]; onToggle(emoji: Emoji): void; }) {
    const [query, setQuery] = React.useState("");
    const [limit, setLimit] = React.useState(GRID_LIMIT);

    // EmojiStore is the source of truth. GuildEmojis.usableEmojis covers boosted
    // (nitro) server emoji too; getUsableGuildEmoji() is per-guild only.
    const results = useStateFromStores(
        [EmojiStore],
        () => {
            const custom = Object.values(EmojiStore.getGuilds()).flatMap(guild => guild.usableEmojis);
            const all = [...custom, ...EmojiStore.getDisambiguatedEmojiContext().getDisambiguatedEmoji()];
            const trimmed = query.trim();
            return trimmed
                ? EmojiStore.getSearchResultsOrder(all, trimmed, SEARCH_LIMIT, EmojiIntention.REACTION)
                : all;
        },
        [query]
    );

    const visible = results.length > limit ? results.slice(0, limit) : results;
    const remaining = results.length - visible.length;

    return (
        <div>
            <TextInput
                value={query}
                onChange={text => {
                    setQuery(text);
                    setLimit(GRID_LIMIT);
                }}
                placeholder="Search all Discord emoji"
                style={{ marginBottom: "8px" }}
            />
            <ScrollerThin fade className={cl("emojiGrid")}>
                {visible.map((emoji, i) => {
                    const ruleEmoji = toRuleEmoji(emoji);
                    const picked = selected.some(e => sameEmoji(e, ruleEmoji));
                    return (
                        <button
                            key={emoji.type === 1 ? emoji.id : `${emoji.name}:${i}`}
                            type="button"
                            title={`:${emoji.name}:`}
                            onClick={() => onToggle(ruleEmoji)}
                            style={{
                                ...cellStyle,
                                background: picked ? "var(--brand-experiment)" : "transparent",
                                border: `1px solid ${picked ? "var(--brand-experiment)" : "transparent"}`
                            }}
                        >
                            {emoji.type === 1
                                ? <img src={IconUtils.getEmojiURL({ id: emoji.id, animated: emoji.animated, size: 32 })} alt={emoji.name} width={32} height={32} />
                                : emoji.surrogates}
                        </button>
                    );
                })}
            </ScrollerThin>
            {remaining > 0 ? (
                <div className={cl("loadMore")}>
                    <Forms.FormText style={{ color: "var(--text-muted)" }}>
                        Showing {visible.length} of {results.length}
                    </Forms.FormText>
                    <Button
                        size={Button.Sizes.SMALL}
                        color={Button.Colors.TRANSPARENT}
                        look={Button.Looks.LINK}
                        onClick={() => setLimit(l => l + GRID_LIMIT)}
                    >
                        Load more
                    </Button>
                </div>
            ) : (
                <Forms.FormText style={{ marginTop: "6px", color: "var(--text-muted)" }}>
                    {results.length} emoji shown. Search to narrow it down.
                </Forms.FormText>
            )}
        </div>
    );
}

function EmojiPickerModal(props: any) {
    const [selectedEmojis, setSelectedEmojis] = React.useState<{ name: string; id: string | null; animated: boolean; }[]>([]);
    const [inputValue, setInputValue] = React.useState("");

    const { userId, username, onClose, transitionState } = props;

    const rules = parseRules(settings.store.rules);
    const existingRule = rules.find(r => r.userId === userId);

    React.useEffect(() => {
        if (existingRule) {
            setSelectedEmojis([...existingRule.reactions]);
        }
    }, []);

    const removeEmoji = (index: number) => {
        setSelectedEmojis(selectedEmojis.filter((_, i) => i !== index));
    };

    const saveRule = () => {
        const rules = [...parseRules(settings.store.rules)];
        const existingIndex = rules.findIndex(r => r.userId === userId);

        if (selectedEmojis.length === 0) {
            if (existingIndex !== -1) {
                rules.splice(existingIndex, 1);
            }
        } else {
            const newRule: UserReactRule = {
                userId,
                username,
                reactions: selectedEmojis
            };

            if (existingIndex !== -1) {
                rules[existingIndex] = newRule;
            } else {
                rules.push(newRule);
            }
        }

        saveRules(rules);
        showToast(`AutoReact rule ${selectedEmojis.length === 0 ? "removed" : "saved"} for ${username}`, Toasts.Type.SUCCESS);
        onClose();
    };

    const addEmoji = (emoji: { name: string; id: string | null; animated: boolean; }) => {
        setSelectedEmojis(prev => prev.some(e => e.name === emoji.name && e.id === emoji.id) ? prev : [...prev, emoji]);
    };

    const toggleEmoji = (emoji: Emoji) => setSelectedEmojis(prev => toggleEmojiIn(prev, emoji));

    return (
        <ModalRoot {...props} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Forms.FormTitle tag="h4">AutoReact: {username}</Forms.FormTitle>
                <ModalCloseButton onClick={onClose} />
            </ModalHeader>
            <ModalContent>
                <Forms.FormText style={{ marginBottom: "12px", color: "var(--text-muted)" }}>
                    Select emojis to auto-react to every message from this user
                </Forms.FormText>

                {/* Selected Emojis Display */}
                <div style={{
                    padding: "12px",
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    marginBottom: "16px",
                    minHeight: "50px",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                    alignItems: "center"
                }}>
                    {selectedEmojis.length === 0 && (
                        <Forms.FormText style={{ color: "var(--text-muted)" }}>No emojis selected</Forms.FormText>
                    )}
                    {selectedEmojis.map((emoji, i) => (
                        <div
                            key={i}
                            style={{
                                position: "relative",
                                cursor: "pointer",
                            }}
                            onClick={() => removeEmoji(i)}
                            title="Click to remove"
                        >
                            {emoji.id
                                ? <img
                                    src={`https://cdn.discordapp.com/emojis/${emoji.id}.${emoji.animated ? "gif" : "png"}?size=32`}
                                    alt={emoji.name}
                                    style={{ width: "32px", height: "32px" }}
                                />
                                : <span style={{ fontSize: "28px" }}>{emoji.name}</span>
                            }
                            <div style={{
                                position: "absolute",
                                top: "-4px",
                                right: "-4px",
                                background: "var(--red-400)",
                                borderRadius: "50%",
                                width: "14px",
                                height: "14px",
                                fontSize: "10px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                color: "white"
                            }}>×</div>
                        </div>
                    ))}
                </div>

                {/* Emoji Input */}
                <div style={{ marginBottom: "16px" }}>
                    <Forms.FormText style={{ marginBottom: "8px" }}>Paste or pick emojis:</Forms.FormText>
                    <TextInput
                        value={inputValue}
                        onChange={text => consumeCompleteModalEmojiInput(text, setInputValue, addEmoji)}
                        placeholder="Paste emoji or <:name:id> here"
                    />
                    <div style={{ marginTop: "12px" }}>
                        <Forms.FormText style={{ marginBottom: "8px" }}>Or browse every emoji:</Forms.FormText>
                        <EmojiPicker selected={selectedEmojis} onToggle={toggleEmoji} />
                    </div>
                </div>
            </ModalContent>
            <ModalFooter>
                <Button
                    color={selectedEmojis.length > 0 ? Button.Colors.GREEN : Button.Colors.RED}
                    onClick={saveRule}
                    style={{ margin: "0 0 0 8px" }}
                >
                    {selectedEmojis.length > 0 ? "Save Rule" : "Remove Rule"}
                </Button>
                <Button
                    color={Button.Colors.TRANSPARENT}
                    look={Button.Looks.LINK}
                    onClick={onClose}
                >
                    Cancel
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

// Context Menu Component for User React
function UserContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props: any) => {
        const user = props?.user;
        if (!user || user.id === UserStore.getCurrentUser()?.id) return;

        const rules = parseRules(settings.store.rules);
        const hasRule = rules.some(r => r.userId === user.id);

        const openEmojiPicker = () => {
            openModal(modalProps => (
                <EmojiPickerModal
                    {...modalProps}
                    userId={user.id}
                    username={user.globalName || user.username}
                />
            ));
        };

        children.splice(-1, 0, (
            <Menu.MenuGroup>
                <Menu.MenuItem
                    id="userreact-toggle"
                    label={hasRule ? "Edit AutoReact" : "AutoReact"}
                    action={openEmojiPicker}
                />
            </Menu.MenuGroup>
        ));
    };
}

// Emoji Picker Modal for AutoReact Channel
function ChannelEmojiPickerModal(props: any) {
    const { channelId, channelName, onClose } = props;
    const [selectedEmojis, setSelectedEmojis] = React.useState<Emoji[]>([]);
    const [inputValue, setInputValue] = React.useState("");

    React.useEffect(() => {
        const existing = parseChannelRules(settings.store.channelRules).find(r => r.channelId === channelId);
        if (existing) setSelectedEmojis([...existing.reactions]);
    }, []);

    const addEmoji = (emoji: Emoji) => {
        setSelectedEmojis(prev => prev.some(e => e.name === emoji.name && e.id === emoji.id) ? prev : [...prev, emoji]);
    };

    const toggleEmoji = (emoji: Emoji) => setSelectedEmojis(prev => toggleEmojiIn(prev, emoji));

    const save = () => {
        const rules = [...parseChannelRules(settings.store.channelRules)];
        const idx = rules.findIndex(r => r.channelId === channelId);

        if (selectedEmojis.length === 0) {
            if (idx !== -1) rules.splice(idx, 1);
        } else {
            const rule: ChannelRule = { channelId, channelName, reactions: selectedEmojis };
            if (idx !== -1) rules[idx] = rule;
            else rules.push(rule);
        }

        saveChannelRules(rules);
        showToast(`AutoReact Channel ${selectedEmojis.length === 0 ? "removed for" : "saved for"} #${channelName}`, Toasts.Type.SUCCESS);
        onClose();
    };

    return (
        <ModalRoot {...props} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Forms.FormTitle tag="h4">AutoReact Channel: #{channelName}</Forms.FormTitle>
                <ModalCloseButton onClick={onClose} />
            </ModalHeader>
            <ModalContent>
                <Forms.FormText style={{ marginBottom: "12px", color: "var(--text-muted)" }}>
                    Select emojis to auto-react to every new message in this channel
                </Forms.FormText>

                <div style={{
                    padding: "12px",
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    marginBottom: "16px",
                    minHeight: "50px",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                    alignItems: "center"
                }}>
                    {selectedEmojis.length === 0 && (
                        <Forms.FormText style={{ color: "var(--text-muted)" }}>No emojis selected</Forms.FormText>
                    )}
                    {selectedEmojis.map((emoji, i) => (
                        <div
                            key={i}
                            style={{ position: "relative", cursor: "pointer" }}
                            onClick={() => setSelectedEmojis(selectedEmojis.filter((_, idx) => idx !== i))}
                            title="Click to remove"
                        >
                            {emoji.id
                                ? <img
                                    src={`https://cdn.discordapp.com/emojis/${emoji.id}.${emoji.animated ? "gif" : "png"}?size=32`}
                                    alt={emoji.name}
                                    style={{ width: "32px", height: "32px" }}
                                />
                                : <span style={{ fontSize: "28px" }}>{emoji.name}</span>
                            }
                            <div style={{
                                position: "absolute",
                                top: "-4px",
                                right: "-4px",
                                background: "var(--red-400)",
                                borderRadius: "50%",
                                width: "14px",
                                height: "14px",
                                fontSize: "10px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                color: "white"
                            }}>×</div>
                        </div>
                    ))}
                </div>

                <div style={{ marginBottom: "16px" }}>
                    <Forms.FormText style={{ marginBottom: "8px" }}>Paste or pick emojis:</Forms.FormText>
                    <TextInput
                        value={inputValue}
                        onChange={text => consumeCompleteModalEmojiInput(text, setInputValue, addEmoji)}
                        placeholder="Paste emoji or <:name:id> here"
                    />
                    <div style={{ marginTop: "12px" }}>
                        <Forms.FormText style={{ marginBottom: "8px" }}>Or browse every emoji:</Forms.FormText>
                        <EmojiPicker selected={selectedEmojis} onToggle={toggleEmoji} />
                    </div>
                </div>
            </ModalContent>
            <ModalFooter>
                <Button
                    color={selectedEmojis.length > 0 ? Button.Colors.GREEN : Button.Colors.RED}
                    onClick={save}
                    style={{ margin: "0 0 0 8px" }}
                >
                    {selectedEmojis.length > 0 ? "Save Rule" : "Remove Rule"}
                </Button>
                <Button
                    color={Button.Colors.TRANSPARENT}
                    look={Button.Looks.LINK}
                    onClick={onClose}
                >
                    Cancel
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

// Context Menu Component for AutoReact Channel
function ChannelContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props: any) => {
        const channel = props?.channel;
        if (!channel) return;

        const rules = parseChannelRules(settings.store.channelRules);
        const hasRule = rules.some(r => r.channelId === channel.id);

        children.splice(-1, 0, (
            <Menu.MenuGroup>
                <Menu.MenuItem
                    id="userreact-channel-toggle"
                    label={hasRule ? "Edit AutoReact Channel" : "AutoReact Channel"}
                    action={() => openModal(modalProps => (
                        <ChannelEmojiPickerModal
                            {...modalProps}
                            channelId={channel.id}
                            channelName={channel.name || channel.id}
                        />
                    ))}
                />
            </Menu.MenuGroup>
        ));
    };
}

// Settings Panel Component
function ContentRulesSection() {
    const [text, setText] = React.useState(settings.store.contentRules || "");
    const rules = parseContentRules(text);

    return (
        <div style={{ marginTop: "24px" }}>
            <Forms.FormTitle tag="h5" style={{ marginBottom: "8px" }}>Content Triggers</Forms.FormTitle>
            <Forms.FormText style={{ marginBottom: "8px", color: "var(--text-muted)", fontSize: "12px" }}>
                React when a message contains a word. Format: <code style={{ background: "var(--background-secondary)", padding: "2px 4px", borderRadius: "3px" }}>word:emoji1,emoji2|word2:emoji3</code>
            </Forms.FormText>
            <TextArea
                style={{ marginBottom: "12px", minHeight: "80px", fontFamily: "monospace" }}
                value={text}
                onChange={(value: string) => {
                    setText(value);
                    settings.store.contentRules = value;
                }}
                placeholder="happy:😀,🔥|ok:👌"
            />
            {rules.length > 0 && (
                <div>
                    {rules.map((rule, i) => (
                        <div key={i} style={{
                            padding: "8px",
                            background: "var(--background-secondary)",
                            borderRadius: "4px",
                            marginBottom: "4px"
                        }}>
                            <Forms.FormText style={{ fontWeight: 600 }}>
                                Trigger: "{rule.word}" → {rule.reactions.map(emojiToString).join(" ")}
                            </Forms.FormText>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

function SettingsPanel() {
    const [, forceUpdate] = React.useReducer((x: number) => x + 1, 0);
    const rules = parseRules(settings.store.rules);

    return (
        <div>
            <Forms.FormTitle tag="h5" style={{ marginBottom: "12px" }}>AutoReact Rules</Forms.FormTitle>
            <Forms.FormText style={{ marginBottom: "8px", color: "var(--text-muted)" }}>
                Right-click on a user and select "AutoReact" to add or edit rules
            </Forms.FormText>
            <Forms.FormText style={{ marginBottom: "16px", color: "var(--text-muted)" }}>
                Currently configured for <strong>{rules.length} {rules.length === 1 ? "user" : "users"}</strong>
            </Forms.FormText>

            {rules.length > 0 ? (
                <div style={{
                    padding: "12px",
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    marginBottom: "16px"
                }}>
                    {rules.map((rule, i) => (
                        <div key={i} style={{
                            padding: "8px",
                            marginBottom: "8px",
                            background: "var(--background-tertiary)",
                            borderRadius: "4px",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center"
                        }}>
                            <div>
                                <Forms.FormText style={{ fontWeight: 600 }}>
                                    {rule.username}
                                </Forms.FormText>
                                <Forms.FormText style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                                    {rule.reactions.map(emojiToString).join(" ")}
                                </Forms.FormText>
                            </div>
                            <Button
                                color={Button.Colors.RED}
                                size={Button.Sizes.SMALL}
                                onClick={() => {
                                    const newRules = [...parseRules(settings.store.rules)];
                                    newRules.splice(i, 1);
                                    saveRules(newRules);
                                    forceUpdate();
                                    showToast("Rule removed", Toasts.Type.SUCCESS);
                                }}
                            >
                                Remove
                            </Button>
                        </div>
                    ))}
                </div>
            ) : (
                <Forms.FormText style={{
                    marginBottom: "16px",
                    color: "var(--text-muted)",
                    padding: "16px",
                    background: "var(--background-secondary)",
                    borderRadius: "8px",
                    textAlign: "center"
                }}>
                    No rules configured. Right-click on a user to add one!
                </Forms.FormText>
            )}
            <ContentRulesSection />
        </div>
    );
}

export default definePlugin({
    id: "AutoReact",
    name: "AutoReact",
    description: "Automatically react to messages from specific users, every message in chosen channels, or messages containing trigger words. Also supports self-react and a /selfreact command.",
    tags: ["Reactions", "Utility"],
    authors: [TestcordDevs.x2b],
    dependencies: ["CommandsAPI"],
    managedStyle,
    settings,
    settingsAboutComponent: SettingsPanel,

    contextMenus: {
        "user-context": UserContextMenuPatch(),
        "channel-context": ChannelContextMenuPatch(),
    },

    commands: [
        {
            name: "selfreact",
            description: "Toggle reacting to your own messages and set the emojis to use",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "state",
                    description: "Turn self-react on or off",
                    required: false,
                    type: ApplicationCommandOptionType.STRING,
                    choices: [
                        { label: "On", name: "on", value: "on" },
                        { label: "Off", name: "off", value: "off" },
                    ],
                },
                {
                    name: "emojis",
                    description: "Emojis to react with (space-separated, unicode or <:name:id>)",
                    required: false,
                    type: ApplicationCommandOptionType.STRING,
                },
                {
                    name: "user",
                    description: "Target user (leave empty for your own messages)",
                    required: false,
                    type: ApplicationCommandOptionType.USER,
                },
            ],
            execute: (args, ctx) => {
                const state = findOption<string>(args, "state", "");
                const emojisStr = findOption<string>(args, "emojis", "");
                const targetUserId = findOption<string>(args, "user", "");

                if (state === "off") {
                    settings.store.selfReactEnabled = false;
                    sendBotMessage(ctx.channel.id, { content: "Self-react **disabled**. Your own messages will be skipped." });
                    return;
                }

                if (emojisStr.trim()) {
                    const emojis = parseEmojiInput(emojisStr);
                    if (emojis.length === 0) {
                        sendBotMessage(ctx.channel.id, { content: "No valid emojis found. Provide unicode or `<:name:id>` emojis." });
                        return;
                    }
                    settings.store.selfReactEmojis = JSON.stringify(emojis);
                }

                if (targetUserId) {
                    settings.store.selfReactTargetUserId = targetUserId;
                }

                if (state === "on" || emojisStr.trim()) {
                    const stored = parseSelfReactEmojis(settings.store.selfReactEmojis);
                    if (stored.length === 0) {
                        sendBotMessage(ctx.channel.id, { content: "No emojis set. Provide emojis like `/selfreact emojis:😀 👍`." });
                        return;
                    }
                    settings.store.selfReactEnabled = true;
                    const targetLabel = settings.store.selfReactTargetUserId ? `<@${settings.store.selfReactTargetUserId}>` : "your own messages";
                    sendBotMessage(ctx.channel.id, {
                        content: `Self-react **enabled**.\nTarget: ${targetLabel}\nEmojis: ${stored.map(emojiToString).join(" ")}`
                    });
                    return;
                }

                const stored = parseSelfReactEmojis(settings.store.selfReactEmojis);
                const targetLabel = settings.store.selfReactTargetUserId ? `<@${settings.store.selfReactTargetUserId}>` : "your own messages";
                sendBotMessage(ctx.channel.id, {
                    content: `Self-react is **${settings.store.selfReactEnabled ? "enabled" : "disabled"}**.\nTarget: ${targetLabel}\nEmojis: ${stored.length > 0 ? stored.map(emojiToString).join(" ") : "None set"}`
                });
            },
        },
    ],

    start() {
        activeRunId++;
        FluxDispatcher.subscribe("MESSAGE_CREATE", handleMessageCreate);
    },

    stop() {
        activeRunId++;
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", handleMessageCreate);
    }
});

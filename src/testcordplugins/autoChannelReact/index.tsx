/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { Button, FluxDispatcher, Forms, Menu, React, RestAPI, showToast, TextInput, Toasts, UserStore } from "@webpack/common";

interface ChannelReactRule {
    channelId: string;
    channelName: string;
    reactions: { name: string; id: string | null; animated: boolean; }[];
}

const settings = definePluginSettings({
    rules: {
        type: OptionType.STRING,
        description: "Channel reaction rules (JSON format)",
        default: "[]",
    },
});

// Cached parsed rules — avoids JSON.parse on every MESSAGE_CREATE.
// Invalidated whenever saveRules() runs or settings.store.rules changes externally.
let rulesCache: ChannelReactRule[] | null = null;
let rulesCacheKey: string | null = null;

function parseRules(): ChannelReactRule[] {
    const raw = settings.store.rules;
    if (rulesCache && rulesCacheKey === raw) return rulesCache;
    try {
        const parsed = JSON.parse(raw);
        rulesCache = Array.isArray(parsed) ? parsed : [];
    } catch {
        rulesCache = [];
    }
    rulesCacheKey = raw;
    return rulesCache;
}

function saveRules(rules: ChannelReactRule[]) {
    const serialized = JSON.stringify(rules);
    settings.store.rules = serialized;
    rulesCache = rules;
    rulesCacheKey = serialized;
}

// Tracks in-flight reaction-delay timeouts so stop() can cancel them.
const pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();
let active = false;
let currentRunId = 0;
let reactionChain: Promise<void> = Promise.resolve();

const CUSTOM_EMOJI_RE = /^<(a)?:(\w+):(\d+)>$/;
const UNICODE_EMOJI_ATOM = "(?:\\p{Extended_Pictographic}|\\p{Emoji_Presentation}|\\p{Emoji}\\uFE0F)";
const UNICODE_EMOJI_MOD = "(?:\\uFE0E|\\uFE0F|\\p{Emoji_Modifier}|[\\u{E0020}-\\u{E007F}])";
const UNICODE_EMOJI_RE = new RegExp(
    `^(?:[#*0-9]\\uFE0F?\\u20E3|[\\u{1F1E6}-\\u{1F1FF}]{2}|${UNICODE_EMOJI_ATOM}(?:${UNICODE_EMOJI_MOD}|\\u200D${UNICODE_EMOJI_ATOM})*)$`,
    "u"
);

function parseEmojiInput(raw: string): { name: string; id: string | null; animated: boolean; } | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const customMatch = trimmed.match(CUSTOM_EMOJI_RE);
    if (customMatch) {
        return {
            name: customMatch[2],
            id: customMatch[3],
            animated: customMatch[1] === "a",
        };
    }
    if (UNICODE_EMOJI_RE.test(trimmed)) {
        return { name: trimmed, id: null, animated: false };
    }
    return null;
}

function sleepWithCancel(ms: number, runId: number): Promise<boolean> {
    return new Promise(resolve => {
        if (!active || runId !== currentRunId) {
            resolve(false);
            return;
        }
        const t = setTimeout(() => {
            pendingTimeouts.delete(t);
            resolve(active && runId === currentRunId);
        }, ms);
        pendingTimeouts.add(t);
    });
}

async function addReactions(channelId: string, messageId: string, reactions: ChannelReactRule["reactions"], runId: number) {
    for (const emoji of reactions) {
        if (!active || runId !== currentRunId) return;

        const ok = await sleepWithCancel(Math.floor(Math.random() * 1750) + 250, runId);
        if (!ok) return;

        const emojiStr = emoji.id
            ? `${emoji.animated ? "a:" : ""}${emoji.name}:${emoji.id}`
            : encodeURIComponent(emoji.name);

        let abortMessage = false;
        for (let attempt = 0; attempt < 3; attempt++) {
            if (!active || runId !== currentRunId) return;
            try {
                await RestAPI.put({ url: `/channels/${channelId}/messages/${messageId}/reactions/${emojiStr}/@me` });
                break;
            } catch (e: any) {
                const status = e?.status ?? e?.httpStatus;
                if (status === 403 || status === 404) {
                    abortMessage = true;
                    break;
                }
                if (status === 429 && attempt < 2) {
                    const retryAfterSec = Number(e?.body?.retry_after);
                    const waitMs = (Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 1000) + 150;
                    if (!(await sleepWithCancel(waitMs, runId))) return;
                    continue;
                }
                console.error("[AutoChannelReact]", e);
                break;
            }
        }
        if (abortMessage) break;
    }
}

function handleMessageCreate(data: any) {
    if (!data || data.optimistic) return;
    const { message } = data;
    if (!message?.id || !message?.channel_id) return;
    if (((message.flags ?? 0) & 64) !== 0) return;

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!currentUserId || message.author?.id === currentUserId) return;

    const rules = parseRules();
    const rule = rules.find(r => r.channelId === message.channel_id);
    if (!rule || rule.reactions.length === 0) return;

    const runId = currentRunId;
    const reactionsSnapshot = [...rule.reactions];
    reactionChain = reactionChain
        .then(() => addReactions(message.channel_id, message.id, reactionsSnapshot, runId))
        .catch(() => {});
}

function EmojiPickerModal(props: any) {
    const { channelId, channelName, onClose } = props;
    const [selectedEmojis, setSelectedEmojis] = React.useState<{ name: string; id: string | null; animated: boolean; }[]>([]);
    const [inputValue, setInputValue] = React.useState("");

    React.useEffect(() => {
        const existing = parseRules().find(r => r.channelId === channelId);
        if (existing) setSelectedEmojis([...existing.reactions]);
    }, []);

    const addEmoji = (emoji: { name: string; id: string | null; animated: boolean; }) => {
        setSelectedEmojis(prev =>
            prev.some(e => e.name === emoji.name && e.id === emoji.id)
                ? prev
                : [...prev, emoji]
        );
    };

    const commitInputEmoji = () => {
        const parsed = parseEmojiInput(inputValue);
        if (!parsed) {
            if (inputValue.trim()) {
                showToast("Enter a single emoji or complete <:name:id>", Toasts.Type.FAILURE);
            }
            return;
        }
        addEmoji(parsed);
        setInputValue("");
    };

    const save = () => {
        const rules = parseRules();
        const idx = rules.findIndex(r => r.channelId === channelId);

        if (selectedEmojis.length === 0) {
            if (idx !== -1) rules.splice(idx, 1);
        } else {
            const rule: ChannelReactRule = { channelId, channelName, reactions: selectedEmojis };
            if (idx !== -1) rules[idx] = rule;
            else rules.push(rule);
        }

        saveRules(rules);
        showToast(`AutoChannelReact ${selectedEmojis.length === 0 ? "removed for" : "saved for"} #${channelName}`, Toasts.Type.SUCCESS);
        onClose();
    };

    return (
        <ModalRoot {...props} size={ModalSize.DYNAMIC}>
            <ModalHeader>
                <Forms.FormTitle tag="h4">AutoChannelReact: #{channelName}</Forms.FormTitle>
                <ModalCloseButton onClick={onClose} />
            </ModalHeader>
            <ModalContent>
                <Forms.FormText style={{ marginBottom: "12px", color: "var(--text-muted)" }}>
                    Select emojis to auto-react to every new message in this channel
                </Forms.FormText>

                <div style={{
                    padding: "12px", background: "var(--background-secondary)", borderRadius: "8px",
                    marginBottom: "16px", minHeight: "50px", display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center"
                }}>
                    {selectedEmojis.length === 0 && (
                        <Forms.FormText style={{ color: "var(--text-muted)" }}>No emojis selected</Forms.FormText>
                    )}
                    {selectedEmojis.map((emoji, i) => (
                        <div key={i} style={{ position: "relative", cursor: "pointer" }}
                            onClick={() => setSelectedEmojis(selectedEmojis.filter((_, idx) => idx !== i))}
                            title="Click to remove">
                            {emoji.id
                                ? <img src={`https://cdn.discordapp.com/emojis/${emoji.id}.${emoji.animated ? "gif" : "png"}?size=32`}
                                    alt={emoji.name} style={{ width: "32px", height: "32px" }} />
                                : <span style={{ fontSize: "28px" }}>{emoji.name}</span>}
                            <div style={{
                                position: "absolute", top: "-4px", right: "-4px", background: "var(--red-400)",
                                borderRadius: "50%", width: "14px", height: "14px", fontSize: "10px",
                                display: "flex", alignItems: "center", justifyContent: "center", color: "white"
                            }}>×</div>
                        </div>
                    ))}
                </div>

                <div style={{ marginBottom: "16px" }}>
                    <Forms.FormText style={{ marginBottom: "8px" }}>Paste or pick emojis:</Forms.FormText>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                        <div style={{ flex: 1 }}>
                            <TextInput
                                value={inputValue}
                                onChange={setInputValue}
                                onKeyDown={(e: React.KeyboardEvent) => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        commitInputEmoji();
                                    }
                                }}
                                placeholder="Paste emoji or <:name:id> and press Enter or Add"
                            />
                        </div>
                        <Button
                            size={Button.Sizes.SMALL}
                            color={Button.Colors.BRAND}
                            disabled={!parseEmojiInput(inputValue)}
                            onClick={commitInputEmoji}
                        >
                            Add
                        </Button>
                    </div>
                    <div style={{ marginTop: "8px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        {["👍", "❤️", "😂", "🔥", "👀", "💯", "🎉", "😎", "👌", "💪", "🙌", "✨"].map(emoji => (
                            <button key={emoji} type="button"
                                onClick={() => addEmoji({ name: emoji, id: null, animated: false })}
                                style={{ fontSize: "20px", padding: "4px 8px", cursor: "pointer", background: "var(--background-secondary)", border: "none", borderRadius: "4px" }}>
                                {emoji}
                            </button>
                        ))}
                    </div>
                </div>
            </ModalContent>
            <ModalFooter>
                <Button color={selectedEmojis.length > 0 ? Button.Colors.GREEN : Button.Colors.RED} onClick={save}>
                    {selectedEmojis.length > 0 ? "Save Rule" : "Remove Rule"}
                </Button>
                <Button color={Button.Colors.TRANSPARENT} look={Button.Looks.LINK} onClick={onClose}>Cancel</Button>
            </ModalFooter>
        </ModalRoot>
    );
}

function ChannelContextMenuPatch(): NavContextMenuPatchCallback {
    return (children, props: any) => {
        const channel = props?.channel;
        if (!channel) return;

        const rules = parseRules();
        const hasRule = rules.some(r => r.channelId === channel.id);

        children.splice(-1, 0, (
            <Menu.MenuGroup>
                <Menu.MenuItem
                    id="autochannelreact"
                    label={hasRule ? "Edit AutoReact" : "AutoReact Every Msg"}
                    action={() => openModal(modalProps => (
                        <EmojiPickerModal {...modalProps} channelId={channel.id} channelName={channel.name || channel.id} />
                    ))}
                />
            </Menu.MenuGroup>
        ));
    };
}

function SettingsAbout() {
    return <Forms.FormText>Right-click a channel and select AutoReact Every Msg to configure its reactions.</Forms.FormText>;
}

export default definePlugin({
    id: "AutoChannelReact",
    name: "AutoChannelReact",
    description: "Autoreact to every new message in specific channels with chosen emojis via rclick context menu",
    tags: ["Reactions", "Utility"],
    authors: [TestcordDevs.x2b],
    settings,
    settingsAboutComponent: SettingsAbout,

    contextMenus: {
        "channel-context": ChannelContextMenuPatch(),
    },

    start() {
        currentRunId++;
        active = true;
        reactionChain = Promise.resolve();
        FluxDispatcher.subscribe("MESSAGE_CREATE", handleMessageCreate);
    },

    stop() {
        currentRunId++;
        active = false;
        reactionChain = Promise.resolve();
        FluxDispatcher.unsubscribe("MESSAGE_CREATE", handleMessageCreate);
        for (const t of pendingTimeouts) clearTimeout(t);
        pendingTimeouts.clear();
        rulesCache = null;
        rulesCacheKey = null;
    }
});

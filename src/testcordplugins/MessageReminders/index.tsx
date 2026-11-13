/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { get, set } from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { Flex } from "@components/Flex";
import { TestcordDevs } from "@utils/constants";
import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { Message, RenderModalProps } from "@vencord/discord-types";
import { Button, ChannelStore, Menu, MessageActions, React, showToast, Text } from "@webpack/common";

const KEY = "Testcord_Reminders";
const MAX_TIMEOUT_MS = 2_147_483_647;

interface Reminder {
    id: string;
    messageId: string;
    channelId: string;
    author: string;
    content: string;
    remindAt: number;
}

let reminders: Reminder[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let active = false;
let runGeneration = 0;
let saveChain: Promise<void> = Promise.resolve();

function save(): Promise<void> {
    const snapshot = [...reminders];
    saveChain = saveChain.then(() => set(KEY, snapshot)).catch(err => {
        console.error("[MessageReminders] Failed to save reminders:", err);
    });
    return saveChain;
}

function clearTimer() {
    if (timer !== null) {
        clearTimeout(timer);
        timer = null;
    }
}

function scheduleNext() {
    clearTimer();
    if (!active || reminders.length === 0) return;

    let earliest = Infinity;
    for (const r of reminders) {
        if (r.remindAt < earliest) earliest = r.remindAt;
    }
    if (!Number.isFinite(earliest)) return;

    const delay = Math.min(Math.max(0, earliest - Date.now()), MAX_TIMEOUT_MS);
    timer = setTimeout(() => {
        timer = null;
        void checkDue();
    }, delay);
}

function atHour(hour: number, dayOffset = 0) {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    return d.getTime() + dayOffset * 86_400_000;
}

const PRESETS: { label: string; at: () => number; }[] = [
    { label: "In 30 minutes", at: () => Date.now() + 30 * 60_000 },
    { label: "In 1 hour", at: () => Date.now() + 60 * 60_000 },
    { label: "In 3 hours", at: () => Date.now() + 3 * 60 * 60_000 },
    { label: "This evening", at: () => atHour(18) > Date.now() ? atHour(18) : atHour(18, 1) },
    { label: "Tomorrow morning", at: () => atHour(9, 1) }
];

async function addReminder(msg: Message, remindAt: number) {
    reminders = [...reminders, {
        id: `${msg.id}-${remindAt}`,
        messageId: msg.id,
        channelId: msg.channel_id,
        author: msg.author?.username ?? "Unknown",
        content: (msg.content || "").slice(0, 140),
        remindAt
    }];
    scheduleNext();
    await save();
    showToast(`Reminder set for ${new Date(remindAt).toLocaleString()}.`, "success");
}

function fire(r: Reminder) {
    showNotification({
        title: `Reminder: message from ${r.author}`,
        body: r.content || "Jump to the message you saved.",
        onClick: () => MessageActions.jumpToMessage({ channelId: r.channelId, messageId: r.messageId, flash: true })
    });
}

async function checkDue() {
    if (!active) return;
    const now = Date.now();
    const due = reminders.filter(r => r.remindAt <= now);
    if (due.length > 0) {
        reminders = reminders.filter(r => r.remindAt > now);
        await save();
        if (!active) return;
        due.forEach(fire);
    }
    scheduleNext();
}

async function initReminders(gen: number) {
    try {
        const stored = (await get<Reminder[]>(KEY)) ?? [];
        if (!active || gen !== runGeneration) return;
        if (reminders.length > 0) {
            const existingIds = new Set(reminders.map(r => r.id));
            reminders = [...stored.filter(r => !existingIds.has(r.id)), ...reminders];
        } else {
            reminders = stored;
        }
        await checkDue();
    } catch (err) {
        console.error("[MessageReminders] Failed to initialize reminders:", err);
    }
}

function RemindersModal({ rootProps }: { rootProps: RenderModalProps; }) {
    const [list, setList] = React.useState<Reminder[]>([...reminders].sort((a, b) => a.remindAt - b.remindAt));

    async function cancel(id: string) {
        reminders = reminders.filter(r => r.id !== id);
        scheduleNext();
        setList([...reminders].sort((a, b) => a.remindAt - b.remindAt));
        await save();
    }

    return (
        <ModalRoot {...rootProps} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Flex style={{ alignItems: "center", width: "100%" }}>
                    <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>Reminders ({list.length})</Text>
                    <ModalCloseButton onClick={rootProps.onClose} />
                </Flex>
            </ModalHeader>
            <ModalContent>
                {list.length === 0
                    ? <Text variant="text-md/normal" style={{ padding: "16px 0" }}>No reminders yet. Right-click a message and choose Remind me.</Text>
                    : list.map(r => (
                        <Flex key={r.id} style={{ padding: "8px 0", alignItems: "center", gap: 8 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <Text variant="text-sm/semibold">{new Date(r.remindAt).toLocaleString()}</Text>
                                <Text variant="text-sm/normal" style={{ opacity: 0.75, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {r.author}: {r.content || "(no text)"}
                                </Text>
                            </div>
                            <Button size={Button.Sizes.SMALL} onClick={() => {
                                MessageActions.jumpToMessage({ channelId: r.channelId, messageId: r.messageId, flash: true });
                                rootProps.onClose();
                            }}>Jump</Button>
                            <Button size={Button.Sizes.SMALL} color={Button.Colors.RED} onClick={() => cancel(r.id)}>Cancel</Button>
                        </Flex>
                    ))}
            </ModalContent>
        </ModalRoot>
    );
}

export default definePlugin({
    id: "MessageReminders",
    name: "MessageReminders",
    description: "Right-click a message to be reminded about it later. A notification brings you right back to it.",
    authors: [TestcordDevs.sirphantom89],
    tags: ["Utility", "Chat"],
    dependencies: ["ContextMenuAPI"],

    contextMenus: {
        "message"(children, { message }: { message: Message; }) {
            if (!message?.id || !ChannelStore.getChannel(message.channel_id)) return;
            const group = findGroupChildrenByChildId("pin", children) ?? children;
            group.push(
                <Menu.MenuItem id="tc-remind" label="Remind me">
                    {PRESETS.map(p => (
                        <Menu.MenuItem
                            key={p.label}
                            id={"tc-remind-" + p.label}
                            label={p.label}
                            action={() => addReminder(message, p.at())}
                        />
                    ))}
                </Menu.MenuItem>
            );
        }
    },

    toolboxActions: {
        "Open Reminders"() {
            openModal(props => <RemindersModal rootProps={props} />);
        }
    },

    start() {
        active = true;
        const gen = ++runGeneration;
        void initReminders(gen);
    },

    stop() {
        active = false;
        runGeneration++;
        clearTimer();
        reminders = [];
    }
});

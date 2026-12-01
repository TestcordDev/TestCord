/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, sendBotMessage } from "@api/Commands";
import { showNotification } from "@api/Notifications";
import { disableStyle, enableStyle } from "@api/Styles";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu, UserStore } from "@webpack/common";

import { bootCore, onMessageCreate, shutdownCore } from "./core";
import { addButton, removeButton } from "./HeaderButton";
import { openManager } from "./modal";
import { addLock, clearLocks, removeLock, settings } from "./settings";
import { setArmed } from "./state";
import managedStyle from "./style.css?managed";

const nameOf = (id: string) => {
    const u: any = UserStore.getUser(id);
    return u ? (u.globalName || u.username) : id;
};

export default definePlugin({
    id: "uwulock",
    name: "uwulock",
    description: "Automatically replaces messages from selected users with an UwU version (EN/RU) sent via a webhook matching their name and avatar, then deletes the original.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,

    flux: {
        MESSAGE_CREATE: onMessageCreate
    },

    contextMenus: {
        "user-context"(children: any[], { user, guildId }: any) {
            if (!user) return;
            const locked = !!settings.store.locked[user.id];
            children.push(
                <Menu.MenuSeparator />,
                <Menu.MenuItem id="uwulock" label={locked ? "uwulock ✓" : "uwulock"}>
                    {locked
                        ? <Menu.MenuItem id="uwulock-off" label="Disable" color="danger" action={() => removeLock(user.id)} />
                        : <Menu.MenuItem id="uwulock-on" label="Enable Everywhere" action={() => addLock(user.id)} />}
                    {guildId && <Menu.MenuItem id="uwulock-guild" label="Enable in This Server Only" action={() => addLock(user.id, guildId)} />}
                    <Menu.MenuItem id="uwulock-manager" label="Manager…" action={openManager} />
                </Menu.MenuItem>
            );
        }
    },

    commands: [{
        name: "uwulock",
        description: "Manage uwulock",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            {
                name: "action", description: "Action", type: ApplicationCommandOptionType.STRING, required: true,
                choices: [
                    { name: "add", value: "add", label: "add - enable for user" },
                    { name: "remove", value: "remove", label: "remove - disable for user" },
                    { name: "list", value: "list", label: "list - show locked users" },
                    { name: "clear", value: "clear", label: "clear - unlock everyone" },
                    { name: "manager", value: "manager", label: "manager - open manager" }
                ]
            },
            { name: "user", description: "Target user", type: ApplicationCommandOptionType.USER, required: false }
        ],
        execute(args: any[], ctx: any) {
            const action = args.find(a => a.name === "action")?.value;
            const userId = args.find(a => a.name === "user")?.value as string | undefined;
            const reply = (content: string) => sendBotMessage(ctx.channel.id, { content });

            switch (action) {
                case "add":
                    if (!userId) return reply("Please specify a user.");
                    addLock(userId);
                    return reply(`uwulock enabled for **${nameOf(userId)}**.`);
                case "remove":
                    if (!userId) return reply("Please specify a user.");
                    removeLock(userId);
                    return reply(`uwulock disabled for **${nameOf(userId)}**.`);
                case "list": {
                    const ids = Object.keys(settings.store.locked);
                    return reply(ids.length ? ids.map(id => `• ${nameOf(id)} (${id})`).join("\n") : "No users are currently locked.");
                }
                case "clear":
                    clearLocks();
                    return reply("Cleared uwulock for everyone.");
                case "manager":
                    openManager();
                    return;
            }
        }
    }],

    start() {
        bootCore();
        enableStyle(managedStyle);
        addButton();

        const n = Object.keys(settings.store.locked).length;
        if (!settings.store.enabled) return setArmed(false);
        if (!n || !settings.store.confirmOnStart) return setArmed(true);

        // Multiple clients may be open -> do not arm silently
        setArmed(false);
        showNotification({
            title: "uwulock",
            body: `Locked for ${n} user${n === 1 ? "" : "s"}. Click to activate in THIS client.`,
            permanent: true,
            noPersist: true,
            onClick: () => setArmed(true)
        } as any);
    },

    stop() {
        setArmed(false);
        shutdownCore();
        removeButton();
        disableStyle(managedStyle);
    }
});

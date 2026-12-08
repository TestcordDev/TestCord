/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, User } from "@vencord/discord-types";
import { ChannelStore, Menu, SelectedChannelStore, UserStore } from "@webpack/common";

import { BackendOptions } from "./backend";
import { startChatView, stopChatView } from "./ChatView";
import { configureController, initStore, isAccountCurrent, pump, purgeExpired, stopController } from "./controller";
import { deleteDueInvitations, handleReceipt, isReceipt, recordPublishedInvitation } from "./invitations";
import { openSendInvitation } from "./invitationUi";
import { InviteCard, restoreInvitationPayloads } from "./InviteCard";
import { openManager } from "./ManagerModal";

const settings = definePluginSettings({
    simplexName: { type: OptionType.STRING, description: "Display name for your dedicated provider profiles.", default: "Testcord user", isValid: (value: string) => !!value.trim() && value.length <= 64 && !/[\r\n\0]/.test(value) },
    defaultProvider: { type: OptionType.SELECT, description: "Preferred provider when multiple providers are shared.", options: [{ label: "Cwtch", value: "cwtch", default: true }, { label: "SimpleX", value: "simplex" }] },
    invitationTtlMinutes: { type: OptionType.NUMBER, description: "Invitation lifetime in minutes, or 0 for no expiry.", default: 1440, isValid: (value: number) => Number.isInteger(value) && value >= 0 && value <= 525600 },
    autoDeleteHours: { type: OptionType.NUMBER, description: "Delete your Discord invitations after this many hours, or 0 to keep them. Runs while Testcord is open.", default: 0, isValid: (value: number) => Number.isFinite(value) && value >= 0 && value <= 8760 },
    localRetentionHours: { type: OptionType.NUMBER, description: "Hide private messages locally after this many hours, or 0 to keep them visible. Does not erase provider or peer history.", default: 0, isValid: (value: number) => Number.isFinite(value) && value >= 0 && value <= 8760 },
    pollSeconds: { type: OptionType.NUMBER, description: "Interval for checking active provider events in seconds.", default: 5, isValid: (value: number) => Number.isFinite(value) && value >= 2 && value <= 300 },
    notifications: { type: OptionType.BOOLEAN, description: "Notify about private messages without showing their contents.", default: true },
    manager: { type: OptionType.COMPONENT, component: () => <button type="button" className="e2ee-settings-button" onClick={() => openManager(backendOptions())}>Manage private chat providers</button> },
});
function backendOptions(): BackendOptions {
    return { pythonPath: "python3", simplexBinary: "libsimplex.so", simplexName: settings.store.simplexName, cwtchLibrary: "/usr/lib/cwtch/libCwtch.so", torPath: "tor" };
}
function LockIcon() {
    return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden><path fill="currentColor" d="M7 10V7a5 5 0 0 1 10 0v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1Zm2 0h6V7a3 3 0 0 0-6 0v3Z" /></svg>;
}
let running = false;
let epoch = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function schedule(ticket: number) {
    if (!running || ticket !== epoch) return;
    timer = setTimeout(async () => {
        if (!running || ticket !== epoch) return;
        if (!isAccountCurrent()) { stopChatView(); stopController(); }
        else {
            try { purgeExpired(); await deleteDueInvitations(); await pump(); }
            catch { /* provider status and explicit retries surface failures in the manager */ }
        }
        schedule(ticket);
    }, settings.store.pollSeconds * 1000);
}
async function rebind() {
    if (!running || isAccountCurrent()) return;
    stopChatView(); stopController();
    await initStore();
    if (running) startChatView();
}
function recipientItem(user: User, channelId: string) {
    return <Menu.MenuItem key={user.id} id={`e2ee-invite-${user.id}`} label={user.globalName || user.username} action={() => openSendInvitation(channelId, "dm", user.id)} />;
}
export default definePlugin({
    id: "e2eePrivateChat",
    name: "E2EEPrivateChat",
    description: "Private external E2EE conversations with headless SimpleX and Cwtch. Discord carries invitations only.",
    authors: [TestcordDevs.x2b],
    settings,
    dependencies: ["MessageAccessoriesAPI", "HeaderBarAPI", "ContextMenuAPI", "CommandsAPI"],
    async start() {
        if (!IS_DISCORD_DESKTOP) return;
        running = true; const ticket = ++epoch;
        configureController(() => ({ invitationTtlMinutes: settings.store.invitationTtlMinutes, autoDeleteHours: settings.store.autoDeleteHours, localRetentionHours: settings.store.localRetentionHours, defaultProvider: settings.store.defaultProvider, notifications: settings.store.notifications }));
        await initStore();
        if (!running || ticket !== epoch) return;
        startChatView(); schedule(ticket);
    },
    stop() {
        running = false; epoch++; if (timer) clearTimeout(timer); timer = undefined;
        stopChatView(); restoreInvitationPayloads(); stopController();
    },
    flux: {
        CONNECTION_OPEN() { void rebind(); },
        CURRENT_USER_UPDATE() { void rebind(); },
        LOGOUT() { stopChatView(); stopController(); },
        MESSAGE_CREATE({ message, optimistic }: { message: Message; optimistic?: boolean; }) {
            if (optimistic || !running || !message?.content) return;
            if (isReceipt(message.content.trim())) void handleReceipt(message).catch(() => {});
            else if (message.content.trim().startsWith("e2einv:")) void recordPublishedInvitation(message).catch(() => {});
        },
    },
    shouldRenderMessageAccessory(props: Record<string, unknown>) {
        if (!IS_DISCORD_DESKTOP) return false;
        const content = (props.message as Message | undefined)?.content;
        return typeof content === "string" && content.trimStart().startsWith("e2einv:");
    },
    renderMessageAccessory(props: Record<string, unknown>) {
        if (!IS_DISCORD_DESKTOP) return null;
        const message = props.message as Message | undefined;
        return message?.content?.trim().startsWith("e2einv:") ? <InviteCard message={message} /> : null;
    },
    contextMenus: {
        "user-context"(children, { user }: { user?: User; }) {
            const me = UserStore.getCurrentUser();
            if (!IS_DISCORD_DESKTOP || !user || user.bot || !me || user.id === me.id) return;
            const selected = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
            const channelId = selected?.isPrivate() && selected.recipients.includes(user.id) ? selected.id : ChannelStore.getDMFromUserId(user.id);
            if (channelId) children.push(<Menu.MenuItem id="e2ee-invite-user" label="Invite to external private chat" action={() => openSendInvitation(channelId, "dm", user.id)} />);
        },
        "channel-context"(children, { channel }: { channel?: { id: string; guild_id?: string | null; type: number; recipients: string[]; }; }) {
            if (!IS_DISCORD_DESKTOP || !channel) return;
            if (channel.guild_id) children.push(<Menu.MenuItem id="e2ee-invite-server" label="Offer external private chat" action={() => openSendInvitation(channel.id, "server", channel.guild_id!)} />);
            else if ([1, 3].includes(channel.type)) children.push(<Menu.MenuItem id="e2ee-invite-recipient" label="Invite to external private chat">{channel.recipients.map(id => UserStore.getUser(id)).filter(Boolean).map(user => recipientItem(user, channel.id))}</Menu.MenuItem>);
        },
    },
    headerBarButton: { icon: LockIcon, render: () => IS_DISCORD_DESKTOP ? <HeaderBarButton icon={LockIcon} tooltip="Private chat providers" onClick={() => openManager(backendOptions())} /> : null },
    toolboxActions: { "Private chat providers"() { if (IS_DISCORD_DESKTOP) openManager(backendOptions()); } },
    commands: [{ name: "e2ee", description: "Manage external private chat providers", execute() { if (IS_DISCORD_DESKTOP) openManager(backendOptions()); } }],
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { Menu, SelectedChannelStore } from "@webpack/common";

import { isDataLoaded, isLocked, isPasswordProtected, lockChannel } from "../data";
import { isIdleLockEnabled, toggleIdleLock } from "../settings";
import { openAccessModal } from "./accessModal";
import { openLockModal } from "./lockModal";
import { openUnlockModal } from "./unlockModal";

export function createPasswordItem(channelId: string) {
    const protectedChat = isPasswordProtected(channelId);
    const locked = isLocked(channelId);
    return <Menu.MenuItem id="password-protect" label="Password Protect" disabled={!isDataLoaded()}>
        {!protectedChat && <Menu.MenuItem id="vc-password-protect-set" label="Set Password" action={() => openLockModal(channelId)} />}
        {protectedChat && <Menu.MenuItem id="vc-password-protect-access" label={locked ? "Unlock Chat" : "Lock Chat"} action={() => locked ? openAccessModal(channelId) : lockChannel(channelId)} />}
        {protectedChat && <Menu.MenuCheckboxItem id="vc-password-protect-idle" label="Lock this chat when idle" checked={isIdleLockEnabled(channelId)} action={() => toggleIdleLock(channelId)} />}
        {protectedChat && <Menu.MenuItem id="vc-password-protect-remove" label="Remove Protection…" color="danger" action={() => openUnlockModal(channelId)} />}
    </Menu.MenuItem>;
}

const channelContext: NavContextMenuPatchCallback = (children, props) => {
    const channelId = props.channel?.id;
    if (channelId) children.push(<Menu.MenuGroup key="password-protect-group">{createPasswordItem(channelId)}</Menu.MenuGroup>);
};
const userContext: NavContextMenuPatchCallback = (children, props) => {
    if (props.channel?.isDM?.()) channelContext(children, props);
};
const attachContext: NavContextMenuPatchCallback = (children, props) => {
    const channelId = props.channel?.id ?? SelectedChannelStore.getChannelId();
    if (!channelId || children.some(child => child?.props?.id === "password-protect")) return;
    children.push(createPasswordItem(channelId));
};

export const contextMenus = {
    "channel-attach": attachContext,
    "gdm-context": channelContext,
    "user-context": userContext,
    "channel-context": channelContext
};

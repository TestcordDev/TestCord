/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings, useSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { TestcordDevs } from "@utils/constants";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import type { Channel, User } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import {
    ChannelStore,
    Constants,
    Menu,
    PermissionsBits,
    PermissionStore,
    React,
    RestAPI,
    Toasts,
    UserStore
} from "@webpack/common";
import type { PropsWithChildren, SVGProps } from "react";

const HeaderBarIcon = findComponentByCodeLazy("iconClassName", "badge", '"aria-haspopup":');

interface BaseIconProps extends IconProps {
    viewBox: string;
}

interface IconProps extends SVGProps<SVGSVGElement> {
    className?: string;
    height?: string | number;
    width?: string | number;
}

function Icon({
    height = 24,
    width = 24,
    className,
    children,
    viewBox,
    ...svgProps
}: PropsWithChildren<BaseIconProps>) {
    return (
        <svg
            className={classes(className, "vc-icon")}
            role="img"
            width={width}
            height={height}
            viewBox={viewBox}
            {...svgProps}
        >
            {children}
        </svg>
    );
}

function FollowIcon(props: IconProps) {
    return (
        <Icon
            {...props}
            className={classes(props.className, "vc-follow-icon")}
            viewBox="0 -960 960 960"
        >
            <path
                fill="currentColor"
                d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Zm0-108q96-86 158-147.5t98-107q36-45.5 50-81t14-70.5q0-60-40-100t-100-40q-47 0-87 26.5T518-680h-76q-15-41-55-67.5T300-774q-60 0-100 40t-40 100q0 35 14 70.5t50 81q36 45.5 98 107T480-228Zm0-273Z"
            />
        </Icon>
    );
}

function UnfollowIcon(props: IconProps) {
    return (
        <Icon
            {...props}
            className={classes(props.className, "vc-unfollow-icon")}
            viewBox="0 -960 960 960"
        >
            <path
                fill="currentColor"
                d="m480-120-58-52q-101-91-167-157T150-447.5Q111-500 95.5-544T80-634q0-94 63-157t157-63q52 0 99 22t81 62q34-40 81-62t99-22q94 0 157 63t63 157q0 46-15.5 90T810-447.5Q771-395 705-329T538-172l-58 52Z"
            />
        </Icon>
    );
}

interface VoiceState {
    userId: string;
    channelId?: string;
    oldChannelId?: string;
    deaf: boolean;
    mute: boolean;
    selfDeaf: boolean;
    selfMute: boolean;
    selfStream: boolean;
    selfVideo: boolean;
    sessionId: string;
    suppress: boolean;
    requestToSpeakTimestamp: string | null;
}

export const settings = definePluginSettings({
    disconnectUserId: {
        type: OptionType.STRING,
        description: "Target user ID to auto-disconnect",
        restartNeeded: false,
        hidden: true,
        default: "",
    },
});

const DISCONNECT_COOLDOWN_MS = 2000;
const DISCONNECT_FORBIDDEN_COOLDOWN_MS = 10_000;

const inFlightUsers = new Set<string>();
const userCooldownUntil = new Map<string, number>();
let disconnectGeneration = 0;

async function disconnectGuildMember(guildId: string, userId: string) {
    const generation = disconnectGeneration;
    const now = Date.now();
    if (inFlightUsers.has(userId)) return;
    const cooldownUntil = userCooldownUntil.get(userId) ?? 0;
    if (now < cooldownUntil) return;

    inFlightUsers.add(userId);
    userCooldownUntil.set(userId, now + DISCONNECT_COOLDOWN_MS);

    try {
        await RestAPI.patch({
            url: Constants.Endpoints.GUILD_MEMBER(guildId, userId),
            body: { channel_id: null }
        });

        if (generation !== disconnectGeneration) return;
        userCooldownUntil.set(userId, Date.now() + DISCONNECT_COOLDOWN_MS);
        Toasts.show({
            message: "User disconnected from voice",
            id: Toasts.genId(),
            type: Toasts.Type.SUCCESS
        });
    } catch (error: any) {
        if (generation !== disconnectGeneration) return;
        const status = error?.status ?? error?.httpStatus;
        if (status === 429) {
            const retryAfterSec = Number(error?.body?.retry_after);
            const retryMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? Math.ceil(retryAfterSec * 1000)
                : 5000;
            userCooldownUntil.set(userId, Date.now() + Math.max(DISCONNECT_COOLDOWN_MS, retryMs));
        } else if (status === 400 || status === 403) {
            userCooldownUntil.set(userId, Date.now() + DISCONNECT_FORBIDDEN_COOLDOWN_MS);
        } else {
            userCooldownUntil.set(userId, Date.now() + DISCONNECT_COOLDOWN_MS);
        }

        Toasts.show({
            message: status ? `Failed to disconnect user (${status})` : "Network error while disconnecting user",
            id: Toasts.genId(),
            type: Toasts.Type.FAILURE
        });
    } finally {
        if (generation === disconnectGeneration) inFlightUsers.delete(userId);
    }
}

interface UserContextProps {
    channel: Channel;
    guildId?: string;
    user: User;
}

const UserContext: NavContextMenuPatchCallback = (children, { user }: UserContextProps) => {
    if (!user || user.id === UserStore.getCurrentUser()?.id) return;
    const isActive = settings.store.disconnectUserId === user.id;
    const label = "Disconnect user";
    const icon = isActive ? UnfollowIcon : FollowIcon;

    children.splice(-1, 0, (
        <Menu.MenuGroup key="disconnect-user-group">
            <Menu.MenuItem
                id="disconnect-user"
                label={label}
                action={() => {
                    settings.store.disconnectUserId = isActive ? "" : user.id;
                }}
                icon={icon}
            />
        </Menu.MenuGroup>
    ));
};

export default definePlugin({
    id: "DisconnectUser",
    name: "DisconnectUser",
    description: "Adds a context menu entry to auto-disconnect a user when they join voice",
    tags: ["Voice", "Utility"],
    authors: [TestcordDevs.x2b],

    settings,

    patches: [
        {
            find: "toolbar:function",
            replacement: {
                match: /(function \i\(\i\)\{)([^}]*?toolbar:[^}]*?mobileToolbar)/,
                replace: "$1$self.addIconToToolBar(arguments[0]);$2"
            }
        },
    ],

    contextMenus: {
        "user-context": UserContext
    },

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceState[]; }) {
            const targetUserId = settings.store.disconnectUserId;
            if (!targetUserId) return;
            const currentUserId = UserStore.getCurrentUser()?.id;
            if (currentUserId && targetUserId === currentUserId) return;

            for (const { userId, channelId, oldChannelId } of voiceStates) {
                if (userId !== targetUserId) continue;
                if (channelId && channelId !== oldChannelId) {
                    const channel = ChannelStore.getChannel(channelId);
                    if (!channel) continue;
                    const guildId = (channel as any).guild_id ?? (channel as any).guildId;
                    if (!guildId) continue;

                    if (!PermissionStore.can(PermissionsBits.MOVE_MEMBERS, channel)) {
                        Toasts.show({
                            message: "Missing MOVE_MEMBERS permission to disconnect user",
                            id: Toasts.genId(),
                            type: Toasts.Type.FAILURE
                        });
                        continue;
                    }

                    void disconnectGuildMember(guildId, userId);
                }
            }
        },
    },

    stop() {
        disconnectGeneration++;
        inFlightUsers.clear();
        userCooldownUntil.clear();
    },

    FollowIndicator() {
        const { plugins: { DisconnectUser: { disconnectUserId } } } = useSettings(["plugins.DisconnectUser.disconnectUserId"]);
        if (disconnectUserId) {
            const current = UserStore.getUser(disconnectUserId);
            return (
                <HeaderBarIcon
                    tooltip={`Disconnect user: ${current?.username ?? disconnectUserId} (right-click to disable)`}
                    icon={UnfollowIcon}
                    className="vc-plugin-icon-button"
                    iconClassName="vc-plugin-icon-button"
                    onClick={() => { }}
                    onContextMenu={e => {
                        e.preventDefault();
                        settings.store.disconnectUserId = "";
                    }}
                />
            );
        }

        return null;
    },

    addIconToToolBar(e: { toolbar: React.ReactNode[] | React.ReactNode; }) {
        const icon = (
            <ErrorBoundary noop={true} key="disconnect-indicator">
                <this.FollowIndicator />
            </ErrorBoundary>
        );

        if (Array.isArray(e.toolbar)) {
            // Toolbar array ise ikonları sona ekle ki başka plugin ikonları da kalır
            e.toolbar.push(icon);
        } else {
            // Tek node ise array yapıp önce kendi ikonunu ekle
            e.toolbar = [icon, e.toolbar];
        }
    },
});

/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { ChatBarButton, removeChatBarButton } from "@api/ChatButtons";
import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { addChannelToolbarButton, addHeaderBarButton, ChannelToolbarButton, HeaderBarButton, removeChannelToolbarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { TestcordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, FluxDispatcher, React } from "@webpack/common";

const settings = definePluginSettings({
    location: {
        type: OptionType.SELECT,
        description: "Where to show the button",
        options: [
            { label: "Chat bar", value: "chatbar", default: true },
            { label: "Header bar", value: "headerbar" },
            { label: "Channel toolbar", value: "channeltoolbar" },
            { label: "Disabled", value: "disabled" },
        ],
        restartNeeded: true,
    },
    showIcon: {
        type: OptionType.BOOLEAN,
        default: true,
        description: "Show an icon for toggling the plugin",
        restartNeeded: true,
    },
    isEnabled: {
        type: OptionType.BOOLEAN,
        description: "Toggle functionality",
        default: true,
    },
    specificChats: {
        type: OptionType.BOOLEAN,
        default: false,
        description: "Disable silent typing for specific chats instead (use icon to toggle)",
        restartNeeded: false,
    },
    disabledFor: {
        type: OptionType.STRING,
        description: "Disable functionality for these chats (comma separated list of guild or user IDs)",
        default: "",
    },
});

const SilentTypingIcon = ({ width = 24, height = 24 }: { width?: number; height?: number; }) => (
    <svg width={width} height={height} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512">
        <path fill="currentColor"
            d="M528 448H48c-26.51 0-48-21.49-48-48V112c0-26.51 21.49-48 48-48h480c26.51 0 48 21.49 48 48v288c0 26.51-21.49 48-48 48zM128 180v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm288 0v-40c0-6.627-5.373-12-12-12H172c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h232c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12z" />
    </svg>
);

const SILENT_TYPING_KEYS = ["isEnabled", "showIcon", "specificChats", "disabledFor"] as const;

const SilentTypingToggle: any = ({ isMainChat, channel }: any) => {
    const { isEnabled, showIcon, specificChats, disabledFor } = settings.use(SILENT_TYPING_KEYS);
    const id = channel.guild_id ?? channel.id;

    const toggleGlobal = () => {
        settings.store.isEnabled = !settings.store.isEnabled;
    };
    const toggle = () => {
        if (specificChats) {
            if (!settings.store.isEnabled) {
                toggleGlobal();
            } else {
                const disabledChannels = getDisabledChannelsList(disabledFor);
                if (disabledChannels.includes(id)) {
                    disabledChannels.splice(disabledChannels.indexOf(id), 1);
                } else {
                    disabledChannels.push(id);
                }
                settings.store.disabledFor = disabledChannels.join(", ");
            }
        } else {
            toggleGlobal();
        }
    };
    const shouldEnable = isEnabled && (!specificChats || !getDisabledChannelsList(disabledFor).includes(id));

    let tooltip = shouldEnable ? "Disable Silent Typing" : "Enable Silent Typing";
    if (specificChats) {
        if (!isEnabled) {
            tooltip = "Re-enable Silent Typing globally";
        } else {
            const chatType = channel.guild_id ? "guild" : "user";
            tooltip = shouldEnable ? `Disable Silent Typing for current ${chatType} (right-click to toggle globally)`
                : `Enable Silent Typing for current ${chatType} (right-click to toggle globally)`;
        }
    }

    if (!isMainChat || !showIcon || settings.store.location !== "chatbar") return null;

    return (
        <ChatBarButton
            tooltip={tooltip}
            onClick={toggle}
            onContextMenu={toggleGlobal}
        >
            <svg width="24" height="24" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512">
                <path fill="currentColor"
                    d="M528 448H48c-26.51 0-48-21.49-48-48V112c0-26.51 21.49-48 48-48h480c26.51 0 48 21.49 48 48v288c0 26.51-21.49 48-48 48zM128 180v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm-336 96v-40c0-6.627-5.373-12-12-12H76c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12zm288 0v-40c0-6.627-5.373-12-12-12H172c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h232c6.627 0 12-5.373 12-12zm96 0v-40c0-6.627-5.373-12-12-12h-40c-6.627 0-12 5.373-12 12v40c0 6.627 5.373 12 12 12h40c6.627 0 12-5.373 12-12z" />
                {shouldEnable &&
                    <path d="M13 432L590 48" stroke="var(--red-500)" strokeWidth="72" strokeLinecap="round" />}
                {specificChats && !settings.store.isEnabled &&
                    <path
                        transform="matrix(0.27724514,0,0,0.27724514,34.252062,-35.543268)"
                        d="M 1827.701,303.065 698.835,1431.801 92.299,825.266 0,917.564 698.835,1616.4 1919.869,395.234 Z"
                        stroke="var(--green-500)"
                        strokeWidth="150" strokeLinecap="round"
                        fillRule="evenodd" />
                }
            </svg>
        </ChatBarButton>
    );
};

function SilentTypingHeaderBarButton() {
    const { isEnabled, showIcon } = settings.use(["isEnabled", "showIcon"]);
    if (!showIcon) return null;

    return (
        <HeaderBarButton
            icon={SilentTypingIcon}
            selected={isEnabled}
            tooltip={isEnabled ? "Silent Typing: ON" : "Silent Typing: OFF"}
            onClick={() => { settings.store.isEnabled = !settings.store.isEnabled; }}
        />
    );
}

function SilentTypingChannelToolbarButton() {
    const { isEnabled, showIcon } = settings.use(["isEnabled", "showIcon"]);
    if (!showIcon) return null;

    return (
        <ChannelToolbarButton
            icon={SilentTypingIcon}
            selected={isEnabled}
            tooltip={isEnabled ? "Silent Typing: ON" : "Silent Typing: OFF"}
            onClick={() => { settings.store.isEnabled = !settings.store.isEnabled; }}
        />
    );
}

function getDisabledChannelsList(list = settings.store.disabledFor) {
    try {
        return list.split(",").map(x => x.trim()).filter(Boolean);
    } catch (e) {
        settings.store.disabledFor = "";
        return [];
    }
}

function isEnabled(channelId: string) {
    if (!settings.store.isEnabled) return false;
    if (settings.store.specificChats) {
        // need to resolve guild id for guild channels
        const guildId = ChannelStore.getChannel(channelId)?.guild_id;
        return !getDisabledChannelsList().includes(guildId ?? channelId);
    }
    return true;
}

export default definePlugin({
    id: "SilentTyping",
    name: "SilentTyping",
    authors: [TestcordDevs.x2b],
    description: "Hide that you are typing",
    tags: ["Chat", "Privacy"],
    dependencies: ["ChatInputButtonAPI", "HeaderBarAPI"],
    settings,

    patches: [
        {
            find: '.dispatch({type:"TYPING_START_LOCAL"',
            replacement: {
                match: /startTyping\(\i\)\{.{1,250}?\},stop/,
                replace: "startTyping:$self.startTyping,stop"
            }
        },
    ],

    commands: [{
        name: "silenttype",
        description: "Toggle whether you're hiding that you're typing or not.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [
            {
                name: "value",
                description: "whether to hide or not that you're typing (default is toggle)",
                required: false,
                type: ApplicationCommandOptionType.BOOLEAN,
            },
        ],
        execute: async (args, ctx) => {
            settings.store.isEnabled = !!findOption(args, "value", !settings.store.isEnabled);
            sendBotMessage(ctx.channel.id, {
                content: settings.store.isEnabled ? "Silent typing enabled!" : "Silent typing disabled!",
            });
        },
    }],

    async startTyping(channelId: string) {
        if (isEnabled(channelId)) return;
        FluxDispatcher.dispatch({ type: "TYPING_START_LOCAL", channelId });
    },

    chatBarButton: {
        icon: SilentTypingIcon as any,
        render: SilentTypingToggle,
    },

    start() {
        const { location } = settings.store;
        if (location === "headerbar") {
            addHeaderBarButton("SilentTyping", SilentTypingHeaderBarButton, 5);
        } else if (location === "channeltoolbar") {
            addChannelToolbarButton("SilentTyping", SilentTypingChannelToolbarButton, 5);
        }
    },

    stop() {
        removeChatBarButton("SilentTyping");
        removeHeaderBarButton("SilentTyping");
        removeChannelToolbarButton("SilentTyping");
    },
});

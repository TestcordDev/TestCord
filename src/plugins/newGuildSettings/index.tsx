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

import {
    findGroupChildrenByChildId,
    NavContextMenuPatchCallback
} from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { CogWheel } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { sleep } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { Guild } from "@vencord/discord-types";
import { GuildSettingsFlags } from "@vencord/discord-types/enums";
import { findByCodeLazy, findByPropsLazy, mapMangledModuleLazy } from "@webpack";
import { Alerts, ChannelStore, CollapsedVoiceChannelStore, Constants, FluxDispatcher, GuildStore, Menu, RestAPI, showToast, SortedGuildStore, useEffect, UserGuildSettingsStore, UserStore, useState } from "@webpack/common";

import { applyExistingGuilds, GuildDefaults, notificationFields } from "./bulkApply";

const { updateGuildNotificationSettings } = findByPropsLazy("updateGuildNotificationSettings");
const { toggleShowAllChannels } = mapMangledModuleLazy(".onboardExistingMember(", {
    toggleShowAllChannels: m => {
        const s = String(m);
        return s.length < 100 && !s.includes("onboardExistingMember") && !s.includes("getOptedInChannels");
    }
});
const isOptInEnabledForGuild = findByCodeLazy(".COMMUNITY)||", ".isOptInEnabled(");
const collapsedChannels = findByPropsLazy("toggleCollapseGuild");

const settings = definePluginSettings({
    guild: {
        description: "Mute Guild automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    messages: {
        description: "Server Notification Settings",
        type: OptionType.SELECT,
        options: [
            { label: "All messages", value: 0 },
            { label: "Only @mentions", value: 1 },
            { label: "Nothing", value: 2 },
            { label: "Server default", value: 3, default: true }
        ],
    },
    everyone: {
        description: "Suppress @everyone and @here",
        type: OptionType.BOOLEAN,
        default: true
    },
    role: {
        description: "Suppress All Role @mentions",
        type: OptionType.BOOLEAN,
        default: true
    },
    highlights: {
        description: "Suppress Highlights automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    events: {
        description: "Mute New Events automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    showAllChannels: {
        description: "Show all channels automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    mobilePush: {
        description: "Mute Mobile Push Notifications automatically",
        type: OptionType.BOOLEAN,
        default: true
    },
    voiceChannels: {
        description: "Hide names in Voice channels automatically",
        type: OptionType.BOOLEAN,
        default: false
    }
});

const makeContextMenuPatch: (shouldAddIcon: boolean) => NavContextMenuPatchCallback = (shouldAddIcon: boolean) => (children, props: { guild?: Guild; folderId?: number; onClose(): void; }) => {
    const { guild, folderId } = props;

    if (guild) {
        const group = findGroupChildrenByChildId("privacy", children);
        if (!group) return;

        group.push(
            <Menu.MenuItem
                label="Apply NewGuildSettings"
                id="vc-newguildsettings-apply"
                icon={shouldAddIcon ? CogWheel : void 0}
                leadingAccessory={shouldAddIcon ? { type: "icon", icon: CogWheel } : void 0}
                action={() => applyDefaultSettings(guild.id)}
            />
        );
    }

    if (folderId) {
        const folder = SortedGuildStore.getGuildFolderById(folderId);

        children.push(
            <Menu.MenuItem
                label="Apply NewGuildSettings to Folder"
                id="vc-newguildsettings-apply-folder"
                icon={shouldAddIcon ? CogWheel : void 0}
                leadingAccessory={shouldAddIcon ? { type: "icon", icon: CogWheel } : void 0}
                action={async () => {
                    for (const guildId of folder.guildIds) {
                        applyDefaultSettings(guildId);
                        // you will be rate limited really fast so hopefully this avoids that
                        await sleep(250);
                    }
                }}
            />
        );
    }
};

function applyVoiceNameHidingToGuild(guildId: string, enabled = settings.store.voiceChannels) {
    if (!enabled) return;

    try {
        ChannelStore.getChannelIds(guildId).filter(channelId => {
            const channel = ChannelStore.getChannel(channelId);
            return channel.isGuildVocal() && !CollapsedVoiceChannelStore.isCollapsed(channelId);
        }).forEach(id => collapsedChannels.update(id));
    } catch (error) {
        console.warn("[NewGuildSettings] Error applying voice name hiding:", error);
    }
}

function applyDefaultSettings(guildId: string | null) {
    if (guildId === "@me" || guildId === "null" || guildId == null) return;

    updateGuildNotificationSettings(guildId,
        {
            muted: settings.store.guild,
            mobile_push: !settings.store.mobilePush,
            suppress_everyone: settings.store.everyone,
            suppress_roles: settings.store.role,
            mute_scheduled_events: settings.store.events,
            notify_highlights: settings.store.highlights ? 1 : 0
        });

    if (settings.store.messages !== 3) {
        updateGuildNotificationSettings(guildId,
            {
                message_notifications: settings.store.messages,
            });
    }

    if (settings.store.showAllChannels && isOptInEnabledForGuild(guildId)) {
        toggleShowAllChannels(guildId);
    }

    if (settings.store.voiceChannels) {
        applyVoiceNameHidingToGuild(guildId);
    }
}

let bulkController: AbortController | null = null;
let bulkGeneration = 0;
let bulkStatus = "Apply your configured defaults to every existing server. No messages will be sent.";
const bulkListeners = new Set<() => void>();
const refreshBulk = () => bulkListeners.forEach(listener => listener());

function cancelBulk() {
    bulkController?.abort();
    bulkStatus = "Cancelling. An in-flight request may finish, but no more will start.";
    refreshBulk();
}

async function applyToExistingGuilds() {
    if (bulkController) return;
    const generation = bulkGeneration;
    const ids = Object.keys(GuildStore.getGuilds());
    const s = settings.store;
    const config: GuildDefaults = {
        guild: s.guild, messages: s.messages, mobilePush: s.mobilePush, everyone: s.everyone, role: s.role,
        events: s.events, highlights: s.highlights, showAllChannels: s.showAllChannels, voiceChannels: s.voiceChannels
    };
    if (!ids.length) {
        showToast({ text: "No existing servers to update.", variant: "critical" });
        return;
    }
    const confirmed = await Alerts.confirm({
        title: "Apply NewGuildSettings to all servers?",
        body: `Apply the currently configured defaults to ${ids.length} existing servers? Existing notification preferences will be changed.`,
        confirmText: "Apply to all servers",
        cancelText: "Cancel"
    });
    if (!confirmed || bulkController || generation !== bulkGeneration) return;
    const controller = bulkController = new AbortController();
    const payloads = new Map<string, Record<string, unknown>>();
    bulkStatus = `Applying defaults to ${ids.length} servers…`;
    refreshBulk();
    try {
        const fields = notificationFields(config);
        const result = await applyExistingGuilds(ids, async guildId => {
            const payload = { ...fields };
            if (config.showAllChannels && isOptInEnabledForGuild(guildId)) {
                payload.flags = (UserGuildSettingsStore.getGuildFlags(guildId) & ~GuildSettingsFlags.OPT_IN_CHANNELS_ON) | GuildSettingsFlags.OPT_IN_CHANNELS_OFF;
            }
            payloads.set(guildId, payload);
            return RestAPI.patch({ url: Constants.Endpoints.USER_GUILD_SETTINGS(guildId), body: payload, retries: 0, rejectWithError: true });
        }, guildId => {
            FluxDispatcher.dispatch({ type: "USER_GUILD_SETTINGS_GUILD_UPDATE", guildId, settings: payloads.get(guildId) });
            applyVoiceNameHidingToGuild(guildId, config.voiceChannels);
        }, controller.signal, (ok, failed, retryMs) => {
            bulkStatus = `Applied to ${ok}/${ids.length} servers, ${failed} failed.${retryMs ? ` Discord rate limit: waiting ${Math.ceil(retryMs / 1000)}s.` : ""}`;
            refreshBulk();
        });
        if (generation !== bulkGeneration) return;
        bulkStatus = `${result.cancelled ? "Cancelled. " : "Finished. "}Applied to ${result.ok}/${ids.length} servers, ${result.failed} failed.${result.cancelled ? " An in-flight request may have finished." : ""}`;
        showToast({ text: bulkStatus, variant: result.failed || result.cancelled ? "critical" : "success" });
    } catch (error) {
        if (generation !== bulkGeneration) return;
        bulkStatus = `Stopped applying defaults: ${error instanceof Error ? error.message : "Discord rejected the request."}`;
        showToast({ text: bulkStatus, variant: "critical" });
    } finally {
        if (bulkController === controller) bulkController = null;
        refreshBulk();
    }
}

function ExistingGuildControls() {
    const [, update] = useState(0);
    useEffect(() => {
        const listener = () => update(value => value + 1);
        bulkListeners.add(listener);
        return () => { bulkListeners.delete(listener); };
    }, []);
    return <section>
        <Paragraph role="status" aria-live="polite">{bulkStatus}</Paragraph>
        <Button size="small" disabled={bulkController !== null} onClick={applyToExistingGuilds}>Apply to all existing servers</Button>{" "}
        <Button size="small" variant="secondary" disabled={bulkController === null || bulkController.signal.aborted} onClick={cancelBulk}>Cancel application</Button>
    </section>;
}

export default definePlugin({
    id: "NewGuildSettings",
    name: "NewGuildSettings",
    description: "Automatically mute new servers and change various other settings upon joining",
    tags: ["Servers", "Customisation"],
    searchTerms: ["MuteNewGuild", "mute", "server"],
    authors: [Devs.Glitch, Devs.Nuckyz, Devs.carince, Devs.Mopi, Devs.GabiRP],
    isModified: true,
    contextMenus: {
        "guild-context": makeContextMenuPatch(false),
        "guild-header-popout": makeContextMenuPatch(true)
    },
    patches: [
        {
            find: ",acceptInvite(",
            replacement: {
                match: /INVITE_ACCEPT_SUCCESS.+?,(\i)=null!=.+?;/,
                replace: (m, guildId) => `${m}$self.applyDefaultSettings(${guildId});`
            }
        },
        {
            find: "{joinGuild:",
            replacement: {
match: /guildId:(\i),lurker:(\i).{0,20}}\);/,
                replace: (m, guildId, lurker) => `${m}if(!${lurker})$self.applyDefaultSettings(${guildId});`
            }
        }
    ],
    settings,
    settingsAboutComponent: ExistingGuildControls,
    stop() {
        bulkGeneration++;
        bulkController?.abort();
    },
    applyDefaultSettings,
    flux: {
        LOGOUT() {
            bulkGeneration++;
            bulkController?.abort();
        },
        CONNECTION_OPEN() {
            bulkGeneration++;
            bulkController?.abort();
        },
        GUILD_JOIN_REQUEST_UPDATE({ guildId, request, status }) {
            if (status === "APPROVED" && request.user_id === UserStore.getCurrentUser().id)
                applyDefaultSettings(guildId);
        }
    }
});

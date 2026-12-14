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

import * as DataStore from "@api/DataStore";
import { Devs } from "@utils/constants";
import { localStorage } from "@utils/localStorage";
import definePlugin, { StartAt } from "@utils/types";
import { onceReady } from "@webpack";
import { ChannelStore, NavigationRouter, SelectedChannelStore, SelectedGuildStore } from "@webpack/common";

export interface LogoutEvent {
    type: "LOGOUT";
    isSwitchingAccount: boolean;
}

interface ChannelSelectEvent {
    type: "CHANNEL_SELECT";
    channelId: string | null;
    guildId: string | null;
}

interface PreviousChannel {
    guildId: string | null;
    channelId: string | null;
}

const STORAGE_KEY = "KeepCurrentChannel_previousData";
const SNOWFLAKE_RE = /^\d{15,25}$/;

let didStart = false;
let startGeneration = 0;
let isSwitchingAccount = false;
let previousCache: PreviousChannel | undefined;

function readSyncCache(): PreviousChannel | undefined {
    try {
        const raw = localStorage?.getItem(STORAGE_KEY);
        if (!raw) return undefined;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && ("channelId" in parsed || "guildId" in parsed)) {
            return {
                guildId: typeof parsed.guildId === "string" ? parsed.guildId : null,
                channelId: typeof parsed.channelId === "string" ? parsed.channelId : null
            };
        }
    } catch { }
    return undefined;
}

function writeSyncCache(data: PreviousChannel) {
    try {
        localStorage?.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch { }
}

function save(data: PreviousChannel) {
    previousCache = data;
    writeSyncCache(data);
    DataStore.set(STORAGE_KEY, data);
}

function normalizeGuildId(guildId: string | null | undefined) {
    return !guildId || guildId === "@me" ? null : guildId;
}

function getEarlyRestorePath(data: PreviousChannel): string | null {
    if (data.channelId && SNOWFLAKE_RE.test(data.channelId)) {
        if (!data.guildId || data.guildId === "@me") {
            return `/channels/@me/${data.channelId}`;
        }
        if (SNOWFLAKE_RE.test(data.guildId)) {
            return `/channels/${data.guildId}/${data.channelId}`;
        }
        return null;
    }
    if (data.guildId === "@favorites") {
        return "/channels/@favorites";
    }
    return null;
}

function tryEarlyUrlRestore(data: PreviousChannel) {
    if (typeof window === "undefined") return;
    const { pathname } = window.location;
    if (pathname !== "/" && pathname !== "/app" && pathname !== "/channels/@me") return;
    const targetPath = getEarlyRestorePath(data);
    if (!targetPath) return;
    try {
        window.history.replaceState(window.history.state, "", targetPath);
    } catch { }
}

function restore({ channelId, guildId }: PreviousChannel) {
    if (!channelId || !ChannelStore.hasChannel(channelId)) {
        if (guildId === "@favorites" && SelectedGuildStore.getGuildId() !== "@favorites") {
            NavigationRouter.transitionToGuild("@favorites");
        }
        return;
    }

    if (
        (SelectedChannelStore.getChannelId() ?? null) === channelId
        && normalizeGuildId(SelectedGuildStore.getGuildId()) === normalizeGuildId(guildId)
    ) {
        return;
    }

    NavigationRouter.transitionToGuild(guildId || "@me", channelId);
}

export default definePlugin({
    id: "KeepCurrentChannel",
    name: "KeepCurrentChannel",
    description: "Attempt to navigate to the channel you were in before switching accounts or loading Discord.",
    tags: ["Utility", "Organisation"],
    authors: [Devs.Nuckyz],
    startAt: StartAt.Init,

    patches: [
        {
            find: '"Switching accounts"',
            replacement: {
                match: /goHomeAfterSwitching:\i/,
                replace: "goHomeAfterSwitching:!1"
            }
        }
    ],

    flux: {
        LOGOUT(e: LogoutEvent) {
            ({ isSwitchingAccount } = e);
        },

        CONNECTION_OPEN() {
            if (!isSwitchingAccount) return;
            isSwitchingAccount = false;

            if (previousCache)
                restore(previousCache);
        },

        async CHANNEL_SELECT({ guildId, channelId }: ChannelSelectEvent) {
            if (isSwitchingAccount || !didStart) return;

            save({
                guildId,
                channelId
            });
        }
    },

    async start() {
        const gen = ++startGeneration;
        const syncCached = readSyncCache();
        if (syncCached) {
            previousCache = syncCached;
            tryEarlyUrlRestore(syncCached);
            await onceReady;
            if (gen !== startGeneration) return;
            restore(previousCache);
            didStart = true;
            return;
        }

        await onceReady;
        if (gen !== startGeneration) return;

        previousCache = await DataStore.get<PreviousChannel>(STORAGE_KEY);
        if (gen !== startGeneration) return;

        if (!previousCache) {
            save({
                guildId: SelectedGuildStore.getGuildId(),
                channelId: SelectedChannelStore.getChannelId() ?? null
            });
        } else {
            writeSyncCache(previousCache);
            restore(previousCache);
        }

        didStart = true;
    },

    stop() {
        startGeneration++;
        didStart = false;
    }
});

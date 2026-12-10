/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { EquicordDevs, TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Guild } from "@vencord/discord-types";
import { Forms, GuildStore, Menu, PermissionStore, React } from "@webpack/common";

// Constants for Permission bitmasks
const ADMINISTRATOR_PERMISSION = 8n;

const BooleanFns = [
    "can",
    "canAccessMemberSafetyPage",
    "canAccessGuildSettings",
    "canBasicChannel",
    "canImpersonateRole",
    "canManageUser",
    "canWithPartialContext",
    "isRoleHigher"
];

const BigIntFns = [
    "computeBasicPermissions",
    "computePermissions",
    "getGuildPermissions",
    "getChannelPermissions"
];

const BigIntFnSet = new Set(BigIntFns);
const NeedsToBePatchedFns = [...BooleanFns, ...BigIntFns];

let OriginalFns: Record<string, any> = {};
let isPatched = false;
const godModeEnabledGuilds = new Set<string>();

function getGuildIdFromArgs(args: IArguments): string | null {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (!arg) continue;
        if (typeof arg === "string") {
            if (godModeEnabledGuilds.has(arg) && GuildStore.getGuild(arg)) return arg;
            continue;
        }
        const g1 = arg.guild_id;
        if (g1 && godModeEnabledGuilds.has(g1) && GuildStore.getGuild(g1)) return g1;
        const g2 = arg.guildId;
        if (g2 && godModeEnabledGuilds.has(g2) && GuildStore.getGuild(g2)) return g2;
        const g3 = arg.id;
        if (g3 && godModeEnabledGuilds.has(g3) && GuildStore.getGuild(g3)) return g3;
    }
    return null;
}

function patchPermissionStore() {
    if (isPatched) return;
    isPatched = true;
    for (let i = 0; i < NeedsToBePatchedFns.length; i++) {
        const fnName = NeedsToBePatchedFns[i];
        const orig = PermissionStore[fnName];
        if (typeof orig !== "function") continue;

        OriginalFns[fnName] = orig;
        const isBigInt = BigIntFnSet.has(fnName);

        PermissionStore[fnName] = function () {
            if (godModeEnabledGuilds.size > 0 && getGuildIdFromArgs(arguments) !== null) {
                return isBigInt ? ADMINISTRATOR_PERMISSION : true;
            }
            return orig.apply(this, arguments);
        };
    }
}

function unpatchPermissionStore() {
    if (!isPatched) return;
    isPatched = false;
    for (const fnName in OriginalFns) {
        PermissionStore[fnName] = OriginalFns[fnName];
    }
    OriginalFns = {};
}

const ContextMenuPatch: NavContextMenuPatchCallback = (children, { guild }: { guild: Guild; }) => {
    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuCheckboxItem
            id="bgm-toggle-god-mode"
            label="God Mode"
            checked={godModeEnabledGuilds.has(guild.id)}
            action={() => {
                if (godModeEnabledGuilds.has(guild.id)) {
                    godModeEnabledGuilds.delete(guild.id);
                    if (godModeEnabledGuilds.size === 0) unpatchPermissionStore();
                } else {
                    godModeEnabledGuilds.add(guild.id);
                    patchPermissionStore();
                }
                (PermissionStore as any).emitChange?.();
            }}
        />
    );
};

export default definePlugin({
    id: "BetterGodMode [Risky]",
    name: "BetterGodMode [Risky]",
    description: "Get all permissions on any guild (client-side)",
    authors: [EquicordDevs.TheArmagan, TestcordDevs.sirphantom89],

    settingsAboutComponent: () => (
        <Forms.FormText className="plugin-warning">
            Usage of this plugin might get detected by Discord. Use this plugin at your own risk!
        </Forms.FormText>
    ),

    start: () => {
        if (godModeEnabledGuilds.size > 0) patchPermissionStore();
    },

    stop: () => {
        godModeEnabledGuilds.clear();
        unpatchPermissionStore();
    },

    contextMenus: {
        "guild-context": ContextMenuPatch,
    }
});

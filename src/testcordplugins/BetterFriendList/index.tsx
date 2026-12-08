/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { get, set } from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu, RelationshipStore, UserProfileStore, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    addFavorites: {
        type: OptionType.BOOLEAN,
        description: "Show and manage a persistent Favorites friend classification.",
        default: true,
    },
    addHidden: {
        type: OptionType.BOOLEAN,
        description: "Show and manage a persistent Hidden friend classification.",
        default: true,
    },
    sortFriends: {
        type: OptionType.SELECT,
        description: "Sort regular friends by name, status, relationship date, or leave Discord's order.",
        options: [
            { label: "Discord order", value: "none", default: true },
            { label: "Name", value: "name" },
            { label: "Status", value: "status" },
            { label: "Relationship date", value: "date" },
        ],
    },
    showRelationshipDate: {
        type: OptionType.BOOLEAN,
        description: "Expose relationship dates to the Friends-page row patch.",
        default: true,
    },
    showMutualServers: {
        type: OptionType.BOOLEAN,
        description: "Expose mutual-server data to the Friends-page row patch.",
        default: true,
    },
});

const FAVORITES_KEY = "BetterFriendList_favorites";
const HIDDEN_KEY = "BetterFriendList_hidden";
const statusOrder: Record<string, number> = { online: 0, streaming: 1, idle: 2, dnd: 3, offline: 4, invisible: 5 };
let favorites = new Set<string>();
let hidden = new Set<string>();

function save() {
    void Promise.all([set(FAVORITES_KEY, [...favorites]), set(HIDDEN_KEY, [...hidden])]);
}

async function load() {
    const [savedFavorites, savedHidden] = await Promise.all([
        get<string[]>(FAVORITES_KEY),
        get<string[]>(HIDDEN_KEY),
    ]);
    favorites = new Set(Array.isArray(savedFavorites) ? savedFavorites : []);
    hidden = new Set(Array.isArray(savedHidden) ? savedHidden : []);
}

function userIdFromArgs(args: any[]): string | undefined {
    const candidate = args.find(value => value?.user?.id || value?.id);
    return candidate?.user?.id ?? candidate?.id;
}

function toggle(id: string, setTo: Set<string>, other: Set<string>) {
    if (setTo.has(id)) setTo.delete(id);
    else {
        setTo.add(id);
        other.delete(id);
    }
    save();
}

function userLabel(id: string) {
    const user = UserStore.getUser(id);
    return user?.globalName || user?.username || id;
}

function contextPatch(children: any[], ...args: any[]) {
    const id = userIdFromArgs(args);
    if (!id || !RelationshipStore.isFriend(id)) return;
    if (settings.store.addFavorites) children.push(
        <Menu.MenuCheckboxItem
            id="better-friend-list-favorite"
            label="Favorite"
            checked={favorites.has(id)}
            action={() => toggle(id, favorites, hidden)}
        />
    );
    if (settings.store.addHidden) children.push(
        <Menu.MenuCheckboxItem
            id="better-friend-list-hidden"
            label="Hidden"
            checked={hidden.has(id)}
            action={() => toggle(id, hidden, favorites)}
        />
    );
}

function rowShouldHide(user: any) {
    return !!user?.id && settings.store.addHidden && hidden.has(user.id);
}

function sortRows(rows: any[]) {
    const mode = settings.store.sortFriends;
    if (mode === "none") return rows;
    return [...rows].sort((a, b) => {
        const au = a?.user;
        const bu = b?.user;
        if (mode === "name") return userLabel(au?.id ?? "").localeCompare(userLabel(bu?.id ?? ""));
        if (mode === "date") return String(RelationshipStore.getSince(au?.id ?? "")).localeCompare(String(RelationshipStore.getSince(bu?.id ?? "")));
        const as = statusOrder[a?.status] ?? 99;
        const bs = statusOrder[b?.status] ?? 99;
        return as - bs;
    });
}

export default definePlugin({
    name: "BetterFriendList",
    description: "Adds persistent Favorites/Hidden friend classifications and Friends-page sorting controls.",
    authors: [{ name: "DevilBro", id: 278543574059057154n }, Devs.Ven],
    tags: ["Friends", "Organisation", "Utility"],
    settings,
    contextMenus: {
        "user-context": contextPatch,
    },
    patches: [
        {
            // Existing TestCord and Vencord Friends-page component anchor.
            find: "peopleListItemRef.current.componentWillLeave",
            replacement: {
                match: /return \i===\i\.\i\.FRIEND_ANNIVERSARY/,
                replace: "if($self.rowShouldHide(this.props.user)) return null;$&",
            },
        },
        {
            // Discord passes section rows through this component before rendering.
            find: "PeopleListSectionedNonLazy",
            replacement: {
                match: /(?<=rows:)(\i)(?=,)/,
                replace: "$self.sortSections($1)",
                noWarn: true,
            },
        },
    ],
    rowShouldHide,
    sortSections(sections: any[]) {
        if (!Array.isArray(sections)) return sections;
        return sections.map(section => Array.isArray(section) ? sortRows(section.filter(row => !rowShouldHide(row?.user))) : section);
    },
    start() {
        void load();
    },
    toolboxActions: {
        "Copy friend list summary"() {
            const lines = RelationshipStore.getFriendIDs().map(id => {
                const user = UserStore.getUser(id);
                const name = user?.globalName || user?.username || id;
                const since = RelationshipStore.getSince(id);
                const mutual = settings.store.showMutualServers ? (UserProfileStore.getMutualGuilds(id) ?? []).map(g => g.guild?.name).filter(Boolean).join(", ") : "";
                return `${name}${favorites.has(id) ? " [favorite]" : ""}${hidden.has(id) ? " [hidden]" : ""}${settings.store.showRelationshipDate && since ? ` since ${since}` : ""}${mutual ? ` — mutual: ${mutual}` : ""}`;
            });
            navigator.clipboard.writeText(lines.join("\n"));
        },
    },
    stop() {
        favorites.clear();
        hidden.clear();
    },
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { classNameFactory } from "@api/Styles";
import { Devs, TestcordDevs } from "@utils/constants";
import { closeModal, openModal } from "@utils/modal";
import definePlugin from "@utils/types";

import { FriendPruneModal } from "./components/FriendPruneModal";
import { GuildPruneModal } from "./components/GuildPruneModal";
import managedStyle from "./style.css?managed";

export const cl = classNameFactory("vc-relationshipPruner-");

let activeModalKey: string | null = null;

export default definePlugin({
    id: "RelationshipPruner",
    name: "RelationshipPruner",
    description: "Adds a way to easily prune your servers and friends. To open, right click the home button or friends tab button",
    tags: ["Friends", "Utility"],
    authors: [
        Devs.Samwich,
        TestcordDevs.x2b
    ],
    managedStyle,
    onContextMenu(type: "guild" | "friend", e?: { preventDefault?: () => void; }) {
        e?.preventDefault?.();
        if (activeModalKey) {
            closeModal(activeModalKey);
            activeModalKey = null;
        }
        const key = openModal(
            props => (type === "guild" ? <GuildPruneModal {...props} /> : <FriendPruneModal {...props} />),
            {
                onCloseCallback: () => {
                    if (activeModalKey === key) activeModalKey = null;
                }
            }
        );
        activeModalKey = key;
    },
    patches: [
        {
            find: "#{intl::DISCODO_DISABLED}",
            replacement: {
                match: /to:\{pathname:\i,state:\{analyticsSource:\{.{0,120}?\.BUTTON_HOME/,
                replace: 'onContextMenu:e=>$self.onContextMenu("guild",e),$&'
            }
        },
        {
            find: '.FRIENDS},"friends"',
            replacement: {
                match: /route:\i\.\i\.FRIENDS,icon:\i\.FriendsIcon,text:\i\.intl\.string\(\i\.t#{intl::FRIENDS}\)(?:,\.\.\.\i)*/,
                replace: '$&,onContextMenu:e=>$self.onContextMenu("friend",e)'
            }
        }
    ],
    stop() {
        if (activeModalKey) {
            closeModal(activeModalKey);
            activeModalKey = null;
        }
    }
});

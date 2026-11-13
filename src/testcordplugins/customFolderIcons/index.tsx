/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { EquicordDevs,TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import { makeContextItem } from "./components";
import settings, { folderIconsData } from "./settings";
import { folderProp, int2rgba } from "./util";

export default definePlugin({
    settings,
    id: "CustomFolderIcons",
    name: "CustomFolderIcons",
    description: "Customize folder icons with any png",
    tags: ["Customisation", "Appearance"],
    authors: [EquicordDevs.sadan, TestcordDevs.x2b],
    patches: [
        {
            find: "#{intl::GUILD_FOLDER_TOOLTIP_A11Y_LABEL}",
            replacement: {
                match: /(\(0,\i\.jsx\)\(\i,\{folderNode:(\i),hovered:\i,sorting:\i\}\))/,
                replace: "($self.shouldReplace({folderNode:$2})?$self.replace({folderNode:$2}):$1)"
            }
        }
    ],
    contextMenus: {
        "guild-context": (menuItems, props: folderProp) => {
            if (!("folderId" in props)) return;
            menuItems.push(makeContextItem(props));
        }
    },
    shouldReplace(props: any): boolean {
        const folderId = props.folderId ?? props.folderNode?.id;
        return !!((settings.store.folderIcons as folderIconsData)?.[folderId]?.url);
    },
    replace(props: any) {
        const folderId = props.folderId ?? props.folderNode?.id;
        const folderSettings = (settings.store.folderIcons as folderIconsData);
        if (folderSettings && folderSettings[folderId]) {
            const data = folderSettings[folderId];
            return (
                <div
                    style={{
                        backgroundColor: int2rgba(props.folderColor ?? props.folderNode?.color, +settings.store.solidIcon || .4),
                        display: "flex",
                        justifyContent: "center",
                        alignItems: "center",
                        width: "100%",
                        height: "100%"
                    }}
                >
                    <img src={data!.url} width={`${data!.size ?? 100}%`} height={`${data!.size ?? 100}%`}
                    />
                </div>
            );
        }
    }
});

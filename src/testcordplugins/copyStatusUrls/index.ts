/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { copyToClipboard } from "@utils/clipboard";
import { Devs, TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { User } from "@vencord/discord-types";
import { findByCodeLazy } from "@webpack";
import { Toasts } from "@webpack/common";

interface MakeContextMenuProps {
    user: User,
    activity: any;
}

// This is an API call if the result is not cached
// i looked for an hour and did not find a better way to do this
const getMetadataFromApi: (activity: any, userId: string) => Promise<any> = findByCodeLazy("null/undefined");

export default definePlugin({
    id: "CopyStatusUrls",
    name: "CopyStatusUrls",
    description: "Copy the users status url when you right-click it",
    tags: ["Activity", "Utility"],
    authors: [Devs.sadan, TestcordDevs.x2b],

    patches: [
        {
            find: '?"PRESS_WATCH_ON_CRUNCHYROLL_BUTTON"',
            replacement: {
                match: /(?=onClick)(?=.{0,100}?index:(\i))/,
                replace: "onContextMenu: $self.makeContextMenu(arguments[0], $1),"
            }
        }
    ],

    makeContextMenu(props: MakeContextMenuProps, index: number) {
        return async () => {
            try {
                const userId = props?.user?.id;
                if (!userId || !props?.activity) {
                    throw new Error("Missing activity or user");
                }
                const metadata = await getMetadataFromApi(props.activity, userId);
                const url = metadata?.button_urls?.[index];
                if (!url) {
                    throw new Error("button_urls does not contain index");
                }
                await copyToClipboard(url);
                Toasts.show({
                    id: Toasts.genId(),
                    message: "Copied URL",
                    type: Toasts.Type.SUCCESS,
                    options: {
                        position: Toasts.Position.TOP
                    }
                });
            } catch (e) {
                console.error(e);
                Toasts.show({
                    id: Toasts.genId(),
                    message: "Error copying URL, check console for more info",
                    type: Toasts.Type.FAILURE,
                    options: {
                        position: Toasts.Position.TOP
                    }
                });
            }
        };
    }
});

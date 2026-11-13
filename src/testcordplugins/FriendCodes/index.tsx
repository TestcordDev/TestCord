/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs, TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";

import FriendCodesPanel from "./components/FriendCodesPanel";
import managedStyle from "./components/styles.css?managed";

export default definePlugin({
    id: "FriendCodes",
    name: "FriendCodes",
    description: "Generate FriendCodes to easily add friends",
    tags: ["Friends", "Utility"],
    authors: [Devs.HypedDomi, TestcordDevs.x2b, TestcordDevs.nnenaza],
    managedStyle,
    patches: [
        {
            find: "#{intl::ADD_FRIEND})}),(",
            replacement: {
                match: /#{intl::ADD_FRIEND}.{0,15}\(\i,\{\}\)/,
                replace: "$&,$self.FriendCodesPanel"
            }
        }
    ],

    get FriendCodesPanel() {
        return <FriendCodesPanel />;
    }
});

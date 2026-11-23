/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { FluxDispatcher, OverridePremiumTypeStore, UserStore } from "@webpack/common";

const NITRO_TIER_2 = 2;

let pendingSync: ReturnType<typeof setTimeout> | undefined;

function setPremiumTypeOverride(premiumType: number | undefined) {
    if (!FluxDispatcher) return;

    FluxDispatcher.dispatch({
        type: "SET_PREMIUM_TYPE_OVERRIDE",
        premiumType
    });

    const user = UserStore?.getCurrentUser();
    if (!user) return;

    FluxDispatcher.dispatch({
        type: "UPDATE_CLIENT_PREMIUM_TYPE",
        user
    });

    FluxDispatcher.dispatch({
        type: "CURRENT_USER_UPDATE",
        user: {
            id: user.id,
            username: user.username,
            avatar: user.avatar,
            discriminator: user.discriminator,
            bot: user.bot,
            global_name: user.globalName,
            primary_guild: user.primaryGuild
        }
    });
}

function syncOverride() {
    pendingSync = undefined;
    if (!OverridePremiumTypeStore || !FluxDispatcher) return;
    if (FluxDispatcher.isDispatching()) {
        scheduleSync();
        return;
    }

    const state = OverridePremiumTypeStore.getState();
    const user = UserStore?.getCurrentUser();

    if (state.premiumTypeActual === NITRO_TIER_2) {
        if (state.premiumTypeOverride !== undefined) {
            setPremiumTypeOverride(undefined);
        }
        return;
    }

    if (state.premiumTypeOverride !== NITRO_TIER_2 || (user != null && user.premiumType !== NITRO_TIER_2)) {
        setPremiumTypeOverride(NITRO_TIER_2);
    }
}

function scheduleSync() {
    if (pendingSync != null) clearTimeout(pendingSync);
    pendingSync = setTimeout(syncOverride, 0);
}

export default definePlugin({
    id: "NoNitroUpsell",
    name: "NoNitroUpsell",
    description: "Removes all of Discord's nitro upsells by tricking the client into thinking you have nitro.",
    tags: ["Utility"],
    authors: [Devs.thororen],
    patches: [
        {
            find: '="OverridePremiumTypeStore"',
            replacement: {
                match: /(hasPremiumTypeOverride\(\i\)\{return void 0!==\i\.premiumTypeOverride&&null!=\i&&\i\.id===\i\.default\.getId\(\))&&\(0,\i\.\i\)\(\i\)/,
                replace: "$1"
            }
        },
        {
            find: 'displayName="UserStore"',
            replacement: [
                {
                    match: /(\(\i=\i\.premium_type\?\?\i\.premiumType\)&&\i)&&\(0,\i\.\i\)\(\i\)&&\((\i=\i,\i=\i\(\i=)\(0,\i\.\i\)\(\i\)/,
                    replace: "$1&&($2!0"
                },
                {
                    match: /(\.merge\(\i\)\}\(0,\i\.\i\)\()\(0,\i\.\i\)\(\i\)(,\i,\i\.premiumType\))/,
                    replace: "$1!0$2"
                },
                {
                    match: /function (\i)\((\i),(\i)\)\{if\(!\2\)return \3;let (\i)=(\i\.\i)\.getPremiumTypeOverride\(\),(\i)=\5\.getPremiumTypeActual\(\);return void 0===\4\?\6:\4\}/,
                    replace: "function $1($2,$3){let $4=$5.getPremiumTypeOverride(),$6=$5.getPremiumTypeActual();return void 0===$4?void 0===$6?$3:$6:$4}"
                }
            ]
        }
    ],
    flux: {
        CONNECTION_OPEN() {
            scheduleSync();
        },
        CURRENT_USER_UPDATE({ user }) {
            if (user?.premium_type !== undefined) {
                scheduleSync();
            }
        }
    },
    start() {
        syncOverride();
    },
    stop() {
        if (pendingSync != null) {
            clearTimeout(pendingSync);
            pendingSync = undefined;
        }
        if (OverridePremiumTypeStore?.getState().premiumTypeOverride !== undefined) {
            if (FluxDispatcher?.isDispatching()) {
                setTimeout(() => setPremiumTypeOverride(undefined), 0);
            } else {
                setPremiumTypeOverride(undefined);
            }
        }
    }
});

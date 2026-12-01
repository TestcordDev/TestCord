/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { addHeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { disableStyle, enableStyle } from "@api/Styles";
import { TestcordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

import * as engine from "./engine";
import { ServerDiffHeaderButton } from "./HeaderButton";
import { destroyBanners, setOpener } from "./notify";
import { settings } from "./settings";
import style from "./style.css?managed";
import { openServerDiff } from "./ui/Modal";

function guildContext(children: any[], props: any) {
    const guild = props?.guild;
    if (!guild) return;
    const monitored = engine.isMonitored(guild.id);
    children.splice(-1, 0,
        <Menu.MenuGroup key="serverdiff">
            <Menu.MenuItem id="vc-sd-menu" label="ServerDiff">
                <Menu.MenuItem id="vc-sd-history" label="Server Change History"
                    action={() => openServerDiff({ guildId: guild.id })} />
                <Menu.MenuItem id="vc-sd-compare" label="Compare Snapshots"
                    action={() => openServerDiff({ tab: "compare", guildId: guild.id })} />
                <Menu.MenuItem id="vc-sd-snap" label="Take Snapshot Now"
                    action={() => void engine.scan("manual", [guild.id])} />
                <Menu.MenuCheckboxItem id="vc-sd-watch" label="Monitor Server" checked={monitored}
                    action={() => void engine.setGuildCfg(guild.id, { enabled: !monitored })} />
            </Menu.MenuItem>
        </Menu.MenuGroup>
    );
}

export default definePlugin({
    id: "ServerDiff",
    name: "ServerDiff",
    description: "Time machine for servers: structure snapshots, change diffs for channels, roles, permissions, and events, audit log attribution, rollback, and notifications.",
    authors: [TestcordDevs.dsghwww_41599],
    settings,

    contextMenus: {
        "guild-context": guildContext
    },

    start() {
        enableStyle(style);
        setOpener(openServerDiff);
        addHeaderBarButton("ServerDiff", () => <ServerDiffHeaderButton />);
        engine.start();
    },

    stop() {
        removeHeaderBarButton("ServerDiff");
        engine.stop();
        destroyBanners();
        setOpener(null);
        disableStyle(style);
    }
});

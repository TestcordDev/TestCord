/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getGuildAcronym } from "@utils/discord";
import type { Guild, RenderModalProps } from "@vencord/discord-types";
import { GuildStore, IconUtils, Modal, openModal, React, TabBar, useState, useStateFromStores } from "@webpack/common";

import { ChannelsTab } from "./tabs/ChannelsTab";
import { EmojisTab } from "./tabs/EmojisTab";
import { MembersTab } from "./tabs/MembersTab";
import { OverviewTab } from "./tabs/OverviewTab";
import { PermissionsTab } from "./tabs/PermissionsTab";
import { RolesTab } from "./tabs/RolesTab";
import { WebhooksTab } from "./tabs/WebhooksTab";

const tabs = [
    ["Overview", OverviewTab],
    ["Roles", RolesTab],
    ["Channels", ChannelsTab],
    ["Members", MembersTab],
    ["Emojis & Stickers", EmojisTab],
    ["Your Permissions", PermissionsTab],
    ["Webhooks", WebhooksTab],
] as const;

interface XRayProps extends RenderModalProps {
    guild: Guild;
}

export function openXRayModal(guild: Guild) {
    openModal(props => <XRayModal {...props} guild={guild} />);
}

function XRayModal({ guild: initialGuild, ...props }: XRayProps) {
    const guild = useStateFromStores([GuildStore], () => GuildStore.getGuild(initialGuild.id) ?? initialGuild, [initialGuild]);
    const id = React.useId();
    const [index, setIndex] = useState(0);
    const [, Tab] = tabs[index];
    const icon = IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 64 });

    return (
        <Modal
            {...props}
            size="xl"
            aria-label={`Server X-Ray: ${guild.name}`}
            title={
                <span className="vc-st-title">
                    {icon ? <img className="vc-st-guild-icon" src={icon} alt="" /> : (
                        <span className="vc-st-guild-icon" aria-hidden="true">{getGuildAcronym(guild)}</span>
                    )}
                    <span>{guild.name}<span className="vc-st-subtitle">{guild.id}</span></span>
                </span>
            }
            input={
                <TabBar
                    type="top"
                    look="brand"
                    aria-label="Server inspection"
                    selectedItem={`${id}-${index}`}
                    onItemSelect={(item: string) => setIndex(Number(item.slice(id.length + 1)))}
                    className="vc-st-tabs"
                >
                    {tabs.map(([label], i) => (
                        <TabBar.Item key={label} id={`${id}-${i}`} disableItemStyles className="vc-st-tab">{label}</TabBar.Item>
                    ))}
                </TabBar>
            }
        >
            <TabBar.Panel key={index} id={`${id}-${index}`}>
                <div className="vc-st-content vc-st-xray-content" tabIndex={0}>
                    <Tab guild={guild} />
                </div>
            </TabBar.Panel>
        </Modal>
    );
}

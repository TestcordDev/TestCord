/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TestcordRequestCoordinator } from "@api/index";
import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, ModalSize } from "@utils/modal";
import { useAwaiter } from "@utils/react";
import { findByPropsLazy } from "@webpack";
import { Button, GuildMemberCountStore, GuildMemberStore, GuildStore, PermissionsBits, PermissionStore, RelationshipStore, RestAPI, SnowflakeUtils, Text, useEffect, UserStore, useState } from "@webpack/common";

import constants from "../constants";
import { cl } from "../index";
import { InfoWithIcon } from "./InfoWithIcon";

const { leaveGuild } = findByPropsLazy("deleteGuild", "leaveGuild");

function ServerInfoComponent(props) {
    const { server, messages, recentMessages } = props;
    const serverIcon = server?.getIconSource("256", true)?.uri;

    return (
        <div className={cl("modalparent")}>
            <img src={serverIcon}></img>
            <div className={cl("info")}>
                <InfoWithIcon svg={constants.book}>{server.name}</InfoWithIcon>
                <InfoWithIcon svg={constants.clock}>{messages} messages from you</InfoWithIcon>
                <InfoWithIcon svg={constants.pastClock}>{recentMessages} messages from you in the past week</InfoWithIcon>
                <InfoWithIcon svg={constants.heart}>You have {RelationshipStore.getFriendIDs().filter(e => GuildMemberStore.isMember(server.id, e)).length} friends in the server</InfoWithIcon>
                <InfoWithIcon svg={constants.globe}>{GuildMemberCountStore.getMemberCount(server.id)} total members</InfoWithIcon>
                {PermissionStore.can(PermissionsBits.ADMINISTRATOR, server) && <InfoWithIcon svg={constants.crown}>You are an administrator in this server</InfoWithIcon>}
            </div>
        </div>
    );
}

export function GuildPruneModal(props) {
    const [joinedServers] = useState(() => {
        const currentUserId = UserStore.getCurrentUser()?.id;
        return Object.values(GuildStore.getGuilds()).filter(e => e && e.ownerId !== currentUserId);
    });

    const [index, setIndex] = useState(0);
    const currentServer = joinedServers[index];

    const [messages, setMessages] = useState("");
    const [recentMessages, setRecentMessages] = useState("");

    const [waited, setWaited] = useState(false);
    function ProcessNext(shouldLeave: boolean) {
        if (!currentServer) {
            props.onClose();
            return;
        }
        if (shouldLeave) {
            leaveGuild(currentServer.id);
        }
        if (joinedServers[index + 1]) {
            setIndex(index + 1);
            setMessages("??");
            setRecentMessages("??");
            setWaited(false);
        } else {
            props.onClose();
        }
    }

    useEffect(() => {
        if (!currentServer) return;
        const timer = setTimeout(() => {
            setWaited(true);
        }, 2000);
        return () => clearTimeout(timer);
    }, [index, currentServer]);

    useAwaiter(async () => {
        const userId = UserStore.getCurrentUser()?.id;
        if (!currentServer || !userId) return null;
        const totalUrl = `/guilds/${currentServer.id}/messages/search?author_id=${userId}`;
        const recentUrl = `/guilds/${currentServer.id}/messages/search?author_id=${userId}&min_id=${SnowflakeUtils.fromTimestamp(Date.now() - (7 * 24 * 60 * 60 * 1000))}`;

        // Independent counts; parallelize under the TestcordHelper network
        // optimizations toggle (one RTT instead of two). Default stays sequential.
        if (TestcordRequestCoordinator.networkOptimizationsEnabled()) {
            const [response, recentResponse] = await Promise.all([
                RestAPI.get({ url: totalUrl }),
                RestAPI.get({ url: recentUrl }),
            ]);
            setMessages((response.body?.total_results ?? 0).toString());
            setRecentMessages((recentResponse.body?.total_results ?? 0).toString());
        } else {
            const response = await RestAPI.get({ url: totalUrl });
            const recentResponse = await RestAPI.get({ url: recentUrl });
            setMessages((response.body?.total_results ?? 0).toString());
            setRecentMessages((recentResponse.body?.total_results ?? 0).toString());
        }
        return null;
    }, {
        deps: [index],
        fallbackValue: null
    });

    return (
        <ModalRoot {...props} size={ModalSize.MEDIUM}>
            <ModalHeader separator={false}>
                <Text color="header-primary" variant="heading-lg/semibold" tag="h1" style={{ flexGrow: 1 }}>
                    Server Prune ({currentServer ? index + 1 : 0}/{joinedServers.length})
                </Text>
                <ModalCloseButton onClick={props.onClose} />
            </ModalHeader>
            <ModalContent scrollbarType="none">
                {currentServer ? (
                    <>
                        <ServerInfoComponent server={currentServer} messages={messages} recentMessages={recentMessages} />
                        <div className={cl("buttongroup")}>
                            <Button onClick={() => ProcessNext(false)} disabled={!waited} color={Button.Colors.GREEN}>Keep</Button>
                            <Button onClick={() => ProcessNext(true)} disabled={!waited} color={Button.Colors.RED}>Leave</Button>
                        </div>
                    </>
                ) : (
                    <Text color="header-primary" variant="heading-md/normal">No servers to prune.</Text>
                )}
            </ModalContent>
        </ModalRoot>
    );
}

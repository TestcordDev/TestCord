/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Guild } from "@vencord/discord-types";
import { ChannelStore, SnowflakeUtils, UserStore, useStateFromStores } from "@webpack/common";
import type { ReactNode } from "react";

import { CopyText, Section } from "../components";

const verification = ["None", "Low", "Medium", "High", "Highest"];
const nsfwLevel = ["Default", "Explicit", "Safe", "Age-restricted"];
const mfaLevel = ["None", "Elevated"];
const notifications = ["All messages", "Only mentions"];
const contentFilter = ["Disabled", "Members without roles", "All members"];

function Row({ label, children }: { label: string; children: ReactNode; }) {
    return (
        <div className="vc-st-detail">
            <dt>{label}</dt>
            <dd>{children ?? "Unknown"}</dd>
        </div>
    );
}

function ChannelValue({ id }: { id: string; }) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(id), [id]);
    return (
        <>
            {channel ? `#${channel.name}` : "Unknown channel"}{" "}
            <CopyText className="vc-st-id" value={id} label="channel ID" />
        </>
    );
}

export function OverviewTab({ guild }: { guild: Guild; }) {
    const owner = useStateFromStores([UserStore], () => UserStore.getUser(guild.ownerId), [guild.ownerId]);
    const features = Array.from(guild.features ?? []).sort();
    const ownerName = owner ? owner.globalName ? `${owner.globalName} (@${owner.username})` : `@${owner.username}` : "Unknown user";

    return (
        <div className="vc-st-overview">
            <div className="vc-st-overview-summary">
                <Section title="Identity">
                    <dl className="vc-st-details">
                        <Row label="Name">{guild.name}</Row>
                        <Row label="ID"><CopyText className="vc-st-id" value={guild.id} label="server ID" /></Row>
                        <Row label="Owner">{ownerName}{" "}<CopyText className="vc-st-id" value={guild.ownerId} label="owner ID" /></Row>
                        <Row label="Created">{new Date(SnowflakeUtils.extractTimestamp(guild.id)).toLocaleString()}</Row>
                        {guild.vanityURLCode ? (
                            <Row label="Vanity invite"><CopyText value={`https://discord.gg/${guild.vanityURLCode}`} label="vanity invite">discord.gg/{guild.vanityURLCode}</CopyText></Row>
                        ) : null}
                        {guild.description ? <Row label="Description">{guild.description}</Row> : null}
                    </dl>
                </Section>
                <Section title="Boosts">
                    <dl className="vc-st-details">
                        <Row label="Premium tier">Tier {guild.premiumTier}</Row>
                        <Row label="Boost count">{guild.premiumSubscriberCount}</Row>
                        <Row label="Progress bar">{guild.premiumProgressBarEnabled ? "On" : "Off"}</Row>
                    </dl>
                </Section>
                <Section title={`Features (${features.length})`}>
                    {features.length ? (
                        <div className="vc-st-pills">
                            {features.map(feature => <span className="vc-st-pill" key={feature}>{feature.replaceAll("_", " ")}</span>)}
                        </div>
                    ) : <p className="vc-st-muted">No server features.</p>}
                </Section>
            </div>
            <Section title="Configuration">
                <dl className="vc-st-details">
                    <Row label="Verification">{verification[guild.verificationLevel]}</Row>
                    <Row label="NSFW level">{nsfwLevel[guild.nsfwLevel]}</Row>
                    <Row label="MFA requirement">{mfaLevel[guild.mfaLevel]}</Row>
                    <Row label="Default notifications">{notifications[guild.defaultMessageNotifications]}</Row>
                    <Row label="Explicit content filter">{contentFilter[guild.explicitContentFilter]}</Row>
                    {guild.afkChannelId ? <Row label="AFK channel"><ChannelValue id={guild.afkChannelId} /></Row> : null}
                    <Row label="AFK timeout">{guild.afkTimeout == null ? null : `${guild.afkTimeout}s`}</Row>
                    {guild.systemChannelId ? <Row label="System channel"><ChannelValue id={guild.systemChannelId} /></Row> : null}
                    {guild.rulesChannelId ? <Row label="Rules channel"><ChannelValue id={guild.rulesChannelId} /></Row> : null}
                    {guild.publicUpdatesChannelId ? <Row label="Public updates channel"><ChannelValue id={guild.publicUpdatesChannelId} /></Row> : null}
                    <Row label="Preferred locale">{guild.preferredLocale}</Row>
                </dl>
            </Section>
        </div>
    );
}

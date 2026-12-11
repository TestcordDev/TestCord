/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { TextIcon } from "@components/Icons";
import type { Guild } from "@vencord/discord-types";
import { ChannelStore, Constants, useEffect, useState, useStateFromStores } from "@webpack/common";

import { CopyText, Section } from "../components";
import { discordRest } from "../requests";

interface Webhook {
    id: string;
    name: string | null;
    channel_id: string | null;
}

function WebhookRow({ hook }: { hook: Webhook; }) {
    const id = hook.channel_id;
    const channel = useStateFromStores([ChannelStore], () => id ? ChannelStore.getChannel(id) : null, [id]);
    return (
        <li className="vc-st-record">
            <div className="vc-st-record-main">
                <span>{hook.name ?? "Unnamed webhook"}</span>
                {id ? (
                    <CopyText className="vc-st-icon-label vc-st-muted" value={id} label="webhook channel ID">
                        <TextIcon width={14} height={14} aria-hidden="true" />{channel?.name ?? "Unknown channel"}
                    </CopyText>
                ) : <span className="vc-st-muted">No channel</span>}
            </div>
            <CopyText className="vc-st-id" value={hook.id} label="webhook ID" />
        </li>
    );
}

export function WebhooksTab({ guild }: { guild: Guild; }) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<Webhook[] | "loading" | "denied" | "error">("loading");

    useEffect(() => {
        let current = true;
        setResult("loading");
        discordRest.get({ url: Constants.Endpoints.GUILD_WEBHOOKS(guild.id) }).then(({ body }: { body: Webhook[]; }) => {
            if (current) setResult(body.map(({ id, name, channel_id }) => ({ id, name, channel_id })));
        }).catch((error: unknown) => {
            if (!current) return;
            const denied = typeof error === "object" && error !== null && "status" in error && error.status === 403;
            setResult(denied ? "denied" : "error");
        });
        return () => { current = false; };
    }, [guild.id, attempt]);

    return (
        <Section title={Array.isArray(result) ? `Webhooks (${result.length})` : "Webhooks"}>
            {result === "loading" ? <p className="vc-st-muted" role="status">Loading webhooks…</p> : result === "denied" ? (
                <p className="vc-st-muted">You need Manage Webhooks permission to view this list.</p>
            ) : result === "error" ? (
                <div className="vc-st-toolbar">
                    <p className="vc-st-danger" role="status">Couldn't load webhooks.</p>
                    <Button size="small" variant="secondary" onClick={() => setAttempt(n => n + 1)}>Retry</Button>
                </div>
            ) : result.length ? (
                <ul className="vc-st-list">
                    {result.map(hook => <WebhookRow key={hook.id} hook={hook} />)}
                </ul>
            ) : <p className="vc-st-muted">No webhooks.</p>}
        </Section>
    );
}

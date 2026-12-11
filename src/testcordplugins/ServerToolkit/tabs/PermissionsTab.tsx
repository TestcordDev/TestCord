/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CheckmarkLargeBoldIcon, XSmallIcon } from "@components/Icons";
import { getPermissionTitle } from "@plugins/permissionsViewer/utils";
import { makeLazy } from "@utils/lazy";
import type { Guild } from "@vencord/discord-types";
import { PermissionsBits, PermissionStore, UserStore, useStateFromStores } from "@webpack/common";

import { Section } from "../components";

export const permissionEntries = makeLazy(() => Array.from(
    new Set(Object.values(PermissionsBits).filter(bit => typeof bit === "bigint" && bit > 0n && (bit & (bit - 1n)) === 0n)),
    bit => ({ bit, label: getPermissionTitle(bit) })
));

export function PermissionsTab({ guild }: { guild: Guild; }) {
    const owner = useStateFromStores([UserStore], () => UserStore.getCurrentUser().id === guild.ownerId, [guild.ownerId]);
    const perms = useStateFromStores([PermissionStore], () => PermissionStore.getGuildPermissions(guild), [guild]);
    const admin = (perms & PermissionsBits.ADMINISTRATOR) !== 0n;

    return (
        <Section title="Server permissions">
            <p className="vc-st-muted">{owner ? "Server owner" : admin ? "Administrator" : "Member"}. Channel overrides aren't included.</p>
            <ul className="vc-st-permissions">
                {permissionEntries().map(({ bit, label }) => {
                    const allowed = owner || admin || (perms & bit) === bit;
                    const Icon = allowed ? CheckmarkLargeBoldIcon : XSmallIcon;
                    return (
                        <li key={String(bit)} data-allowed={allowed}>
                            <Icon width={16} height={16} aria-label={allowed ? "Granted" : "Not granted"} /> {label}
                        </li>
                    );
                })}
            </ul>
        </Section>
    );
}

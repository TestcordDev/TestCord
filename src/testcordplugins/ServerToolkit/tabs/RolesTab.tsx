/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TextButton } from "@components/Button";
import { ChevronSmallDownIcon, ChevronSmallRightIcon, CopyIcon } from "@components/Icons";
import type { Guild, Role } from "@vencord/discord-types";
import { GuildRoleStore, PermissionsBits, useMemo, useState, useStateFromStores } from "@webpack/common";

import { CopyText, Section, ToolkitInput } from "../components";
import { permissionEntries } from "./PermissionsTab";

function RolePermissions({ role }: { role: Role; }) {
    const admin = (role.permissions & PermissionsBits.ADMINISTRATOR) !== 0n;
    const enabled = admin ? [] : permissionEntries().filter(({ bit }) => (role.permissions & bit) === bit);
    return (
        <div className="vc-st-role-permissions">
            {admin ? <p>Administrator grants all permissions.</p> : !enabled.length ? (
                <p className="vc-st-muted">No permissions granted by this role.</p>
            ) : (
                <div className="vc-st-pills">
                    {enabled.map(({ bit, label }) => <span key={String(bit)} className="vc-st-pill">{label}</span>)}
                </div>
            )}
        </div>
    );
}

export function RolesTab({ guild }: { guild: Guild; }) {
    const [filter, setFilter] = useState("");
    const [selected, setSelected] = useState<string | null>(null);
    const snapshot = useStateFromStores([GuildRoleStore], () => GuildRoleStore.getRolesSnapshot(guild.id), [guild.id]);
    const roles = useMemo(() => Object.values(snapshot ?? {}).sort((a, b) => b.position - a.position), [snapshot]);
    const query = filter.trim().toLowerCase();
    const filtered = roles.filter(r => r.name.toLowerCase().includes(query) || r.id.includes(query));

    return (
        <Section title={`Roles (${roles.length})`}>
            <ToolkitInput fullWidth aria-label="Filter roles" placeholder="Filter by role name or ID…" value={filter} onChange={setFilter} />
            {filtered.length ? (
                <ul className="vc-st-list">
                    {filtered.map(role => {
                        const color = role.colorStrings?.primaryColor || role.colorString || (role.color ? `#${role.color.toString(16).padStart(6, "0")}` : null);
                        const expanded = selected === role.id;
                        const Chevron = expanded ? ChevronSmallDownIcon : ChevronSmallRightIcon;
                        return (
                            <li key={role.id} className="vc-st-role" data-expanded={expanded}>
                                {color ? (
                                    <CopyText className="vc-st-swatch-button" value={color} label="role color">
                                        <span className="vc-st-swatch" style={{ backgroundColor: color }} />
                                    </CopyText>
                                ) : <span className="vc-st-swatch" title="Default role color" />}
                                <TextButton type="button" variant="secondary" className="vc-st-disclosure" aria-expanded={expanded} onClick={() => setSelected(expanded ? null : role.id)}>
                                    <span>{role.name}</span><Chevron width={16} height={16} aria-hidden="true" />
                                </TextButton>
                                <CopyText value={role.name} label="role name" className="vc-st-icon-button">
                                    <CopyIcon width={16} height={16} aria-hidden="true" />
                                </CopyText>
                                <div className="vc-st-role-meta vc-st-pills">
                                    {role.hoist ? <span className="vc-st-pill">Hoisted</span> : null}
                                    {role.mentionable ? <span className="vc-st-pill">Mentionable</span> : null}
                                    {role.managed ? <span className="vc-st-pill">Managed</span> : null}
                                    {role.tags?.bot_id ? <span className="vc-st-pill">Bot</span> : null}
                                    {role.tags && "premium_subscriber" in role.tags ? <span className="vc-st-pill">Booster</span> : null}
                                    <CopyText className="vc-st-id" value={role.id} label="role ID" />
                                </div>
                                {expanded ? <RolePermissions role={role} /> : null}
                            </li>
                        );
                    })}
                </ul>
            ) : <p className="vc-st-muted">{query ? "No roles match this filter." : "No roles are loaded."}</p>}
        </Section>
    );
}

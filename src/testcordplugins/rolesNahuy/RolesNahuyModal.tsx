/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import ErrorBoundary from "@components/ErrorBoundary";
import type { Guild, RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, GuildRoleStore, Modal, openModalLazy, PermissionsBits, ScrollerThin, Text, Tooltip, useEffect, useMemo, useState } from "@webpack/common";

import { AllowIcon, ChevronIcon, DenyIcon, HashIcon, SpeakerIcon } from "./icons";
import {
    analyzeRole,
    bitsOf,
    buildLayout,
    ChannelRow,
    cl,
    countRoleOverwrites,
    createTitleResolver,
    diffOverwrites,
    filterRows,
    isVoiceType,
    KindFilter,
    loadGetGuildPermissionSpecMap,
    Overwrite,
    RELATION_META,
    TitleResolver,
    Tri,
    VisibleCategoryRow
} from "./utils";

const NO_COLOR = "var(--text-muted, #949ba4)";

const KIND_OPTIONS: Array<{ value: KindFilter; label: string; }> = [
    { value: "all", label: "All" },
    { value: "allow", label: "Has Allow" },
    { value: "deny", label: "Has Deny" }
];

const TRI_LABEL: Record<Tri, string> = {
    allow: "allow",
    deny: "deny",
    none: "unset"
};

function toggleIn(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                       */
/* ------------------------------------------------------------------ */

function Pills({ overwrite }: { overwrite: Overwrite; }) {
    const allow = bitsOf(overwrite.allow).length;
    const deny = bitsOf(overwrite.deny).length;

    return (
        <span className={cl("pills")}>
            {allow > 0 && <span className={cl("pill", "pill-allow")} title="Allowed">+{allow}</span>}
            {deny > 0 && <span className={cl("pill", "pill-deny")} title="Denied">-{deny}</span>}
        </span>
    );
}

function PermGroup({ mask, tone, titleOf }: { mask: bigint; tone: "allow" | "deny"; titleOf: TitleResolver; }) {
    const bits = bitsOf(mask);
    if (bits.length === 0) return null;

    return (
        <div className={cl("perm-group")}>
            <span className={cl("perm-group-icon", `perm-group-icon-${tone}`)}>
                {tone === "allow" ? <AllowIcon /> : <DenyIcon />}
            </span>
            <div className={cl("perm-chips")}>
                {bits.map(bit => (
                    <span key={String(bit)} className={cl("perm-chip", `perm-chip-${tone}`)}>
                        {titleOf(bit)}
                    </span>
                ))}
            </div>
        </div>
    );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "allow" | "deny"; }) {
    return (
        <div className={cl("stat")}>
            <Text variant="heading-md/semibold" className={tone ? cl(`stat-value-${tone}`) : undefined}>
                {value}
            </Text>
            <Text variant="text-xs/normal" className={cl("stat-label")}>{label}</Text>
        </div>
    );
}

function TopList({ title, items, tone, titleOf }: {
    title: string;
    items: Array<[bigint, number]>;
    tone: "allow" | "deny";
    titleOf: TitleResolver;
}) {
    if (items.length === 0) return null;

    return (
        <div className={cl("top")}>
            <Text variant="text-xs/semibold" className={cl("top-title")}>{title}</Text>
            <div className={cl("perm-chips")}>
                {items.map(([bit, count]) => (
                    <span key={String(bit)} className={cl("perm-chip", `perm-chip-${tone}`)}>
                        {titleOf(bit)} <b>×{count}</b>
                    </span>
                ))}
            </div>
        </div>
    );
}

function TriBadge({ state }: { state: Tri; }) {
    return <span className={cl("tri", `tri-${state}`)}>{TRI_LABEL[state]}</span>;
}

/* ------------------------------------------------------------------ */
/* Tree                                                               */
/* ------------------------------------------------------------------ */

function ChannelDetails({ row, titleOf }: { row: ChannelRow; titleOf: TitleResolver; }) {
    const { overwrite, parent, relation } = row;
    const showDiff = relation === "differs" || relation === "added" || relation === "removed";
    const diff = showDiff ? diffOverwrites(parent, overwrite) : [];

    return (
        <div className={cl("details")}>
            <Text variant="text-sm/normal" className={cl("details-note")}>{RELATION_META[relation].hint}</Text>

            {overwrite && (
                <>
                    <PermGroup mask={overwrite.allow} tone="allow" titleOf={titleOf} />
                    <PermGroup mask={overwrite.deny} tone="deny" titleOf={titleOf} />
                </>
            )}

            {diff.length > 0 && (
                <div className={cl("diff")}>
                    <Text variant="text-xs/semibold" className={cl("diff-title")}>Differences from category</Text>
                    {diff.map(({ bit, from, to }) => (
                        <div key={String(bit)} className={cl("diff-line")}>
                            <span className={cl("diff-name")}>{titleOf(bit)}</span>
                            <TriBadge state={from} />
                            <span className={cl("diff-arrow")}>→</span>
                            <TriBadge state={to} />
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

function ChannelRowView({ row, expanded, onToggle, titleOf }: {
    row: ChannelRow;
    expanded: boolean;
    onToggle: () => void;
    titleOf: TitleResolver;
}) {
    const { channel, overwrite, relation } = row;
    const meta = RELATION_META[relation];

    return (
        <div className={cl("channel", { "channel-synced": relation === "synced" })}>
            <div className={cl("channel-head")} role="button" tabIndex={0} onClick={onToggle}>
                <span className={cl("channel-icon")}>
                    {isVoiceType(channel.type) ? <SpeakerIcon /> : <HashIcon />}
                </span>
                <Text variant="text-md/normal" className={cl("channel-name")}>{channel.name}</Text>

                {meta.label && (
                    <Tooltip text={meta.hint}>
                        {props => (
                            <span {...props} className={cl("chip", `chip-${relation}`)}>{meta.label}</span>
                        )}
                    </Tooltip>
                )}

                {overwrite && <Pills overwrite={overwrite} />}
                <ChevronIcon open={expanded} />
            </div>

            {expanded && <ChannelDetails row={row} titleOf={titleOf} />}
        </div>
    );
}

function CategoryBlock({ row, open, onToggle, expanded, onToggleChannel, titleOf }: {
    row: VisibleCategoryRow;
    open: boolean;
    onToggle: () => void;
    expanded: ReadonlySet<string>;
    onToggleChannel: (id: string) => void;
    titleOf: TitleResolver;
}) {
    const { category, overwrite, channels, total } = row;

    return (
        <div className={cl("category")}>
            <div className={cl("category-head")} role="button" tabIndex={0} onClick={onToggle}>
                <ChevronIcon open={open} />
                <Text variant="text-sm/semibold" className={cl("category-name")}>
                    {category ? category.name : "Uncategorized"}
                </Text>
                {overwrite && <Pills overwrite={overwrite} />}
                <span className={cl("category-count")}>
                    {channels.length === total ? total : `${channels.length} / ${total}`}
                </span>
            </div>

            {open && (
                <>
                    {overwrite && (
                        <div className={cl("category-perms")}>
                            <PermGroup mask={overwrite.allow} tone="allow" titleOf={titleOf} />
                            <PermGroup mask={overwrite.deny} tone="deny" titleOf={titleOf} />
                        </div>
                    )}

                    {channels.map(channelRow => (
                        <ChannelRowView
                            key={channelRow.channel.id}
                            row={channelRow}
                            expanded={expanded.has(channelRow.channel.id)}
                            onToggle={() => onToggleChannel(channelRow.channel.id)}
                            titleOf={titleOf}
                        />
                    ))}
                </>
            )}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Modal                                                              */
/* ------------------------------------------------------------------ */

function RolesNahuyModalComponent({ guild, modalProps }: { guild: Guild; modalProps: RenderModalProps; }) {
    // bumped whenever channels or roles change so the view stays live
    const [tick, setTick] = useState(0);

    const [roleId, setRoleId] = useState(guild.id); // @everyone by default
    const [roleQuery, setRoleQuery] = useState("");
    const [query, setQuery] = useState("");
    const [kind, setKind] = useState<KindFilter>("all");
    const [onlyOverrides, setOnlyOverrides] = useState(true);
    const [hideSynced, setHideSynced] = useState(false);
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

    useEffect(() => {
        const bump = () => setTick(value => value + 1);

        ChannelStore.addChangeListener(bump);
        GuildRoleStore.addChangeListener(bump);

        return () => {
            ChannelStore.removeChangeListener(bump);
            GuildRoleStore.removeChangeListener(bump);
        };
    }, []);

    const layout = useMemo(() => buildLayout(guild.id), [guild.id, tick]);
    const roles = useMemo(
        () => [...GuildRoleStore.getSortedRoles(guild.id)].sort((a, b) => b.position - a.position),
        [guild.id, tick]
    );
    const overwriteCounts = useMemo(() => countRoleOverwrites(layout), [layout]);
    const titleOf = useMemo(() => createTitleResolver(guild), [guild.id]);

    const role = roles.find(r => r.id === roleId) ?? roles[0];
    const activeRoleId = role?.id ?? guild.id;

    const analysis = useMemo(() => analyzeRole(layout, activeRoleId), [layout, activeRoleId]);
    const visible = useMemo(
        () => filterRows(analysis.rows, { query, kind, onlyOverrides, hideSynced }),
        [analysis, query, kind, onlyOverrides, hideSynced]
    );

    const filteredRoles = useMemo(() => {
        const q = roleQuery.trim().toLowerCase();
        return q ? roles.filter(r => r.name.toLowerCase().includes(q)) : roles;
    }, [roles, roleQuery]);

    if (!role) {
        return (
            <Modal {...modalProps} size="xl" title="Roles Nahuy">
                <div className={cl("empty")}>
                    <Text variant="heading-lg/normal">Could not load server roles.</Text>
                </div>
            </Modal>
        );
    }

    const { summary } = analysis;
    const isAdmin = (role.permissions & PermissionsBits.ADMINISTRATOR) === PermissionsBits.ADMINISTRATOR;
    const serverPerms = bitsOf(role.permissions).length;
    const searching = query.trim() !== "";

    const expandAll = () => setExpanded(new Set(visible.flatMap(row => row.channels.map(c => c.channel.id))));

    return (
        <Modal {...modalProps} size="xl" title={`Roles Nahuy: ${guild.name}`}>
            <div className={cl("container")}>
                <div className={cl("sidebar")}>
                    <input
                        className={cl("input")}
                        placeholder="Search roles"
                        value={roleQuery}
                        onChange={e => setRoleQuery(e.currentTarget.value)}
                    />

                    <ScrollerThin className={cl("role-list")} orientation="auto">
                        {filteredRoles.map(r => (
                            <div
                                key={r.id}
                                className={cl("role", { "role-active": r.id === role.id })}
                                role="button"
                                tabIndex={0}
                                onClick={() => setRoleId(r.id)}
                            >
                                <span className={cl("role-dot")} style={{ backgroundColor: r.colorString || NO_COLOR }} />
                                <Text variant="text-md/normal" className={cl("role-name")}>{r.name}</Text>
                                <span
                                    className={cl("badge", { "badge-empty": !overwriteCounts.get(r.id) })}
                                    title="Categories and channels with overwrites for this role"
                                >
                                    {overwriteCounts.get(r.id) ?? 0}
                                </span>
                            </div>
                        ))}

                        {filteredRoles.length === 0 && (
                            <Text variant="text-sm/normal" className={cl("muted")}>No roles found</Text>
                        )}
                    </ScrollerThin>
                </div>

                <div className={cl("divider")} />

                <div className={cl("main")}>
                    <div className={cl("summary")}>
                        <div className={cl("summary-head")}>
                            <span className={cl("role-dot")} style={{ backgroundColor: role.colorString || NO_COLOR }} />
                            <Text variant="heading-lg/semibold">{role.name}</Text>
                            <span className={cl("muted")}>Server permissions: {serverPerms}</span>
                        </div>

                        {isAdmin && (
                            <div className={cl("banner")}>
                                This role has Administrator, so channel permission overwrites do not restrict it.
                            </div>
                        )}

                        <div className={cl("stats")}>
                            <Stat label="channels with overwrites" value={`${summary.channelsWithOverwrite} / ${summary.channels}`} />
                            <Stat label="categories with overwrites" value={`${summary.categoriesWithOverwrite} / ${summary.categories}`} />
                            <Stat label="synced with category" value={summary.inherited} />
                            <Stat label="custom (not synced)" value={summary.own} />
                            <Stat label="channels with allow" value={summary.withAllow} tone="allow" />
                            <Stat label="channels with deny" value={summary.withDeny} tone="deny" />
                        </div>

                        <div className={cl("tops")}>
                            <TopList title="Most frequently allowed" items={summary.topAllowed} tone="allow" titleOf={titleOf} />
                            <TopList title="Most frequently denied" items={summary.topDenied} tone="deny" titleOf={titleOf} />
                        </div>
                    </div>

                    <div className={cl("toolbar")}>
                        <input
                            className={cl("input", "input-grow")}
                            placeholder="Search channels and categories"
                            value={query}
                            onChange={e => setQuery(e.currentTarget.value)}
                        />

                        <div className={cl("segmented")}>
                            {KIND_OPTIONS.map(option => (
                                <button
                                    key={option.value}
                                    type="button"
                                    className={cl("seg", { "seg-active": kind === option.value })}
                                    onClick={() => setKind(option.value)}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>

                        <label className={cl("toggle")}>
                            <input type="checkbox" checked={onlyOverrides} onChange={e => setOnlyOverrides(e.currentTarget.checked)} />
                            Only with overwrites
                        </label>
                        <label className={cl("toggle")}>
                            <input type="checkbox" checked={hideSynced} onChange={e => setHideSynced(e.currentTarget.checked)} />
                            Hide inherited
                        </label>

                        <button type="button" className={cl("seg", "seg-solo")} onClick={expandAll}>Expand all</button>
                        <button type="button" className={cl("seg", "seg-solo")} onClick={() => setExpanded(new Set())}>Collapse all</button>
                    </div>

                    <ScrollerThin className={cl("tree")} orientation="auto">
                        {visible.length === 0 ? (
                            <div className={cl("empty")}>
                                <Text variant="heading-md/normal">Nothing found</Text>
                                <Text variant="text-sm/normal" className={cl("muted")}>
                                    {onlyOverrides
                                        ? "This role has no overwrites in channels visible to you, or they are hidden by the active filters."
                                        : "No channels match the current search and filters."}
                                </Text>
                            </div>
                        ) : (
                            visible.map(row => {
                                const key = row.category?.id ?? "none";

                                return (
                                    <CategoryBlock
                                        key={key}
                                        row={row}
                                        open={searching || !collapsed.has(key)}
                                        onToggle={() => setCollapsed(prev => toggleIn(prev, key))}
                                        expanded={expanded}
                                        onToggleChannel={id => setExpanded(prev => toggleIn(prev, id))}
                                        titleOf={titleOf}
                                    />
                                );
                            })
                        )}
                    </ScrollerThin>

                    <Text variant="text-xs/normal" className={cl("footnote")}>
                        "Inherited" means the channel's overwrites are an exact copy of its category's overwrites (Discord has no live permission inheritance).
                    </Text>
                </div>
            </div>
        </Modal>
    );
}

const RolesNahuyModal = ErrorBoundary.wrap(RolesNahuyModalComponent);

export default function openRolesNahuyModal(guild: Guild) {
    return openModalLazy(async () => {
        try {
            await loadGetGuildPermissionSpecMap();
        } catch {
            // permission titles fall back to prettified bit names
        }

        return modalProps => <RolesNahuyModal modalProps={modalProps} guild={guild} />;
    });
}

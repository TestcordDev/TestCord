/*
 * EditRoles
 * Ported from mwittrien/BetterDiscordAddons/Plugins/EditRoles (DevilBro)
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Client-only role overrides: name, colour, icon URL and icon removal. Applied
 * by wrapping GuildRoleStore so every role rendering (member list, mentions,
 * role picker, profiles) sees the override, and by wrapping
 * GuildMemberStore.getMember so the highest overridden role colour/icon in a
 * member's role list wins — matching upstream behaviour without server edits.
 */

import { definePluginSettings } from "@api/Settings";
import { Button, GuildMemberStore, GuildRoleStore, Menu, React, TextInput } from "@webpack/common";
import { openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";

import { applyRoleOverride, normalizeColor, RoleOverride, RoleOverrideMap } from "./logic";

const settings = definePluginSettings({
    roles: {
        type: OptionType.CUSTOM,
        description: "Local role overrides (managed from the plugin settings)",
        default: {} as RoleOverrideMap,
        hidden: true
    },
    manage: {
        type: OptionType.COMPONENT,
        component: RoleOverrideManager
    }
});

function getMap(): RoleOverrideMap {
    return (settings.store.roles ?? {}) as RoleOverrideMap;
}

function setOverride(roleId: string, override: RoleOverride | null) {
    const next = { ...getMap() };
    const clean = override && Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined && v !== ""));
    if (clean && Object.keys(clean).length) next[roleId] = clean;
    else delete next[roleId];
    settings.store.roles = next;
    (GuildRoleStore as any).emitChange?.();
}

function RoleOverrideManager() {
    const [, force] = React.useReducer(x => x + 1, 0);
    const [roleId, setRoleId] = React.useState("");
    const [draft, setDraft] = React.useState<RoleOverride>({});

    const pick = (id: string) => { setRoleId(id); setDraft({ ...getMap()[id] }); };

    return (
        <div>
            <TextInput placeholder="Role ID (right-click role → Copy Role ID)" value={roleId} onChange={pick} />
            <TextInput placeholder="Custom name" value={draft.name ?? ""} onChange={v => setDraft({ ...draft, name: v })} />
            <TextInput placeholder="Colour #rrggbb" value={draft.color ?? ""} onChange={v => setDraft({ ...draft, color: normalizeColor(v) ?? v })} />
            <TextInput placeholder="Icon URL (type - to remove)" value={draft.icon ?? ""} onChange={v => setDraft({ ...draft, icon: v === "-" ? null : v })} />
            <Button onClick={() => { setOverride(roleId, draft); force(); }} disabled={!roleId}>Save</Button>
            <Button color={Button.Colors.RED} onClick={() => { setOverride(roleId, null); setDraft({}); force(); }} disabled={!roleId}>Reset</Button>
            <Button color={Button.Colors.RED} onClick={() => { settings.store.roles = {}; force(); (GuildRoleStore as any).emitChange?.(); }}>Reset all</Button>
            <div>Overridden roles: {Object.keys(getMap()).length}</div>
        </div>
    );
}

const channelRoleMenu = (children: any[], props: { role?: any; guild?: any; }) => {
    const role = props?.role;
    if (!role?.id) return;
    const has = !!getMap()[role.id];
    const items = [(
        <Menu.MenuItem
            id="vc-edit-roles"
            label="Edit Role (local)"
            action={() => openModal(p => <RoleEditor role={role} onClose={() => p.onClose()} />)}
        />
    )];
    if (has) {
        items.push((
            <Menu.MenuItem
                id="vc-edit-roles-reset"
                label="Reset Role Override"
                color="danger"
                action={() => setOverride(role.id, null)}
            />
        ));
    }
    children.splice(-1, 0, <Menu.MenuGroup>{items}</Menu.MenuGroup>);
};

function RoleEditor({ role, onClose }: { role: any; onClose(): void; }) {
    const [draft, setDraft] = React.useState<RoleOverride>({ ...getMap()[role.id] });
    return (
        <div style={{ padding: 16, width: 420 }}>
            <h3 style={{ marginTop: 0 }}>Edit role “{role.name}” (local only)</h3>
            <TextInput placeholder="Custom name" value={draft.name ?? ""} onChange={v => setDraft({ ...draft, name: v })} />
            <TextInput placeholder="Colour #rrggbb" value={draft.color ?? ""} onChange={v => setDraft({ ...draft, color: v })} />
            <TextInput placeholder="Icon URL (type - to remove)" value={draft.icon ?? ""} onChange={v => setDraft({ ...draft, icon: v === "-" ? null : v })} />
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <Button onClick={() => { setOverride(role.id, draft); onClose(); }}>Save</Button>
                <Button color={Button.Colors.RED} onClick={() => { setOverride(role.id, null); onClose(); }}>Reset</Button>
                <Button look={Button.Looks.LINK} color={Button.Colors.TRANSPARENT} onClick={onClose}>Cancel</Button>
            </div>
        </div>
    );
}

let patched = false;
let originalGetRole: any;
let originalGetRoles: any;
let originalGetMember: any;

export default definePlugin({
    name: "EditRoles",
    description: "Locally override role names, colours and icons. Only affects your client.",
    authors: [{ name: "DevilBro", id: 278543574059057154n }],
    settings,

    contextMenus: {
        "role-context": channelRoleMenu
    },

    start() {
        if (patched) return;
        patched = true;
        const roleStore = GuildRoleStore as any;
        const memberStore = GuildMemberStore as any;
        originalGetMember = memberStore.getMember;
        memberStore.getMember = function (guildId: string, userId: string) {
            const member = originalGetMember.call(this, guildId, userId);
            const map = getMap();
            if (!member || !Object.keys(map).length) return member;
            const roles: string[] = member.roles ?? [];
            let colorRole: any, iconRole: any;
            for (const id of roles) {
                const base = originalGetRole.call(roleStore, guildId, id);
                if (!base) continue;
                const ov = map[id];
                if ((base.colorString || ov?.color) && (!colorRole || colorRole.position < base.position)) colorRole = base;
                if ((base.icon || ov?.icon) && (!iconRole || iconRole.position < base.position)) iconRole = base;
            }
            const color = colorRole && normalizeColor(map[colorRole.id]?.color ?? "");
            const icon = iconRole && map[iconRole.id]?.icon;
            if (!color && !icon) return member;
            return {
                ...member,
                ...(color ? { colorString: color, colorStrings: undefined } : {}),
                ...(icon ? { iconRoleId: iconRole.id } : {})
            };
        };

        originalGetRole = roleStore.getRole;
        originalGetRoles = roleStore.getRoles;
        roleStore.getRole = function (guildId: string, roleId: string) {
            const role = originalGetRole.call(this, guildId, roleId);
            if (!role) return role;
            const ov = getMap()[role.id];
            return ov ? applyRoleOverride(role, ov) : role;
        };
        roleStore.getRoles = function (guildId: string) {
            const roles = originalGetRoles.call(this, guildId);
            const map = getMap();
            if (!roles || !Object.keys(map).length) return roles;
            const next: any = {};
            for (const id in roles) next[id] = map[id] ? applyRoleOverride(roles[id], map[id]) : roles[id];
            return next;
        };
    },

    stop() {
        if (!patched) return;
        patched = false;
        const roleStore = GuildRoleStore as any;
        if (originalGetMember) (GuildMemberStore as any).getMember = originalGetMember;
        if (originalGetRole) roleStore.getRole = originalGetRole;
        if (originalGetRoles) roleStore.getRoles = originalGetRoles;
        originalGetRole = originalGetRoles = originalGetMember = null;
        roleStore.emitChange?.();
    }
});

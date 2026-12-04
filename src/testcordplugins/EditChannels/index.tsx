/*
 * EditChannels
 * Ported from mwittrien/BetterDiscordAddons/Plugins/EditChannels (DevilBro)
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Client-only channel overrides: name, colour, icon URL / icon removal and
 * category-colour inheritance. Getters are installed on the channel objects
 * ChannelStore hands out, so every surface (list, header, messages, mentions,
 * search, autocomplete, title) sees the override; server state is untouched and
 * `stop()` restores the original property descriptors.
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { Button, ChannelStore, Menu, React, TextInput, useState } from "@webpack/common";

export interface ChannelOverride {
    name?: string;
    color?: string;
    icon?: string | null;   // null = remove icon
    inheritCategoryColor?: boolean;
}

interface OverrideMap { [channelId: string]: ChannelOverride; }

const settings = definePluginSettings({
    channels: {
        type: OptionType.CUSTOM,
        description: "Local channel overrides",
        default: {} as OverrideMap,
        hidden: true
    },
    resetAll: { type: OptionType.COMPONENT, component: ResetAll }
});

function getOverrides(): OverrideMap {
    return (settings.store.channels ?? {}) as OverrideMap;
}

function setOverride(channelId: string, override: ChannelOverride | null) {
    const next = { ...getOverrides() };
    const clean = override && Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined && v !== ""));
    if (clean && Object.keys(clean).length) next[channelId] = clean;
    else delete next[channelId];
    settings.store.channels = next;
    ChannelStore.emitChange();
}

function ResetAll() {
    const [, force] = React.useReducer(x => x + 1, 0);
    return (
        <Button color={Button.Colors.RED} onClick={() => { settings.store.channels = {}; force(); ChannelStore.emitChange(); }}>
            Reset all channel overrides
        </Button>
    );
}

/* ---------- per-channel property getters ---------- */

type SavedDescs = { name?: PropertyDescriptor; colorString?: PropertyDescriptor; icon?: PropertyDescriptor; };
const applied = new Map<string, { channel: Channel; descs: SavedDescs; }>();

function syncChannel(channel: Channel): Channel {
    const ov = getOverrides()[channel.id];
    if (!ov) return channel;

    let rec = applied.get(channel.id);
    if (!rec) {
        rec = {
            channel,
            descs: {
                name: Object.getOwnPropertyDescriptor(channel, "name"),
                colorString: Object.getOwnPropertyDescriptor(channel, "colorString"),
                icon: Object.getOwnPropertyDescriptor(channel, "icon")
            }
        };
        applied.set(channel.id, rec);
    }
    const { descs } = rec;

    const originalName = descs.name?.value ?? channel.name;
    Object.defineProperty(channel, "name", {
        configurable: true, enumerable: true,
        get: () => getOverrides()[channel.id]?.name || originalName
    });

    const categoryColor = ov.inheritCategoryColor && channel.parent_id ? getOverrides()[channel.parent_id]?.color : undefined;
    if (ov.color || categoryColor || descs.colorString) {
        const originalColor = descs.colorString?.value;
        Object.defineProperty(channel, "colorString", {
            configurable: true, enumerable: true,
            get: () => {
                const o = getOverrides()[channel.id];
                const inherited = o?.inheritCategoryColor && channel.parent_id ? getOverrides()[channel.parent_id]?.color : undefined;
                return o?.color || inherited || originalColor;
            }
        });
    }

    if (ov.icon !== undefined || descs.icon) {
        const originalIcon = descs.icon?.value;
        Object.defineProperty(channel, "icon", {
            configurable: true, enumerable: true,
            get: () => {
                const icon = getOverrides()[channel.id]?.icon;
                return icon === undefined ? originalIcon : icon;
            }
        });
    }

    return channel;
}

/* ---------- context menu / modal ---------- */

function ChannelOverrideModal({ channel, onClose }: { channel: Channel; onClose(): void; }) {
    const [draft, setDraft] = useState<ChannelOverride>({ ...getOverrides()[channel.id] });
    return (
        <div style={{ padding: 16, width: 420 }}>
            <h3 style={{ marginTop: 0 }}>Edit “{channel.name}” (local only)</h3>
            <TextInput placeholder="Custom name" value={draft.name ?? ""} onChange={v => setDraft({ ...draft, name: v })} />
            <TextInput placeholder="Icon URL (leave empty to keep, type - to remove)" value={draft.icon ?? ""} onChange={v => setDraft({ ...draft, icon: v === "-" ? null : v })} />
            <TextInput placeholder="Colour #rrggbb" value={draft.color ?? ""} onChange={v => setDraft({ ...draft, color: v })} />
            <label style={{ display: "block", margin: "8px 0" }}>
                <input type="checkbox" checked={!!draft.inheritCategoryColor} onChange={e => setDraft({ ...draft, inheritCategoryColor: e.target.checked })} />
                {" "}Inherit category colour
            </label>
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <Button onClick={() => { setOverride(channel.id, draft); onClose(); }}>Save</Button>
                <Button color={Button.Colors.RED} onClick={() => { setOverride(channel.id, null); onClose(); }}>Reset</Button>
                <Button look={Button.Looks.LINK} color={Button.Colors.TRANSPARENT} onClick={onClose}>Cancel</Button>
            </div>
        </div>
    );
}

const channelContextMenu: NavContextMenuPatchCallback = (children, props: { channel?: Channel; }) => {
    const channel = props?.channel;
    if (!channel) return;
    const has = !!getOverrides()[channel.id];
    children.splice(-1, 0, (
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="vc-edit-channels"
                label="Edit Channel (local)"
                action={() => openModal(p => <ChannelOverrideModal channel={channel} onClose={() => p.onClose()} />)}
            />
            {has && (
                <Menu.MenuItem
                    id="vc-edit-channels-reset"
                    label="Reset Channel Override"
                    color="danger"
                    action={() => setOverride(channel.id, null)}
                />
            )}
        </Menu.MenuGroup>
    ));
};

/* ---------- store patch ---------- */

let patched = false;
let originalGetChannel: ((id: string) => Channel | undefined) | null = null;

export default definePlugin({
    name: "EditChannels",
    description: "Locally override channel and group-DM names, colours and icons. Only affects your client.",
    authors: [{ name: "DevilBro", id: 278543574059057154n }],
    settings,

    contextMenus: {
        "channel-context": channelContextMenu,
        "thread-context": channelContextMenu,
        "gdm-context": channelContextMenu
    },

    start() {
        if (patched) return;
        patched = true;
        const store = ChannelStore as any;
        originalGetChannel = store.getChannel;
        store.getChannel = function (id: string) {
            const channel = originalGetChannel!.call(this, id);
            return channel ? syncChannel(channel) : channel;
        };
        ChannelStore.emitChange();
    },

    stop() {
        if (!patched) return;
        patched = false;
        const store = ChannelStore as any;
        if (originalGetChannel) store.getChannel = originalGetChannel;
        originalGetChannel = null;
        for (const { channel, descs } of applied.values()) {
            for (const key of ["name", "colorString", "icon"] as const) {
                const desc = descs[key];
                if (desc) Object.defineProperty(channel, key, desc);
                else delete (channel as any)[key];
            }
        }
        applied.clear();
        ChannelStore.emitChange();
    }
});

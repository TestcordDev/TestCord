/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Guild, Role } from "@vencord/discord-types";
import { Constants, RestAPI } from "@webpack/common";

async function fetchBlob(url: string) {
    const res = await fetch(url);
    if (!res.ok)
        throw new Error(`Failed to fetch ${url} - ${res.status}`);

    return res.blob();
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error ?? new Error("Failed to read role icon"));
        reader.readAsDataURL(blob);
    });
}

export async function createRole(guild: Guild, role?: Role, icon?: string | Blob | null, customName?: string) {
    if (!role) throw new Error("No guild or role provided");

    const roleName = customName ?? role.name;
    let dataUrl: string | undefined;

    const iconSource = icon !== undefined
        ? icon
        : role.icon
            ? (role.icon.startsWith("data:") ? role.icon : `https://cdn.discordapp.com/role-icons/${role.id}/${role.icon}.webp`)
            : null;

    if (iconSource && guild.features.has("ROLE_ICONS")) {
        if (typeof iconSource === "string") {
            dataUrl = iconSource.startsWith("data:")
                ? iconSource
                : await blobToDataUrl(await fetchBlob(iconSource));
        } else {
            dataUrl = await blobToDataUrl(iconSource);
        }
    }

    await RestAPI.post({
        url: Constants.Endpoints.GUILD_ROLES(guild.id),
        body: {
            name: roleName,
            color: role.color,
            permissions: role.permissions.toString(),
            hoist: role.hoist,
            mentionable: role.mentionable,
            icon: dataUrl
        }
    });
}

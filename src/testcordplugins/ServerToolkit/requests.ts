/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RestAPI } from "@webpack/common";

function rejecting(method: keyof typeof RestAPI) {
    return (request: Exclude<Parameters<typeof RestAPI.get>[0], string>) => RestAPI[method]({ ...request, rejectWithError: true });
}

export const discordRest = {
    get: rejecting("get"),
    post: rejecting("post"),
    patch: rejecting("patch"),
    put: rejecting("put"),
    del: rejecting("del"),
};

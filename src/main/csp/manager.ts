/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NativeSettings, RendererSettings } from "@main/settings";
import { IpcEvents } from "@shared/IpcEvents";
import { dialog, ipcMain, IpcMainInvokeEvent } from "electron";

import { ImageAndCssSrc, isHostAllowed } from ".";

export type CspRequestResult = "invalid" | "cancelled" | "unchecked" | "ok" | "conflict";

export function registerCspIpcHandlers() {
    ipcMain.handle(IpcEvents.CSP_REMOVE_OVERRIDE, removeCspRule);
    ipcMain.handle(IpcEvents.CSP_REQUEST_ADD_OVERRIDE, addCspRule);
    ipcMain.handle(IpcEvents.CSP_IS_DOMAIN_ALLOWED, isDomainAllowed);
}

function validate(url: string, directives: string[]) {
    if (typeof url !== "string" || !Array.isArray(directives) || directives.length === 0) return false;

    try {
        const { host } = new URL(url);

        if (host === "__proto__" || !/^(\*\.)?[\w-]+(\.[\w-]+)*(:\d+)?$/.test(host)) return false;
    } catch {
        return false;
    }

    if (directives.some(d => !ImageAndCssSrc.includes(d))) return false;

    return true;
}

function getMessage(domain: string, directives: string[], isPlugin: boolean, callerName: string) {
    const message = isPlugin
        ? `The ${callerName} plugin wants to allow connections to ${domain}`
        : `An unknown source wants to allow connections to ${domain}`;

    let detail =
        `Unless you recognise and fully trust ${domain}, you should cancel this request!\n\n` +
        `You will have to fully close and restart ${IS_DISCORD_DESKTOP ? "Discord" : "Vesktop"} for the changes to take effect.`;

    if (directives.length === 1 && directives[0] === "connect-src") {
        return { message, detail };
    }

    const contentTypes = directives
        .filter(type => type !== "connect-src")
        .map(type => {
            switch (type) {
                case "img-src":
                    return "Images";
                case "style-src":
                    return "CSS & Themes";
                case "font-src":
                    return "Fonts";
                default:
                    throw new Error(`Illegal CSP directive: ${type}`);
            }
        })
        .sort()
        .join(", ");

    detail = `The following types of content will be allowed to load from ${domain}:\n${contentTypes}\n\n${detail}`;

    return { message, detail };
}

async function addCspRule(_: IpcMainInvokeEvent, url: string | string[], directives: string[], callerName: string): Promise<CspRequestResult> {
    if (!Array.isArray(directives)) return "invalid";

    const urls = [url].flat();
    if (!urls.length || urls.some(u => !validate(u, directives))) {
        return "invalid";
    }

    const domains = [...new Set(urls.map(u => new URL(u).host))].filter(d => !Object.hasOwn(NativeSettings.store.customCspRules, d));
    if (!domains.length) {
        return "conflict";
    }

    const domain = domains.join(", ");

    const { plugins } = RendererSettings.store;
    const isPlugin = typeof callerName === "string" && !!plugins && Object.hasOwn(plugins, callerName) && !!plugins[callerName]?.enabled;
    const { checkboxChecked, response } = await dialog.showMessageBox({
        ...getMessage(domain, directives, isPlugin, callerName),
        type: isPlugin ? "info" : "warning",
        title: "Testcord Host Permissions",
        buttons: ["Cancel", "Allow"],
        defaultId: 0,
        cancelId: 0,
        checkboxLabel: `I fully trust ${domain} and understand the risks of allowing connections to it.`,
        checkboxChecked: false,
    });

    if (response !== 1) {
        return "cancelled";
    }

    if (!checkboxChecked) {
        return "unchecked";
    }

    for (const d of domains) NativeSettings.store.customCspRules[d] = directives;
    return "ok";
}

function removeCspRule(_: IpcMainInvokeEvent, domain: string) {
    if (typeof domain === "string" && Object.hasOwn(NativeSettings.store.customCspRules, domain)) {
        delete NativeSettings.store.customCspRules[domain];
        return true;
    }

    return false;
}

function isDomainAllowed(_: IpcMainInvokeEvent, url: string, directives: string[]) {
    if (typeof url !== "string" || !Array.isArray(directives)) return false;
    const domain = URL.parse(url)?.host;
    return !!domain && isHostAllowed(domain, directives);
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcEvents } from "@shared/IpcEvents";
import { ipcMain } from "electron";

import { dnsResolver, type DnsSettingsSnapshot } from "./dnsResolver";
import { trafficGuard } from "./trafficGuard";

export function registerPrivacyIpcHandlers() {
    ipcMain.handle(IpcEvents.PRIVACY_GET_DATA, () => {
        return {
            counters: trafficGuard.getCounters(),
            shields: trafficGuard.getShields(),
            outboundRoutes: trafficGuard.getOutboundRoutes(),
            logs: trafficGuard.getLogs(),
            allowedLogs: trafficGuard.getAllowedLogs(),
            maxLogs: trafficGuard.getMaxLogs(),
            hostRules: trafficGuard.getHostRules(),
            alerts: trafficGuard.getAlerts(),
            dnsProviders: dnsResolver.getAllProviders(),
            selectedDnsProvider: dnsResolver.getSelectedProviderName(),
            dnsEnabled: dnsResolver.isEnabled(),
            dnsApplied: dnsResolver.isApplied(),
            dnsLastError: dnsResolver.getLastError(),
            dnsLatencies: dnsResolver.getLatencies(),
            dnsCacheStats: dnsResolver.getCacheStats(),
            dnsSettings: dnsResolver.getSettings(),
            dnsDiagnosticLogs: dnsResolver.getDiagnosticLogs()
        };
    });

    ipcMain.handle(IpcEvents.PRIVACY_SET_MAX_LOGS, (_, limit: number) => {
        return trafficGuard.setMaxLogs(limit);
    });

    ipcMain.handle(IpcEvents.PRIVACY_CLEAR_ALLOWED_LOGS, () => {
        trafficGuard.clearAllowedLogs();
        return [];
    });

    ipcMain.handle(IpcEvents.PRIVACY_GET_HOST_RULES, () => {
        return trafficGuard.getHostRules();
    });

    ipcMain.handle(IpcEvents.PRIVACY_SET_HOST_RULE, (_, host: string, rule: "allow" | "block") => {
        return trafficGuard.setHostRule(host, rule);
    });

    ipcMain.handle(IpcEvents.PRIVACY_CLEAR_HOST_RULE, (_, host: string) => {
        return trafficGuard.clearHostRule(host);
    });

    ipcMain.handle(IpcEvents.PRIVACY_ACK_ALERTS, () => {
        return trafficGuard.acknowledgeAlerts();
    });

    ipcMain.handle(IpcEvents.PRIVACY_TOGGLE_SHIELD, (_, key: any, value: boolean) => {
        trafficGuard.setShield(key, value);
        return trafficGuard.getShields();
    });

    ipcMain.handle(IpcEvents.PRIVACY_SET_DNS_PROVIDER, (_, name: string) => {
        return dnsResolver.setSelectedProvider(name);
    });

    ipcMain.handle(IpcEvents.PRIVACY_SET_DNS_ENABLED, (_, enabled: boolean) => {
        return dnsResolver.setEnabled(enabled);
    });

    ipcMain.handle(IpcEvents.PRIVACY_ADD_CUSTOM_DNS, (_, name: string, doh: string, dot?: string) => {
        return dnsResolver.addCustomEndpoint(name, doh, dot);
    });

    ipcMain.handle(IpcEvents.PRIVACY_REMOVE_CUSTOM_DNS, (_, name: string) => {
        return dnsResolver.removeCustomEndpoint(name);
    });

    ipcMain.handle(IpcEvents.PRIVACY_UPDATE_DNS_SETTINGS, (_, patch: Partial<DnsSettingsSnapshot>) => {
        return dnsResolver.updateSettings(patch ?? {});
    });

    ipcMain.handle(IpcEvents.PRIVACY_PING_LATENCIES, async () => {
        return await dnsResolver.pingAllLatencies();
    });

    ipcMain.handle(IpcEvents.PRIVACY_RUN_DIAGNOSTIC, async (_, mode: "doh" | "dot" | "auto") => {
        await dnsResolver.runDiagnostic(mode || "auto");
        return dnsResolver.getDiagnosticLogs();
    });

    ipcMain.handle(IpcEvents.PRIVACY_STOP_DIAGNOSTIC, () => {
        dnsResolver.stopDiagnostic();
        return dnsResolver.getDiagnosticLogs();
    });

    ipcMain.handle(IpcEvents.PRIVACY_CLEAR_DNS_CACHE, () => {
        dnsResolver.clearCache();
        return dnsResolver.getCacheStats();
    });

    ipcMain.handle(IpcEvents.PRIVACY_CLEAR_LOGS, () => {
        trafficGuard.clearLogs();
        return [];
    });

    ipcMain.handle(IpcEvents.PRIVACY_INCREMENT_COUNTER, (_, key: any, amount?: number) => {
        trafficGuard.incrementCounter(key, amount);
        return trafficGuard.getCounters();
    });

    ipcMain.handle(IpcEvents.PRIVACY_POST_SCIENCE_EVENTS, async (_, payload: any, token?: string, cookie?: string, superProps?: string) => {
        return await trafficGuard.postScienceEvents(payload, token, cookie, superProps);
    });

    ipcMain.handle(IpcEvents.PRIVACY_SET_BADGE_SPOOFER_BYPASS, (_, active: boolean) => {
        return trafficGuard.setBadgeSpooferBypass(Boolean(active));
    });
}

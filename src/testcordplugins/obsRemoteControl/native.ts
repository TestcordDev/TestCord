/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { exec, spawn } from "node:child_process";
import { dirname } from "node:path";
import { promisify } from "node:util";

import { RendererSettings } from "@main/settings";
import { IpcMainInvokeEvent } from "electron";

interface ObsRemoteControlSettings {
    enabled?: boolean;
    appPath?: string;
    arguments?: string;
}

function getPluginSettings(): ObsRemoteControlSettings | undefined {
    const plugins = RendererSettings.store.plugins as Record<string, ObsRemoteControlSettings | undefined> | undefined;
    return plugins?.["OBS Remote Control"] ?? plugins?.OBSRemoteControl ?? plugins?.ObsRemoteControl;
}

export async function getProcesses(_: IpcMainInvokeEvent): Promise<string | Error> {
    if (getPluginSettings()?.enabled !== true) {
        return new Error("OBS Remote Control plugin is disabled");
    }
    try {
        let cmd = "";
        switch (process.platform) {
            case "win32":
                cmd = "tasklist";
                break;
            case "linux":
                cmd = "ps -A";
                break;
            case "darwin":
                cmd = "ps -ax";
                break;
            default:
                return new Error("Unsupported platform");
        }

        const execAsync = promisify(exec);
        const { stdout, stderr } = await execAsync(cmd);
        if (stderr) {
            return new Error(stderr);
        }
        return stdout.trim();
    } catch (e) {
        if (e instanceof Error) {
            return e;
        }
        return new Error(JSON.stringify(e));
    }
}

export async function startProcess(_: IpcMainInvokeEvent): Promise<undefined | Error> {
    // Path and args come from the plugin's own settings, never from the
    // renderer call — this IPC handler is reachable by any renderer script,
    // and the user-configured OBS launch is the only thing it may do.
    const settings = getPluginSettings();
    if (settings?.enabled !== true) {
        return new Error("OBS Remote Control plugin is disabled");
    }
    const path = settings.appPath;
    const argString = settings.arguments;
    if (typeof path !== "string" || !path || typeof argString !== "string") {
        return new Error("No OBS application path configured");
    }

    const args = argString
        .split(/(--[^\s]+="[^"]+")|"([^"]+)"|'([^']+)'|([^\s]+)/)
        .filter((e: string) => typeof e === "string" && e.trim());

    return new Promise(resolve => {
        let settled = false;
        const finish = (result: undefined | Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            finish(new Error("Process took too long to start"));
        }, 10000);

        try {
            const child = spawn(path, args, {
                cwd: dirname(path),
                detached: true
            });

            child.on("error", err => {
                finish(err instanceof Error ? err : new Error(String(err)));
            });
            child.stderr?.on("data", data => {
                finish(new Error(String(data)));
                child.unref();
            });
            child.stdout?.on("data", () => {
                finish(undefined);
                child.unref();
            });
        } catch (e) {
            finish(e instanceof Error ? e : new Error(String(e)));
        }
    });
}

/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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

import { app } from "electron";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { basename, join } from "path";

const suffix = IS_DEV ? "dev" : "";

export const GENERIC_DATA_DIR = process.env.TESTCORD_USER_DATA_DIR ?? process.env.EQUICORD_USER_DATA_DIR ?? (
    process.env.DISCORD_USER_DATA_DIR
        ? join(process.env.DISCORD_USER_DATA_DIR, "..", "TestCordData", suffix)
        : join(app.getPath("userData"), "..", "TestCord", suffix)
);

export const releaseChannel = (): "stable" | "ptb" | "canary" | "development" => {
    // ponytail: env var first so CI/tests can pin the variant; fallback to the
    // userData folder name Discord/Electron gives us (DiscordPTB -> ptb, etc.).
    const env = process.env.TC_RELEASE_CHANNEL;
    if (env === "stable" || env === "ptb" || env === "canary" || env === "development") return env;
    try {
        const leaf = basename(app.getPath("userData")).toLowerCase();
        if (leaf.includes("canary")) return "canary";
        if (leaf.includes("ptb")) return "ptb";
        if (leaf.includes("development")) return "development";
    } catch {
        /* app may be unavailable very early; fall through */
    }
    return "stable";
};

export const clientDirName = (channel: string): string =>
    `testcord-${channel === "development" ? "dev" : channel}`;

function readSeparateFlagFrom(file: string): boolean {
    try {
        const raw = JSON.parse(readFileSync(file, "utf-8"));
        return raw?.separateSettingsByClient === true;
    } catch {
        return false;
    }
}

/**
 * Per-client settings directories. When the generic config has
 * separateSettingsByClient enabled, Testcord stores settings/themes under
 * testcord-stable/-ptb/-canary (or testcord-dev) next to the shared TestCord
 * dir instead of inside it. The generic dir is left untouched as the migration
 * source and fallback, so disabling the setting is a lossless round trip.
 */
export function resolveDataDir(): string {
    const generic = process.env.TESTCORD_USER_DATA_DIR ?? process.env.EQUICORD_USER_DATA_DIR ?? (
        process.env.DISCORD_USER_DATA_DIR
            ? join(process.env.DISCORD_USER_DATA_DIR, "..", "TestCordData", suffix)
            : join(app.getPath("userData"), "..", "TestCord", suffix)
    );
    const genericSettingsFile = join(generic, "settings", "settings.json");
    const genericFlag = readSeparateFlagFrom(genericSettingsFile);

    const perClientDir = join(generic, "..", clientDirName(releaseChannel()));
    const perClientSettingsFile = join(perClientDir, "settings", "settings.json");
    const perClientFlag = existsSync(perClientSettingsFile)
        ? readSeparateFlagFrom(perClientSettingsFile)
        : undefined;

    // Explicitly disabled in the per-client config wins: reversible round trip
    // without touching the generic source dir.
    if (perClientFlag === false) return generic;
    if (!genericFlag && perClientFlag !== true) return generic;

    // Copy-only migration: files already present in the per-client dir win,
    // so re-enabling never overwrites per-client edits.
    if (!existsSync(perClientDir) && existsSync(generic)) {
        try {
            cpSync(generic, perClientDir, { recursive: true });
            console.log(`[Testcord] Migrated config from ${generic} to ${perClientDir}`);
        } catch (err) {
            console.error(`[Testcord] Failed to migrate config into per-client dir:`, err);
        }
    }
    return perClientDir;
}

export const DATA_DIR = resolveDataDir();

export const SETTINGS_DIR = join(DATA_DIR, "settings");
export const THEMES_DIR = join(DATA_DIR, "themes");
// Parent of the dev/prod split, so presets are shared across build flags.
export const SHARED_DIR = join(DATA_DIR, IS_DEV ? ".." : ".");
export const PRESETS_FILE = join(SHARED_DIR, "presets.json");
export const QUICK_CSS_PATH = join(SETTINGS_DIR, "quickCss.css");
export const SETTINGS_FILE = join(SETTINGS_DIR, "settings.json");
export const NATIVE_SETTINGS_FILE = join(SETTINGS_DIR, "native-settings.json");
export const DEV_MIGRATED = join(SETTINGS_DIR, "migration");
export const ALLOWED_PROTOCOLS = [
    "https:",
    "http:",
    "steam:",
    "spotify:",
    "com.epicgames.launcher:",
    "tidal:",
    "itunes:",
    "vrcx:",
    "tg:",
];

export const IS_VANILLA = /* @__PURE__ */ process.argv.includes("--vanilla");

if (IS_DEV) {
    const prodDir = join(DATA_DIR, "..");
    const settings = join(prodDir, "settings", "settings.json");
    const quickCss = join(prodDir, "settings", "quickCss.css");

    let migrated = false;
    if (existsSync(DEV_MIGRATED)) {
        const content = readFileSync(DEV_MIGRATED, "utf-8");
        migrated = content.includes("migrated");
    }

    if (!migrated) {
        try {
            mkdirSync(SETTINGS_DIR, { recursive: true });
            if (existsSync(settings)) copyFileSync(settings, SETTINGS_FILE);
            if (existsSync(quickCss)) copyFileSync(quickCss, QUICK_CSS_PATH);
            writeFileSync(DEV_MIGRATED, "migrated");
        } catch (err) {
            console.error("[Testcord] Failed to copy prod data:", err);
        }
    }
}

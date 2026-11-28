/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app } from "electron";
import { cpSync, existsSync, readFileSync } from "fs";
import { basename, dirname, isAbsolute, join, resolve } from "path";

// Dev builds use a dedicated TestCord-dev dir that never reads or writes the
// production TestCord dir; prod keeps suffix "" -> "TestCord".
// ponytail: in esbuild bundles the esbuild define only injects `true`/`false`
// for `IS_DEV`, never undefined. Check argv/env as a runtime fallback so
// unbundled entrypoints also honor TESTCORD_DEV=1.

const suffix = IS_DEV ? "dev" : "";

export const GENERIC_DATA_DIR = process.env.TESTCORD_USER_DATA_DIR ?? process.env.EQUICORD_USER_DATA_DIR ?? (
    process.env.DISCORD_USER_DATA_DIR
        ? join(process.env.DISCORD_USER_DATA_DIR, "..", "TestCordData", suffix)
        : join(app.getPath("userData"), "..", "TestCord", suffix)
);

// ponytail: exact Discord names only; add other spellings once confirmed.
const isPhoenixLeaf = (leaf: string) => leaf === "discordphoenix" || leaf === "discord-phoenix";

export const releaseChannel = (): "stable" | "ptb" | "canary" | "development" | "phoenix" => {
    // ponytail: env var first so CI/tests can pin the variant.
    const env = process.env.TC_RELEASE_CHANNEL;
    if (env === "stable" || env === "ptb" || env === "canary" || env === "development" || env === "phoenix") return env;

    // The injected loader package.json is name "discord", and Discord's own
    // bootstrap sets the real per-channel userData only after our injector has
    // already resolved DATA_DIR — so userData would always read "discord".
    // The host's resources/build_info.json sits next to the injected app.asar
    // and carries the exact channel, so read it first.
    try {
        const resourcesDir = join(dirname(require.main?.filename ?? ""), "..");
        const info = JSON.parse(readFileSync(join(resourcesDir, "build_info.json"), "utf-8"));
        const ch = info?.releaseChannel;
        if (ch === "stable" || ch === "ptb" || ch === "canary" || ch === "development" || ch === "phoenix") return ch;
    } catch { /* browser builds / different loaders; fall through */ }

    // Host install dir, e.g. ~/.config/discorddevelopment/app-1.0.1026/DiscordDevelopment
    try {
        const installLeaf = basename(dirname(dirname(process.execPath))).toLowerCase();
        if (isPhoenixLeaf(installLeaf)) return "phoenix";
        if (installLeaf.includes("canary")) return "canary";
        if (installLeaf.includes("ptb")) return "ptb";
        if (installLeaf.includes("development")) return "development";
    } catch { /* fall through */ }

    // Legacy fallback: userData leaf (correct once Discord has renamed it)
    try {
        const leaf = basename(app.getPath("userData")).toLowerCase();
        if (isPhoenixLeaf(leaf)) return "phoenix";
        if (leaf.includes("canary")) return "canary";
        if (leaf.includes("ptb")) return "ptb";
        if (leaf.includes("development")) return "development";
    } catch {
        /* app may be unavailable very early; fall through */
    }
    return isPhoenixLeaf(basename((process.execPath ?? "").toLowerCase(), ".exe")) ? "phoenix" : "stable";
};

export const clientDirName = (channel: string): string =>
    `testcord-${channel === "development" ? "dev" : channel}`;

// ponytail: single fs read; upgrade path: read more config keys here when needed.
function readConfigPrefs(file: string): { separateSettingsByClient: boolean; customConfigDir: string } {
    try {
        const raw = JSON.parse(readFileSync(file, "utf-8"));
        const th = (raw?.plugins && raw.plugins.TestcordHelper) || {};
        const configFolder = th.configFolder === "per-client" ? "per-client" : "shared";
        const customConfigDir = typeof th.customConfigDir === "string" && th.customConfigDir.trim() !== ""
            ? th.customConfigDir.trim()
            : "";
        const separate = configFolder === "per-client" || customConfigDir !== "" || raw?.separateSettingsByClient === true;
        return { separateSettingsByClient: separate, customConfigDir };
    } catch {
        return { separateSettingsByClient: false, customConfigDir: "" };
    }
}

// ponytail: absolute paths or a single safe relative name; upgrade path: full
// user-input validation if this becomes settable from the renderer.
function resolveCustomDir(raw: string, base: string): string | undefined {
    const name = raw.trim();
    if (!name || name.includes("\0")) return undefined;
    const p = isAbsolute(name) ? name : resolve(join(base, name));
    // Split on both / and \, drop a single leading empty segment for absolute
    // paths ("posix: /opt/conf" or "Windows: C:\\Users"), reject any empty,
    // ".", or ".." segment (traversal / double-slash / trailing-slash).
    const parts = name.split(/[\\/]/);
    const segments = parts[0] === "" && isAbsolute(name) ? parts.slice(1) : parts;
    if (segments.some(part => part === "" || part === "." || part === "..")) return undefined;
    return p;
}

/**
 * Per-client settings directories. When the generic config has
 * separateSettingsByClient enabled, Testcord stores settings/themes under
 * testcord-stable/-ptb/-canary (or testcord-dev) next to the shared TestCord
 * dir instead of inside it. The generic dir is left untouched as the migration
 * source and fallback, so disabling the setting is a lossless round trip.
 */
export function resolveDataDir(): string {
    const generic = IS_DEV
        ? join(process.env.TESTCORD_USER_DATA_DIR ?? process.env.EQUICORD_USER_DATA_DIR ??
            (process.env.DISCORD_USER_DATA_DIR
                ? join(process.env.DISCORD_USER_DATA_DIR, "..")
                : join(app.getPath("userData"), "..")), "TestCord", suffix)
        : GENERIC_DATA_DIR;
    const genericPrefs = readConfigPrefs(join(generic, "settings", "settings.json"));

    // Client folders are siblings of TestCord; dev builds live inside each
    // client's dev subdirectory rather than ignoring the per-client setting.
    const clientBase = join(generic, "..", IS_DEV ? ".." : "");
    const derivedPerClientDir = join(clientBase, clientDirName(releaseChannel()), suffix);
    const derivedPerClientPrefs = existsSync(join(derivedPerClientDir, "settings", "settings.json"))
        ? readConfigPrefs(join(derivedPerClientDir, "settings", "settings.json"))
        : undefined;

    // Custom folder (from generic or per-client prefs) wins over the derived folder.
    const customDir = resolveCustomDir(
        derivedPerClientPrefs?.customConfigDir || genericPrefs.customConfigDir,
        clientBase,
    );
    const finalPerClientDir = customDir ? join(customDir, suffix) : derivedPerClientDir;
    const perClientPrefs = customDir
        ? (existsSync(join(finalPerClientDir, "settings", "settings.json"))
            ? readConfigPrefs(join(finalPerClientDir, "settings", "settings.json"))
            : undefined)
        : derivedPerClientPrefs;

    // Explicitly disabled in the per-client config wins: reversible round trip
    // without touching the generic source dir.
    if (perClientPrefs?.separateSettingsByClient === false) return generic;
    if (!genericPrefs.separateSettingsByClient && perClientPrefs?.separateSettingsByClient !== true) return generic;

    // Copy only this build's generic config; production settings are never
    // used as the migration source for a dev build.
    // Files already present in the per-client dir win on re-enable.
    if (!existsSync(finalPerClientDir) && existsSync(generic)) {
        try {
            cpSync(generic, finalPerClientDir, { recursive: true });
            // Presets live one level above the build-specific dir so they are
            // shared across build flags; the plain dir copy misses them for dev
            // builds, whose generic presets sit in TestCord/ not TestCord/dev/.
            const presetsSource = join(generic, IS_DEV ? ".." : ".", "presets.json");
            const presetsTarget = join(finalPerClientDir, IS_DEV ? ".." : ".", "presets.json");
            if (!existsSync(presetsTarget) && existsSync(presetsSource)) cpSync(presetsSource, presetsTarget);
            console.log(`[Testcord] Migrated config from ${generic} to ${finalPerClientDir}`);
        } catch (err) {
            console.error("[Testcord] Failed to migrate config into per-client dir:", err);
        }
    }
    return finalPerClientDir;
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

// Dev builds use a pristine TestCord-dev directory: no migration from the
// production TestCord config, so the user's normal config is never touched.
// ponytail: if a dev build needs seeded settings, copy manually; upgrade path:
// add an opt-in env var (TESTCORD_DEV_SEED_PROD=1) to re-enable seeding.

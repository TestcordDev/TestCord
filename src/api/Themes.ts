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

import { Settings, SettingsStore, type ThemeActivationMode, type ThemeSettingOverrides } from "@api/Settings";
import { fetchMarketplaceCss, fetchOnlineThemeCss, getItemLink, parseMarketplaceId } from "@components/settings/tabs/themes/MarketplaceData";
import { getOverride } from "@components/settings/tabs/themes/MarketplaceOverrides";
import { normalizeOnlineThemeUrl } from "@shared/themeLinks";
import { buildThemeOverrideCss, stripDisabledThemeImports } from "@shared/themeSettings";
import { createAndAppendStyle } from "@utils/css";
import { isNonNullish } from "@utils/guards";
import { Logger } from "@utils/Logger";
import { parseThemeIdFromCss, themeFileToId } from "@utils/themeIds";
import { ThemeStore } from "@vencord/discord-types";
import { PopoutWindowStore } from "@webpack/common";

import { coreStyleRootNode, managedStyleRootNode, userStyleRootNode, vencordRootNode } from "./Styles";

const SAFE_DATA_ATTR_RE = /^data-[a-z0-9-]+$/i;

let style: HTMLStyleElement;
let themesStyle: HTMLStyleElement;
let themeSettingsStyle: HTMLStyleElement;

const themeChangeListeners = new Set<() => void>();

let activeThemeKeyGroups: string[][] = [];
let appliedThemeAttributes = new Map<string, string>();
let lastDisabledImportsFingerprint = "";

function getThemeActivationMode(themeId: string) {
    return Settings.themeActivationModes?.[themeId] ?? "always";
}

function shouldApplyTheme(mode: ThemeActivationMode, activeTheme?: "light" | "dark") {
    if (mode === "always") return true;
    if (!activeTheme) return false;
    return mode === activeTheme;
}

function getThemeOverrides(keys: string[]): ThemeSettingOverrides | undefined {
    const all = Settings.themeSettings;
    if (!all) return undefined;
    for (const key of keys) {
        if (key && all[key]) return all[key];
    }
    return undefined;
}

function getDisabledImportsFingerprint(): string {
    const all = Settings.themeSettings;
    if (!all) return "";
    const entries: [string, string[]][] = [];
    for (const [key, overrides] of Object.entries(all)) {
        if (overrides?.disabledImports?.length) {
            entries.push([key, [...overrides.disabledImports].sort()]);
        }
    }
    entries.sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify(entries);
}

function syncDocumentThemeAttributes(doc: Document, nextAttrs: Map<string, string>, prevAttrs: Map<string, string>) {
    const root = doc.documentElement;
    if (!root) return;

    for (const attr of prevAttrs.keys()) {
        if (!nextAttrs.has(attr)) {
            root.removeAttribute(attr);
        }
    }
    for (const [attr, value] of nextAttrs) {
        if (root.getAttribute(attr) !== value) {
            root.setAttribute(attr, value);
        }
    }
}

function applyActiveThemeSettings(updatePopouts = true) {
    const cssBlocks: string[] = [];
    const desiredAttributes = new Map<string, string>();

    for (const keys of activeThemeKeyGroups) {
        const overrides = getThemeOverrides(keys);
        if (!overrides) continue;

        const css = buildThemeOverrideCss(overrides);
        if (css) cssBlocks.push(css);

        if (overrides.attributes) {
            for (const [attr, val] of Object.entries(overrides.attributes)) {
                if (!SAFE_DATA_ATTR_RE.test(attr)) continue;
                if (typeof val === "string") {
                    desiredAttributes.set(attr.toLowerCase(), val);
                }
            }
        }
    }

    const nextCss = cssBlocks.join("\n\n");
    if (nextCss) {
        themeSettingsStyle ??= createAndAppendStyle("vencord-theme-settings", userStyleRootNode);
        if (themeSettingsStyle.textContent !== nextCss) {
            themeSettingsStyle.textContent = nextCss;
        }
    } else if (themeSettingsStyle && themeSettingsStyle.textContent) {
        themeSettingsStyle.textContent = "";
    }

    syncDocumentThemeAttributes(document, desiredAttributes, appliedThemeAttributes);
    appliedThemeAttributes = desiredAttributes;

    if (updatePopouts) {
        updatePopoutWindows();
    }
}

function onThemeSettingsChanged() {
    const nextFingerprint = getDisabledImportsFingerprint();
    if (nextFingerprint !== lastDisabledImportsFingerprint) {
        lastDisabledImportsFingerprint = nextFingerprint;
        void initThemes();
        return;
    }
    applyActiveThemeSettings(true);
}

async function toggle(isEnabled: boolean) {
    if (!style) {
        if (isEnabled) {
            style = createAndAppendStyle("vencord-custom-css", userStyleRootNode);
            VencordNative.quickCss.addChangeListener(css => {
                style.textContent = css;
                // At the time of writing this, changing textContent resets the disabled state
                style.disabled = !Settings.useQuickCss;
                updatePopoutWindows();
            });
            style.textContent = await VencordNative.quickCss.get();
        }
    } else
        style.disabled = !isEnabled;
}

let appliedBlobURLs: string[] = [];
let themeUpdate = 0;

const warnedMissingThemes = new Set<string>();

// Cache for id → fileName resolution
let themeIdToFile = new Map<string, string>();

async function buildThemeIdMap(): Promise<Map<string, string>> {
    if (IS_WEB) return new Map();
    try {
        const list = await VencordNative.themes.getThemesList();
        const m = new Map<string, string>();
        for (const h of list) {
            const id = (h as any).id ?? themeFileToId(h.fileName);
            m.set(id.toLowerCase(), h.fileName);
            m.set(h.fileName.toLowerCase(), h.fileName);
            // also parse css @id to be safe
            try {
                const css = await VencordNative.themes.getThemeData(h.fileName).catch(() => "");
                if (css) {
                    const parsed = parseThemeIdFromCss(css, h.fileName);
                    m.set(parsed.toLowerCase(), h.fileName);
                }
            } catch { }
        }
        themeIdToFile = m;
        return m;
    } catch { return themeIdToFile; }
}

function resolveThemeFile(entry: string, map: Map<string, string>): string {
    const lower = entry.toLowerCase();
    if (map.has(lower)) return map.get(lower)!;
    const stripped = lower.replace(/\.theme\.css$/i, "").replace(/\.css$/i, "");
    if (map.has(stripped)) return map.get(stripped)!;
    if (map.has(stripped + ".theme.css")) return map.get(stripped + ".theme.css")!;
    if (map.has(stripped + ".css")) return map.get(stripped + ".css")!;
    if (!lower.endsWith(".css") && map.has(lower + ".css")) return map.get(lower + ".css")!;
    return entry;
}

async function initThemes() {
    const update = ++themeUpdate;
    themesStyle ??= createAndAppendStyle("vencord-themes", userStyleRootNode);
    lastDisabledImportsFingerprint = getDisabledImportsFingerprint();

    const { enabledThemeLinks, enabledThemes } = Settings;

    const { ThemeStore } = require("@webpack/common/stores") as typeof import("@webpack/common/stores");

    // "darker" and "midnight" both count as dark
    // This function is first called on DOMContentLoaded, so ThemeStore may not have been loaded yet
    const activeTheme = ThemeStore == null
        ? undefined
        : ThemeStore.theme === "light" ? "light" : "dark";

    const links = new Set<string>();
    const marketplaceLinks = new Map<string, number>();
    const marketplaceDisabledImports = new Map<string, string[]>();
    const blobUrls: string[] = [];
    const nextActiveKeyGroups: string[][] = [];

    for (const rawLink of enabledThemeLinks) {
        const match = /^@(light|dark) (.*)/.exec(rawLink);
        const link = normalizeOnlineThemeUrl(match?.[2] ?? rawLink);
        const mode = getThemeActivationMode(rawLink);

        if (!shouldApplyTheme(mode, activeTheme)) continue;
        const id = parseMarketplaceId(link);
        const cssLink = id === null ? link : getItemLink(id);
        const keys = Array.from(new Set([rawLink, link, cssLink]));
        nextActiveKeyGroups.push(keys);

        const overrides = getThemeOverrides(keys);
        if (overrides?.disabledImports?.length) {
            try {
                const rawCss = await fetchOnlineThemeCss(cssLink);
                const filteredCss = stripDisabledThemeImports(rawCss, overrides.disabledImports);
                const url = URL.createObjectURL(new Blob([filteredCss], { type: "text/css" }));
                blobUrls.push(url);
                links.add(url);
                if (id !== null) {
                    marketplaceLinks.set(url, id);
                    marketplaceDisabledImports.set(url, overrides.disabledImports);
                }
                continue;
            } catch {
                // Fall back to direct @import if fetching fails
            }
        }

        links.add(cssLink);
        if (id !== null) marketplaceLinks.set(cssLink, id);
    }

    // Build id → file map once per init; on web themes are fetched by entry as-is
    const idMap = IS_WEB ? new Map<string, string>() : await buildThemeIdMap();

    // Migrate enabledThemes from legacy filenames to stable IDs on startup
    if (!IS_WEB && enabledThemes?.length) {
        let changed = false;
        const newEnabled = enabledThemes.map(entry => {
            const resolved = resolveThemeFile(entry, idMap);
            for (const [id, targetFile] of idMap.entries()) {
                if (targetFile.toLowerCase() === resolved.toLowerCase() && !id.endsWith(".css")) {
                    if (entry !== id) {
                        changed = true;
                        return id;
                    }
                    return id;
                }
            }
            return entry;
        });
        if (changed) {
            Settings.enabledThemes = Array.from(new Set(newEnabled));
        }
    }

    if (IS_WEB) {
        const themesToApply = enabledThemes.filter(theme => {
            const file = resolveThemeFile(theme, idMap);
            return shouldApplyTheme(getThemeActivationMode(theme) ?? getThemeActivationMode(file), activeTheme);
        });

        const objectUrls = await Promise.all(themesToApply.map(async theme => {
            const file = resolveThemeFile(theme, idMap);
            const keys = Array.from(new Set([file, theme]));
            nextActiveKeyGroups.push(keys);

            const themeData = await VencordNative.themes.getThemeData(file).catch(() => VencordNative.themes.getThemeData(theme).catch(() => undefined));
            if (!themeData) return null;

            const overrides = getThemeOverrides(keys);
            const finalCss = stripDisabledThemeImports(themeData, overrides?.disabledImports);
            const blob = new Blob([finalCss], { type: "text/css" });
            return URL.createObjectURL(blob);
        }));

        const localUrls = objectUrls.filter(isNonNullish);
        blobUrls.push(...localUrls);
        localUrls.forEach(url => links.add(url));
    } else {
        const version = Date.now();
        for (const entry of enabledThemes) {
            const themeFile = resolveThemeFile(entry, idMap);
            const mode = Settings.themeActivationModes?.[themeFile] ?? Settings.themeActivationModes?.[entry] ?? "always";
            if (!shouldApplyTheme(mode, activeTheme)) continue;

            const keys = Array.from(new Set([themeFile, entry]));
            const overrides = getThemeOverrides(keys);

            // A missing file would silently produce a dead @import; surface it instead
            let targetFile = themeFile;
            let themeCss = await VencordNative.themes.getThemeData(themeFile).catch(() => undefined);
            if (themeCss === undefined) {
                // try fallback to raw entry
                if (entry !== themeFile) {
                    themeCss = await VencordNative.themes.getThemeData(entry).catch(() => undefined);
                    if (themeCss !== undefined) targetFile = entry;
                }
                if (themeCss === undefined) {
                    if (!warnedMissingThemes.has(entry)) {
                        warnedMissingThemes.add(entry);
                        new Logger("Themes").warn(`Enabled theme "${entry}" (resolved "${themeFile}") was not found in the themes folder, skipping`);
                    }
                    continue;
                }
            }

            nextActiveKeyGroups.push(keys);

            if (overrides?.disabledImports?.length) {
                const filteredCss = stripDisabledThemeImports(themeCss, overrides.disabledImports);
                const url = URL.createObjectURL(new Blob([filteredCss], { type: "text/css" }));
                blobUrls.push(url);
                links.add(url);
            } else {
                links.add(`vencord:///themes/${targetFile}?v=${version}`);
            }
        }
    }

    // Custom versions: per-marketplace-item CSS overrides from DataStore.
    // They are appended after the base @imports so they win the cascade.
    // Only enabled base links get their override applied.
    const overrides = await Promise.all(Array.from(marketplaceLinks.values(), id => getOverride(id).catch(() => undefined)));
    if (update !== themeUpdate) {
        blobUrls.forEach(url => URL.revokeObjectURL(url));
        return;
    }
    for (const css of overrides) {
        if (!css?.trim()) continue;
        const url = URL.createObjectURL(new Blob([css], { type: "text/css" }));
        blobUrls.push(url);
        links.add(url);
    }

    activeThemeKeyGroups = nextActiveKeyGroups;
    const previousBlobURLs = appliedBlobURLs;
    appliedBlobURLs = blobUrls;
    applyActiveThemeSettings(false);
    applyThemeImports(links);
    previousBlobURLs.forEach(url => URL.revokeObjectURL(url));
    themeChangeListeners.forEach(listener => listener());

    if (!marketplaceLinks.size) return;
    const results = await Promise.all(Array.from(marketplaceLinks, async ([link, id]) => ({
        link,
        theme: await fetchMarketplaceCss(id).catch(() => null),
    })));
    if (update !== themeUpdate) return;

    const replacements = new Map<string, string>();
    for (const { link, theme } of results) {
        if (!theme?.fromSnapshot) continue;
        const disabledImports = marketplaceDisabledImports.get(link);
        const filteredCss = stripDisabledThemeImports(theme.css, disabledImports);
        const url = URL.createObjectURL(new Blob([filteredCss], { type: "text/css" }));
        blobUrls.push(url);
        replacements.set(link, url);
    }
    if (replacements.size) applyThemeImports(Array.from(links, link => replacements.get(link) ?? link));
}

function applyThemeImports(links: Iterable<string>) {
    themesStyle.textContent = Array.from(links, link => `@import url("${link.trim()}");`).join("\n");
    updatePopoutWindows();
}

const popoutAppliedAttributes = new WeakMap<Document, Map<string, string>>();

function applyToPopout(popoutWindow: Window | undefined, key: string) {
    if (!popoutWindow?.document) return;

    const doc = popoutWindow.document;

    doc.querySelector("vencord-root")?.remove();

    const clonedRoot = vencordRootNode.cloneNode(false) as HTMLElement;

    clonedRoot.append(
        coreStyleRootNode.cloneNode(true),
        managedStyleRootNode.cloneNode(true)
    );

    if (key !== "DISCORD_OutOfProcessOverlay") {
        clonedRoot.append(userStyleRootNode.cloneNode(true));
        const prev = popoutAppliedAttributes.get(doc) ?? new Map<string, string>();
        syncDocumentThemeAttributes(doc, appliedThemeAttributes, prev);
        popoutAppliedAttributes.set(doc, new Map(appliedThemeAttributes));
    }

    doc.documentElement.appendChild(clonedRoot);
}

function updatePopoutWindows() {
    if (!PopoutWindowStore) return;

    for (const key of PopoutWindowStore.getWindowKeys()) {
        applyToPopout(PopoutWindowStore.getWindow(key), key);
    }
}

document.addEventListener("DOMContentLoaded", () => {
    if (IS_USERSCRIPT) return;

    initThemes();

    toggle(Settings.useQuickCss);
    SettingsStore.addChangeListener("useQuickCss", toggle);

    SettingsStore.addChangeListener("enabledThemeLinks", initThemes);
    SettingsStore.addChangeListener("enabledThemes", initThemes);
    SettingsStore.addChangeListener("themeActivationModes", initThemes);
    SettingsStore.addChangeListener("themeSettings", onThemeSettingsChanged);

    window.addEventListener("message", event => {
        const { discordPopoutEvent } = event.data || {};
        if (discordPopoutEvent?.type !== "loaded") return;

        applyToPopout(PopoutWindowStore.getWindow(discordPopoutEvent.key), discordPopoutEvent.key);
    });

    if (!IS_WEB) {
        VencordNative.quickCss.addThemeChangeListener(initThemes);
    }
}, { once: true });

export function initQuickCssThemeStore(themeStore: ThemeStore) {
    if (IS_USERSCRIPT) return;

    initThemes();

    let currentTheme = themeStore.theme;
    themeStore.addChangeListener(() => {
        if (currentTheme === themeStore.theme) return;

        currentTheme = themeStore.theme;
        initThemes();
    });
}

export function addThemeChangeListener(listener: () => void) {
    themeChangeListeners.add(listener);
}

export function removeThemeChangeListener(listener: () => void) {
    themeChangeListeners.delete(listener);
}

/** Re-runs theme application. Call after a marketplace override is saved or deleted (DataStore isn't reactive). */
export function reapplyThemes() {
    void initThemes();
}

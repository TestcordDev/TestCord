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

import "./styles.css";

import * as DataStore from "@api/DataStore";
import { isPluginEnabled, pluginRequiresRestart, setPluginEnabledFlag, startDependenciesRecursive, startPlugin, stopPlugin } from "@api/PluginManager";
import { Settings, useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Divider } from "@components/Divider";
import ErrorBoundary from "@components/ErrorBoundary";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { BookmarkIcon, CheckmarkLargeBoldIcon, ChevronSmallDownIcon, DoubleCheckmarkIcon, GithubIcon, StarFilled, StarOutlined, XSmallIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { SettingsTab } from "@components/settings";
import { ChangeList } from "@utils/ChangeList";
import { Devs, EquicordDevs, TestcordDevs } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { ModalContent, ModalFooter, openModal, type RenderModalProps } from "@utils/modal";
import { relaunch } from "@utils/native";
import { getPluginId } from "@utils/pluginIds";
import { PluginTarget } from "@utils/pluginTargets";
import { getPluginWarning, isExperimentalPlugin, isLegacyPlugin } from "@utils/pluginWarnings";
import { promptToRestart } from "@utils/promptToRestart";
import { useAwaiter, useCleanupEffect, useIntersection } from "@utils/react";
import { isTestcordModified } from "@utils/testcordIcons";
import { Plugin, PluginTag, PluginTags } from "@utils/types";
import { Alerts, Modal, Parser, React, showToast, TabBar, TextInput, Toasts, Tooltip, useCallback, useEffect, useMemo, useRef, useState } from "@webpack/common";

import Plugins, { ExcludedPlugins, PluginMeta } from "~plugins";

import { openSettingsTabModal, wrapTab } from "../BaseTab";
import { hasPreset, loadPresets, saveSelectedPluginsPreset } from "../presets/presets";
import { registerJumpListener, setPluginsTabOpener } from "./jumpToPlugin";
import { resolveNewPlugins } from "./newPlugins";
import { PluginCard } from "./PluginCard";
import { openWarningModal } from "./PluginModal";
import { StockPluginsCard, UserPluginsCard } from "./PluginStatCards";
import { UIElementsButton } from "./UIElements";

export const cl = classNameFactory("vc-plugins-");
export const logger = new Logger("PluginSettings", "#a6d189");

const PluginSearchPrefixes: Array<{ prefix: string; folders: string[]; modifiedOnly?: boolean; }> = [
    { prefix: "tcp:", folders: ["src/testcordplugins/"] },
    { prefix: "testcordplugin:", folders: ["src/testcordplugins/"] },
    { prefix: "tcm:", folders: ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"], modifiedOnly: true },
    { prefix: "vcp:", folders: ["src/plugins/"] },
    { prefix: "vencordplugin:", folders: ["src/plugins/"] },
    { prefix: "eqp:", folders: ["src/equicordplugins/"] },
    { prefix: "equicordplugin:", folders: ["src/equicordplugins/"] },
    { prefix: "plg:", folders: ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"] },
    { prefix: "plugin:", folders: ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"] },
    { prefix: "plugins:", folders: ["src/testcordplugins/", "src/equicordplugins/", "src/plugins/"] }
];
const PluginLoadBatchSize = 36;

function showErrorToast(message: string) {
    showToast({
        text: message,
        variant: "critical",
        position: "bottom"
    });
}

/**
 * Bulk toggles a set of plugins. Unlike PluginCard, this never starts or stops plugins live:
 * flipping hundreds of plugins at runtime is a great way to end up with a half-broken client,
 * so every changed plugin is marked as needing a restart instead.
 */
function applyPluginBulk(plugins: Plugin[], enabled: boolean, markRestartNeeded: (name: string, key: string) => void) {
    const changed: string[] = [];

    for (const plugin of plugins) {
        if (isPluginEnabled(plugin.name) === enabled) continue;

        setPluginEnabledFlag(plugin, enabled);
        markRestartNeeded(plugin.name, "enabled");
        changed.push(plugin.name);
    }

    return changed;
}

const LIVE_BULK_LIMIT = 15;

function isPluginFavorited(plugin: Plugin, pluginSettings: Record<string, { isFavorite?: boolean; }>): boolean {
    const canonicalId = getPluginId(plugin);
    return Boolean(pluginSettings[canonicalId]?.isFavorite ?? pluginSettings[plugin.name]?.isFavorite);
}

function setPluginFavoriteFlag(plugin: Plugin, favorite: boolean) {
    const canonicalId = getPluginId(plugin);
    const allPlugins = Settings.plugins as Record<string, { enabled?: boolean; isFavorite?: boolean; }>;
    allPlugins[canonicalId] ??= {};
    allPlugins[canonicalId].isFavorite = favorite;
    if (canonicalId !== plugin.name) {
        allPlugins[plugin.name] ??= {};
        allPlugins[plugin.name].isFavorite = favorite;
    }
}

function SaveSelectedPresetModal({
    modalProps,
    count,
    onSave,
}: {
    modalProps: RenderModalProps;
    count: number;
    onSave: (name: string, forceEnabled: boolean) => void | Promise<void>;
}) {
    const [name, setName] = useState("");
    const [forceEnabled, setForceEnabled] = useState(true);
    const trimmed = name.trim();

    const submit = () => {
        if (!trimmed) return;
        modalProps.onClose();
        void onSave(trimmed, forceEnabled);
    };

    return (
        <Modal
            title={<Heading tag="h3" className={cl("preset-modal-title")}>Save selected as preset</Heading>}
            {...modalProps}
            size="md"
        >
            <ModalContent className={cl("preset-modal-content")}>
                <Paragraph className={cl("preset-modal-desc")}>
                    Captures <b>{count}</b> selected plugin{count === 1 ? "" : "s"} and their current settings.
                </Paragraph>
                <TextInput
                    value={name}
                    onChange={setName}
                    placeholder="Preset name"
                    autoFocus
                    onKeyDown={e => {
                        if (e.key === "Enter") submit();
                    }}
                />
                <FormSwitch
                    value={forceEnabled}
                    onChange={setForceEnabled}
                    title="Save selected plugins as enabled"
                    description="When on, applying this preset turns all selected plugins on. Turn off to preserve each plugin's current enabled state."
                    hideBorder
                />
            </ModalContent>
            <ModalFooter className={cl("preset-modal-footer")}>
                <Button variant="secondary" onClick={modalProps.onClose}>Cancel</Button>
                <Button onClick={submit} disabled={!trimmed}>Save Preset</Button>
            </ModalFooter>
        </Modal>
    );
}

function ReloadRequiredCard({
    required,
    selectMode,
    onToggleSelectMode,
}: {
    required: boolean;
    selectMode: boolean;
    onToggleSelectMode: () => void;
}) {
    return (
        <Card className={classes(cl("info-card"), required && "vc-warning-card")}>
            <div className={cl("info-card-content")}>
                {required ? (
                    <>
                        <Heading tag="h4">Restart required</Heading>
                        <Paragraph className={cl("dep-text")}>
                            Restart now to apply plugin and setting changes.
                        </Paragraph>
                    </>
                ) : (
                    <>
                        <Heading tag="h4">Plugin Management</Heading>
                        <Paragraph>Search, filter, enable, and configure plugins from one place.</Paragraph>
                        <Paragraph>Use the info button to view details, or the cog button to edit settings.</Paragraph>
                    </>
                )}
            </div>
            <div className={cl("info-card-actions")}>
                <Tooltip text={selectMode ? "Exit multi-select mode" : "Select multiple plugins for bulk actions"}>
                    {tooltipProps => (
                        <Button
                            {...tooltipProps}
                            type="button"
                            variant="secondary"
                            size="small"
                            aria-pressed={selectMode}
                            className={classes(cl("select-toggle"), selectMode && cl("select-toggle-active"))}
                            onClick={onToggleSelectMode}
                        >
                            {selectMode
                                ? <XSmallIcon width={14} height={14} aria-hidden />
                                : <DoubleCheckmarkIcon width={15} height={15} aria-hidden />
                            }
                            <span>{selectMode ? "Done" : "Select"}</span>
                        </Button>
                    )}
                </Tooltip>
                {required && (
                    <Button variant="primary" className={cl("restart-button")} onClick={relaunch}>
                        Restart
                    </Button>
                )}
            </div>
        </Card>
    );
}

const PluginStateFilter = {
    ALL: "all",
    ENABLED: "enabled",
    DISABLED: "disabled",
} as const;
type PluginStateFilter = typeof PluginStateFilter[keyof typeof PluginStateFilter];

const PluginSourceFilter = {
    TESTCORD: "testcord",
    EQUICORD: "equicord",
    VENCORD: "vencord",
    BETTERDISCORD: "betterdiscord",
    USER_PLUGINS: "user",
} as const;
type PluginSourceFilter = typeof PluginSourceFilter[keyof typeof PluginSourceFilter];

const PluginFlagFilter = {
    FAVORITES: "favorites",
    NEW: "new",
    TESTCORD_MODIFIED: "testcordModified",
    EXPERIMENTAL: "experimental",
    LEGACY: "legacy",
    API_PLUGINS: "api",
} as const;
type PluginFlagFilter = typeof PluginFlagFilter[keyof typeof PluginFlagFilter];

type FilterPanelTab = "general" | "tags" | "authors";

interface PluginFilterState {
    value: string;
    state: PluginStateFilter;
    sources: PluginSourceFilter[];
    flags: PluginFlagFilter[];
    tags: PluginTag[];
    authors: string[];
}

interface AuthorOption {
    name: string;
    category: string;
    github: string;
}

const INITIAL_FILTER_STATE: PluginFilterState = {
    value: "",
    state: PluginStateFilter.ALL,
    sources: [],
    flags: [],
    tags: [],
    authors: [],
};

const STATE_FILTER_OPTIONS: ReadonlyArray<{ value: PluginStateFilter; label: string; }> = [
    { value: PluginStateFilter.ALL, label: "All" },
    { value: PluginStateFilter.ENABLED, label: "Enabled" },
    { value: PluginStateFilter.DISABLED, label: "Disabled" },
];

const SOURCE_FILTER_OPTIONS: ReadonlyArray<{ value: PluginSourceFilter; label: string; userOnly?: boolean; }> = [
    { value: PluginSourceFilter.TESTCORD, label: "Testcord" },
    { value: PluginSourceFilter.EQUICORD, label: "Equicord" },
    { value: PluginSourceFilter.VENCORD, label: "Vencord" },
    { value: PluginSourceFilter.BETTERDISCORD, label: "BetterDiscord" },
    { value: PluginSourceFilter.USER_PLUGINS, label: "UserPlugins", userOnly: true },
];

const FLAG_FILTER_OPTIONS: ReadonlyArray<{ value: PluginFlagFilter; label: string; }> = [
    { value: PluginFlagFilter.FAVORITES, label: "Favorites" },
    { value: PluginFlagFilter.NEW, label: "New" },
    { value: PluginFlagFilter.TESTCORD_MODIFIED, label: "Testcord Modified" },
    { value: PluginFlagFilter.EXPERIMENTAL, label: "Experimental" },
    { value: PluginFlagFilter.LEGACY, label: "Legacy" },
    { value: PluginFlagFilter.API_PLUGINS, label: "API Plugins" },
];

const SOURCE_LABELS: Record<PluginSourceFilter, string> = {
    testcord: "Testcord",
    equicord: "Equicord",
    vencord: "Vencord",
    betterdiscord: "BetterDiscord",
    user: "UserPlugins",
};

const FLAG_LABELS: Record<PluginFlagFilter, string> = {
    favorites: "Favorites",
    new: "New",
    testcordModified: "Testcord Modified",
    experimental: "Experimental",
    legacy: "Legacy",
    api: "API Plugins",
};

const DUPLICATE_FLAG_TAGS = new Set<PluginTag>([
    "betterdiscord",
    "bd",
    "experimental",
    "legacy",
    "Testcord Modified",
]);

const TOPICAL_PLUGIN_TAGS: PluginTag[] = PluginTags.filter(tag => !DUPLICATE_FLAG_TAGS.has(tag));

function toggleItem<T>(list: T[], item: T): T[] {
    return list.includes(item) ? list.filter(x => x !== item) : [...list, item];
}

function getAuthorGithubUrl(authorName: string, githubHandle?: string): string {
    const raw = githubHandle || authorName;
    return raw.startsWith("http") ? raw : `https://github.com/${raw}`;
}

function matchesSource(plugin: Plugin, source: PluginSourceFilter): boolean {
    const meta = PluginMeta[plugin.name];
    const folder = meta?.folderName ?? "";
    switch (source) {
        case PluginSourceFilter.TESTCORD:
            return folder.startsWith("src/testcordplugins/");
        case PluginSourceFilter.EQUICORD:
            return folder.startsWith("src/equicordplugins/");
        case PluginSourceFilter.VENCORD:
            return folder.startsWith("src/plugins/");
        case PluginSourceFilter.BETTERDISCORD:
            return folder.startsWith("src/Betterdiscordplugins/") || Boolean(plugin.tags?.includes("betterdiscord"));
        case PluginSourceFilter.USER_PLUGINS:
            return Boolean(meta?.userPlugin);
    }
}

function getPluginFlagValues(
    plugin: Plugin,
    isFavorite: boolean,
    newPluginsSet: Set<string> | null
): Record<PluginFlagFilter, boolean> {
    return {
        favorites: isFavorite,
        new: Boolean(newPluginsSet?.has(plugin.name)),
        testcordModified: isTestcordModified(plugin, PluginMeta[plugin.name]?.folderName),
        experimental: Boolean(isExperimentalPlugin(plugin.name) || plugin.experimental || plugin.tags?.includes("experimental")),
        legacy: Boolean(isLegacyPlugin(plugin.name) || plugin.legacy || plugin.tags?.includes("legacy")),
        api: plugin.name.endsWith("API"),
    };
}

export const ExcludedReasons: Record<PluginTarget, string> = {
    desktop: "Discord Desktop app or Vesktop/Equibop",
    discordDesktop: "Discord Desktop app",
    vesktop: "Vesktop/Equibop apps",
    equibop: "Vesktop/Equibop apps",
    web: "Vesktop/Equibop apps & Discord web",
    dev: "Developer version of Equicord",
    browser: "Web Browser version of Equicord"
};

function ExcludedPluginsList({ search }: { search: string; }) {
    const matchingExcludedPlugins = search
        ? Object.entries(ExcludedPlugins)
            .filter(([name]) => name.toLowerCase().includes(search))
        : [];

    return (
        <Paragraph className={Margins.top16}>
            {matchingExcludedPlugins.length
                ? <>
                    <Paragraph>Are you looking for:</Paragraph>
                    <ul>
                        {matchingExcludedPlugins.map(([name, reason]) => (
                            <li key={name}>
                                <b>{name}</b>: Only available on the {ExcludedReasons[reason]}
                            </li>
                        ))}
                    </ul>
                </>
                : "No plugins meet the search criteria."
            }
        </Paragraph>
    );
}

function PluginSettings() {
    // Every settings read in this tab is under `plugins`, so scoping the subscription
    // stops unrelated settings writes (themes, layout, ...) from re-rendering it.
    const settings = useSettings(["plugins.*"]);
    const changeRef = useRef<ChangeList<string>>(null);
    const changes = changeRef.current ??= new ChangeList<string>();

    useCleanupEffect(() => {
        return () => {
            if (!changes.hasChanges) return;

            const allChanges = [...changes.getChanges()];
            const pluginNames = [...new Set(allChanges.map(s => s.split(":")[0]))];
            const maxDisplay = 15;
            const displayed = pluginNames.slice(0, maxDisplay);
            const remainingCount = pluginNames.length - displayed.length;

            promptToRestart("reload", {
                children: <>
                    <p>The following plugins require a restart:</p>
                    <div>
                        {displayed.map((s, i) => (
                            <React.Fragment key={i}>
                                {i > 0 && ", "}
                                {Parser.parse("`" + s + "`")}
                            </React.Fragment>
                        ))}
                        {remainingCount > 0 && <span> and {remainingCount} more</span>}
                    </div>
                </>
            });
        };
    }, []);

    const depMap = useMemo(() => {
        const o = {} as Record<string, string[]>;
        for (const plugin in Plugins) {
            const deps = Plugins[plugin].dependencies;
            if (deps) {
                for (const dep of deps) {
                    o[dep] ??= [];
                    o[dep].push(plugin);
                }
            }
        }
        return o;
    }, []);

    const sortedPlugins = useMemo(() =>
        Object.values(Plugins)
            .filter(p => p.name)
            .sort((a, b) => a.name.localeCompare(b.name)),
        []
    );

    const hasUserPlugins = useMemo(() => !IS_STANDALONE && Object.values(PluginMeta).some(m => m.userPlugin), []);

    const [searchValue, setSearchValue] = useState<PluginFilterState>(INITIAL_FILTER_STATE);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [filterTab, setFilterTab] = useState<FilterPanelTab>("general");
    const [tagQuery, setTagQuery] = useState("");
    const [authorQuery, setAuthorQuery] = useState("");
    const [selectMode, setSelectMode] = useState(false);
    const [selectedNames, setSelectedNames] = useState<Set<string>>(() => new Set());
    const lastSelectedRef = useRef<string | null>(null);
    const [, forceBulkUpdate] = React.useReducer(x => x + 1, 0);

    useEffect(() => {
        return registerJumpListener(pluginName => {
            setSearchValue({
                ...INITIAL_FILTER_STATE,
                value: pluginName,
            });

            setTimeout(() => {
                const searchInput = document.querySelector<HTMLInputElement>(`.${cl("filter-control")} input, input.${cl("filter-control")}`);
                if (searchInput) {
                    searchInput.focus();
                    searchInput.select();
                }
                const section = document.querySelector(`.${cl("section-heading")}`) ?? searchInput;
                section?.scrollIntoView({ behavior: "smooth", block: "start" });
            }, 80);
        });
    }, []);

    const search = searchValue.value.toLowerCase();
    const searchPrefixMatch = useMemo(() => {
        const trimmedSearch = search.trimStart();

        for (const entry of PluginSearchPrefixes) {
            if (trimmedSearch.startsWith(entry.prefix)) {
                return {
                    folders: entry.folders,
                    modifiedOnly: entry.modifiedOnly,
                    query: trimmedSearch.slice(entry.prefix.length).trim()
                };
            }
        }

        return null;
    }, [search]);
    const onSearch = (query: string) => setSearchValue(prev => ({ ...prev, value: query }));

    const githubMap = useMemo(() => {
        const map: Record<string, string> = {};
        const allDevs = { ...TestcordDevs, ...EquicordDevs, ...Devs };
        for (const dev of Object.values(allDevs)) {
            const devInfo = dev as { name: string; github?: string; };
            if (devInfo.github) map[devInfo.name] = devInfo.github;
        }
        return map;
    }, []);

    const { authorOptions, authorMap } = useMemo(() => {
        const authors = new Map<string, { category: string; github?: string; }>();
        for (const plugin of sortedPlugins) {
            const meta = PluginMeta[plugin.name];
            const folder = meta ? meta.folderName : "";
            const category = folder.startsWith("src/testcordplugins/")
                ? "Testcord"
                : folder.startsWith("src/equicordplugins/")
                    ? "Equicord"
                    : folder.startsWith("src/plugins/")
                        ? "Vencord"
                        : "Other";
            for (const author of (plugin.authors || [])) {
                if (!author?.name) continue;
                if (!authors.has(author.name)) {
                    const authorInfo = author as { name: string; github?: string; };
                    authors.set(author.name, { category, github: authorInfo.github });
                }
            }
        }
        const grouped: Record<string, string[]> = { Testcord: [], Equicord: [], Vencord: [], Other: [] };
        for (const [name, info] of authors.entries()) grouped[info.category].push(name);
        const list: AuthorOption[] = [];
        const byName = new Map<string, AuthorOption>();
        for (const [category, names] of Object.entries(grouped)) {
            for (const name of names.sort((a, b) => a.localeCompare(b))) {
                const info = authors.get(name);
                if (!info) continue;
                const option: AuthorOption = {
                    name,
                    category,
                    github: info.github || githubMap[name] || "",
                };
                list.push(option);
                byName.set(name, option);
            }
        }
        return { authorOptions: list, authorMap: byName };
    }, [sortedPlugins, githubMap]);

    const matchesBaseFilters = useCallback((plugin: Plugin) => {
        if (searchValue.state === PluginStateFilter.ENABLED && !isPluginEnabled(plugin.name)) return false;
        if (searchValue.state === PluginStateFilter.DISABLED && isPluginEnabled(plugin.name)) return false;

        if (searchValue.tags.length && searchValue.tags.some(t => !plugin.tags?.includes(t))) return false;

        if (searchValue.authors.length && !plugin.authors?.some(a => a?.name && searchValue.authors.includes(a.name))) return false;

        if (searchPrefixMatch) {
            if (searchPrefixMatch.modifiedOnly && !isTestcordModified(plugin, PluginMeta[plugin.name]?.folderName)) return false;
            const folder = PluginMeta[plugin.name]?.folderName || "";
            if (!searchPrefixMatch.folders.some(f => folder.startsWith(f))) return false;
        }

        const pluginSearchValue = searchPrefixMatch ? searchPrefixMatch.query : search;
        if (!pluginSearchValue.length) return true;

        const normSearch = pluginSearchValue.replace(/\s+/g, "");
        const normName = plugin.name.toLowerCase().replace(/\s+/g, "");

        return (
            plugin.name.toLowerCase().includes(pluginSearchValue) ||
            normName.includes(normSearch) ||
            Boolean(plugin.name.match(/[A-Z]/g)?.join("").toLowerCase().includes(pluginSearchValue)) || // acronyms like BF for BetterFolders
            plugin.description.toLowerCase().includes(pluginSearchValue) ||
            Boolean(plugin.searchTerms?.some(t => t.toLowerCase().includes(pluginSearchValue)))
        );
    }, [searchValue.state, searchValue.tags, searchValue.authors, search, searchPrefixMatch]);

    const [newPluginsSet] = useAwaiter(() => DataStore.get("Vencord_existingPlugins").then((cachedPlugins: Record<string, number> | undefined) => {
        const { existingTimestamps, newPlugins, changed } = resolveNewPlugins(
            sortedPlugins.map(p => p.name),
            cachedPlugins
        );
        if (changed) {
            DataStore.set("Vencord_existingPlugins", existingTimestamps);
        }
        return newPlugins;
    }));

    const handleRestartNeeded = useCallback((name: string, key: string) => changes.handleChange(`${name}:${key}`), [changes]);

    const handleTagClick = useCallback((tag: PluginTag) => {
        setSearchValue(prev => {
            if (tag === "Testcord Modified") {
                return { ...prev, flags: toggleItem(prev.flags, PluginFlagFilter.TESTCORD_MODIFIED) };
            }
            if (tag === "experimental") {
                return { ...prev, flags: toggleItem(prev.flags, PluginFlagFilter.EXPERIMENTAL) };
            }
            if (tag === "legacy") {
                return { ...prev, flags: toggleItem(prev.flags, PluginFlagFilter.LEGACY) };
            }
            if (tag === "betterdiscord" || tag === "bd") {
                return { ...prev, sources: toggleItem(prev.sources, PluginSourceFilter.BETTERDISCORD) };
            }
            return { ...prev, tags: toggleItem(prev.tags, tag) };
        });
    }, []);

    const effectiveSelectedTags = useMemo(() => {
        const list: PluginTag[] = [...searchValue.tags];
        if (searchValue.flags.includes(PluginFlagFilter.TESTCORD_MODIFIED)) list.push("Testcord Modified");
        if (searchValue.flags.includes(PluginFlagFilter.EXPERIMENTAL)) list.push("experimental");
        if (searchValue.flags.includes(PluginFlagFilter.LEGACY)) list.push("legacy");
        if (searchValue.sources.includes(PluginSourceFilter.BETTERDISCORD)) list.push("betterdiscord", "bd");
        return list;
    }, [searchValue.tags, searchValue.flags, searchValue.sources]);

    // Filtering is cheap; building JSX is not. This used to allocate a <PluginCard>
    // element for every matching plugin (~700) on each keystroke, of which the
    // visiblePlugins slice below then discarded all but `visibleCount`. Split the two:
    // filter and classify first, build elements only for what actually renders.
    const { filteredPlugins, requiredPluginDefs, sourceCounts, flagCounts } = useMemo(() => {
        const filtered: Plugin[] = [];
        const required: Plugin[] = [];
        const nextSourceCounts: Record<PluginSourceFilter, number> = {
            testcord: 0,
            equicord: 0,
            vencord: 0,
            betterdiscord: 0,
            user: 0,
        };
        const nextFlagCounts: Record<PluginFlagFilter, number> = {
            favorites: 0,
            new: 0,
            testcordModified: 0,
            experimental: 0,
            legacy: 0,
            api: 0,
        };

        // Favorites first, each group still in name order. This used to be a second full
        // sort chained onto `sortedPlugins`, whose `[]` deps meant it never re-ran when a
        // plugin was favorited, so the order only refreshed on remount. Doing it here costs
        // two cheap passes and reuses a memo that already re-runs on settings changes.
        const ordered = [
            ...sortedPlugins.filter(p => isPluginFavorited(p, settings.plugins)),
            ...sortedPlugins.filter(p => !isPluginFavorited(p, settings.plugins))
        ];

        const { sources, flags } = searchValue;
        const showApi = flags.includes(PluginFlagFilter.API_PLUGINS);

        for (const p of ordered) {
            if (p.hidden) continue;

            const isApi = p.name.endsWith("API");
            const hiddenWithoutApiFlag = !p.settings?.def && isApi;

            if (!matchesBaseFilters(p)) continue;

            const flagValues = getPluginFlagValues(p, isPluginFavorited(p, settings.plugins), newPluginsSet);

            let failedFlags = 0;
            let singleFailedFlag: PluginFlagFilter | null = null;
            for (const f of flags) {
                if (!flagValues[f]) {
                    failedFlags++;
                    singleFailedFlag = f;
                    if (failedFlags > 1) break;
                }
            }

            const sourcesMatch = !sources.length || sources.some(s => matchesSource(p, s));
            const isRequired = p.required || (!showApi && isApi);

            if (sourcesMatch && isApi && (failedFlags === 0 || (failedFlags === 1 && singleFailedFlag === PluginFlagFilter.API_PLUGINS))) {
                nextFlagCounts.api++;
            }

            if (hiddenWithoutApiFlag && !showApi) continue;

            if (!isRequired) {
                if (failedFlags === 0) {
                    for (const opt of SOURCE_FILTER_OPTIONS) {
                        if (opt.userOnly && !hasUserPlugins) continue;
                        if (matchesSource(p, opt.value)) nextSourceCounts[opt.value]++;
                    }
                }
                if (sourcesMatch) {
                    for (const opt of FLAG_FILTER_OPTIONS) {
                        if (opt.value === PluginFlagFilter.API_PLUGINS) continue;
                        if (flagValues[opt.value] && (failedFlags === 0 || (failedFlags === 1 && singleFailedFlag === opt.value))) {
                            nextFlagCounts[opt.value]++;
                        }
                    }
                }
            }

            if (failedFlags > 0 || !sourcesMatch) continue;

            (isRequired ? required : filtered).push(p);
        }

        return {
            filteredPlugins: filtered,
            requiredPluginDefs: required,
            sourceCounts: nextSourceCounts,
            flagCounts: nextFlagCounts,
        };
    }, [sortedPlugins, searchValue, newPluginsSet, settings.plugins, matchesBaseFilters, hasUserPlugins]);

    const requiredPlugins = useMemo(() => requiredPluginDefs.map(p => {
        const enabledDeps = depMap[p.name]?.filter(isPluginEnabled);
        const tooltipText = p.required || !enabledDeps?.length
            ? "This plugin is required for Testcord to function."
            : <PluginDependencyList deps={enabledDeps} />;

        return (
            <Tooltip text={tooltipText} key={p.name}>
                {({ onMouseLeave, onMouseEnter }) => (
                    <PluginCard
                        onMouseLeave={onMouseLeave}
                        onMouseEnter={onMouseEnter}
                        onRestartNeeded={handleRestartNeeded}
                        disabled={true}
                        plugin={p}
                        isNew={newPluginsSet?.has(p.name)}
                        onTagClick={handleTagClick}
                        selectedTags={effectiveSelectedTags}
                    />
                )}
            </Tooltip>
        );
    }), [requiredPluginDefs, depMap, settings.plugins, newPluginsSet, handleRestartNeeded, handleTagClick, effectiveSelectedTags]);

    function resetCheckAndDo() {
        let disabledCount = 0;

        for (const plugin of enabledPlugins) {
            const p = Plugins[plugin];

            if (p.required) continue;

            if (pluginRequiresRestart(p)) {
                setPluginEnabledFlag(p, false);
                changes.handleChange(plugin);
                disabledCount++;
                continue;
            }

            let result: boolean;
            try {
                result = stopPlugin(p);
            } catch (e) {
                logger.error(`Error while stopping plugin ${plugin}`, e);
                showErrorToast(`Error while stopping plugin ${plugin}`);
                continue;
            }

            if (!result) {
                logger.error(`Error while stopping plugin ${plugin}`);
                showErrorToast(`Error while stopping plugin ${plugin}`);
                continue;
            }

            setPluginEnabledFlag(p, false);
            disabledCount++;
        }

        forceBulkUpdate();

        showToast(`Disabled ${disabledCount} plugins, restarting...`, Toasts.Type.SUCCESS);
        setTimeout(() => relaunch(), 1000);
    }

    // Code directly taken from supportHelper.tsx
    const { totalStockPlugins, totalUserPlugins, enabledStockPlugins, enabledUserPlugins, enabledPlugins, legacyPluginCount, experimentalPluginCount } = useMemo(() => {
        const isApiPlugin = (plugin: string) => !Plugins[plugin]?.name || plugin.endsWith("API") || Plugins[plugin].required || Plugins[plugin].hidden;

        const totalPlugins = Object.keys(Plugins).filter(p => !isApiPlugin(p));
        const enabledPlugins = totalPlugins.filter(isPluginEnabled);

        const stockPluginNames = totalPlugins.filter(p => !PluginMeta[p].userPlugin);
        const totalStockPlugins = stockPluginNames.length;
        const totalUserPlugins = totalPlugins.filter(p => PluginMeta[p].userPlugin).length;
        const enabledStockPlugins = enabledPlugins.filter(p => !PluginMeta[p].userPlugin).length;
        const enabledUserPlugins = enabledPlugins.filter(p => PluginMeta[p].userPlugin).length;

        const isLegacy = (name: string) => isLegacyPlugin(name) || Plugins[name].legacy || Plugins[name].tags?.includes("legacy");
        const isExperimental = (name: string) => isExperimentalPlugin(name) || Plugins[name].experimental || Plugins[name].tags?.includes("experimental");

        return {
            totalStockPlugins,
            totalUserPlugins,
            enabledStockPlugins,
            enabledUserPlugins,
            enabledPlugins,
            legacyPluginCount: stockPluginNames.filter(isLegacy).length,
            experimentalPluginCount: stockPluginNames.filter(isExperimental).length
        };
    }, [settings.plugins]);
    const pluginsToLoad = Math.min(PluginLoadBatchSize, filteredPlugins.length);
    const [visibleCount, setVisibleCount] = React.useState(pluginsToLoad);
    const loadMore = React.useCallback(() => {
        setVisibleCount(v => Math.min(v + pluginsToLoad, filteredPlugins.length));
    }, [pluginsToLoad, filteredPlugins.length]);

    const [sentinelRef, isSentinelVisible] = useIntersection();
    React.useEffect(() => {
        if (isSentinelVisible && visibleCount < filteredPlugins.length) {
            loadMore();
        }
    }, [isSentinelVisible, visibleCount, filteredPlugins.length, loadMore]);

    const toggleSelectMode = useCallback(() => {
        setSelectMode(prev => {
            if (prev) {
                setSelectedNames(new Set());
                lastSelectedRef.current = null;
            }
            return !prev;
        });
    }, []);

    const handleSelectToggle = useCallback((pluginName: string, shiftKey: boolean) => {
        setSelectedNames(prev => {
            const next = new Set(prev);
            const anchor = lastSelectedRef.current;

            if (shiftKey && anchor && anchor !== pluginName) {
                const start = filteredPlugins.findIndex(p => p.name === anchor);
                const end = filteredPlugins.findIndex(p => p.name === pluginName);
                if (start !== -1 && end !== -1) {
                    const shouldSelect = !prev.has(pluginName);
                    const [lo, hi] = start < end ? [start, end] : [end, start];
                    for (let i = lo; i <= hi; i++) {
                        if (shouldSelect) next.add(filteredPlugins[i].name);
                        else next.delete(filteredPlugins[i].name);
                    }
                    lastSelectedRef.current = pluginName;
                    return next;
                }
            }

            if (next.has(pluginName)) next.delete(pluginName);
            else next.add(pluginName);
            lastSelectedRef.current = pluginName;
            return next;
        });
    }, [filteredPlugins]);

    const visiblePlugins = useMemo(() => filteredPlugins.slice(0, visibleCount).map(p => {
        const enabledDeps = depMap[p.name]?.filter(isPluginEnabled);
        const isSelected = selectMode && selectedNames.has(p.name);
        if (p.isDependency || enabledDeps?.length) {
            const tooltipText = enabledDeps?.length
                ? <PluginDependencyList deps={enabledDeps} />
                : "This plugin is required by an enabled plugin.";

            return (
                <Tooltip text={tooltipText} key={p.name}>
                    {({ onMouseLeave, onMouseEnter }) => (
                        <PluginCard
                            onMouseLeave={onMouseLeave}
                            onMouseEnter={onMouseEnter}
                            onRestartNeeded={handleRestartNeeded}
                            disabled={true}
                            plugin={p}
                            isNew={newPluginsSet?.has(p.name)}
                            onTagClick={handleTagClick}
                            selectedTags={effectiveSelectedTags}
                            selectMode={selectMode}
                            selected={isSelected}
                            onSelectToggle={handleSelectToggle}
                        />
                    )}
                </Tooltip>
            );
        }

        return (
            <PluginCard
                onRestartNeeded={handleRestartNeeded}
                disabled={false}
                plugin={p}
                isNew={newPluginsSet?.has(p.name)}
                onTagClick={handleTagClick}
                selectedTags={effectiveSelectedTags}
                selectMode={selectMode}
                selected={isSelected}
                onSelectToggle={handleSelectToggle}
                key={p.name}
            />
        );
    }), [filteredPlugins, visibleCount, depMap, settings.plugins, newPluginsSet, handleRestartNeeded, handleTagClick, effectiveSelectedTags, selectMode, selectedNames, handleSelectToggle]);

    const visibleTags = useMemo(() => {
        const q = tagQuery.trim().toLowerCase();
        if (!q) return TOPICAL_PLUGIN_TAGS;
        return TOPICAL_PLUGIN_TAGS.filter(tag => tag.toLowerCase().includes(q));
    }, [tagQuery]);

    const visibleAuthors = useMemo(() => {
        const q = authorQuery.trim().toLowerCase();
        const matching = q
            ? authorOptions.filter(a => a.name.toLowerCase().includes(q) || a.category.toLowerCase().includes(q))
            : authorOptions;

        if (!searchValue.authors.length) return matching;

        const selected = new Set(searchValue.authors);
        return [
            ...matching.filter(a => selected.has(a.name)),
            ...matching.filter(a => !selected.has(a.name)),
        ];
    }, [authorOptions, authorQuery, searchValue.authors]);

    const isFavoritesActive = searchValue.flags.includes(PluginFlagFilter.FAVORITES);
    const generalFilterCount = searchValue.sources.length + searchValue.flags.length;
    const panelFilterCount = generalFilterCount + searchValue.tags.length + searchValue.authors.length;
    const hasActiveFilters = searchValue.state !== PluginStateFilter.ALL || panelFilterCount > 0;

    const clearAllFilters = () => setSearchValue(prev => ({
        ...INITIAL_FILTER_STATE,
        value: prev.value,
    }));

    const allEnableablePlugins = useMemo(() => {
        return sortedPlugins.filter(p =>
            !p.hidden &&
            !p.required &&
            !p.name.endsWith("API") &&
            !isPluginEnabled(p.name)
        );
    }, [sortedPlugins, settings.plugins]);

    const enableAllPlugins = () => {
        if (!allEnableablePlugins.length) {
            showErrorToast("All plugins are already enabled.");
            return;
        }

        Alerts.show({
            title: "Enable All Plugins?",
            body: (
                <Paragraph>
                    This enables <b>{allEnableablePlugins.length}</b> plugin{allEnableablePlugins.length === 1 ? "" : "s"}.
                    Changes will take effect after a restart.
                </Paragraph>
            ),
            confirmText: "Enable All",
            cancelText: "Cancel",
            onConfirm: () => {
                const changed = applyPluginBulk(allEnableablePlugins, true, handleRestartNeeded);
                forceBulkUpdate();
                showToast(`${changed.length} plugin${changed.length === 1 ? "" : "s"} enabled, restart to apply`, Toasts.Type.SUCCESS);
                Alerts.show({
                    title: "Restart Required",
                    body: (
                        <>
                            <p style={{ textAlign: "center" }}>Some plugins require a restart to fully enable.</p>
                            <p style={{ textAlign: "center" }}>Would you like to restart now?</p>
                        </>
                    ),
                    confirmText: "Restart Now",
                    cancelText: "Later",
                    onConfirm: () => relaunch()
                });
            }
        });
    };

    const selectedPluginList = useMemo(() => {
        if (!selectedNames.size) return [];
        return sortedPlugins.filter(p => selectedNames.has(p.name));
    }, [sortedPlugins, selectedNames]);

    const selectedDisabledPlugins = selectedPluginList.filter(p => !isPluginEnabled(p.name));
    const selectedEnabledPlugins = selectedPluginList.filter(p => isPluginEnabled(p.name) && !p.required);
    const allFilteredSelected = filteredPlugins.length > 0 && filteredPlugins.every(p => selectedNames.has(p.name));
    const allSelectedFavorited = selectedPluginList.length > 0 && selectedPluginList.every(p => isPluginFavorited(p, settings.plugins));

    const toggleSelectFiltered = () => {
        setSelectedNames(prev => {
            const next = new Set(prev);
            if (allFilteredSelected) {
                for (const p of filteredPlugins) next.delete(p.name);
            } else {
                for (const p of filteredPlugins) next.add(p.name);
            }
            return next;
        });
        lastSelectedRef.current = null;
    };

    const clearSelection = () => {
        setSelectedNames(new Set());
        lastSelectedRef.current = null;
    };

    const enableSelected = () => {
        const targets = selectedDisabledPlugins;
        if (!targets.length) return;

        const warned = targets.filter(p => {
            const w = getPluginWarning(p);
            return w?.type === "experimental" || w?.type === "legacy";
        });

        const run = () => {
            if (targets.length > LIVE_BULK_LIMIT) {
                const toEnable: Plugin[] = [];
                const seen = new Set<string>();
                const collectWithDeps = (plugin: Plugin) => {
                    if (seen.has(plugin.name)) return;
                    seen.add(plugin.name);
                    for (const depName of plugin.dependencies ?? []) {
                        const dep = Plugins[depName];
                        if (dep && !isPluginEnabled(dep.name)) collectWithDeps(dep);
                    }
                    toEnable.push(plugin);
                };
                for (const p of targets) collectWithDeps(p);
                const changed = applyPluginBulk(toEnable, true, handleRestartNeeded);
                forceBulkUpdate();
                showToast(`Enabled ${changed.length} plugin${changed.length === 1 ? "" : "s"}. Restart to apply.`, Toasts.Type.SUCCESS);
                return;
            }

            let liveCount = 0;
            let restartCount = 0;
            let failedCount = 0;

            for (const p of targets) {
                const { restartNeeded: depRestart, failures } = startDependenciesRecursive(p);
                if (failures.length) {
                    logger.error(`Failed to start dependencies for ${p.name}: ${failures.join(", ")}`);
                    failedCount++;
                    continue;
                }

                if (depRestart || pluginRequiresRestart(p)) {
                    setPluginEnabledFlag(p, true);
                    handleRestartNeeded(p.name, "enabled");
                    restartCount++;
                    continue;
                }

                setPluginEnabledFlag(p, true);
                if (!startPlugin(p)) {
                    setPluginEnabledFlag(p, false);
                    failedCount++;
                    continue;
                }
                liveCount++;
            }

            forceBulkUpdate();
            const total = liveCount + restartCount;
            if (total > 0) {
                const restartNote = restartCount > 0 ? ` (${restartCount} require${restartCount === 1 ? "s" : ""} restart)` : "";
                showToast(`Enabled ${total} plugin${total === 1 ? "" : "s"}${restartNote}.`, Toasts.Type.SUCCESS);
            }
            if (failedCount > 0) {
                showErrorToast(`Failed to enable ${failedCount} plugin${failedCount === 1 ? "" : "s"}.`);
            }
        };

        if (targets.length > LIVE_BULK_LIMIT || warned.length > 0) {
            Alerts.show({
                title: `Enable ${targets.length} selected plugin${targets.length === 1 ? "" : "s"}?`,
                body: (
                    <>
                        <Paragraph>
                            This will enable <b>{targets.length}</b> selected plugin{targets.length === 1 ? "" : "s"}.
                            {targets.length > LIVE_BULK_LIMIT && " Changes will take effect after a restart."}
                        </Paragraph>
                        {warned.length > 0 && (
                            <Paragraph className={Margins.top8}>
                                Includes <b>{warned.length}</b> experimental or legacy plugin{warned.length === 1 ? "" : "s"}.
                            </Paragraph>
                        )}
                    </>
                ),
                confirmText: "Enable",
                cancelText: "Cancel",
                onConfirm: run,
            });
            return;
        }

        run();
    };

    const disableSelected = () => {
        if (!selectedEnabledPlugins.length) return;

        const disableSet = new Set(selectedEnabledPlugins.map(p => p.name));
        let pruned = true;
        while (pruned) {
            pruned = false;
            for (const name of disableSet) {
                const blockedByActiveDependent = depMap[name]?.some(
                    depName => isPluginEnabled(depName) && !disableSet.has(depName)
                );
                if (blockedByActiveDependent) {
                    disableSet.delete(name);
                    pruned = true;
                }
            }
        }

        const targets = selectedEnabledPlugins.filter(p => disableSet.has(p.name));
        const skippedDeps = selectedEnabledPlugins.length - targets.length;

        if (!targets.length) {
            showErrorToast("Selected plugins are required by other enabled plugins.");
            return;
        }

        const run = () => {
            if (targets.length > LIVE_BULK_LIMIT) {
                const changed = applyPluginBulk(targets, false, handleRestartNeeded);
                forceBulkUpdate();
                const skippedNote = skippedDeps > 0 ? ` (${skippedDeps} skipped as dependencies)` : "";
                showToast(`Disabled ${changed.length} plugin${changed.length === 1 ? "" : "s"}${skippedNote}. Restart to apply.`, Toasts.Type.SUCCESS);
                return;
            }

            let liveCount = 0;
            let restartCount = 0;
            let failedCount = 0;

            for (const p of targets) {
                if (pluginRequiresRestart(p)) {
                    setPluginEnabledFlag(p, false);
                    handleRestartNeeded(p.name, "enabled");
                    restartCount++;
                    continue;
                }

                if (!p.started) {
                    setPluginEnabledFlag(p, false);
                    liveCount++;
                    continue;
                }

                try {
                    if (stopPlugin(p)) {
                        setPluginEnabledFlag(p, false);
                        liveCount++;
                    } else {
                        failedCount++;
                    }
                } catch (e) {
                    logger.error(`Error while stopping plugin ${p.name}`, e);
                    failedCount++;
                }
            }

            forceBulkUpdate();
            const total = liveCount + restartCount;
            if (total > 0) {
                const notes: string[] = [];
                if (restartCount > 0) notes.push(`${restartCount} require${restartCount === 1 ? "s" : ""} restart`);
                if (skippedDeps > 0) notes.push(`${skippedDeps} skipped as dependencies`);
                const suffix = notes.length ? ` (${notes.join(", ")})` : "";
                showToast(`Disabled ${total} plugin${total === 1 ? "" : "s"}${suffix}.`, Toasts.Type.SUCCESS);
            }
            if (failedCount > 0) {
                showErrorToast(`Failed to disable ${failedCount} plugin${failedCount === 1 ? "" : "s"}.`);
            }
        };

        if (targets.length > LIVE_BULK_LIMIT) {
            Alerts.show({
                title: `Disable ${targets.length} selected plugin${targets.length === 1 ? "" : "s"}?`,
                body: (
                    <Paragraph>
                        This will disable <b>{targets.length}</b> selected plugin{targets.length === 1 ? "" : "s"}.
                        Changes will take effect after a restart.
                    </Paragraph>
                ),
                confirmText: "Disable",
                confirmColor: "danger",
                cancelText: "Cancel",
                onConfirm: run,
            });
            return;
        }

        run();
    };

    const toggleFavoriteSelected = () => {
        if (!selectedPluginList.length) return;
        const nextFav = !allSelectedFavorited;
        for (const p of selectedPluginList) {
            setPluginFavoriteFlag(p, nextFav);
        }
        forceBulkUpdate();
        showToast(
            `${nextFav ? "Favorited" : "Unfavorited"} ${selectedPluginList.length} plugin${selectedPluginList.length === 1 ? "" : "s"}.`,
            Toasts.Type.SUCCESS
        );
    };

    const saveSelectedAsPreset = () => {
        if (!selectedPluginList.length) return;
        const snapshot = selectedPluginList.map(p => ({
            id: getPluginId(p),
            enabled: isPluginEnabled(p.name),
        }));

        openModal(modalProps => (
            <SaveSelectedPresetModal
                modalProps={modalProps}
                count={snapshot.length}
                onSave={async (name, forceEnabled) => {
                    try {
                        await loadPresets();
                        const commitSave = () => {
                            saveSelectedPluginsPreset(name, Date.now(), snapshot, forceEnabled);
                            showToast(
                                `Saved preset "${name}" with ${snapshot.length} plugin${snapshot.length === 1 ? "" : "s"}.`,
                                Toasts.Type.SUCCESS
                            );
                        };

                        if (hasPreset(name)) {
                            Alerts.show({
                                title: `Overwrite "${name}"?`,
                                body: "A preset with that name already exists. Overwriting replaces its saved plugins.",
                                confirmText: "Overwrite",
                                confirmColor: "danger",
                                cancelText: "Cancel",
                                onConfirm: commitSave,
                            });
                            return;
                        }

                        commitSave();
                    } catch (err) {
                        logger.error("Failed to save selected plugins preset", err);
                        showErrorToast("Failed to save preset.");
                    }
                }}
            />
        ));
    };

    return (
        <SettingsTab>
            <ReloadRequiredCard
                required={changes.hasChanges}
                selectMode={selectMode}
                onToggleSelectMode={toggleSelectMode}
            />

            <div className={cl("stats-container")}>
                <StockPluginsCard
                    totalStockPlugins={totalStockPlugins}
                    enabledStockPlugins={enabledStockPlugins}
                    legacyCount={legacyPluginCount}
                    experimentalCount={experimentalPluginCount}
                />
                <UserPluginsCard
                    totalUserPlugins={totalUserPlugins}
                    enabledUserPlugins={enabledUserPlugins}
                />
            </div>

            <div className={cl("ui-elements")}>
                <UIElementsButton />
            </div>

            <Heading tag="h4" className={classes(Margins.top20, Margins.bottom8)}>
                Filters
            </Heading>

            <ErrorBoundary noop>
                <div className={classes(Margins.bottom8, cl("filter-bar"))}>
                    <div className={cl("search-wrap")}>
                        <TextInput
                            inputClassName={cl("filter-control")}
                            placeholder="Search for a plugin..."
                            value={searchValue.value}
                            onChange={onSearch}
                            autoFocus
                        />
                    </div>
                    <div className={cl("state-group")} role="radiogroup" aria-label="Plugin state filter">
                        {STATE_FILTER_OPTIONS.map(option => {
                            const active = searchValue.state === option.value;
                            return (
                                <button
                                    key={option.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={active}
                                    className={classes(cl("state-btn"), active && cl("state-btn-active"))}
                                    onClick={() => setSearchValue(prev => ({ ...prev, state: option.value }))}
                                >
                                    {option.label}
                                </button>
                            );
                        })}
                    </div>
                    <div className={cl("fav-wrap")}>
                        <Tooltip text={isFavoritesActive ? "Showing favorites only" : "Filter favorites"}>
                            {tooltipProps => (
                                <button
                                    {...tooltipProps}
                                    type="button"
                                    aria-pressed={isFavoritesActive}
                                    aria-label="Filter favorites"
                                    className={classes(cl("fav-toggle"), isFavoritesActive && cl("fav-toggle-active"))}
                                    onClick={() => setSearchValue(prev => ({
                                        ...prev,
                                        flags: toggleItem(prev.flags, PluginFlagFilter.FAVORITES)
                                    }))}
                                >
                                    {isFavoritesActive
                                        ? <StarFilled width={18} height={18} aria-hidden />
                                        : <StarOutlined width={18} height={18} aria-hidden />
                                    }
                                </button>
                            )}
                        </Tooltip>
                    </div>
                    <button
                        type="button"
                        className={classes(
                            cl("filter-toggle"),
                            filtersOpen && cl("filter-toggle-open"),
                            panelFilterCount > 0 && cl("filter-toggle-active")
                        )}
                        onClick={() => setFiltersOpen(open => !open)}
                        aria-expanded={filtersOpen}
                    >
                        <span>Filters</span>
                        {panelFilterCount > 0 && (
                            <span className={cl("filter-badge")}>{panelFilterCount}</span>
                        )}
                        <ChevronSmallDownIcon
                            width={16}
                            height={16}
                            className={classes(cl("filter-caret"), filtersOpen && cl("filter-caret-open"))}
                        />
                    </button>
                </div>

                {filtersOpen && (
                    <div className={cl("filter-panel")}>
                        <div className={cl("filter-panel-header")}>
                            <TabBar
                                type="top"
                                look="grey"
                                className={cl("filter-tabs")}
                                selectedItem={filterTab}
                                onItemSelect={(id: FilterPanelTab) => setFilterTab(id)}
                                aria-label="Filter categories"
                            >
                                <TabBar.Item id="general" className={cl("filter-tab")}>
                                    <span className={cl("filter-tab-inner")}>
                                        <span>Source &amp; Flags</span>
                                        {generalFilterCount > 0 && (
                                            <span className={cl("filter-tab-count")}>{generalFilterCount}</span>
                                        )}
                                    </span>
                                </TabBar.Item>
                                <TabBar.Item id="tags" className={cl("filter-tab")}>
                                    <span className={cl("filter-tab-inner")}>
                                        <span>Tags</span>
                                        {searchValue.tags.length > 0 && (
                                            <span className={cl("filter-tab-count")}>{searchValue.tags.length}</span>
                                        )}
                                    </span>
                                </TabBar.Item>
                                <TabBar.Item id="authors" className={cl("filter-tab")}>
                                    <span className={cl("filter-tab-inner")}>
                                        <span>Authors</span>
                                        {searchValue.authors.length > 0 && (
                                            <span className={cl("filter-tab-count")}>{searchValue.authors.length}</span>
                                        )}
                                    </span>
                                </TabBar.Item>
                            </TabBar>
                            <span className={cl("filter-panel-summary")}>
                                {filteredPlugins.length} matching
                            </span>
                        </div>

                        {filterTab === "general" && (
                            <div className={cl("filter-general")}>
                                <div className={cl("filter-group")}>
                                    <div className={cl("filter-group-head")}>
                                        <span>Source</span>
                                    </div>
                                    <div className={cl("filter-pills")}>
                                        {SOURCE_FILTER_OPTIONS.map(option => {
                                            if (option.userOnly && !hasUserPlugins) return null;
                                            const active = searchValue.sources.includes(option.value);
                                            return (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    aria-pressed={active}
                                                    className={classes(cl("filter-pill"), active && cl("filter-pill-active"))}
                                                    onClick={() => setSearchValue(prev => ({
                                                        ...prev,
                                                        sources: toggleItem(prev.sources, option.value)
                                                    }))}
                                                >
                                                    {active && <CheckmarkLargeBoldIcon width={12} height={12} className={cl("filter-pill-check")} />}
                                                    <span>{option.label}</span>
                                                    <span className={cl("filter-pill-count")}>{sourceCounts[option.value]}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                                <div className={cl("filter-group")}>
                                    <div className={cl("filter-group-head")}>
                                        <span>Flags</span>
                                    </div>
                                    <div className={cl("filter-pills")}>
                                        {FLAG_FILTER_OPTIONS.map(option => {
                                            const active = searchValue.flags.includes(option.value);
                                            return (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    aria-pressed={active}
                                                    className={classes(cl("filter-pill"), active && cl("filter-pill-active"))}
                                                    onClick={() => setSearchValue(prev => ({
                                                        ...prev,
                                                        flags: toggleItem(prev.flags, option.value)
                                                    }))}
                                                >
                                                    {active && <CheckmarkLargeBoldIcon width={12} height={12} className={cl("filter-pill-check")} />}
                                                    <span>{option.label}</span>
                                                    <span className={cl("filter-pill-count")}>{flagCounts[option.value]}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}

                        {filterTab === "tags" && (
                            <div className={cl("filter-subpane")}>
                                <div className={cl("filter-subpane-bar")}>
                                    <div className={cl("filter-subsearch")}>
                                        <TextInput
                                            inputClassName={cl("filter-subinput")}
                                            placeholder={`Filter ${TOPICAL_PLUGIN_TAGS.length} tags...`}
                                            value={tagQuery}
                                            onChange={setTagQuery}
                                        />
                                    </div>
                                    {searchValue.tags.length > 0 && (
                                        <button
                                            type="button"
                                            className={cl("filter-clear-link")}
                                            onClick={() => setSearchValue(prev => ({ ...prev, tags: [] }))}
                                        >
                                            Clear tags
                                        </button>
                                    )}
                                </div>
                                <div className={cl("filter-pills")}>
                                    {visibleTags.length ? visibleTags.map(tag => {
                                        const active = searchValue.tags.includes(tag);
                                        return (
                                            <button
                                                key={tag}
                                                type="button"
                                                aria-pressed={active}
                                                className={classes(cl("filter-pill"), cl("filter-pill-tag"), active && cl("filter-pill-active"))}
                                                onClick={() => setSearchValue(prev => ({
                                                    ...prev,
                                                    tags: toggleItem(prev.tags, tag)
                                                }))}
                                            >
                                                {active && <CheckmarkLargeBoldIcon width={12} height={12} className={cl("filter-pill-check")} />}
                                                <span>{tag}</span>
                                            </button>
                                        );
                                    }) : (
                                        <span className={cl("filter-empty")}>No matching tags.</span>
                                    )}
                                </div>
                            </div>
                        )}

                        {filterTab === "authors" && (
                            <div className={cl("filter-subpane")}>
                                <div className={cl("filter-subpane-bar")}>
                                    <div className={cl("filter-subsearch")}>
                                        <TextInput
                                            inputClassName={cl("filter-subinput")}
                                            placeholder={`Search ${authorOptions.length} authors...`}
                                            value={authorQuery}
                                            onChange={setAuthorQuery}
                                        />
                                    </div>
                                    {searchValue.authors.length > 0 && (
                                        <button
                                            type="button"
                                            className={cl("filter-clear-link")}
                                            onClick={() => setSearchValue(prev => ({ ...prev, authors: [] }))}
                                        >
                                            Clear authors
                                        </button>
                                    )}
                                </div>
                                <div className={cl("author-grid")}>
                                    {visibleAuthors.length ? visibleAuthors.map(author => {
                                        const active = searchValue.authors.includes(author.name);
                                        const githubUrl = getAuthorGithubUrl(author.name, author.github);
                                        return (
                                            <div
                                                key={author.name}
                                                role="button"
                                                tabIndex={0}
                                                aria-pressed={active}
                                                className={classes(cl("author-row"), active && cl("author-row-active"))}
                                                onClick={() => setSearchValue(prev => ({
                                                    ...prev,
                                                    authors: toggleItem(prev.authors, author.name)
                                                }))}
                                                onKeyDown={e => {
                                                    if (e.key === "Enter" || e.key === " ") {
                                                        e.preventDefault();
                                                        setSearchValue(prev => ({
                                                            ...prev,
                                                            authors: toggleItem(prev.authors, author.name)
                                                        }));
                                                    }
                                                }}
                                            >
                                                <span className={cl("author-row-name")}>
                                                    <span className={cl("author-name-text")}>{author.name}</span>
                                                    <span className={cl("author-category")}>{author.category}</span>
                                                </span>
                                                <span className={cl("author-row-actions")}>
                                                    {active && <CheckmarkLargeBoldIcon width={14} height={14} className={cl("author-row-check")} />}
                                                    <a
                                                        href={githubUrl}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className={cl("author-gh-link")}
                                                        title={`Open ${author.name} on GitHub`}
                                                        onClick={e => e.stopPropagation()}
                                                    >
                                                        <GithubIcon width={14} height={14} />
                                                    </a>
                                                </span>
                                            </div>
                                        );
                                    }) : (
                                        <span className={cl("filter-empty")}>No matching authors.</span>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {hasActiveFilters && (
                    <div className={cl("active-chips")}>
                        {searchValue.state !== PluginStateFilter.ALL && (
                            <span className={cl("active-chip")}>
                                <span>{searchValue.state === PluginStateFilter.ENABLED ? "Enabled" : "Disabled"}</span>
                                <button
                                    type="button"
                                    className={cl("active-chip-remove")}
                                    aria-label="Remove state filter"
                                    onClick={() => setSearchValue(prev => ({ ...prev, state: PluginStateFilter.ALL }))}
                                >
                                    <XSmallIcon width={12} height={12} />
                                </button>
                            </span>
                        )}
                        {searchValue.sources.map(source => (
                            <span key={source} className={cl("active-chip")}>
                                <span>{SOURCE_LABELS[source]}</span>
                                <button
                                    type="button"
                                    className={cl("active-chip-remove")}
                                    aria-label={`Remove ${SOURCE_LABELS[source]} filter`}
                                    onClick={() => setSearchValue(prev => ({ ...prev, sources: prev.sources.filter(s => s !== source) }))}
                                >
                                    <XSmallIcon width={12} height={12} />
                                </button>
                            </span>
                        ))}
                        {searchValue.flags.map(flag => (
                            <span key={flag} className={cl("active-chip")}>
                                <span>{FLAG_LABELS[flag]}</span>
                                <button
                                    type="button"
                                    className={cl("active-chip-remove")}
                                    aria-label={`Remove ${FLAG_LABELS[flag]} filter`}
                                    onClick={() => setSearchValue(prev => ({ ...prev, flags: prev.flags.filter(f => f !== flag) }))}
                                >
                                    <XSmallIcon width={12} height={12} />
                                </button>
                            </span>
                        ))}
                        {searchValue.tags.map(tag => (
                            <span key={tag} className={cl("active-chip")}>
                                <span className={cl("active-chip-prefix")}>#</span>
                                <span>{tag}</span>
                                <button
                                    type="button"
                                    className={cl("active-chip-remove")}
                                    aria-label={`Remove ${tag} tag filter`}
                                    onClick={() => setSearchValue(prev => ({ ...prev, tags: prev.tags.filter(t => t !== tag) }))}
                                >
                                    <XSmallIcon width={12} height={12} />
                                </button>
                            </span>
                        ))}
                        {searchValue.authors.map(authorName => {
                            const authorInfo = authorMap.get(authorName);
                            const githubUrl = getAuthorGithubUrl(authorName, authorInfo?.github);
                            return (
                                <span key={authorName} className={cl("active-chip")}>
                                    <span className={cl("active-chip-prefix")}>@</span>
                                    <span>{authorName}</span>
                                    <a
                                        href={githubUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className={cl("active-chip-gh")}
                                        title={`Open ${authorName} on GitHub`}
                                    >
                                        <GithubIcon width={12} height={12} />
                                    </a>
                                    <button
                                        type="button"
                                        className={cl("active-chip-remove")}
                                        aria-label={`Remove ${authorName} author filter`}
                                        onClick={() => setSearchValue(prev => ({ ...prev, authors: prev.authors.filter(a => a !== authorName) }))}
                                    >
                                        <XSmallIcon width={12} height={12} />
                                    </button>
                                </span>
                            );
                        })}
                        <button
                            type="button"
                            className={cl("filter-clear-link")}
                            onClick={clearAllFilters}
                        >
                            Clear all
                        </button>
                    </div>
                )}
            </ErrorBoundary>

            <div className={cl("section-header")}>
                <Heading tag="h4" className={classes(cl("section-heading"))}>
                    Plugins <span className={cl("match-count")}>({filteredPlugins.length})</span>
                </Heading>
                {!selectMode && (
                    <div className={cl("header-actions")}>
                        <Button
                            variant="secondary"
                            size="small"
                            className={cl("enable-all-btn")}
                            disabled={allEnableablePlugins.length === 0}
                            onClick={enableAllPlugins}
                        >
                            Enable All Plugins
                        </Button>
                        <Button
                            variant="secondary"
                            size="small"
                            className={classes("vc-plugins-disable-warning", cl("disable-all-btn"))}
                            disabled={enabledPlugins.length === 0}
                            onClick={() => openWarningModal(null, undefined, false, enabledPlugins.length, resetCheckAndDo)}
                        >
                            Disable All Plugins
                        </Button>
                    </div>
                )}
            </div>

            {selectMode && (
                <div className={cl("select-bar")} role="toolbar" aria-label="Bulk plugin actions">
                    <div className={cl("select-bar-meta")}>
                        <span className={cl("select-bar-count")}>
                            {selectedNames.size} selected
                        </span>
                        <button
                            type="button"
                            className={cl("select-bar-link")}
                            disabled={filteredPlugins.length === 0}
                            onClick={toggleSelectFiltered}
                        >
                            {allFilteredSelected ? "Deselect filtered" : `Select filtered (${filteredPlugins.length})`}
                        </button>
                        {selectedNames.size > 0 && (
                            <button
                                type="button"
                                className={cl("select-bar-link")}
                                onClick={clearSelection}
                            >
                                Clear
                            </button>
                        )}
                    </div>
                    <div className={cl("select-bar-actions")}>
                        <Tooltip text={selectedDisabledPlugins.length ? `Enable ${selectedDisabledPlugins.length} disabled plugin${selectedDisabledPlugins.length === 1 ? "" : "s"}` : "No disabled plugins selected"}>
                            {tooltipProps => (
                                <span {...tooltipProps} className={cl("select-action-wrap")}>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="small"
                                        disabled={selectedDisabledPlugins.length === 0}
                                        onClick={enableSelected}
                                    >
                                        Enable
                                    </Button>
                                </span>
                            )}
                        </Tooltip>
                        <Tooltip text={selectedEnabledPlugins.length ? `Disable ${selectedEnabledPlugins.length} enabled plugin${selectedEnabledPlugins.length === 1 ? "" : "s"}` : "No enabled plugins selected"}>
                            {tooltipProps => (
                                <span {...tooltipProps} className={cl("select-action-wrap")}>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="small"
                                        disabled={selectedEnabledPlugins.length === 0}
                                        onClick={disableSelected}
                                    >
                                        Disable
                                    </Button>
                                </span>
                            )}
                        </Tooltip>
                        <Button
                            type="button"
                            variant="secondary"
                            size="small"
                            className={classes(cl("select-action-btn"), allSelectedFavorited && cl("select-action-fav-active"))}
                            disabled={selectedPluginList.length === 0}
                            onClick={toggleFavoriteSelected}
                        >
                            {allSelectedFavorited
                                ? <StarFilled width={14} height={14} aria-hidden />
                                : <StarOutlined width={14} height={14} aria-hidden />
                            }
                            <span>{allSelectedFavorited ? "Unfavorite" : "Favorite"}</span>
                        </Button>
                        <Button
                            type="button"
                            variant="secondary"
                            size="small"
                            className={cl("select-action-btn")}
                            disabled={selectedPluginList.length === 0}
                            onClick={saveSelectedAsPreset}
                        >
                            <BookmarkIcon width={14} height={14} aria-hidden />
                            <span>Save Preset</span>
                        </Button>
                    </div>
                </div>
            )}

            {filteredPlugins.length || requiredPlugins.length
                ? (
                    <>
                        <div className={cl("grid")}>
                            {visiblePlugins.length
                                ? visiblePlugins
                                : <Paragraph>No plugins meet the search criteria.</Paragraph>
                            }
                        </div>
                        {visibleCount < filteredPlugins.length && (
                            <div ref={sentinelRef} style={{ height: 32 }} />
                        )}
                    </>
                )
                : <ExcludedPluginsList search={search} />
            }

            <Divider className={Margins.top20} />

            <Heading tag="h4" className={classes(Margins.top20, Margins.bottom8)}>
                Required Plugins
            </Heading>

            <div className={cl("grid")}>
                {requiredPlugins.length
                    ? requiredPlugins
                    : <Paragraph>No plugins meet the search criteria.</Paragraph>
                }
            </div>
        </SettingsTab >
    );
}

setPluginsTabOpener(() => openSettingsTabModal(PluginSettings));

export default wrapTab(PluginSettings, "Plugins");

export function PluginDependencyList({ deps }: { deps: string[]; }) {
    return (
        <>
            <Paragraph>This plugin is required by:</Paragraph>
            {deps.map((dep: string) => <Paragraph key={dep} className={cl("dep-text")}>{dep}</Paragraph>)}
        </>
    );
}

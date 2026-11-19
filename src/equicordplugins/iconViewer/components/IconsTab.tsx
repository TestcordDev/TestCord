/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { SettingsTab, wrapTab } from "@components/settings";
import { TooltipContainer } from "@components/TooltipContainer";
import { getAllIconNames, iconsModule, loadIcon } from "@equicordplugins/_core/concatenatedModules";
import { debounce } from "@shared/debounce";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { useIntersection } from "@utils/react";
import { Icon } from "@vencord/discord-types";
import { Clickable, TextInput, useCallback, useEffect, useMemo, useState } from "@webpack/common";

import { openIconModal } from "./Modals";

let cachedIconNames: string[] | null = null;

function getIconNames(): string[] {
    if (cachedIconNames && cachedIconNames.length > 0) return cachedIconNames;

    const allNames = getAllIconNames();
    const names = (allNames.length > 0 ? allNames : Object.keys(iconsModule))
        .filter(name => name.endsWith("Icon"))
        .sort((a, b) => a.localeCompare(b));

    if (names.length > 0) {
        cachedIconNames = names;
    }

    return names;
}

const MAX_CONCURRENT_LOADS = 8;
let activeLoads = 0;
const loadQueue: Array<() => void> = [];

function drainLoadQueue() {
    while (activeLoads < MAX_CONCURRENT_LOADS && loadQueue.length > 0) {
        const next = loadQueue.shift()!;
        activeLoads++;
        next();
    }
}

function enqueueIconLoad(iconName: string, onLoaded: (icon: Icon | undefined) => void): () => void {
    let cancelled = false;

    const run = () => {
        if (cancelled) {
            activeLoads--;
            drainLoadQueue();
            return;
        }

        loadIcon(iconName)
            .then(icon => {
                if (!cancelled) onLoaded(icon);
            })
            .finally(() => {
                activeLoads--;
                drainLoadQueue();
            });
    };

    loadQueue.push(run);
    drainLoadQueue();

    return () => {
        cancelled = true;
    };
}

function searchMatch(search: string, name: string, searchByFunction: boolean): boolean {
    if (!search) return true;

    if (searchByFunction) {
        const fn = iconsModule[name];
        return typeof fn === "function" && String(fn).includes(search);
    }

    const words = name.replace(/([A-Z]([a-z]+)?)/g, " $1").toLowerCase().split(" ");
    const keywords = search.toLowerCase().split(" ");
    return keywords.every(k => words.includes(k)) ||
        words.every(w => keywords.includes(w)) ||
        name.toLowerCase().includes(search.toLowerCase());
}

function IconItem({ iconName }: { iconName: string; }) {
    const [IconComponent, setIconComponent] = useState<Icon | undefined>(() => iconsModule[iconName]);
    const fill = iconName === "CircleShieldIcon" ? "var(--background-base-low)" : "var(--interactive-icon-default)";

    useEffect(() => {
        const syncIcon = iconsModule[iconName];
        if (syncIcon) {
            setIconComponent(() => syncIcon);
            return;
        }

        return enqueueIconLoad(iconName, loaded => {
            if (loaded) setIconComponent(() => loaded);
        });
    }, [iconName]);

    return (
        <div className="vc-icon-box">
            {IconComponent ? (
                <Clickable onClick={() => openIconModal(iconName, IconComponent)}>
                    <div className="vc-icon-container">
                        <IconComponent className="vc-icon-icon" size="lg" width={32} height={32} color="var(--interactive-icon-default)" fill={fill} />
                    </div>
                </Clickable>
            ) : (
                <div className="vc-icon-container">
                    <div style={{ width: 32, height: 32 }} />
                </div>
            )}
            <Heading className="vc-icon-title" tag="h3">{iconName}</Heading>
        </div>
    );
}

function IconsTab() {
    const [searchInput, setSearchInput] = useState("");
    const [search, setSearch] = useState("");
    const [searchByFunction, setSearchByFunction] = useState(false);

    const iconNames = useMemo(() => getIconNames(), []);

    const debouncedSetSearch = useMemo(
        () => debounce((query: string) => setSearch(query), 150),
        []
    );

    const onSearch = useCallback((query: string) => {
        setSearchInput(query);
        debouncedSetSearch(query);
    }, [debouncedSetSearch]);

    const filteredIcons = useMemo(() =>
        iconNames.filter(name => searchMatch(search, name, searchByFunction)),
        [iconNames, search, searchByFunction]
    );

    const iconsToLoad = 120;
    const [visibleCount, setVisibleCount] = useState(iconsToLoad);

    useEffect(() => {
        setVisibleCount(iconsToLoad);
    }, [search, searchByFunction]);

    const loadMore = useCallback(() => {
        setVisibleCount(v => Math.min(v + iconsToLoad, filteredIcons.length));
    }, [filteredIcons.length]);

    const [sentinelRef, isSentinelVisible] = useIntersection();

    useEffect(() => {
        if (isSentinelVisible && visibleCount < filteredIcons.length) {
            loadMore();
        }
    }, [isSentinelVisible, visibleCount, filteredIcons.length, loadMore]);

    const visibleIcons = filteredIcons.slice(0, visibleCount);

    return (
        <SettingsTab>
            <div className={classes(Margins.top16, "vc-icon-tab-search-bar-grid")}>
                <TextInput autoFocus value={searchInput} placeholder={`Search ${iconNames.length} icons...`} onChange={onSearch} />
                <TooltipContainer text={searchByFunction ? "Search by function context: On" : "Search by function context: Off"}>
                    <Button
                        size="small"
                        aria-label="Search by function context"
                        aria-pressed={searchByFunction}
                        title={searchByFunction ? "Search by function: on" : "Search by function: off"}
                        className={classes("vc-icon-search-func-btn", searchByFunction && "vc-icon-search-func-btn-active")}
                        variant={searchByFunction ? "primary" : "secondary"}
                        onClick={() => setSearchByFunction(!searchByFunction)}
                    >
                        Func
                    </Button>
                </TooltipContainer>
            </div>
            <div className="vc-icons-tab-grid-container">
                {visibleIcons.map(iconName => (
                    <IconItem key={iconName} iconName={iconName} />
                ))}
            </div>
            {visibleCount < filteredIcons.length && (
                <div ref={sentinelRef} className="vc-icon-sentinel" />
            )}
        </SettingsTab>
    );
}

export default wrapTab(IconsTab, "IconsTab");

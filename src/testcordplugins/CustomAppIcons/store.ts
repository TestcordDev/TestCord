/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { localStorage } from "@utils/localStorage";
import { FluxDispatcher, useEffect, useState } from "@webpack/common";

export interface AppIcon {
    id: string;
    iconSource: string;
    name: string;
    isPremium: boolean;
}

export const DEFAULT_APP_ICON_ID = "AppIcon";
const STORAGE_KEY = "vc_app_icons";

let active = true;
let loaded = false;
let customIcons: AppIcon[] = [];
let version = 0;
const listeners = new Set<() => void>();

function notify() {
    version++;
    for (const listener of listeners) {
        try {
            listener();
        } catch {
            // ignore listener errors
        }
    }
}

function saveToStorage(icons: AppIcon[]) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(icons));
    } catch {
        // ignore quota/storage errors
    }
}

function loadFromStorage() {
    loaded = true;
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) {
            customIcons = [];
            return;
        }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            customIcons = [];
            return;
        }
        customIcons = parsed
            .filter((item): item is AppIcon =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof item.id === "string" && item.id.length > 0 &&
                typeof item.name === "string" && item.name.length > 0 &&
                typeof item.iconSource === "string" && item.iconSource.length > 0
            )
            .map(item => ({
                id: item.id,
                name: item.name,
                iconSource: item.iconSource,
                isPremium: false
            }));
    } catch {
        customIcons = [];
    }
}

export function isValidIconUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (/^data:image\/[a-zA-Z0-9.+-]+(?:;[^,]*)?,/.test(trimmed)) return true;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
        return false;
    }
}

export function getCustomIcons(): AppIcon[] {
    if (!active) return [];
    if (!loaded) loadFromStorage();
    return customIcons;
}

export function isCustomIcon(id: string | null | undefined): boolean {
    if (!id) return false;
    return getCustomIcons().some(icon => icon.id === id);
}

export function addCustomIcon(name: string, url: string): AppIcon {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    const slug = trimmedName.replace(/[^a-zA-Z0-9_-]/g, "") || "Icon";
    const icon: AppIcon = {
        id: `custom_${slug}_${Date.now()}`,
        name: trimmedName,
        iconSource: trimmedUrl,
        isPremium: false
    };

    const next = [...getCustomIcons(), icon];
    customIcons = next;
    saveToStorage(next);
    notify();

    FluxDispatcher.dispatch({
        type: "APP_ICON_UPDATED",
        id: icon.id
    });

    return icon;
}

export function removeCustomIcon(id: string): boolean {
    const current = getCustomIcons();
    const next = current.filter(icon => icon.id !== id);
    if (next.length === current.length) return false;

    customIcons = next;
    saveToStorage(next);

    FluxDispatcher.dispatch({
        type: "APP_ICON_UPDATED",
        id: DEFAULT_APP_ICON_ID
    });
    notify();
    return true;
}

export function activateStore() {
    active = true;
    loadFromStorage();
    notify();
}

export function deactivateStore(currentDesktopIcon?: string | null) {
    if (isCustomIcon(currentDesktopIcon)) {
        FluxDispatcher.dispatch({
            type: "APP_ICON_UPDATED",
            id: DEFAULT_APP_ICON_ID
        });
    }
    active = false;
    loaded = false;
    customIcons = [];
    notify();
}

export function useCustomIconsVersion(): number {
    const [ver, setVer] = useState(version);
    useEffect(() => {
        const onChange = () => setVer(version);
        listeners.add(onChange);
        setVer(version);
        return () => {
            listeners.delete(onChange);
        };
    }, []);
    return ver;
}

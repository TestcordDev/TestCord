/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { User } from "@vencord/discord-types";
import { useEffect, UserStore, useState } from "@webpack/common";
import type { ReactNode } from "react";

const logger = new Logger("ProfileCollectionAPI");

export type ProfileCollectionFactory = (props: { user: User; isSideBar: boolean; }) => ReactNode | Promise<ReactNode> | null;

export interface ProfileCollectionData {
    render: ProfileCollectionFactory;
    priority: number;
}

const profileCollections = new Map<string, ProfileCollectionData>();
const profileCollectionListeners = new Set<() => void>();
let sortedProfileCollections: Array<[string, ProfileCollectionData]> = [];

function rebuildSortedCollections() {
    sortedProfileCollections = Array.from(profileCollections)
        .sort(([, a], [, b]) => b.priority - a.priority);
}

/**
 * Adds a collection to the user profile panel.
 *
 * @param id - Unique identifier for the collection (e.g., "my-plugin-profile-collection")
 * @param render - Function that returns the collection JSX. Receives the full profile props object.
 * @param priority - Higher values appear first. Default: 0
 *
 * @example
 * addProfileCollection("my-collection", (props) => (
 *     <div>Custom content for {props.user.id}</div>
 * ));
 */
export function addProfileCollection(id: string, render: ProfileCollectionFactory, priority = 0) {
    profileCollections.set(id, { render, priority });
    rebuildSortedCollections();
    profileCollectionListeners.forEach(listener => listener());
}

/**
 * Removes a collection from the user profile panel.
 *
 * @param id - The identifier used when adding the collection
 */
export function removeProfileCollection(id: string) {
    profileCollections.delete(id);
    rebuildSortedCollections();
    profileCollectionListeners.forEach(listener => listener());
}

function ProfileCollections({ props }: { props: any; }) {
    const [, forceUpdate] = useState(0);
    const targetUser = props.user ?? props.currentUser;
    const targetUserId: string | null = targetUser?.id ?? null;
    const [readyUserId, setReadyUserId] = useState<string | null>(null);
    const hasCollections = sortedProfileCollections.length > 0;

    useEffect(() => {
        const listener = () => forceUpdate(n => n + 1);
        profileCollectionListeners.add(listener);
        return () => { profileCollectionListeners.delete(listener); };
    }, []);

    useEffect(() => {
        if (!targetUserId || !hasCollections) return;
        let rafId = 0;
        let timerId: ReturnType<typeof setTimeout> | null = null;
        rafId = requestAnimationFrame(() => {
            rafId = 0;
            timerId = setTimeout(() => {
                timerId = null;
                setReadyUserId(targetUserId);
            }, 0);
        });
        return () => {
            if (rafId) cancelAnimationFrame(rafId);
            if (timerId !== null) clearTimeout(timerId);
        };
    }, [targetUserId, hasCollections]);

    if (!targetUserId || readyUserId !== targetUserId || !hasCollections) {
        return null;
    }

    return sortedProfileCollections.map(([id, { render: Collection }]) => (
        <ErrorBoundary noop key={id} onError={e => logger.error(`Failed to render profile collection: ${id}`, e.error)}>
            <Collection {...props} user={targetUser} />
        </ErrorBoundary>
    ));
}

/** @internal Injected by ProfileCollectionAPI patch (do NOT call directly) */
export function renderProfileCollections(props: any) {
    return <ProfileCollections props={props} />;
}

/** @internal Injected where Discord only exposes a user ID. */
export function renderProfileCollectionsForUser(userId: string, isSideBar = false) {
    const user = UserStore.getUser(userId);
    return user ? <ProfileCollections props={{ user, isSideBar }} /> : null;
}

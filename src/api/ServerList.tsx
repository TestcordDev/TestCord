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

import ErrorBoundary from "@components/ErrorBoundary";
import { ComponentType, JSX } from "react";

export { ServerListItem, type ServerListItemBadgeProps, type ServerListItemIconProps, type ServerListItemProps } from "@components/ServerListItem";

export const enum ServerListRenderPosition {
    Above,
    In,
    Below,
}

const componentsIn = new Map<ComponentType, number>();
const componentsAbove = new Map<ComponentType, number>();
const componentsBelow = new Map<ComponentType, number>();

const sortedCache: Record<ServerListRenderPosition, ComponentType[] | null> = {
    [ServerListRenderPosition.Above]: null,
    [ServerListRenderPosition.In]: null,
    [ServerListRenderPosition.Below]: null,
};

function getRenderMap(position: ServerListRenderPosition) {
    switch (position) {
        case ServerListRenderPosition.Above:
            return componentsAbove;
        case ServerListRenderPosition.In:
            return componentsIn;
        case ServerListRenderPosition.Below:
            return componentsBelow;
    }
}

function getSortedComponents(position: ServerListRenderPosition): ComponentType[] {
    let cached = sortedCache[position];
    if (!cached) {
        cached = Array.from(getRenderMap(position).entries())
            .sort((a, b) => b[1] - a[1])
            .map(([Component]) => Component);
        sortedCache[position] = cached;
    }
    return cached;
}

export function addServerListElement(position: ServerListRenderPosition, renderFunction: ComponentType, priority = 0) {
    getRenderMap(position).set(renderFunction, priority);
    sortedCache[position] = null;
}

export function removeServerListElement(position: ServerListRenderPosition, renderFunction: ComponentType) {
    if (getRenderMap(position).delete(renderFunction)) {
        sortedCache[position] = null;
    }
}

const EMPTY_SERVER_LIST_ELEMENTS: JSX.Element[] = [];

export const renderAll = (position: ServerListRenderPosition) => {
    const components = getSortedComponents(position);
    if (components.length === 0) return EMPTY_SERVER_LIST_ELEMENTS;

    return components.map((Component, i) => (
        <ErrorBoundary noop key={i}>
            <Component />
        </ErrorBoundary>
    ));
};

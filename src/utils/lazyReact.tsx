/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { React } from "@webpack/common";
import type { ComponentType } from "react";

import { makeLazy } from "./lazy";

const NoopComponent = () => null;

export type LazyComponentWrapper<ComponentType> = ComponentType & { $$vencordGetWrappedComponent(): ComponentType; };

/**
 * A lazy component. The factory method is called on first render.
 * @param factory Function returning a Component
 * @param attempts How many times to try to get the component before giving up
 * @returns Result of factory function
 */
export function LazyComponent<T extends object = any>(factory: () => ComponentType<T>, attempts = 5, getVersion?: () => number): LazyComponentWrapper<ComponentType<T>> {
    const get = makeLazy(factory, attempts, getVersion);
    let resolved: ComponentType<T> | undefined;
    const LazyComponent = (props: T) => {
        const Component = resolved ?? (resolved = get()) ?? NoopComponent;
        return React.createElement(Component, props);
    };

    LazyComponent.$$vencordGetWrappedComponent = get;

    return LazyComponent;
}

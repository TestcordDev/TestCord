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

import type { LiteralUnion } from "type-fest";

const listenersMap = new WeakMap<object, Map<PropertyKey, Set<(v: any) => void>>>();

/**
 * Wait for a property to be defined on the target, then call the callback with
 * the value
 * @param target Object
 * @param property Property to be defined
 * @param callback Callback
 *
 * @example onceDefined(window, "webpackChunkdiscord_app", wpInstance => wpInstance.push(...));
 */
export function onceDefined<T extends object, P extends LiteralUnion<keyof T, PropertyKey>>(
    target: T, property: P, callback: (v: P extends keyof T ? T[P] : any) => void
): void {
    const propertyAsAny = property as any;
    let propListeners = listenersMap.get(target);
    const pending = propListeners?.get(propertyAsAny);

    if (pending) {
        pending.add(callback);
        return;
    }

    if (property in target)
        return void callback(target[propertyAsAny]);

    if (!propListeners) {
        propListeners = new Map();
        listenersMap.set(target, propListeners);
    }
    const callbacks = new Set<(v: any) => void>([callback]);
    propListeners.set(propertyAsAny, callbacks);

    Object.defineProperty(target, property, {
        set(v) {
            propListeners?.delete(propertyAsAny);
            if (propListeners?.size === 0) listenersMap.delete(target);
            delete target[propertyAsAny];
            target[propertyAsAny] = v;
            for (const cb of callbacks) cb(v);
        },
        configurable: true,
        enumerable: false
    });
}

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

import { getErrorBoundary } from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { React } from "@webpack/common";
import type { JSX, ReactNode } from "react";

export type MessageAccessoryFactory = (props: Record<string, any>) => ReactNode;
export type MessageAccessoryPredicate = (props: Record<string, any>) => boolean;
export type MessageAccessory = {
    render: MessageAccessoryFactory;
    position?: number;
    shouldRender?: MessageAccessoryPredicate;
};

interface AccessoryEntry {
    key: string;
    accessory: MessageAccessory;
    errorMessage: string;
}

const logger = new Logger("MessageAccessories");

export const accessories = new Map<string, MessageAccessory>();

// Flat snapshot rebuilt only on add/remove so _modifyAccessories doesn't
// allocate a Map iterator, look up error strings per message, or spread props.
// Holds references to the same MessageAccessory objects stored in `accessories`
// so in-place instrumentation (e.g. TestcordHelper render profiler) still works.
let accessoryEntries: AccessoryEntry[] = [];

function rebuildAccessoryEntries() {
    const next: AccessoryEntry[] = [];
    for (const [key, accessory] of accessories) {
        next.push({
            key,
            accessory,
            errorMessage: `Failed to render ${key} Message Accessory`,
        });
    }
    accessoryEntries = next;
}

export function addMessageAccessory(
    identifier: string,
    render: MessageAccessoryFactory,
    position?: number,
    shouldRender?: MessageAccessoryPredicate
) {
    accessories.set(identifier, {
        render,
        position,
        shouldRender,
    });
    rebuildAccessoryEntries();
}

export function removeMessageAccessory(identifier: string) {
    if (accessories.delete(identifier)) {
        rebuildAccessoryEntries();
    }
}

interface MessageAccessoryHost {
    forceUpdate?(): void;
    props?: Record<string, any>;
}

const accessoryHosts = new Map<string, WeakRef<MessageAccessoryHost>>();
let hostPruneCounter = 0;

function pruneDeadAccessoryHosts() {
    for (const [id, ref] of accessoryHosts) {
        if (ref.deref() === undefined) accessoryHosts.delete(id);
    }
}

export function rerenderMessageAccessories(messageId: string | undefined) {
    if (!messageId) return;
    const ref = accessoryHosts.get(messageId);
    if (!ref) return;
    const host = ref.deref();
    if (!host) {
        accessoryHosts.delete(messageId);
        return;
    }
    try {
        host.forceUpdate?.();
    } catch {
        // Ignore unmounted host
    }
}

export function rerenderUserMessageAccessories(userId: string | undefined) {
    if (!userId) return;
    for (const [id, ref] of accessoryHosts) {
        const host = ref.deref();
        if (!host) {
            accessoryHosts.delete(id);
            continue;
        }
        if (host.props?.message?.author?.id === userId) {
            try {
                host.forceUpdate?.();
            } catch {
                // Ignore unmounted host
            }
        }
    }
}

export function _modifyAccessories(
    elements: JSX.Element[],
    props: Record<string, any>,
    host?: MessageAccessoryHost
) {
    try {
        const messageId = props?.message?.id;
        if (host && typeof messageId === "string" && typeof host.forceUpdate === "function") {
            const existing = accessoryHosts.get(messageId);
            if (!existing || existing.deref() !== host) {
                accessoryHosts.set(messageId, new WeakRef(host));
                if (++hostPruneCounter >= 256) {
                    hostPruneCounter = 0;
                    if (accessoryHosts.size > 300) pruneDeadAccessoryHosts();
                }
            }
        }

        const len = accessoryEntries.length;
        if (len === 0) return elements;

        const Boundary = getErrorBoundary();

        for (let i = 0; i < len; i++) {
            const entry = accessoryEntries[i];
            const { accessory } = entry;
            if (accessory.shouldRender) {
                try {
                    if (!accessory.shouldRender(props)) continue;
                } catch (e) {
                    logger.error(`Failed to evaluate ${entry.key} Message Accessory predicate`, e);
                    continue;
                }
            }

            const res = React.createElement(
                Boundary,
                { noop: true, message: entry.errorMessage, key: entry.key },
                React.createElement(accessory.render, props)
            );

            if (accessory.position == null) {
                elements.push(res);
                continue;
            }

            elements.splice(
                accessory.position < 0
                    ? elements.length + accessory.position
                    : accessory.position,
                0,
                res
            );
        }

        return elements;
    } catch (e) {
        logger.error("Failed to modify message accessories", e);
        return elements;
    }
}

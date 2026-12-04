/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type ServerOverride = "none" | "verified" | "partner" | "both";

const SERVER_FEATURES: Record<Exclude<ServerOverride, "none">, readonly string[]> = {
    verified: ["VERIFIED"],
    partner: ["PARTNERED"],
    both: ["VERIFIED", "PARTNERED"]
};

export function parseServerOverrides(raw: unknown): Record<string, ServerOverride> {
    if (typeof raw !== "string") return Object.create(null);

    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) return Object.create(null);

        const result: Record<string, ServerOverride> = Object.create(null);
        for (const [id, override] of Object.entries(value)) {
            if (id && (override === "verified" || override === "partner" || override === "both"))
                result[id] = override;
        }
        return result;
    } catch {
        return Object.create(null);
    }
}

export function serverOverrideFeatures(value: unknown): readonly string[] {
    return value === "verified" || value === "partner" || value === "both"
        ? SERVER_FEATURES[value]
        : [];
}

export function isServerOwnedBy(currentUserId: unknown, ownerId: unknown): boolean {
    return typeof currentUserId === "string" && currentUserId.length > 0
        && typeof ownerId === "string" && ownerId.length > 0
        && currentUserId === ownerId;
}

type DataDescriptor = PropertyDescriptor & { value: unknown; };

function getDataDescriptor(target: object, key: PropertyKey): DataDescriptor | undefined {
    for (let object: object | null = target; object; object = Object.getPrototypeOf(object)) {
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        if (descriptor) return "value" in descriptor ? descriptor as DataDescriptor : undefined;
    }
}

function addCounts(counts: Map<unknown, number>, values: readonly unknown[]) {
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
}

/** Adds only missing feature strings and restores each exact target/property reference. */
export class ServerFeatureOverrides {
    private readonly restorers: Array<() => void> = [];

    apply(target: object | null | undefined, features: readonly string[]) {
        if (!target || Object.isFrozen(target) || features.length === 0) return;
        const descriptor = getDataDescriptor(target, "features");
        if (!descriptor) return;

        const current = descriptor.value;
        if (current instanceof Set && !Object.isFrozen(current)) {
            const added: string[] = [];
            for (const feature of features) {
                try {
                    if (!Set.prototype.has.call(current, feature)) {
                        Set.prototype.add.call(current, feature);
                        added.push(feature);
                    }
                } catch { /* unsupported or immutable feature set */ }
            }
            if (added.length) {
                this.restorers.push(() => {
                    for (const feature of added) {
                        try { Set.prototype.delete.call(current, feature); } catch { /* detached set */ }
                    }
                });
            }
            return;
        }

        if (!Array.isArray(current) || Object.isFrozen(current)) return;
        const missing = features.filter(feature => !current.includes(feature));
        if (missing.length === 0) return;

        const ownDescriptor = Object.getOwnPropertyDescriptor(target, "features");
        if (ownDescriptor && (!("value" in ownDescriptor) || (!ownDescriptor.configurable && !ownDescriptor.writable))) return;
        if (!ownDescriptor && !Object.isExtensible(target)) return;

        const injected = [...current, ...missing];
        const replacement = ownDescriptor
            ? { ...ownDescriptor, value: injected }
            : { configurable: true, enumerable: true, writable: true, value: injected };
        try {
            Object.defineProperty(target, "features", replacement);
        } catch {
            return;
        }

        this.restorers.push(() => {
            const now = Object.getOwnPropertyDescriptor(target, "features");
            if (!now || !("value" in now) || now.value !== injected) return;

            // Preserve values another consumer appended to our replacement array.
            const remaining = new Map<unknown, number>();
            addCounts(remaining, current);
            addCounts(remaining, missing);
            const external: unknown[] = [];
            for (const value of injected) {
                const count = remaining.get(value) ?? 0;
                if (count > 0) remaining.set(value, count - 1);
                else external.push(value);
            }
            if (external.length) {
                try { Array.prototype.push.apply(current, external); } catch { /* immutable original array */ }
            }

            try {
                if (ownDescriptor) Object.defineProperty(target, "features", ownDescriptor);
                else delete (target as { features?: unknown; }).features;
            } catch { /* preserve any replacement made by another consumer */ }
        });
    }

    restoreAll() {
        for (const restore of this.restorers.splice(0).reverse()) restore();
    }
}

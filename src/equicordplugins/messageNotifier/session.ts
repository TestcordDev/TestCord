/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { type DeliveryProfile } from "./rules";

export const DEDUPE_TTL_MS = 60_000;
export const MAX_CACHE_ENTRIES = 1000;
export const MAX_RESOURCES = 64;
export type DeliveryMode = "native" | "toast" | "sound";
export type Deliveries = Record<DeliveryMode, () => boolean | void | Promise<boolean | void>>;

/** Owns only notification attempts/resources, never copies Discord store data. */
export class NotificationSession {
    private running = false;
    private account: string | null = null;
    private generation = 0;
    private readonly seen = new Map<string, number>();
    private readonly cooldowns = new Map<string, number>();
    private readonly pending = new Set<string>();
    private readonly pendingCooldowns = new Set<string>();
    private readonly resources = new Map<() => void, number>();

    start(account: string | null) {
        this.clear();
        this.running = true;
        this.account = account;
    }

    syncAccount(account: string | null) {
        if (account === this.account) return;
        this.clear();
        this.account = account;
    }

    logout() {
        this.clear();
        this.account = null;
    }

    stop() {
        this.logout();
        this.running = false;
    }

    private clear() {
        this.generation++;
        this.seen.clear();
        this.cooldowns.clear();
        this.pending.clear();
        this.pendingCooldowns.clear();
        for (const cleanup of this.resources.keys()) this.release(cleanup);
    }

    private release(cleanup: () => void) {
        this.resources.delete(cleanup);
        cleanup();
    }

    track(cleanup: () => void, now = Date.now()) {
        this.sweep(now);
        if (this.resources.size >= MAX_RESOURCES) {
            const oldest = this.resources.keys().next().value;
            if (oldest) this.release(oldest);
        }
        this.resources.set(cleanup, now + DEDUPE_TTL_MS);
        return () => { if (this.resources.has(cleanup)) this.release(cleanup); };
    }

    sweep(now = Date.now()) {
        for (const cache of [this.seen, this.cooldowns]) {
            for (const [key, expiry] of cache) if (expiry <= now) cache.delete(key);
        }
        for (const [cleanup, expiry] of this.resources) if (expiry <= now) this.release(cleanup);
    }

    isCurrent(account: string, generation: number) {
        return this.running && this.account === account && this.generation === generation;
    }

    guard(account: string, callback: () => void) {
        const { generation } = this;
        return () => { if (this.isCurrent(account, generation)) callback(); };
    }

    private remember(cache: Map<string, number>, key: string, expiry: number) {
        if (cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, expiry);
    }

    get size() {
        return { seen: this.seen.size, cooldowns: this.cooldowns.size, pending: this.pending.size, resources: this.resources.size };
    }

    async deliver(messageId: string, cooldownKey: string, profile: DeliveryProfile, adapters: Deliveries, now = Date.now()): Promise<Partial<Record<DeliveryMode, boolean>>> {
        this.sweep(now);
        if (!this.running || !this.account || this.seen.has(messageId) || this.pending.has(messageId)
            || this.cooldowns.has(cooldownKey) || this.pendingCooldowns.has(cooldownKey) || this.pending.size >= MAX_RESOURCES) return {};
        const { generation } = this;
        const { account } = this;
        const cooldown = profile.cooldownMs ?? 0;
        const requested: DeliveryMode[] = [];
        if (profile.native) requested.push("native");
        if (profile.toast !== false) requested.push("toast");
        if (profile.sound && (profile.volume ?? 100) > 0) requested.push("sound");
        if (!requested.length) return {};
        this.remember(this.seen, messageId, now + DEDUPE_TTL_MS);
        this.pending.add(messageId);
        if (cooldown > 0) this.pendingCooldowns.add(cooldownKey);
        const result: Partial<Record<DeliveryMode, boolean>> = {};
        try {
            for (const mode of requested) {
                if (!this.isCurrent(account, generation)) break;
                try {
                    const submitted = await adapters[mode]();
                    if (this.isCurrent(account, generation)) result[mode] = submitted !== false;
                } catch {
                    if (this.isCurrent(account, generation)) result[mode] = false;
                }
            }
            if (this.isCurrent(account, generation) && cooldown > 0 && Object.values(result).some(Boolean)) {
                this.remember(this.cooldowns, cooldownKey, now + cooldown);
            }
            return result;
        } finally {
            if (this.isCurrent(account, generation)) {
                this.pending.delete(messageId);
                this.pendingCooldowns.delete(cooldownKey);
            }
        }
    }
}

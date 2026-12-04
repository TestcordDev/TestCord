/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface GuildDefaults {
    guild: boolean;
    messages: number;
    mobilePush: boolean;
    everyone: boolean;
    role: boolean;
    events: boolean;
    highlights: boolean;
    showAllChannels: boolean;
    voiceChannels: boolean;
}

export function notificationFields(config: GuildDefaults): Record<string, unknown> {
    if (![0, 1, 2, 3].includes(config.messages)) throw new Error("Invalid notification level.");
    return {
        muted: config.guild,
        mute_config: config.guild ? { selected_time_window: -1, end_time: null } : null,
        mobile_push: !config.mobilePush,
        suppress_everyone: config.everyone,
        suppress_roles: config.role,
        mute_scheduled_events: config.events,
        notify_highlights: config.highlights ? 1 : 0,
        ...(config.messages === 3 ? {} : { message_notifications: config.messages })
    };
}

type Response = { status?: number; ok?: boolean; body?: { retry_after?: number; }; headers?: Record<string, string> | { get(key: string): string | null; }; };

function header(response: Response, key: string) {
    const { headers } = response;
    if (!headers) return 0;
    return Number(typeof headers.get === "function" ? headers.get(key) : headers[key]);
}

export async function waitForRetry(ms: number, signal: AbortSignal) {
    if (signal.aborted) return;
    const deadline = Date.now() + ms;
    let remaining = ms;
    while (remaining > 0 && !signal.aborted) {
        const delay = Math.min(remaining, 2_147_483_647);
        await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
            const timer = setTimeout(done, delay);
            signal.addEventListener("abort", done, { once: true });
        });
        remaining = deadline - Date.now();
    }
}

export async function applyExistingGuilds(
    ids: string[],
    request: (id: string) => Promise<Response>,
    applied: (id: string) => void,
    signal: AbortSignal,
    progress: (ok: number, failed: number, retryMs: number) => void,
    wait = waitForRetry
) {
    let ok = 0, failed = 0;
    for (const id of ids) {
        if (signal.aborted) break;
        while (!signal.aborted) {
            let response: Response;
            try {
                response = await request(id);
            } catch (error) {
                response = error && typeof error === "object" ? error : {};
            }
            if (signal.aborted) break;
            if (response.status === 429) {
                const retry = Math.max(Number(response.body?.retry_after) || 0, header(response, "retry-after") || 0,
                    header(response, "x-ratelimit-reset-after") || 0, header(response, "x-ratelimit-global-reset-after") || 0);
                if (!Number.isFinite(retry) || retry <= 0) throw new Error("Discord returned a rate limit without a valid retry time. Stopped without retrying.");
                progress(ok, failed, retry * 1000);
                await wait(retry * 1000, signal);
                continue;
            }
            if (response.ok === true || response.status !== undefined && response.status >= 200 && response.status < 300) {
                applied(id);
                ok++;
            } else {
                failed++;
            }
            progress(ok, failed, 0);
            const reset = header(response, "x-ratelimit-reset-after");
            if (header(response, "x-ratelimit-remaining") === 0 && Number.isFinite(reset) && reset > 0 && ok + failed < ids.length) {
                await wait(reset * 1000, signal);
            }
            break;
        }
    }
    return { ok, failed, cancelled: signal.aborted };
}

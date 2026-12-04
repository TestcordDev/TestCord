/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createAudioPlayer } from "@api/AudioPlayer";
import { Button } from "@components/Button";
import { Logger } from "@utils/Logger";
import { React, showToast, Toasts } from "@webpack/common";

import { type DeliveryProfile } from "./rules";
import { NotificationSession } from "./session";

const logger = new Logger("MessageNotifier");

export interface Alert {
    title: string;
    body: string;
    account: string;
    jump(): void;
}

export function deliveryAdapters(alert: Alert, profile: DeliveryProfile, session: NotificationSession) {
    const jump = session.guard(alert.account, alert.jump);
    return {
        native(): Promise<boolean> | boolean {
            // No requestPermission call: this mode never changes platform permission or settings.
            if (typeof Notification === "undefined" || Notification.permission !== "granted") return false;
            return new Promise<boolean>(resolve => {
                const notification = new Notification(alert.title, { body: alert.body, silent: true });
                let settled = false;
                const finish = (success: boolean) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timeout);
                    resolve(success);
                };
                const timeout = setTimeout(() => { finish(false); release(); }, 5000);
                const release = session.track(() => {
                    finish(false);
                    notification.onclick = notification.onshow = notification.onerror = notification.onclose = null;
                    try { notification.close(); } catch (error) { logger.warn("Could not close a native notification.", error); }
                });
                notification.onclick = () => { jump(); finish(true); release(); };
                notification.onclose = () => { finish(false); release(); };
                notification.onshow = () => finish(true);
                notification.onerror = () => { finish(false); release(); };
            });
        },
        toast() {
            // showNotification follows a GLOBAL native preference; showToast is explicitly in-client.
            showToast(`${alert.title}. ${alert.body}`, Toasts.Type.MESSAGE, {
                component: <Button variant="link" onClick={jump}>{alert.title}. {alert.body}</Button>,
                duration: 5000
            });
        },
        sound(): Promise<boolean> {
            return new Promise<boolean>(resolve => {
                let settled = false;
                let release = () => {};
                let player: ReturnType<typeof createAudioPlayer> | undefined;
                const finish = (success: boolean) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timeout);
                    release();
                    try { player?.delete(); } catch (error) { logger.warn("Could not stop notification audio.", error); }
                    resolve(success);
                };
                // ponytail: alert audio is capped at 30 seconds; use a media player for long tracks.
                release = session.track(() => finish(false));
                const timeout = setTimeout(() => finish(false), 30_000);
                try {
                    player = createAudioPlayer(profile.sound ?? "", {
                        volume: profile.volume ?? 100,
                        onEnded: () => finish(true),
                        onError: () => finish(false)
                    });
                    player.play();
                } catch (error) {
                    logger.warn("Could not start notification audio.", error);
                    finish(false);
                }
            });
        }
    };
}

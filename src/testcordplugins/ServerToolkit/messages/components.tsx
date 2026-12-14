/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { copyWithToast } from "@utils/discord";
import { Alerts, showToast, Toasts, useEffect, useState } from "@webpack/common";

import { Section } from "../components";
import { settings } from "../settings";
import { type CloneOptions, errMsg, loadSummary, nativeAvailable, progressKey, runner, type SavedChannel } from "./engine";

const empty: Record<string, SavedChannel> = {};

export function useCopyProgress(source: string, target: string, files?: ReadonlySet<string>) {
    const [, tick] = useState(0);
    useEffect(() => runner.subscribe(() => tick(n => n + 1)), []);
    const { busy } = runner;
    const scope = progressKey(source, target);
    const [loaded, setLoaded] = useState<{ scope: string; data: Record<string, SavedChannel>; }>();

    useEffect(() => {
        if (!target || busy) return;
        let current = true;
        loadSummary(source, target).then(data => { if (current) setLoaded({ scope, data }); })
            .catch(error => { if (current) showToast(`Couldn't load saved progress: ${errMsg(error)}`, Toasts.Type.FAILURE); });
        return () => { current = false; };
    }, [source, target, scope, busy]);

    const ownRun = scope === runner.scope;
    return {
        busy,
        running: runner.running,
        ready: loaded?.scope === scope,
        saved: loaded?.scope === scope ? loaded.data : empty,
        status: ownRun ? runner.status : {},
        log: ownRun ? runner.log : [],
        reset() {
            Alerts.show({
                title: "Reset saved progress?",
                body: "Messages already posted won't be deleted. Running the same job again can post duplicates.",
                confirmText: "Reset progress",
                cancelText: "Cancel",
                onConfirm: () => {
                    setLoaded(undefined);
                    void runner.reset(source, target, files)
                        .catch(error => showToast(`Couldn't reset progress: ${errMsg(error)}`, Toasts.Type.FAILURE));
                },
            });
        },
    };
}

export function copyProgressLog() {
    copyWithToast(runner.log.map(({ text }) => text).join("\n"));
}

export function SendMode({ mode, disabled }: { mode: CloneOptions["mode"]; disabled: boolean; }) {
    return (
        <Section title="How to post">
            <div className="vc-st-toolbar">
                <Button size="small" variant={mode === "webhook" ? "primary" : "secondary"} aria-pressed={mode === "webhook"}
                    disabled={disabled || !nativeAvailable} onClick={() => { settings.store.sendMode = "webhook"; }}>Webhook (original name and avatar)</Button>
                <Button size="small" variant={mode === "plain" ? "primary" : "secondary"} aria-pressed={mode === "plain"}
                    disabled={disabled} onClick={() => { settings.store.sendMode = "plain"; }}>Plain (post as you)</Button>
            </div>
            <p className="vc-st-muted">
                {nativeAvailable ? "Webhook mode needs Manage Webhooks in the destination. Discord can't backdate posts."
                    : "This client doesn't support webhook posting. Use Plain mode or switch to the desktop client."}
            </p>
        </Section>
    );
}

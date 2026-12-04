/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import type { PluginNative } from "@utils/types";
import { Select, Toasts, useEffect, useState } from "@webpack/common";

const Native = VencordNative.pluginHelpers.StreamEnhancer as PluginNative<typeof import("../native")>;

type RouteState = Awaited<ReturnType<typeof Native.listStreamAudioRoutes>>;

const showToast = (message: string, success: boolean) =>
    Toasts.show({ id: Toasts.genId(), message, type: success ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE });

export function StreamAudioRoutingPanel() {
    const [routes, setRoutes] = useState<RouteState | null>(null);
    const [platform, setPlatform] = useState<string | null>(null);
    const [app, setApp] = useState("");
    const [output, setOutput] = useState(0);
    const [busy, setBusy] = useState(false);

    const refresh = async () => {
        setBusy(true);
        try {
            const next = await Native.listStreamAudioRoutes();
            setRoutes(next);
            setApp(current => next.apps.some(entry => entry.id === current) ? current : "");
            setOutput(current => next.outputs.some(entry => entry.id === current) ? current : next.outputs[0]?.id ?? 0);
        } catch (error) {
            setRoutes(null);
            showToast(error instanceof Error ? error.message : String(error), false);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => {
        void Native.getAudioPlatform().then(setPlatform).catch(() => setPlatform(null));
    }, []);

    useEffect(() => {
        if (platform === "linux") void refresh();
    }, [platform]);

    const move = async () => {
        setBusy(true);
        try {
            const moved = await Native.excludeStreamAudioApp(app, output);
            showToast(`Moved ${moved} playback session${moved === 1 ? "" : "s"} to a local output, off Discord's shared audio.`, true);
            await refresh();
        } catch (error) {
            showToast(error instanceof Error ? error.message : String(error), false);
            setBusy(false);
        }
    };

    const restore = async () => {
        setBusy(true);
        try {
            const restored = await Native.restoreStreamAudio();
            showToast(restored ? `Restored ${restored} playback session${restored === 1 ? "" : "s"}.` : "No routes were moved by this window.", true);
            await refresh();
        } catch (error) {
            showToast(error instanceof Error ? error.message : String(error), false);
            setBusy(false);
        }
    };

    if (platform === null) return <Paragraph>Detecting audio routing support…</Paragraph>;

    if (platform !== "linux") {
        return (
            <Card variant="primary">
                <Flex flexDirection="column" gap={10}>
                    <Paragraph>
                        Automatic per-app routing is Linux-only because it moves each app's playback session through PulseAudio/PipeWire.
                    </Paragraph>
                    <Paragraph style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                        Use your system mixer to send the app to another output: Discord only captures the default output. The microphone is never touched.
                    </Paragraph>
                    <Button size="small" variant="secondary" onClick={() => void Native.openPlatformAudioSettings()}>
                        Open system audio settings
                    </Button>
                </Flex>
            </Card>
        );
    }

    return (
        <Card variant="primary">
            <Flex flexDirection="column" gap={10}>
                <Paragraph>
                    Move one app off Discord's shared output while you keep hearing it. {routes ? `Discord captures “${routes.capture}”.` : "Reading the current output…"}
                </Paragraph>
                <Select
                    options={(routes?.apps ?? []).map(entry => ({ label: `${entry.label} (${entry.count} session${entry.count === 1 ? "" : "s"})`, value: entry.id }))}
                    isSelected={value => value === app}
                    select={setApp}
                    serialize={value => value}
                    closeOnSelect={true}
                />
                <Select
                    options={(routes?.outputs ?? []).map(entry => ({ label: entry.label, value: entry.id }))}
                    isSelected={value => value === output}
                    select={setOutput}
                    serialize={value => String(value)}
                    closeOnSelect={true}
                />
                <Paragraph style={{ color: "var(--text-muted)", fontSize: "12px" }}>
                    {routes?.apps.length === 0
                        ? "Nothing else is playing audio right now. Start playback in the app you want to move, then refresh."
                        : "The microphone and Discord's own call audio are never moved. Routes are restored by Restore or when this window closes."}
                </Paragraph>
                <Flex gap={8} style={{ flexWrap: "wrap" }}>
                    <Button size="small" variant="secondary" disabled={busy} onClick={() => void refresh()}>Refresh</Button>
                    <Button size="small" variant="positive" disabled={busy || !app || !routes?.outputs.length} onClick={() => void move()}>Move app to this output</Button>
                    <Button size="small" variant="dangerPrimary" disabled={busy || !routes?.moved} onClick={() => void restore()}>Restore</Button>
                </Flex>
            </Flex>
        </Card>
    );
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DEFAULT_EFFECTS, FX_PRESETS, MAX_FX_SECONDS } from "../../lib/dsp";
import { Forge } from "../../lib/useForge";
import { formatDuration } from "../../lib/waveform";
import { cl } from "../../shared";
import { TrimBar } from "../TrimBar";
import { Btn, Chip, Group, Slider, Switch } from "../ui";

const precise = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = (seconds % 60).toFixed(1).padStart(4, "0");
    return `${m}:${s}`;
};

export function AudioPanel({ forge }: { forge: Forge; }) {
    const { analysis, trim, fx, patchFx, fxAllowed } = forge;

    if (!forge.blob)
        return <div className={cl("empty-panel")}>Record or upload audio, then trim it and change the voice here.</div>;

    if (analysis.status === "loading")
        return <div className={cl("empty-panel")}>Analyzing audio...</div>;

    if (analysis.status !== "ready")
        return <div className={cl("empty-panel")}>Editing isn't available for this audio. You can still design the waveform and set the length.</div>;

    if (!forge.convertible)
        return <div className={cl("empty-panel")}>Trimming and effects need Opus encoding, which this Discord build doesn't provide.</div>;

    const start = trim?.start ?? 0;
    const end = trim?.end ?? analysis.duration;
    const matches = (patch: Partial<typeof fx>) => JSON.stringify({ ...DEFAULT_EFFECTS, ...patch }) === JSON.stringify(fx);

    return (
        <>
            <Group
                title="Trim"
                aside={<span className={cl("group-aside")}>{precise(start)} to {precise(end)} · {formatDuration(end - start)}</span>}
            >
                <TrimBar samples={analysis.mono} duration={analysis.duration} trim={trim} onChange={forge.setTrimRange} />
                <div className={cl("row")}>
                    <Btn small onClick={forge.trimSilence}>Trim silence</Btn>
                    <Btn small disabled={!trim} onClick={() => forge.setTrimRange(null)}>Reset trim</Btn>
                </div>
            </Group>

            <Group
                title="Voice"
                aside={forge.processing ? <span className={cl("group-aside")}>Processing...</span> : undefined}
            >
                {!fxAllowed && (
                    <div className={cl("hint")}>
                        Effects work on clips up to {MAX_FX_SECONDS / 60} minutes. Trim the clip to use them.
                    </div>
                )}

                <div className={cl("chips")}>
                    {FX_PRESETS.map(p => (
                        <Chip key={p.id} active={matches(p.fx)} disabled={!fxAllowed} onClick={() => forge.applyFxPreset(p.fx)}>
                            {p.label}
                        </Chip>
                    ))}
                </div>

                <Slider label="Speed" value={fx.speed} min={0.5} max={2} step={0.05} disabled={!fxAllowed}
                    format={v => `${v.toFixed(2)}x`} onChange={v => patchFx({ speed: v })} />
                <Slider label="Volume" value={fx.gainDb} min={-12} max={12} step={1} disabled={!fxAllowed}
                    format={v => `${v > 0 ? "+" : ""}${v} dB`} onChange={v => patchFx({ gainDb: v })} />
                <Slider label="Echo" value={fx.echo} min={0} max={1} step={0.05} disabled={!fxAllowed}
                    format={v => `${Math.round(v * 100)}%`} onChange={v => patchFx({ echo: v })} />
                <Slider label="Fade in" value={fx.fadeIn} min={0} max={3} step={0.1} disabled={!fxAllowed}
                    format={v => `${v.toFixed(1)} s`} onChange={v => patchFx({ fadeIn: v })} />
                <Slider label="Fade out" value={fx.fadeOut} min={0} max={3} step={0.1} disabled={!fxAllowed}
                    format={v => `${v.toFixed(1)} s`} onChange={v => patchFx({ fadeOut: v })} />

                <div className={cl("switches")}>
                    <Switch label="Normalize" checked={fx.normalize} disabled={!fxAllowed} onChange={v => patchFx({ normalize: v })} />
                    <Switch label="Noise gate" checked={fx.gate} disabled={!fxAllowed} onChange={v => patchFx({ gate: v })} />
                    <Switch label="Reverse" checked={fx.reverse} disabled={!fxAllowed} onChange={v => patchFx({ reverse: v })} />
                    <Switch label="Robot" checked={fx.robot} disabled={!fxAllowed} onChange={v => patchFx({ robot: v })} />
                    <Switch label="Telephone" checked={fx.telephone} disabled={!fxAllowed} onChange={v => patchFx({ telephone: v })} />
                    <Switch label="Lo-fi" checked={fx.lofi} disabled={!fxAllowed} onChange={v => patchFx({ lofi: v })} />
                </div>
            </Group>
        </>
    );
}

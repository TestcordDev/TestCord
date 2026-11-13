/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useState } from "@webpack/common";

import { Forge, WaveTab } from "../../lib/useForge";
import { autoBinCount, BIN_CHOICES, SHAPES } from "../../lib/waveform";
import { cl } from "../../shared";
import { Btn, Chip, Group, Seg, Slider } from "../ui";

export function WaveformPanel({ forge }: { forge: Forge; }) {
    const [presetName, setPresetName] = useState("");
    const shape = SHAPES.find(s => s.id === forge.shapeId) ?? SHAPES[0];
    const { tools } = forge;

    return (
        <>
            <Group title="Source">
                <Seg<WaveTab>
                    value={forge.waveTab}
                    options={[["real", "From audio"], ["shape", "Shapes"], ["morse", "Morse"]] as const}
                    onChange={forge.setWaveTab}
                />

                {forge.waveTab === "real" && (
                    <>
                        {!forge.sourceSamples && <div className={cl("hint")}>Record or upload audio to see its real waveform.</div>}
                        <Slider label="Boost" value={forge.gain} min={25} max={300} format={v => `${v}%`} onChange={forge.setGain} />
                    </>
                )}

                {forge.waveTab === "shape" && (
                    <>
                        <div className={cl("chips")}>
                            {SHAPES.map(s => (
                                <Chip key={s.id} active={forge.shapeId === s.id} onClick={() => forge.setShapeId(s.id)}>{s.label}</Chip>
                            ))}
                        </div>
                        <Slider label="Height" value={forge.amp} min={10} max={100} format={v => `${v}%`} onChange={forge.setAmp} />
                        {shape.usesCycles && <Slider label="Repeats" value={forge.cycles} min={1} max={16} onChange={forge.setCycles} />}
                        {shape.random && (
                            <div className={cl("row")}>
                                <Btn small onClick={() => forge.setSeed(Math.floor(Math.random() * 1e6))}>Shuffle</Btn>
                            </div>
                        )}
                    </>
                )}

                {forge.waveTab === "morse" && (
                    <>
                        <input
                            className={cl("input")}
                            type="text"
                            maxLength={40}
                            value={forge.morseText}
                            placeholder="Type a message, Latin or Cyrillic"
                            onChange={e => forge.setMorseText(e.target.value)}
                        />
                        <div className={cl("code")}>{forge.morse.code || "Nothing to encode yet"}</div>
                        {forge.morse.truncated && <div className={cl("hint")}>Too long for this many bars. Shorten the text or add more bars.</div>}
                    </>
                )}
            </Group>

            <Group title="Edit">
                <div className={cl("tools")}>
                    <Btn small disabled={!forge.canUndo} onClick={forge.undo}>Undo</Btn>
                    <Btn small onClick={tools.invert}>Invert</Btn>
                    <Btn small onClick={tools.reverse}>Reverse</Btn>
                    <Btn small onClick={tools.mirror}>Mirror</Btn>
                    <Btn small onClick={tools.smooth}>Smooth</Btn>
                    <Btn small onClick={tools.quantize}>Steps</Btn>
                    <Btn small onClick={tools.normalize}>Normalize</Btn>
                    <Btn small onClick={tools.jitter}>Jitter</Btn>
                    <Btn small onClick={tools.fadeIn}>Fade in</Btn>
                    <Btn small onClick={tools.fadeOut}>Fade out</Btn>
                    <Btn small onClick={tools.shiftLeft}>Shift left</Btn>
                    <Btn small onClick={tools.shiftRight}>Shift right</Btn>
                    <Btn small disabled={!forge.isEdited} onClick={forge.resetEdits}>Reset</Btn>
                </div>
                <div className={cl("hint")}>You can also paint directly on the waveform on the left.</div>

                <label className={cl("slider")}>
                    <span className={cl("slider-label")}>Bars</span>
                    <select className={cl("select")} value={forge.binPref} onChange={e => forge.setBinPref(+e.target.value)}>
                        <option value={0}>Auto ({autoBinCount(forge.realDuration)})</option>
                        {BIN_CHOICES.map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                    <span />
                </label>
                <Slider label="Brush" value={forge.brush} min={0} max={4} format={v => `${v * 2 + 1} bars`} onChange={forge.setBrush} />
            </Group>

            <Group title="Library">
                <div className={cl("row")}>
                    <input
                        className={cl("input", "input-grow")}
                        type="text"
                        maxLength={24}
                        value={presetName}
                        placeholder="Name this waveform"
                        onChange={e => setPresetName(e.target.value)}
                    />
                    <Btn small disabled={!presetName.trim()} onClick={() => { forge.savePreset(presetName); setPresetName(""); }}>Save</Btn>
                </div>

                {forge.presets.length > 0 && (
                    <div className={cl("chips")}>
                        {forge.presets.map(p => (
                            <span key={p.id} className={cl("preset")}>
                                <button className={cl("preset-use")} onClick={() => forge.applyPreset(p)} title="Use this waveform">{p.name}</button>
                                <button className={cl("preset-remove")} onClick={() => forge.deletePreset(p.id)} title="Delete" aria-label={`Delete ${p.name}`}>×</button>
                            </span>
                        ))}
                    </div>
                )}

                <div className={cl("row")}>
                    <Btn small onClick={forge.borrowWaveform}>Copy waveform from a file</Btn>
                </div>
            </Group>
        </>
    );
}

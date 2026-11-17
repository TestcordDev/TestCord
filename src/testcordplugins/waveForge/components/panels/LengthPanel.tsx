/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Forge } from "../../lib/useForge";
import { formatDuration } from "../../lib/waveform";
import { cl } from "../../shared";
import { Chip, Group, Seg, Switch } from "../ui";

const CHIPS = ["0:01", "0:10", "1:00", "10:00", "59:59", "1:00:00", "12:00:00"];

export function LengthPanel({ forge }: { forge: Forge; }) {
    const { realDuration, durMode, durText, customSeconds } = forge;

    return (
        <>
            <Group title="Length shown in chat">
                <Seg<"real" | "custom">
                    value={durMode}
                    options={[["real", `Real${realDuration != null ? ` (${formatDuration(realDuration)})` : ""}`], ["custom", "Custom"]] as const}
                    onChange={forge.setDurMode}
                />

                {durMode === "real" && realDuration == null && forge.blob && forge.analysis.status !== "loading" && (
                    <div className={cl("hint")}>The length of this file is unknown. Choose Custom and enter it.</div>
                )}

                {durMode === "custom" && (
                    <>
                        <input
                            className={cl("input", durText && customSeconds == null && "input-invalid")}
                            type="text"
                            value={durText}
                            placeholder="1:23, 90 or 1h2m3s"
                            onChange={e => forge.setDurText(e.target.value)}
                        />
                        <div className={cl("chips")}>
                            {CHIPS.map(c => <Chip key={c} active={durText === c} onClick={() => forge.setDurText(c)}>{c}</Chip>)}
                        </div>
                        {durText && customSeconds == null && (
                            <div className={cl("error-text")}>Enter a time between 0:00.1 and 23:59:59.</div>
                        )}

                        <Switch
                            label="Also write the length into the audio file"
                            checked={forge.stamp}
                            onChange={forge.setStamp}
                        />
                        <div className={cl("hint")}>
                            Players read the length from the file, not only from the message. Turn this on if the length in chat doesn't change.
                            The audio itself stays as it is, so a longer length means the player runs past the end of your sound.
                            After sending, you get a notice telling you whether Discord kept the length.
                        </div>
                    </>
                )}
            </Group>
        </>
    );
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useMemo, useRef } from "@webpack/common";
import type { CSSProperties } from "react";

import type { LyricLine } from "./lyricsCache";
import { getPlaybackSnapshot, positionAt } from "./playback";

interface TimedSegment {
    text: string;
    start?: number;
    end?: number;
}

/** Cider is line-synced for most tracks, so estimate word timing across the line. */
function estimatedSegments(line: LyricLine): TimedSegment[] {
    const tokens = line.text.match(/\s+|\S+/g);
    if (!tokens?.length || line.end <= line.start) return [];

    const weights = tokens.map(token => token.trim().length);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0) return [];

    let cursor = line.start;
    return tokens.map((text, index) => {
        const duration = (line.end - line.start) * weights[index] / total;
        const segment = { text, start: cursor, end: cursor + duration };
        cursor += duration;
        return segment;
    });
}

export function timedSegments(line: LyricLine): TimedSegment[] {
    if (!line.words?.length) return estimatedSegments(line);

    const segments: TimedSegment[] = [];
    let cursor = 0;
    for (const word of line.words) {
        const text = word.text.trim();
        if (!text) continue;
        if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end < word.start) {
            return estimatedSegments(line);
        }
        const start = line.text.indexOf(text, cursor);
        if (start < 0) return estimatedSegments(line);
        if (start > cursor) segments.push({ text: line.text.slice(cursor, start) });
        segments.push({ text, start: word.start, end: word.end });
        cursor = start + text.length;
    }
    if (cursor && cursor < line.text.length) segments.push({ text: line.text.slice(cursor) });
    return segments;
}

function wordFill(position: number, start: number, end: number) {
    return Math.max(0, Math.min(1, (position - start) / Math.max(0.001, end - start))) * 100;
}

function setWordState(element: HTMLSpanElement, fill: number) {
    element.style.setProperty("--vc-word-fill", `${fill.toFixed(1)}%`);
    element.dataset.active = fill > 0 && fill < 100 ? "true" : "false";
    element.dataset.sung = fill >= 100 ? "true" : "false";
}

export function KaraokeLine({ line, active, position, playing, delaySeconds = 0 }: {
    line: LyricLine;
    active: boolean;
    position: number;
    playing: boolean;
    delaySeconds?: number;
}) {
    const segments = useMemo(() => timedSegments(line), [line]);
    const words = useRef<(HTMLSpanElement | null)[]>([]);

    useEffect(() => {
        if (!active || !playing || !segments.length) return;
        let frame: number;
        function update() {
            const time = Math.max(0, positionAt(getPlaybackSnapshot()) + delaySeconds);
            segments.forEach(({ start, end }, index) => {
                const element = words.current[index];
                if (element && start != null && end != null) {
                    setWordState(element, wordFill(time, start, end));
                }
            });
            frame = requestAnimationFrame(update);
        }
        frame = requestAnimationFrame(update);
        return () => cancelAnimationFrame(frame);
    }, [active, playing, segments, delaySeconds]);

    return <span className="vc-cider-karaoke" dir="auto">
        {active && segments.length ? segments.map(({ text, start, end }, index) => {
            if (start == null || end == null) return text;

            const fill = wordFill(position, start, end);
            return <span
                key={index}
                ref={element => { words.current[index] = element; }}
                className="vc-cider-karaoke-word"
                data-active={fill > 0 && fill < 100 ? "true" : "false"}
                data-sung={fill >= 100 ? "true" : "false"}
                style={{ "--vc-word-fill": `${fill}%` } as CSSProperties}
            >{text}</span>;
        }) : line.text}
    </span>;
}

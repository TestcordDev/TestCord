/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useMemo, useRef, useState } from "@webpack/common";

import { Trim } from "../lib/useForge";
import { clamp, computeRms } from "../lib/waveform";
import { cl } from "../shared";

const HEIGHT = 64;
const HANDLE_GRAB = 14;
const MIN_LENGTH = 0.2;
const BARS = 220;

interface TrimBarProps {
    samples: Float32Array;
    duration: number;
    trim: Trim | null;
    onChange(trim: Trim | null): void;
}

export function TrimBar({ samples, duration, trim, onChange }: TrimBarProps) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);
    const dragging = useRef<"start" | "end" | null>(null);

    const levels = useMemo(() => {
        const rms = computeRms(samples, BARS);
        let peak = 0;
        for (const v of rms) if (v > peak) peak = v;
        return peak > 0 ? rms.map(v => v / peak) : rms;
    }, [samples]);

    const start = trim?.start ?? 0;
    const end = trim?.end ?? duration;

    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return;

        const update = () => setWidth(Math.floor(el.clientWidth));
        update();

        const observer = new ResizeObserver(update);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx || width <= 0) return;

        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(HEIGHT * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, HEIGHT);

        const style = getComputedStyle(canvas);
        const accent = style.getPropertyValue("--wf-ember-a").trim() || "#ff8a3d";
        const dim = style.getPropertyValue("--wf-bar-dim").trim() || "#80848e";

        const x1 = (start / duration) * width;
        const x2 = (end / duration) * width;
        const slot = width / levels.length;

        for (let i = 0; i < levels.length; i++) {
            const x = i * slot;
            const inside = x + slot / 2 >= x1 && x + slot / 2 <= x2;
            const h = Math.max(2, levels[i] * (HEIGHT - 12));
            ctx.globalAlpha = inside ? 1 : 0.35;
            ctx.fillStyle = inside ? accent : dim;
            ctx.fillRect(x + slot * 0.15, (HEIGHT - h) / 2, Math.max(1, slot * 0.7), h);
        }

        ctx.globalAlpha = 1;
        ctx.fillStyle = accent;
        for (const x of [x1, x2]) {
            ctx.beginPath();
            ctx.roundRect(clamp(x - 3, 0, width - 6), 0, 6, HEIGHT, 3);
            ctx.fill();
        }
    }, [levels, width, start, end, duration]);

    const timeAt = (clientX: number) => {
        const rect = canvasRef.current!.getBoundingClientRect();
        return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration);
    };

    const commit = (s: number, e: number) => {
        if (s <= 0.02 && e >= duration - 0.02) onChange(null);
        else onChange({ start: s, end: e });
    };

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);

        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const x1 = (start / duration) * rect.width;
        const x2 = (end / duration) * rect.width;
        const nearStart = Math.abs(x - x1);
        const nearEnd = Math.abs(x - x2);

        dragging.current = nearStart <= HANDLE_GRAB && nearStart <= nearEnd
            ? "start"
            : nearEnd <= HANDLE_GRAB ? "end" : (nearStart < nearEnd ? "start" : "end");

        onPointerMove(e);
    };

    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const which = dragging.current;
        if (!which) return;

        const t = timeAt(e.clientX);
        if (which === "start") commit(Math.min(t, end - MIN_LENGTH), end);
        else commit(start, Math.max(t, start + MIN_LENGTH));
    };

    const endDrag = (e: React.PointerEvent<HTMLCanvasElement>) => {
        dragging.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    };

    return (
        <div ref={wrapRef} className={cl("trim")}>
            <canvas
                ref={canvasRef}
                className={cl("trim-canvas")}
                style={{ height: HEIGHT }}
                role="img"
                aria-label="Trim range. Drag the handles to cut the start and end."
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
            />
        </div>
    );
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef, useState } from "@webpack/common";

import { clamp, paintBins } from "../lib/waveform";
import { cl } from "../shared";

const HEIGHT = 140;
const PAD = 6;

interface WaveEditorProps {
    bins: Uint8Array;
    /** `begin` is true for the first change of a stroke, so the caller can save one undo step per stroke */
    onEdit(next: Uint8Array, begin: boolean): void;
    brush: number;
}

export function WaveEditor({ bins, onEdit, brush }: WaveEditorProps) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [width, setWidth] = useState(0);

    const stroke = useRef<{ idx: number; val: number; working: Uint8Array; } | null>(null);
    const binsRef = useRef(bins);
    const onEditRef = useRef(onEdit);
    binsRef.current = bins;
    onEditRef.current = onEdit;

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
        const emberA = style.getPropertyValue("--wf-ember-a").trim() || "#ff8f3d";
        const emberB = style.getPropertyValue("--wf-ember-b").trim() || "#ff3d86";
        const grid = style.getPropertyValue("--wf-border").trim() || "rgba(128,128,128,.3)";

        ctx.fillStyle = grid;
        ctx.globalAlpha = 0.5;
        for (const y of [PAD, HEIGHT / 2 - 0.5, HEIGHT - PAD - 1]) ctx.fillRect(0, y, width, 1);
        ctx.globalAlpha = 1;

        const gradient = ctx.createLinearGradient(0, 0, width, 0);
        gradient.addColorStop(0, emberA);
        gradient.addColorStop(1, emberB);

        const n = bins.length;
        const slot = width / n;
        const barWidth = Math.max(1, slot - Math.min(3, slot * 0.3));
        const radius = Math.min(barWidth / 2, 3);

        ctx.fillStyle = gradient;
        for (let i = 0; i < n; i++) {
            const h = Math.max(3, (bins[i] / 255) * (HEIGHT - PAD * 2));
            ctx.beginPath();
            ctx.roundRect(i * slot + (slot - barWidth) / 2, (HEIGHT - h) / 2, barWidth, h, radius);
            ctx.fill();
        }
    }, [bins, width]);

    const pointFrom = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const n = binsRef.current.length;
        const idx = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * n), 0, n - 1);
        const distance = Math.abs(e.clientY - rect.top - HEIGHT / 2);
        const val = clamp(Math.round((distance * 2 / (HEIGHT - PAD * 2)) * 255), 0, 255);
        return { idx, val };
    };

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);

        const p = pointFrom(e);
        const working = paintBins(binsRef.current, p.idx, p.val, p.idx, p.val, brush);
        stroke.current = { ...p, working };
        onEditRef.current(working, true);
    };

    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const s = stroke.current;
        if (!s) return;

        const p = pointFrom(e);
        s.working = paintBins(s.working, s.idx, s.val, p.idx, p.val, brush);
        s.idx = p.idx;
        s.val = p.val;
        onEditRef.current(s.working, false);
    };

    const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
        stroke.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    };

    return (
        <div ref={wrapRef} className={cl("editor")}>
            <canvas
                ref={canvasRef}
                className={cl("editor-canvas")}
                style={{ height: HEIGHT }}
                role="img"
                aria-label="Waveform editor. Click and drag to paint the bars."
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endStroke}
                onPointerCancel={endStroke}
            />
        </div>
    );
}

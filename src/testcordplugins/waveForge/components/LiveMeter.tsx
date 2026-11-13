/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef } from "@webpack/common";

import { cl } from "../shared";

const BAR_WIDTH = 3;
const BAR_GAP = 2;

export function LiveMeter({ levels, active }: { levels: { current: number[]; }; active: boolean; }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        const style = getComputedStyle(canvas);
        const color = style.getPropertyValue(active ? "--wf-danger" : "--wf-bar-dim").trim() || (active ? "#f23f43" : "#80848e");
        let raf = 0;

        const draw = () => {
            const dpr = window.devicePixelRatio || 1;
            const w = canvas.clientWidth;
            const h = canvas.clientHeight;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.round(w * dpr);
                canvas.height = Math.round(h * dpr);
            }

            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = color;

            const step = BAR_WIDTH + BAR_GAP;
            const count = Math.floor(w / step);
            const data = levels.current;
            for (let i = 0; i < count; i++) {
                const level = data[data.length - count + i] ?? 0;
                const barHeight = Math.max(2, level * (h - 4));
                ctx.beginPath();
                ctx.roundRect(i * step, (h - barHeight) / 2, BAR_WIDTH, barHeight, 1.5);
                ctx.fill();
            }

            raf = requestAnimationFrame(draw);
        };

        draw();
        return () => cancelAnimationFrame(raf);
    }, [active]);

    return <canvas ref={canvasRef} className={cl("meter")} aria-hidden="true" />;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { cl } from "../shared";

export function Btn({ children, onClick, disabled, kind, small, title }: {
    children: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    kind?: "record" | "stop" | "ghost";
    small?: boolean;
    title?: string;
}) {
    return (
        <button
            className={cl("btn", kind && `btn-${kind}`, small && "btn-small")}
            disabled={disabled}
            onClick={onClick}
            title={title}
        >
            {children}
        </button>
    );
}

export function Chip({ children, active, onClick, disabled, title }: {
    children: React.ReactNode;
    active?: boolean;
    onClick?: () => void;
    disabled?: boolean;
    title?: string;
}) {
    return (
        <button className={cl("chip", active && "chip-active")} disabled={disabled} onClick={onClick} title={title}>
            {children}
        </button>
    );
}

export function Seg<T extends string>({ value, options, onChange }: {
    value: T;
    options: readonly (readonly [T, string])[];
    onChange(value: T): void;
}) {
    return (
        <div className={cl("seg")} role="tablist">
            {options.map(([id, label]) => (
                <button
                    key={id}
                    role="tab"
                    aria-selected={value === id}
                    className={cl("seg-btn", value === id && "seg-btn-active")}
                    onClick={() => onChange(id)}
                >
                    {label}
                </button>
            ))}
        </div>
    );
}

export function Slider({ label, value, min, max, step = 1, format, onChange, disabled }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    format?: (value: number) => string;
    onChange(value: number): void;
    disabled?: boolean;
}) {
    return (
        <label className={cl("slider", disabled && "slider-disabled")}>
            <span className={cl("slider-label")}>{label}</span>
            <input
                className={cl("range")}
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                disabled={disabled}
                onChange={e => onChange(+e.target.value)}
            />
            <output className={cl("slider-value")}>{format ? format(value) : value}</output>
        </label>
    );
}

export function Switch({ label, checked, onChange, disabled, hint }: {
    label: string;
    checked: boolean;
    onChange(value: boolean): void;
    disabled?: boolean;
    hint?: string;
}) {
    return (
        <label className={cl("switch", disabled && "switch-disabled")} title={hint}>
            <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
            <span className={cl("switch-track")} aria-hidden="true"><span className={cl("switch-thumb")} /></span>
            <span className={cl("switch-label")}>{label}</span>
        </label>
    );
}

export function Group({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode; }) {
    return (
        <div className={cl("group")}>
            <div className={cl("group-head")}>
                <span className={cl("group-title")}>{title}</span>
                {aside}
            </div>
            {children}
        </div>
    );
}

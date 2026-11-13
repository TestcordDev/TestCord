/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useEffect, useRef, useState } from "@webpack/common";
import type { ReactNode } from "react";

/* ───────────── icons ───────────── */

const svg = (d: string, size = 16) => (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d={d} /></svg>
);

export const IconDownload = ({ size = 18 }: { size?: number; }) => svg("M12 3a1 1 0 0 1 1 1v8.59l2.3-2.29a1 1 0 1 1 1.4 1.41l-4 3.99a1 1 0 0 1-1.4 0l-4-3.99a1 1 0 0 1 1.4-1.41L11 12.59V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z", size);
export const IconSearch = () => svg("M15.62 17.03a9 9 0 1 1 1.41-1.41l4.68 4.67a1 1 0 0 1-1.42 1.42l-4.67-4.68ZM17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0Z", 16);
export const IconChevron = ({ open }: { open: boolean; }) => (
    <span className={`edx-chev${open ? " is-open" : ""}`}>{svg("M9.3 5.3a1 1 0 0 1 1.4 0l6 6a1 1 0 0 1 0 1.4l-6 6a1 1 0 0 1-1.4-1.4l5.3-5.3-5.3-5.3a1 1 0 0 1 0-1.4Z", 14)}</span>
);
export const IconLock = () => svg("M17 11V7a5 5 0 0 0-10 0v4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2ZM9 7a3 3 0 1 1 6 0v4H9V7Z", 13);
export const IconHash = () => svg("M10.99 3.16A1 1 0 1 0 9 2.84L8.15 8H4a1 1 0 0 0 0 2h3.82l-.67 4H3a1 1 0 1 0 0 2h3.82l-.8 4.84a1 1 0 0 0 1.97.32L8.85 16h5.97l-.8 4.84a1 1 0 0 0 1.97.32L16.85 16H21a1 1 0 1 0 0-2h-3.82l.67-4H22a1 1 0 1 0 0-2h-3.82l.8-4.84a1 1 0 0 0-1.97-.32L15.15 8H9.18l.81-4.84ZM14.49 10l-.67 4H9.85l.67-4h3.97Z", 16);
export const IconSpeaker = () => svg("M12 3a1 1 0 0 0-1.7-.7L5.6 7H3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h2.6l4.7 4.7A1 1 0 0 0 12 21V3Zm4.2 3.3a1 1 0 1 0-1.4 1.4 6 6 0 0 1 0 8.6 1 1 0 0 0 1.4 1.4 8 8 0 0 0 0-11.4Z", 16);
export const IconThread = () => svg("M5 3a1 1 0 0 1 1 1v9a3 3 0 0 0 3 3h7.6l-2.3-2.3a1 1 0 0 1 1.4-1.4l4 4a1 1 0 0 1 0 1.4l-4 4a1 1 0 0 1-1.4-1.4l2.3-2.3H9a5 5 0 0 1-5-5V4a1 1 0 0 1 1-1Z", 15);

/* ───────────── form controls ───────────── */

export function Check({ checked, mixed, onChange, disabled, label }: { checked: boolean; mixed?: boolean; onChange(v: boolean): void; disabled?: boolean; label?: string; }) {
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => { if (ref.current) ref.current.indeterminate = !!mixed && !checked; }, [mixed, checked]);
    return (
        <input
            ref={ref}
            type="checkbox"
            className="edx-check"
            aria-label={label}
            checked={checked}
            disabled={disabled}
            onChange={e => onChange(e.currentTarget.checked)}
            onClick={e => e.stopPropagation()}
        />
    );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange(v: boolean): void; label: string; hint?: string; disabled?: boolean; }) {
    return (
        <label className={`edx-toggle${disabled ? " is-disabled" : ""}`}>
            <span className="edx-toggle-text">
                <span className="edx-toggle-label">{label}</span>
                {hint && <span className="edx-hint">{hint}</span>}
            </span>
            <input type="checkbox" className="edx-switch" checked={checked} disabled={disabled} onChange={e => onChange(e.currentTarget.checked)} />
            <span className="edx-switch-ui" aria-hidden="true" />
        </label>
    );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string; title?: string; }>; onChange(v: T): void; }) {
    return (
        <div className="edx-seg" role="radiogroup">
            {options.map(o => (
                <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={o.value === value}
                    title={o.title}
                    className={`edx-seg-btn${o.value === value ? " is-active" : ""}`}
                    onClick={() => onChange(o.value)}
                >{o.label}</button>
            ))}
        </div>
    );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode; }) {
    return (
        <div className="edx-field">
            <div className="edx-field-label">{label}</div>
            {children}
            {hint && <div className="edx-hint">{hint}</div>}
        </div>
    );
}

export function TextBox({ value, onChange, placeholder, type = "text", min, max, invalid, className }: {
    value: string | number; onChange(v: string): void; placeholder?: string; type?: string; min?: number; max?: number; invalid?: boolean; className?: string;
}) {
    return (
        <input
            className={`edx-input${invalid ? " is-invalid" : ""}${className ? ` ${className}` : ""}`}
            type={type}
            value={value}
            placeholder={placeholder}
            min={min}
            max={max}
            spellCheck={false}
            onChange={e => onChange(e.currentTarget.value)}
        />
    );
}

export function NativeSelect<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string; }>; onChange(v: T): void; }) {
    return (
        <select className="edx-input edx-select" value={value} onChange={e => onChange(e.currentTarget.value as T)}>
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
    );
}

export function Section({ title, summary, defaultOpen = false, children }: { title: string; summary?: string; defaultOpen?: boolean; children: ReactNode; }) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <section className={`edx-section${open ? " is-open" : ""}`}>
            <button type="button" className="edx-section-head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                <IconChevron open={open} />
                <span className="edx-section-title">{title}</span>
                {summary && <span className="edx-section-summary">{summary}</span>}
            </button>
            {open && <div className="edx-section-body">{children}</div>}
        </section>
    );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange(v: string): void; placeholder: string; }) {
    return (
        <div className="edx-search">
            <IconSearch />
            <input value={value} placeholder={placeholder} spellCheck={false} onChange={e => onChange(e.currentTarget.value)} />
            {value && <button type="button" className="edx-search-clear" aria-label="Clear search" onClick={() => onChange("")}>×</button>}
        </div>
    );
}

/** Fixed-row-height windowing: thousands of members stay cheap to render. */
export function VirtualList<T>({ items, rowHeight, render, keyOf }: { items: T[]; rowHeight: number; render(item: T): ReactNode; keyOf(item: T): string; }) {
    const ref = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState(0);
    const [height, setHeight] = useState(320);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        setHeight(el.clientHeight || 320);
        const ro = new ResizeObserver(() => setHeight(el.clientHeight || 320));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    useEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [items.length === 0]);

    const start = Math.max(0, Math.floor(scroll / rowHeight) - 6);
    const end = Math.min(items.length, Math.ceil((scroll + height) / rowHeight) + 6);

    return (
        <div ref={ref} className="edx-scroll edx-vlist" onScroll={e => setScroll(e.currentTarget.scrollTop)}>
            <div style={{ height: items.length * rowHeight, position: "relative" }}>
                <div style={{ position: "absolute", top: start * rowHeight, left: 0, right: 0 }}>
                    {items.slice(start, end).map(it => <div key={keyOf(it)} style={{ height: rowHeight }}>{render(it)}</div>)}
                </div>
            </div>
        </div>
    );
}

export function useDebounced<T>(value: T, ms = 140): T {
    const [v, setV] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setV(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return v;
}

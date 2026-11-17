/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { ReactNode } from "react";

import { Icon, IconName } from "./Icons";
import { hueOf, initialOf } from "./utils";

/** Circular fallback avatar showing the first initial with a deterministic color per id. */
export function Avatar({ name, id, size, live }: { name: string; id?: string; size?: "sm"; live?: boolean; }) {
    return (
        <span
            className={`vc-spc-av${size === "sm" ? " sm" : ""}${live ? " live" : ""}`}
            style={{ "--h": hueOf(id || name) } as any}
            aria-hidden="true"
        >
            {initialOf(name)}
        </span>
    );
}

/** Inline callout box for tips, warnings, or errors. */
export function Note({ kind = "info", children }: { kind?: "info" | "warn" | "err"; children: ReactNode; }) {
    return (
        <div className={`vc-spc-note ${kind}`} role={kind === "err" ? "alert" : undefined}>
            <Icon name={kind === "info" ? "info" : "alert"} />
            <div style={{ minWidth: 0 }}>{children}</div>
        </div>
    );
}

/** Section header with icon, title, subtitle, counter badge, and right-aligned actions. */
export function SectionHead({ icon, tone, title, hint, count, children }: {
    icon: IconName;
    tone?: "rec" | "warn" | "plain";
    title: ReactNode;
    hint?: ReactNode;
    count?: number | string;
    children?: ReactNode;
}) {
    return (
        <div className="vc-spc-head">
            <span className={`vc-spc-tile${tone ? ` ${tone}` : ""}`}><Icon name={icon} /></span>
            <div className="grow">
                <div className="t" role="heading" aria-level={3}>{title}</div>
                {hint ? <div className="s">{hint}</div> : null}
            </div>
            {count != null && <span className="vc-spc-count">{count}</span>}
            {children}
        </div>
    );
}

/** Empty state placeholder with optional call-to-action. */
export function Empty({ icon, title, text, action, small }: {
    icon: IconName;
    title: string;
    text?: ReactNode;
    action?: ReactNode;
    small?: boolean;
}) {
    return (
        <div className={`vc-spc-empty${small ? " sm" : ""}`}>
            {!small && <span className="vc-spc-tile plain"><Icon name={icon} size={20} /></span>}
            <div className="t">{title}</div>
            {text ? <p>{text}</p> : null}
            {action}
        </div>
    );
}

/** Metric cell placed inside `.vc-spc-stats` within `.vc-spc-box.flush`. */
export function Stat({ icon, value, label, hint }: { icon: IconName; value: string | number; label: string; hint?: string; }) {
    return (
        <div className="vc-spc-stat" title={hint}>
            <div className="l"><Icon name={icon} size={15} />{label}</div>
            <b>{value}</b>
        </div>
    );
}

/** Red LIVE / recording badge. */
export function LiveBadge({ n, label = "LIVE", title }: { n?: number; label?: string; title?: string; }) {
    return (
        <span className="vc-spc-live" title={title ?? "Streaming live"}>
            <i />
            {label}{n != null ? ` ${n}` : ""}
        </span>
    );
}

export function Chip({ icon, accent, title, children }: { icon?: IconName; accent?: boolean; title?: string; children: ReactNode; }) {
    return (
        <span className={`vc-spc-chip${accent ? " accent" : ""}`} title={title}>
            {icon && <Icon name={icon} size={13} />}
            <span className="vc-spc-ell">{children}</span>
        </span>
    );
}

/** Segmented toggle control keeping all options visible at once instead of a dropdown. */
export function Segmented<T extends string | number>({ value, options, onChange, label }: {
    value: T;
    options: Array<{ value: T; label: string; }>;
    onChange: (v: T) => void;
    label: string;
}) {
    return (
        <div className="vc-spc-seg" role="group" aria-label={label}>
            {options.map(o => (
                <button key={String(o.value)} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
                    {o.label}
                </button>
            ))}
        </div>
    );
}

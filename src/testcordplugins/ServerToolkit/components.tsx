/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { TextButton } from "@components/Button";
import { Heading } from "@components/Heading";
import { CheckmarkLargeBoldIcon, InfoIcon, WarningIcon, XSmallIcon } from "@components/Icons";
import { copyWithToast } from "@utils/discord";
import { classes } from "@utils/misc";
import { Select, TextInput } from "@webpack/common";
import type { ComponentProps, ComponentType, ReactNode } from "react";

interface SectionProps {
    title: ReactNode;
    children: ReactNode;
}

export function Section({ title, children }: SectionProps) {
    return (
        <section className="vc-st-section">
            <Heading tag="h3" size="md">{title}</Heading>
            {children}
        </section>
    );
}

export const ToolkitInput: ComponentType<ComponentProps<typeof TextInput> & { fullWidth?: boolean; }> = TextInput;
export const ToolkitSelect = Select as ComponentType<Omit<ComponentProps<typeof Select>, "aria-label"> & { "aria-label"?: string; }>;

interface CopyTextProps {
    value: string;
    label: string;
    children?: ReactNode;
    className?: string;
}

export function CopyText({ value, label, children, className }: CopyTextProps) {
    return (
        <TextButton
            type="button"
            variant="secondary"
            aria-label={`Copy ${label}: ${value}`}
            title={`Copy ${label}: ${value}`}
            className={classes("vc-st-copy", className)}
            onClick={() => copyWithToast(value)}
        >
            {children ?? value}
        </TextButton>
    );
}

export type LogLevel = "info" | "success" | "warning" | "error";
export type Report = (text: string, level?: LogLevel) => void;

export interface LogEntry {
    id: number;
    text: string;
    level: LogLevel;
}

const logIcons = {
    info: InfoIcon,
    success: CheckmarkLargeBoldIcon,
    warning: WarningIcon,
    error: XSmallIcon,
};

export function ProgressLog({ entries }: { entries: readonly LogEntry[]; }) {
    return (
        <Section title="Progress">
            <div className="vc-st-log" role="log" tabIndex={0}>
                {entries.map(({ id, text, level }) => {
                    const Icon = logIcons[level];
                    return (
                        <div key={id} className="vc-st-log-line" data-level={level}>
                            <span aria-hidden="true"><Icon width={14} height={14} /></span>
                            <span>{text}</span>
                        </div>
                    );
                })}
            </div>
        </Section>
    );
}

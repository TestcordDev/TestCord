/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

interface IconProps {
    width?: number | string;
    height?: number | string;
    className?: string;
    color?: string;
}

export function CalendarIcon({ width = 20, height = 20, className, color }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24">
            <g fill="none" fillRule="evenodd">
                <path
                    fill={color ?? "currentColor"}
                    d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.11 0-1.99.9-1.99 2L3 19a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V8h14v11zM9 10H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2zm-8 4H7v2h2v-2zm4 0h-2v2h2v-2zm4 0h-2v2h2v-2z"
                />
                <rect width="24" height="24" />
            </g>
        </svg>
    );
}

export function TimerIcon({ width = 20, height = 20, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M15 1H9v2h6V1zm-4 13h2V8h-2v6zm8.03-6.61l1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42A8.962 8.962 0 0 0 12 4c-4.97 0-9 4.03-9 9s4.03 9 9 9 9-4.03 9-9c0-2.12-.74-4.07-1.97-5.61zM12 20c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z" />
        </svg>
    );
}

export function RepeatIcon({ width = 20, height = 20, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" />
        </svg>
    );
}

export function PlusIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" />
        </svg>
    );
}

export function TrashIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M15 3.7h-1.5V2.5A1.5 1.5 0 0 0 12 .9a1.5 1.5 0 0 0-1.5 1.5v1.2H9a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2Z" />
            <path d="M6.5 7.9h11l-.7 12.3a2 2 0 0 1-2 1.9H9.2a2 2 0 0 1-2-1.9L6.5 7.9Zm3.3 3.6a.9.9 0 0 0-1.8 0v6.4a.9.9 0 0 0 1.8 0v-6.4Zm3.3 0a.9.9 0 0 0-1.8 0v6.4a.9.9 0 0 0 1.8 0v-6.4Zm3.3 0a.9.9 0 0 0-1.8 0v6.4a.9.9 0 0 0 1.8 0v-6.4Z" />
        </svg>
    );
}

export function PencilIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
        </svg>
    );
}

export function SendIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M2.01 21 23 12 2.01 3 2 10l15 2-15 2z" />
        </svg>
    );
}

export function ErrorIcon({ width = 20, height = 20, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z" />
        </svg>
    );
}

export function PauseIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
        </svg>
    );
}

export function PlayIcon({ width = 16, height = 16, className }: IconProps) {
    return (
        <svg aria-hidden="true" role="img" width={width} height={height} className={className} viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5v14l11-7z" />
        </svg>
    );
}

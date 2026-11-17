/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2026 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

const svgProps = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true
} as const;

export function ChevronIcon({ open }: { open: boolean; }) {
    return (
        <svg
            {...svgProps}
            style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform 0.1s ease-out", flexShrink: 0 }}
        >
            <path d="m9 6 6 6-6 6" />
        </svg>
    );
}

export function HashIcon() {
    return (
        <svg {...svgProps} strokeWidth={2}>
            <path d="M5 9h15M4 15h15M10 4 8 20M16 4l-2 16" />
        </svg>
    );
}

export function SpeakerIcon() {
    return (
        <svg {...svgProps} strokeWidth={2}>
            <path d="M11 5 6 9H3v6h3l5 4V5Z" />
            <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        </svg>
    );
}

export function AllowIcon() {
    return (
        <svg {...svgProps}>
            <title>Allowed</title>
            <path d="M5 12.5 10 17.5 19 7" />
        </svg>
    );
}

export function DenyIcon() {
    return (
        <svg {...svgProps}>
            <title>Denied</title>
            <path d="M6 6l12 12M18 6 6 18" />
        </svg>
    );
}

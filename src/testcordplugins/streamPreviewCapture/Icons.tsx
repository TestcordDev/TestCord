/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

interface IconProps {
    size?: string;
    width?: number;
    height?: number;
    color?: string;
    className?: string;
}

function Base({ width = 24, height = 24, color = "currentColor", className, children }: IconProps & { children: any; }) {
    return (
        <svg
            className={className}
            viewBox="0 0 24 24"
            width={width}
            height={height}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {children}
        </svg>
    );
}

/** Default button icon: framed picture. */
export function StreamPreviewIcon(props: IconProps) {
    return (
        <Base {...props}>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M21 16l-5-5-8 9" />
        </Base>
    );
}

/** Button icon with a red recording indicator dot. */
export function StreamPreviewRecIcon(props: IconProps) {
    return (
        <Base {...props}>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M21 16l-5-5-8 9" />
            <circle cx="19" cy="5" r="3.4" fill="#f23f43" stroke="var(--background-primary,#313338)" strokeWidth={1.6} />
        </Base>
    );
}

// ───────────── UI icon set (replaces emoji) ─────────────

/** Factory functions rather than pre-built elements so JSX is not evaluated at module load before React is ready. */
const GLYPHS = {
    pause: () => <><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></>,
    play: () => <path d="M8 5.5l11 6.5-11 6.5z" fill="currentColor" />,
    folder: () => <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
    refresh: () => <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></>,
    search: () => <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
    chevron: () => <path d="M9 6l6 6-6 6" />,
    server: () => <><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></>,
    voice: () => <><path d="M4 10v4h3.5L12 18V6L7.5 10z" /><path d="M15.5 9a4 4 0 0 1 0 6" /><path d="M18 6.5a8 8 0 0 1 0 11" /></>,
    users: () => <><circle cx="9" cy="8.5" r="3.2" /><path d="M3 19c.5-3.2 3-5 6-5s5.5 1.8 6 5" /><circle cx="17" cy="9.5" r="2.4" /><path d="M17.5 14.2c2.2.3 3.6 1.8 3.9 4.3" /></>,
    user: () => <><circle cx="12" cy="8" r="3.6" /><path d="M5 20c.6-3.8 3.4-6 7-6s6.4 2.2 7 6" /></>,
    trash: () => <><path d="M4 7h16" /><path d="M9 7V4.5h6V7" /><path d="M6.5 7l1 12.5h9l1-12.5" /><path d="M10 11v5M14 11v5" /></>,
    image: () => <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="M21 16l-5-5-8 9" /></>,
    chart: () => <><path d="M5 20v-7" /><path d="M12 20V5" /><path d="M19 20V10" /></>,
    target: () => <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><path d="M12 12h.01" /></>,
    disk: () => <><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6" /><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" /></>,
    film: () => <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" /></>,
    download: () => <><path d="M12 4v11" /><path d="M7.5 11l4.5 4.5 4.5-4.5" /><path d="M5 20h14" /></>,
    copy: () => <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
    check: () => <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.7 2.7L16 9.8" /></>,
    layers: () => <><path d="M4 8l8-4 8 4-8 4z" /><path d="M4 12l8 4 8-4" /><path d="M4 16l8 4 8-4" /></>,
    clock: () => <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    alert: () => <><path d="M12 4l9.5 16h-19z" /><path d="M12 10v4M12 17.2v.01" /></>,
    info: () => <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.8v.01" /></>,
    gamepad: () => <><rect x="3" y="8" width="18" height="10" rx="5" /><path d="M8 11v4M6 13h4M15.5 12.2v.01M17.5 14.2v.01" /></>,
    arrowLeft: () => <path d="M19 12H5M11 6l-6 6 6 6" />,
    arrowRight: () => <path d="M5 12h14M13 6l6 6-6 6" />,
    camera: () => <><path d="M4 8h3l1.6-2.4h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13" r="3.6" /></>,
    save: () => <><path d="M5 4h11l3 3v13H5z" /><path d="M8 4v5h7V4" /><path d="M8 20v-6h8v6" /></>,
    cpu: () => <><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" /></>
};

export type IconName = keyof typeof GLYPHS;

/** UI icon component. Defaults to 16px and currentColor. */
export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string; }) {
    return (
        <svg
            className={className ? `vc-spc-ico ${className}` : "vc-spc-ico"}
            viewBox="0 0 24 24"
            width={size}
            height={size}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {GLYPHS[name]()}
        </svg>
    );
}

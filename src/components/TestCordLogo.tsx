/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { useSettings } from "@api/Settings";
import { getTestcordLogoUrl } from "@utils/testcordIcons";
import type { SVGProps } from "react";

export interface TestCordLogoProps extends SVGProps<SVGSVGElement> {
    size?: number | string;
}

const LEGACY_ICON_KEYS = ["useLegacyTestcordIcons"] as const;

export function TestCordIcon({ size = 24, width, height, className, ...props }: TestCordLogoProps) {
    const { useLegacyTestcordIcons } = useSettings(LEGACY_ICON_KEYS);
    const w = width ?? size;
    const h = height ?? size;
    return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width={w} height={h} className={className} {...props}>
            <image href={getTestcordLogoUrl(useLegacyTestcordIcons)} x="0" y="0" width="1024" height="1024" />
        </svg>
    );
}

export default TestCordIcon;

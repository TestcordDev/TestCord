/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { SVGProps } from "react";

export interface TestCordLogoProps extends SVGProps<SVGSVGElement> {
    size?: number | string;
}

function getTestCordLogoHref(): string {
    if (IS_WEB || IS_EXTENSION || IS_USERSCRIPT) {
        const mod: unknown = require("file://../../browser/TestCordLogo.png?base64");
        const b64 = typeof mod === "string" ? mod : (mod as { default: string; }).default;
        return `data:image/png;base64,${b64}`;
    }
    return "vencord:///assets/TestCordLogo.png?v=2";
}

const TESTCORD_LOGO_HREF = getTestCordLogoHref();

export function TestCordIcon({ size = 24, width, height, className, ...props }: TestCordLogoProps) {
    const w = width ?? size;
    const h = height ?? size;
    return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width={w} height={h} className={className} {...props}>
            <image href={TESTCORD_LOGO_HREF} x="0" y="0" width="1024" height="1024" />
        </svg>
    );
}

export default TestCordIcon;

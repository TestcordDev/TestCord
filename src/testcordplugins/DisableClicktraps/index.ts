/*
 * TrashCord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { managedStyleRootNode } from "@api/Styles";
import { createAndAppendStyle, classNameToSelector } from "@utils/css";
import definePlugin from "@utils/types";
import { findCssClassesLazy } from "@webpack";

let style: HTMLStyleElement | undefined;
const TitleBarClasses = findCssClassesLazy("show", "systemBar");

export default definePlugin({
    id: "DisableClicktraps",
    name: "DisableClicktraps",
    description: "Disable modal, menu, and focus click traps that block normal clicks.",
    authors: [{ name: "RoScripter999", id: 1352787303168344095n }],
    tags: ["Shortcuts", "Accessibility"],
    enabledByDefault: false,
    start() {
        style = createAndAppendStyle("VcDisableClicktraps", managedStyleRootNode);
        const show = TitleBarClasses.show;
        style.textContent = show ? `${classNameToSelector(show)} { display: none; flex: unset; }` : "";
    },
    stop() {
        style?.remove();
        style = undefined;
    },
    patches: [
        {
            find: 'left,"Missing left"',
            replacement: {
                match: /clickTrap:(\w+)=!1([\s\S]*?\[\w+\.\w+\]:)\1/,
                replace: "clickTrap:$1=!1$2!1"
            }
        },
        {
            find: '"scrim":"empty"',
            replacement: {
                match: /let\s*\{\s*variant[^}]*onClick[^}]*\}\s*=\s*\w+/,
                replace: "return null;"
            }
        },
        {
            find: "ownerDocument??document,",
            replacement: {
                match: /=(\w+)\.disable\?(\w+):\w+/,
                replace: "=$2"
            }
        }
    ]
});

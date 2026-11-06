/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IconsDef } from "@equicordplugins/iconViewer/types";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { wreq } from "@webpack";

export let iconsModule: IconsDef;

export default definePlugin({
    id: "ConcatenatedModules",
    name: "ConcatenatedModules",
    description: "Extract modules that have been concatenated by the bundler",
    authors: [Devs.thororen],
    required: true,

    patches: [
        {
            find: "AngleBracketsIcon.web.tsx",
            replacement: {
                match: /var (\i)=\{"\.\//,
                replace: "var $1=$self.iconsModule({"
            }
        }
    ],
    iconsModule(map: Record<string, [string, number[]]>) {
        const iconIds: Record<string, string> = {};
        for (const [key, val] of Object.entries(map)) {
            const match = /^\.\/(\w+)\.web\.tsx$/.exec(key);
            if (match && val?.[0]) {
                iconIds[match[1]] = val[0];
            }
        }
        iconsModule = new Proxy({} as IconsDef, {
            get(_, prop: string) {
                const id = iconIds[prop];
                if (!id || !wreq?.m?.[id]) return undefined;
                return wreq(id as any)?.[prop];
            },
            ownKeys() {
                return Object.keys(iconIds).filter(k => Boolean(wreq?.m?.[iconIds[k]]));
            },
            getOwnPropertyDescriptor(_, prop: string) {
                const id = iconIds[prop];
                if (!id || !wreq?.m?.[id]) return undefined;
                return {
                    enumerable: true,
                    configurable: true,
                    value: wreq(id as any)?.[prop]
                };
            }
        });
        return map;
    },
});

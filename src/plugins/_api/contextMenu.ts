/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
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

import { Devs } from "@utils/constants";
import { canonicalizeMatch } from "@utils/patches";
import definePlugin from "@utils/types";
import { Menu } from "@webpack/common";

// duplicate values have multiple branches with different types. Just include all to be safe
const nameMap = {
    radio: "MenuRadioItem",
    separator: "MenuSeparator",
    checkbox: "MenuCheckboxItem",
    groupstart: "MenuGroup",

    control: "MenuControlItem",
    compositecontrol: "MenuControlItem",

    item: "MenuItem",
    customitem: "MenuItem",
};

export default definePlugin({
    id: "ContextMenuAPI",
    name: "ContextMenuAPI",
    description: "API for adding/removing items to/from context menus.",
    authors: [Devs.Nuckyz, Devs.Ven, Devs.Kyuuhachi],
    required: true,

    patches: [
        {
            find: "navId:",
            all: true,
            replacement: [
                {
                    match: /navId:(?=.+?([,}].*?\)))/g,
                    replace: (m, rest, ...args) => {
                        const offset = +args[0];
                        const input = args[1] as string;
                        const before = input?.slice(Math.max(0, offset - 2000), offset);
                        const after = input?.slice(offset + m.length, offset + m.length + 200);

                        // If inside a class component definition: cannot reference 'arguments' keyword, but CAN pass empty array []
                        if (before && Math.max(before.lastIndexOf("PureComponent{"), before.lastIndexOf("Component{")) > before.lastIndexOf("function")) {
                            return `contextMenuAPIArguments:[],${m}`;
                        }

                        // Skip if inside a destructuring pattern
                        if (rest.match(/}=.+/)) return m;
                        if (/^\s*[\w$]+(?:\s*=\s*[^,}]+)?\s*[,}][^{}]*?\}\s*=/.test(after)) return m;
                        if (before && /(?:let|const|var|\()\s*\{[^}]*$/.test(before) && /^\s*[\w$]+(?:\s*=\s*[^,}]+)?\s*[,}].*?\}\s*\)\s*(?:=>|\{)/.test(after)) return m;

                        return `contextMenuAPIArguments:typeof arguments!=='undefined'?arguments:[],${m}`;
                    }
                }
            ]
        },

        {
            find: "Menu API only allows Items",
            replacement: [
                // Patch the central context menu handler
                {
                    match: /(function \i\((\i)\)\{)(?=let\{navId:)/,
                    replace: "$1$2=Vencord.Api.ContextMenu._usePatchContextMenu($2);"
                },

                // Demangle Discord's Menu Item module
                {
                    match: /(?<=(\(\i\.type===(\i\.\i)\).{0,500}?navigable:.+Menu API).+?)}$/s,
                    replace: (_, m) => {
                        const registerCalls = [] as string[];

                        const typeCheckRe = canonicalizeMatch(/\(\i\.type===(\i\.\i)\)/g); // if (t.type === m.MenuItem)
                        const pushTypeRe = /type:"(\w+)"/g; // push({type:"item"})

                        let typeMatch: RegExpExecArray | null;
                        while ((typeMatch = typeCheckRe.exec(m)) !== null) {
                            const component = typeMatch[1];
                            // Set the starting index of the second regex to that of the first to start
                            // matching from after the if
                            pushTypeRe.lastIndex = typeCheckRe.lastIndex;

                            // extract the first type: "..."
                            const type = pushTypeRe.exec(m)?.[1];
                            if (type && type in nameMap) {
                                const name = nameMap[type];
                                registerCalls.push(`$self.registerMenuItem("${name}",${component})`);
                            }
                        }

                        if (registerCalls.length < 6) {
                            console.warn("[MenuItemDemanglerAPI] Expected to remap 6 items, only remapped", registerCalls.length);
                        }

                        return `${registerCalls.join(";")};}`;
                    },
                }
            ],
        },

        // Optimize @floating-ui/react (286615):
        // 1. Fast-path FloatingOverlay lockScroll (~170ms style recalc + ~6.5ms forced layout -> 0ms)
        // 2. Guard domReference in useFloatingRootContext so virtual references are not treated as DOM elements
        // 3. Cache live-region querySelectorAll in FloatingFocusManager markOthers (~1.9ms -> 0ms)
        // 4. Create FloatingPortal node synchronously on mount to eliminate an extra empty-shell commit pass
        // 5. Skip modal FloatingPortal setFocusManagerState re-render (modal portals do not render outside focus guards)
        {
            find: '"--floating-ui-scrollbar-width"',
            replacement: [
                {
                    match: /(1==\+\+\i&&\(\i=function\(\)\{)/,
                    replace: "$1let _vcFast=Vencord.Api.ContextMenu._fastLockScroll();if(_vcFast)return _vcFast;",
                },
                {
                    match: /(reference:\i\|\|(\i)\.reference\|\|null,floating:\2\.floating\|\|null,domReference:)\2\.reference/,
                    replace: '$1($2.reference&&"function"==typeof $2.reference.getAttribute?$2.reference:null)',
                },
                {
                    match: /Array\.from\((\i)\.querySelectorAll\('\[aria-live\],\[role="status"\],output'\)\)/,
                    replace: "Vencord.Api.ContextMenu._getLiveRegions($1)",
                },
                {
                    match: /(let\{id:(\i),root:(\i)\}=\i,(\i)=\i\(\),(\i)=\i\(\),)\[(\i),(\i)\]=(\i)\.useState\(null\),(\i)=\8\.useRef\(null\);(?=return \i\(\(\)=>\(\)=>\{null==\6\|\|\6\.remove\(\).{0,260}?setAttribute\((\i),""\))/,
                    replace: "$1[$6,$7]=$8.useState(()=>Vencord.Api.ContextMenu._createFloatingPortalNode($2,$3,$4,$5,$10)),$9=$8.useRef($6);",
                },
                {
                    match: /(if\(!\i&&\i)(\)return \i\.setFocusManagerState\(\{modal:(\i),closeOnFocusOut:\i,open:\i,onOpenChange:\i,domReference:\i\}\))/,
                    replace: "$1&&!$3$2",
                },
                {
                    match: /(!!(\i)&&!\2\.modal&&\2\.open&&\i&&!!\(.+?\);return \i\.useEffect\(\(\)=>\{if\((\i)&&(\i)&&!(\i))(\)return \3\.addEventListener\("focusin",)/,
                    replace: "$1&&$2$6",
                },
                {
                    match: /(let\{open:\i,onOpenChange:\i,elements:(\i),dataRef:\i\}=(\i),.+?!\i\(\i,)\2\.floating(\).+?if\(\i\(\i,)\2\.floating(\)\|\|\i\(\i,\2\.domReference\))/,
                    replace: "$1($2.floating||$3.refs?.floating?.current)$4($2.floating||$3.refs?.floating?.current)$5",
                }
            ]
        },

    ],

    start() {
        if (typeof requestIdleCallback === "function") {
            requestIdleCallback(() => Vencord.Api.ContextMenu._initBodyOverflowCache(), { timeout: 2000 });
        } else {
            setTimeout(() => Vencord.Api.ContextMenu._initBodyOverflowCache(), 0);
        }
    },

    registerMenuItem(name: string, component: any) {
        Object.defineProperty(component, "name", { value: name });
        Menu[name] = component;
    }
});

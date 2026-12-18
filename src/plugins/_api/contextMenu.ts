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

                // Skip redundant mount re-render when Menu's initial useEffect dispatches UPDATE_ITEMS with the same items reference
                {
                    match: /((\i)\.useEffect\(\(\)=>\{(\i)\(\{type:\i\.UPDATE_ITEMS,items:(\i)\}\)\},\[\4\]\);)/,
                    replace: "let _vcPrevItems=$2.useRef($4);$2.useEffect(()=>{if(_vcPrevItems.current!==$4){_vcPrevItems.current=$4;$3({type:\"UPDATE_ITEMS\",items:$4})}},[$4]);"
                },

                // Eliminate dead Menu container isFocused useState that triggers a full Menu re-render on initial focus()
                {
                    match: /(let\{focusPath:\i\}=\i,)\[(\i),(\i)\]=\i\.useState\(!1\),/,
                    replace: "$1$2=!1,$3=()=>{},"
                },

                // Lazy-mount closed MenuSubmenuItem ManaPopovers and defer building submenu JSX until hovered/focused
                {
                    match: /function (\i)\((\i)\)\{(let \i=(\i)\.useContext\(\i\),\{subMenuClassName:\i,parentItem:\i,isFocused:\i,menuSubmenuProps:\i,renderSubmenu:\i\}=\2,\{focusIndex:\i,isUsingKeyboardNavigation:\i,\.\.\.\i\}=\i,\i=\4\.useRef\(null\),(\i)=)(\(0,(\i)\.jsx\)\("div",\{className:\i\.submenuPaddingContainer,.+?children:\i\(\)\}\)\}\)\}\)),(.+?renderLayer:\i=>\{let\{placement:\i\}=\i;return\(0,\7\.jsx\)\(\i\.Provider,\{value:\i,children:)\5(\}\)\})/,
                    replace: "function $1($2){let _vcAct=$4.useRef(!1);$2.isFocused&&(_vcAct.current=!0);let[_vcO,_vcSO]=$4.useState(!1);return _vcO||_vcAct.current?(0,$7.jsx)(_vcSubmenuInner,$2):(0,$7.jsx)(\"div\",{onMouseEnter:()=>{_vcAct.current=!0,_vcSO(!0)},children:$2.parentItem})}function _vcSubmenuInner($2){$3()=>$6,$8$5()$9"
                },

                // Defer Menu container auto-focus to the next macrotask so it doesn't force pre-paint layout (~5.5ms) or a synchronous focusin commit
                {
                    match: /(\(0,\i\.\i\)\((\i),\{disable:(\i)\}\),(\i)\.useEffect\(\(\)=>\{)\3&&\2\.current\?\.focus\(\)(\},\[\3\]\))/,
                    replace: "$1if(!$3)return;let _vcT=setTimeout(()=>{let _vcE=$2.current;_vcE&&!_vcE.contains(document.activeElement)&&_vcE.focus({preventScroll:!0})},0);return()=>clearTimeout(_vcT)$5"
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
                },
                {
                    match: /(let \i=\(\)=>null==(\i))\?(void 0:\2\.focus\(\{preventScroll:\i\}\);\i\?\i\(\):\i=requestAnimationFrame\(\i\))/,
                    replace: "$1||$2.contains?.(document.activeElement)?$3",
                }
            ]
        },

        // Synchronously position fixed virtual- and DOM-reference popovers/tooltips on Commit #0 ref attachment
        // and defer Floating UI's setFloating state sync + autoUpdate to avoid extra commits & forced layouts during sweeps
        {
            find: "middlewareData:{},isPositioned:!1",
            replacement: [
                {
                    match: /(let\{placement:(\i)="bottom",strategy:(\i)="absolute",middleware:\i=\[\],platform:\i,elements:\{reference:\i,floating:\i\}=\{\},transform:(\i)=!0,whileElementsMounted:\i,open:\i\}=\i,\[\i,(\i)\]=(\i)\.useState\(\{x:0,y:0,strategy:\3,placement:\2,middlewareData:\{\},isPositioned:!1\}\),\[(\i),\i\]=\6\.useState\(\i\);.{0,120}?\[(\i),(\i)\]=\6\.useState\(null\),\i=\6\.useCallback\(.{0,120}?\),)(\i)=\6\.useCallback\((\i)=>\{\11!==(\i)\.current&&\(\12\.current=\11,\9\(\11\)\)\},\[\]\),((\i)=\i\|\|\i,\i=\i\|\|\8,\i=\6\.useRef\(null\),\12=\6\.useRef\(null\),(\i)=\6\.useRef\(\i\),\i=null!=\i,\i=\i\(\i\),(\i)=\i\(\i\),(\i)=\i\(\i\),)/,
                    replace: "$1$10=$6.useCallback($11=>{if($11!==$12.current){$12.current=$11;clearTimeout(_vcTimer.current);if($11&&_vcOpts.current.C&&!$16.current){let _vcRes=Vencord.Api.ContextMenu._positionSyncFixedFloating(_vcOpts.current.C,$11,_vcOpts.current.t,_vcOpts.current.n,_vcOpts.current.w,_vcOpts.current.y,$17.current);if(_vcRes){$15.current=_vcRes;_vcSyncEl.current=$11;let _vcD=Vencord.Api.ContextMenu._getSyncFloatingDelay(_vcRes,_vcOpts.current.t,_vcOpts.current.C);_vcTimer.current=setTimeout(()=>{if($12.current===$11){let _vcV=Vencord.Api.ContextMenu._verifySyncFixedFloating(_vcOpts.current.C,$11,_vcOpts.current.t,_vcOpts.current.n,_vcOpts.current.w,_vcOpts.current.y,$17.current)||_vcRes;$15.current=_vcV;$5(_vcV);$9($11)}},_vcD);return}}_vcSyncEl.current=null;$9($11)}},[]),$13_vcSyncEl=$6.useRef(null),_vcTimer=$6.useRef(0),_vcOpts=$6.useRef(null),_vcInit=(_vcOpts.current={C:$14,t:$2,n:$3,w:$7,y:$4}),"
                },
                {
                    match: /(if\((\i)&&\(\i\.current=\2\),(\i)&&\(\i\.current=\3\),\2&&\3\)\{)(if\((\i)\.current\)return \5\.current\(\2,\3,(\i)\);\6\(\)\})/,
                    replace: "$1if(_vcSyncEl.current===$3){_vcSyncEl.current=null;if($5.current){let _vcSkip=!0;return $5.current($2,$3,()=>{if(_vcSkip){_vcSkip=!1;return}$6()})}return}$4",
                }
            ]
        },

        // Fast-path message right-click menu open when MessageContextMenu module is already loaded:
        // avoids 80 Promise.all chunk lookups, uses queueMicrotask (DefaultLane) to prevent synchronous passive-effect flush,
        // and defers analytics track + message highlight setState until after Commit #0 paints
        {
            find: /MESSAGE_POPOUT_MENU_OPENED_DESKTOP,\{[^{}]{0,100}?\blocation:"right_click"/,
            replacement: {
                match: /(\i\.\i\.track\(\i\.\i\.MESSAGE_POPOUT_MENU_OPENED_DESKTOP,\{[^{}]{0,100}?\blocation:"right_click"[^{}]{0,100}\}\)),(\i)\(\{contextMenu:!0\}\),(\(0,\i\.\i\)\((\i),async\(\)=>\{let\{default:(\i)\}=await Promise\.all\(\[\i\.e\(\d+\)(?:,\i\.e\(\d+\))*\]\)\.then\((\i)\.bind\(\6,(\d+)\)\);return (\i)=>(.{1,180}?)\},\{onClose:\(\)=>\2\(\{contextMenu:!1\}\),context:(\i)\}\))/,
                replace: "(()=>{let _vcLoaded=$6.c[$7]?.exports?.default;if(_vcLoaded){$4.preventDefault();$4.stopPropagation();let _vcEv={preventDefault(){},stopPropagation(){},currentTarget:$4.currentTarget,target:$4.target,pageX:$4.pageX,pageY:$4.pageY,nativeEvent:$4.nativeEvent};let _vcClosed=!1;queueMicrotask(()=>{Vencord.Webpack.Common.ContextMenuApi.openContextMenu(_vcEv,$8=>{let $5=_vcLoaded;return $9},{onClose:()=>{_vcClosed=!0,$2({contextMenu:!1})},context:$10});setTimeout(()=>{$1;_vcClosed||$2({contextMenu:!0})},16)})}else{$1;$2({contextMenu:!0});$3}})()",
            }
        },

        // Supply overrideTargetRect or DOM reference via initial useFloating elements to avoid redundant synchronous setReference re-render
        {
            find: "data-popover-layer",
            replacement: {
                match: /(\{refs:(\i),floatingStyles:\i,placement:\i,middlewareData:\i,update:\i,context:(\i)\}=\(0,\i\.\i\)\(\{)(nodeId:\i,placement:\i,open:\i,onOpenChange:\i,strategy:\i,middleware:\i,whileElementsMounted:.{0,180}?:void 0)(\}\);(?:\i\.useLayoutEffect\(\(\)=>\{[^}]*\},\[[^\]]*\]\),)?)(\i)\.useLayoutEffect\(\(\)=>\{null!=(\i)\?\2\.setPositionReference\(\{getBoundingClientRect:\(\)=>\7\}\):null!=(\i)&&\2\.setReference\(\8\)/,
                replace: "_vcRef=$6.useMemo(()=>null!=$7?{getBoundingClientRect:()=>$7}:$8??void 0,[$7,$8]),$1elements:_vcRef?{reference:_vcRef}:void 0,$4$5$6.useLayoutEffect(()=>{null!=$7?_vcRef!==$3.elements.reference&&$2.setPositionReference(_vcRef):null!=$8&&$8!==$3.elements.reference&&$2.setReference($8)",
            }
        },

        // Memoize ContextMenu renderLayer so Floating UI positioning updates do not re-render the entire menu tree 3x per open
        {
            find: "repositionOnContentChange:null!=",
            replacement: {
                match: /renderLayer:(\i)=>\{let\{update:(\i)\}=\1;return (\i)\(\{position:(\i)\},\2\)\}/,
                replace: "renderLayer:Vencord.Api.ContextMenu._useStableContextMenuLayer($3,$4)",
            }
        },

        // Eagerly invoke renderLazy() on right-click so already-loaded context menu chunks mount in 1 React pass instead of 2
        {
            find: 'type:"CONTEXT_MENU_OPEN",contextMenu:',
            replacement: [
                {
                    match: /function (\i)\((\i)\)\{(\i\.\i\.dispatch\(\{type:"CONTEXT_MENU_OPEN",contextMenu:\2\}\))\}/,
                    replace: "function $1($2){Vencord.Api.ContextMenu._dispatchContextMenuOpen($2,function(_vcCm){$2=_vcCm;$3})}",
                },
                {
                    match: /\{(let\{flushSync:\i\}=\i\(\d+\);\i\(\(\)=>\{\i\.\i\.dispatch\(\{type:"CONTEXT_MENU_CLOSE"\}\))/,
                    replace: "{Vencord.Api.ContextMenu._cancelPendingLazyOpen();$1",
                }
            ]
        },

        // Skip Mana Tooltip useTargetElementRef state updates while closed & not forceOpen,
        // eliminating Commit #2 on button/popover mounts while keeping live DOM ref reads on hover
        {
            find: /setTargetElementRef:\i\.useCallback\(/,
            replacement: {
                match: /(\i:function\()(\i),(\i)\)\{let\[\i,(\i)\]=(\i)\.useState\(null\),(\i)=\5\.useRef\(null\),(\i)=\5\.useRef\(null\),(\i)=\5\.useRef\(null!=\2\),(\i)=\5\.useRef\(!1\),(\i)=\5\.useCallback\((\i)=>\{\11!==\6\.current&&\(\6\.current=\11,\4\(\11\)\)\},\[\]\);return \5\.useLayoutEffect\(\(\)=>\{\8\.current=null!=\2,\10\(null!=\2\?\2\.current:\7\.current\)\},\[\2,\10\]\),\{targetElement:\i,setTargetElementRef:\5\.useCallback\((\i)=>\{\7\.current=\12,(\(0,\i\.\i\))\(\3,\12\),!\8\.current&&\(null!=\12\?\10\(\12\):\9\.current\|\|\(\9\.current=!0,queueMicrotask\(\(\)=>\{\9\.current=!1,\8\.current\|\|\10\(\7\.current\)\}\)\)\)\},/,
                replace: "$1$2,$3,_vcAct){let[,$4]=$5.useState(0),$6=$5.useRef(null),$7=$5.useRef(null),$8=$5.useRef(null!=$2),$9=$5.useRef(!1),$10=$5.useCallback($11=>{$11!==$6.current&&($6.current=$11,(!_vcAct||_vcAct.current)&&($9.current||($9.current=!0,queueMicrotask(()=>{$9.current=!1,$4(_vcN=>_vcN+1)}))))},[]);return $5.useLayoutEffect(()=>{$8.current=null!=$2,$10(null!=$2?$2.current:$7.current)},[$2,$10]),{targetElement:$6.current,setTargetElementRef:$5.useCallback($12=>{$7.current=$12,$13($3,$12),!$8.current&&$10($7.current)},",
            }
        },

        // Mana Tooltip: pass active ref to useTargetElementRef, track exit persistence in a ref,
        // and lazily mount react-spring useTransition inside _vcTT only while open or exiting
        // (eliminates ~30 spring hooks/Controller allocations per unhovered tooltip while preserving animations).
        {
            find: /__unsupportedReactNodeAsText:\i,asContainer:\i=!1/,
            replacement: {
                match: /(\i)\.d\((\i),\{\},\{(\i):function\((\i)\)\{let\{children:(\i),text:(\i),keyboardShortcut:(\i),__unsupportedReactNodeAsText:(\i),asContainer:(\i)=!1,tag:(\i)="span",position:(\i)="top",align:(\i)="center",spacing:(\i),targetElementRef:(\i),anchorRef:(\i),caretConfig:(\i),positionKey:(\i),ariaHidden:(\i)=!1,\.\.\.(\i)\}=\4,\{targetElement:(\i),setTargetElementRef:(\i)\}=\(0,(\i)\.q\)\(\15,\14\),\{tooltipId:(\i),isVisible:(\i),targetElementRef:(\i),trigger:(\i)\}=\(0,(\i)\.D\)\(\{children:\5,targetElementRef:\21,asContainer:\9,containerTag:\10,ariaHidden:\18,\.\.\.\19\}\),\[(\i),(\i)\]=(\i)\.useState\(!1\),(\i)=\30\.useMemo\(\(\)=>null!=\8\?\8:null==\6\|\|""===\6\?null:null!=\7&&""!==\7\?\(0,(\i)\.jsxs\)\("div",\{className:(\i)\.(\i),children:\[\(0,\32\.jsx\)\((\i)\.(\i),\{variant:"body-sm\/medium",children:\6\}\),\(0,\32\.jsx\)\((\i)\.(\i),\{shortcut:\7\}\)\]\}\):\6,\[\6,\7,\8\]\),(\i)=null!=\31&&\("string"!=typeof \31\|\|""!==\31\),(\i)=\24\|\|\28;\30\.useEffect\(\(\)=>\{\24&&\39\?\29\(!0\):\39\|\|\29\(!1\)\},\[\24,\39\]\);let (\i)=\30\.useCallback\(\(\)=>\{\29\(!1\)\},\[\]\),(\i)=\(0,(\i)\.j\)\(\{shouldShow:\24,onExitComplete:\41\}\);if\(!\39&&\(\24\|\|!\28\)\)return \5;if\(null==\5\|\|!\9&&!\30\.isValidElement\(\5\)\)return null;let (\i)=\17\?\?\(0,(\i)\.Xj\)\(\6\),(\i)=\42\(\(\i,\i\)=>\i\?\(0,\32\.jsx\)\((\i)\.R,\{isVisible:\24,isRendered:\40,targetElementRef:\25,targetElement:\20,anchorRef:\15,id:\23,content:\31,position:\11,align:\12,spacing:\13,caretConfig:\16,animationStyle:\i,positionKey:\44\}\):null\);return\(0,\32\.jsxs\)\(\32\.Fragment,\{children:\[\26,\18\|\|null==\31\|\|""===\31\?null:\(0,\32\.jsx\)\((\i)\.A,\{id:\23,children:\31\}\),\46\]\}\)\}\}\)/,
                replace: 'function _vcTT(_p){let _F=(0,$43.j)({shouldShow:_p.D,onExitComplete:_p.k});return _F((_e,_t)=>_t?(0,$32.jsx)($47.R,{isVisible:_p.D,isRendered:_p.x,targetElementRef:_p.v,targetElement:_p.y,anchorRef:_p.S,id:_p.b,content:_p.w,position:_p.p,align:_p.m,spacing:_p.g,caretConfig:_p.N,animationStyle:_e,positionKey:_p.B}):null)}$1.d($2,{},{$3:function($4){let{children:$5,text:$6,keyboardShortcut:$7,__unsupportedReactNodeAsText:$8,asContainer:$9=!1,tag:$10="span",position:$11="top",align:$12="center",spacing:$13,targetElementRef:$14,anchorRef:$15,caretConfig:$16,positionKey:$17,ariaHidden:$18=!1,...$19}=$4,_vcAct=$30.useRef(!!$19.forceOpen),{targetElement:$20,setTargetElementRef:$21}=(0,$22.q)($15,$14,_vcAct),{tooltipId:$23,isVisible:$24,targetElementRef:$25,trigger:$26}=(0,$27.D)({children:$5,targetElementRef:$21,asContainer:$9,containerTag:$10,ariaHidden:$18,...$19}),_vcSetAct=(_vcAct.current=$24||!!$19.forceOpen),_vcM=$30.useRef(!1),[,_vcEx]=$30.useState(0),$31=$30.useMemo(()=>null!=$8?$8:null==$6||""===$6?null:null!=$7&&""!==$7?(0,$32.jsxs)("div",{className:$33.$34,children:[(0,$32.jsx)($35.$36,{variant:"body-sm/medium",children:$6}),(0,$32.jsx)($37.$38,{shortcut:$7})]}):$6,[$6,$7,$8]),$39=null!=$31&&("string"!=typeof $31||""!==$31),$28=($24&&$39?(_vcM.current=!0):$39||(_vcM.current=!1),_vcM.current),$40=$24||$28;let $41=$30.useCallback(()=>{_vcM.current=!1;_vcEx(_n=>_n+1)},[]);if(!$39&&($24||!$28))return $5;if(null==$5||!$9&&!$30.isValidElement($5))return null;let $46=$40?(0,$32.jsx)(_vcTT,{D:$24,k:$41,x:$40,v:$25,y:$20??($15?$15.current:$25.current),S:$15,b:$23,w:$31,p:$11,m:$12,g:$13,N:$16,B:$17??(0,$45.Xj)($6)}):null;return(0,$32.jsxs)($32.Fragment,{children:[$26,$18||null==$31||""===$31?null:(0,$32.jsx)($48.A,{id:$23,children:$31}),$46]})}})',
            }
        },

        // Mana RichTooltip: pass active ref to useTargetElementRef and lazily mount react-spring
        // useTransition inside _vcRT only while open or exiting.
        {
            find: "isRichTooltip:!0,richTooltipPadding:",
            replacement: {
                match: /(\i)\.d\((\i),\{\},\{(\i):function\((\i)\)\{let\{children:(\i),title:(\i),titleLineClamp:(\i),body:(\i),asset:(\i),assetSize:(\i)=48,padding:(\i)="default",asContainer:(\i)=!1,element:(\i)="span",position:(\i)="top",align:(\i)="center",spacing:(\i),caretConfig:(\i),targetElementRef:(\i),anchorRef:(\i),positionKey:(\i),ariaHidden:(\i)=!1,lineClamp:(\i),\.\.\.(\i)\}=\4,\{targetElement:(\i),setTargetElementRef:(\i)\}=\(0,(\i)\.q\)\(\19,\18\),\{tooltipId:(\i),isVisible:(\i),targetElementRef:(\i),trigger:(\i)\}=\(0,(\i)\.D\)\(\{children:\5,targetElementRef:\25,asContainer:\12,containerTag:\13,ariaHidden:\21,\.\.\.\23\}\),(\i)=null!=\6&&\("string"!=typeof \6\|\|""!==\6\),(\i)=null!=\9&&!(\i)\.isValidElement\(\9\),(\i)=\34\.useMemo\(\(\)=>\(0,(\i)\.jsxs\)\("div",\{className:(\i)\(\)\((\i)\.(\i),\{\[\38\.(\i)\]:null==\9,\[\38\.(\i)\]:"lg"===\11\}\),children:\[null!=\9&&\(0,\36\.jsx\)\("div",\{className:\38\.(\i),style:\{width:\10\},children:\33\?\(0,\36\.jsx\)\((\i)\.(\i),\{\.\.\.\9\}\):\9\}\),\(0,\36\.jsxs\)\("div",\{className:\38\.(\i),children:\[\32&&\(0,\36\.jsx\)\((\i)\.(\i),\{variant:"body-sm\/medium",lineClamp:\7,children:\6\}\),\(0,\36\.jsx\)\(\46\.\47,\{variant:"body-sm\/normal",color:\32\?"text-subtle":"text-default",lineClamp:\22,children:\8\}\)\]\}\)\]\}\),\[\9,\10,\11,\6,\7,\8,\32,\33,\22\]\),(\i)=\20\?\?`\$\{\(0,(\i)\.Xj\)\(\6\?\?""\)\}\|\$\{\(0,\49\.Xj\)\(\8\)\}`,(\i)=\(0,(\i)\.j\)\(\{shouldShow:\28\}\);if\(!\12&&!\34\.isValidElement\(\5\)\)return null;let (\i)=\50\(\(\i,\i\)=>\i\?\(0,\36\.jsx\)\((\i)\.Bc,\{isRichTooltip:!0,richTooltipPadding:\11,children:\(0,\36\.jsx\)\((\i)\.R,\{isVisible:\28,isRendered:!0,targetElementRef:\29,targetElement:\24,anchorRef:\19,id:\27,content:\35,position:\14,align:\15,spacing:\16,caretConfig:\17,animationStyle:\i,positionKey:\48\}\)\}\):null\);return\(0,\36\.jsxs\)\(\36\.Fragment,\{children:\[\30,\21\|\|null==\35\?null:\(0,\36\.jsx\)\((\i)\.A,\{id:\27,children:\35\}\),\52\]\}\)\}\}\)/,
                replace: 'function _vcRT(_p){let _G=(0,$51.j)({shouldShow:_p.q,onExitComplete:_p.k});return _G((_e,_l)=>_l?(0,$36.jsx)($53.Bc,{isRichTooltip:!0,richTooltipPadding:_p.b,children:(0,$36.jsx)($54.R,{isVisible:_p.q,isRendered:!0,targetElementRef:_p.A,targetElement:_p.P,anchorRef:_p.S,id:_p.id,content:_p.M,position:_p.R,align:_p.al,spacing:_p.C,caretConfig:_p.w,animationStyle:_e,positionKey:_p.z})}):null)}$1.d($2,{},{$3:function($4){let{children:$5,title:$6,titleLineClamp:$7,body:$8,asset:$9,assetSize:$10=48,padding:$11="default",asContainer:$12=!1,element:$13="span",position:$14="top",align:$15="center",spacing:$16,caretConfig:$17,targetElementRef:$18,anchorRef:$19,positionKey:$20,ariaHidden:$21=!1,lineClamp:$22,...$23}=$4,_vcAct=$34.useRef(!!$23.forceOpen),{targetElement:$24,setTargetElementRef:$25}=(0,$26.q)($19,$18,_vcAct),{tooltipId:$27,isVisible:$28,targetElementRef:$29,trigger:$30}=(0,$31.D)({children:$5,targetElementRef:$25,asContainer:$12,containerTag:$13,ariaHidden:$21,...$23}),_vcSetAct=(_vcAct.current=$28||!!$23.forceOpen),_vcM=$34.useRef(!1),[,_vcEx]=$34.useState(0),$32=null!=$6&&("string"!=typeof $6||""!==$6),$33=null!=$9&&!$34.isValidElement($9),$35=$34.useMemo(()=>(0,$36.jsxs)("div",{className:$37()($38.$39,{[$38.$40]:null==$9,[$38.$41]:"lg"===$11}),children:[null!=$9&&(0,$36.jsx)("div",{className:$38.$42,style:{width:$10},children:$33?(0,$36.jsx)($43.$44,{...$9}):$9}),(0,$36.jsxs)("div",{className:$38.$45,children:[$32&&(0,$36.jsx)($46.$47,{variant:"body-sm/medium",lineClamp:$7,children:$6}),(0,$36.jsx)($46.$47,{variant:"body-sm/normal",color:$32?"text-subtle":"text-default",lineClamp:$22,children:$8})]})]}),[$9,$10,$11,$6,$7,$8,$32,$33,$22]),_vcShow=($28&&(_vcM.current=!0),$28||_vcM.current),_vcK=$34.useCallback(()=>{_vcM.current=!1;_vcEx(_n=>_n+1)},[]);if(!$12&&!$34.isValidElement($5))return null;let $52=_vcShow?(0,$36.jsx)(_vcRT,{q:$28,k:_vcK,b:$11,A:$29,P:$24??($19?$19.current:$29.current),S:$19,id:$27,M:$35,R:$14,al:$15,C:$16,w:$17,z:$20??`${(0,$49.Xj)($6??"")}|${(0,$49.Xj)($8)}`}):null;return(0,$36.jsxs)($36.Fragment,{children:[$30,$21||null==$35?null:(0,$36.jsx)($55.A,{id:$27,children:$35}),$52]})}})',
            }
        },

        // Mana Tooltip inner:
        // 1. Lazily initialize ownerDocument from anchorRef/targetElement/targetElementRef to skip a SyncLane layout commit
        // 2. Wrap exported inner tooltip in React.memo ignoring unused isVisible flips during exit fade-out so mouseLeave
        //    never re-renders Popover, FloatingPortal, ThemeProvider, or rich tooltip content
        {
            find: '"data-mana-component":"tooltip"',
            replacement: [
                {
                    match: /(\[\i,\i\]=\i\.useState\()(\i\?\.ownerDocument)(\);if\(\i\.useLayoutEffect\(\(\)=>\{var \i,\i;\i\(\(\i=(\i\?\.current),\i=(\i\.current),\i\?\.ownerDocument\?\?\2\?\?\i\?\.ownerDocument\)\)\},\[\i,\i,\i\]\),)/,
                    replace: "$1()=>$4?.ownerDocument??$2??$5?.ownerDocument$3",
                },
                {
                    match: /(\i\.d\(\i,\{\i:\(\)=>)\i(\}\);)/,
                    replace: "let _vcMI;$1_vcMI$2",
                },
                {
                    match: /(function (\i)\(\i\)\{let\{isVisible:\i,isRendered:\i=\i,.{0,220}?,\[\i,\i\]=(\i)\.useState\(.{0,1200}?children:\(\)=>null\}\)\})/,
                    replace: "$1_vcMI=$3.memo($2,(_a,_b)=>(_a.isRendered??_a.isVisible)===(_b.isRendered??_b.isVisible)&&_a.content===_b.content&&_a.targetElement===_b.targetElement&&_a.targetElementRef===_b.targetElementRef&&_a.anchorRef===_b.anchorRef&&_a.id===_b.id&&_a.position===_b.position&&_a.align===_b.align&&_a.spacing===_b.spacing&&_a.animationStyle===_b.animationStyle&&_a.positionKey===_b.positionKey&&(_a.caretConfig===_b.caretConfig||(_a.caretConfig!=null&&_b.caretConfig!=null&&_a.caretConfig.position===_b.caretConfig.position&&_a.caretConfig.align===_b.caretConfig.align&&_a.caretConfig.customOffset===_b.caretConfig.customOffset)));",
                },
            ]
        },

        // Mana useTooltipTrigger (402883):
        // - Collapse 24 hooks + 5 effects into 6 hooks + 2 effects (single ref box with stable callbacks)
        // - Lazily allocate Timeout (l.Ep) on first hover/focus instead of on mount
        // - Skip wasted cloneElement when asContainer is true and avoid wrapping absent child handlers via a.cy
        // - Preserve rapid cursor sweep coalescing (32ms when leaving another tooltip within 80ms)
        {
            find: /overflowOnly:\i=!1,hideOnClick:\i=!0/,
            replacement: {
                match: /function (\i)\((\i)\)\{var \i,\i;let \i,\i,\i,\i,\i,\i,\i,\i,\i,\i,\i,\i,\{children:(\i),targetElementRef:(\i),asContainer:(\i)=!1,containerTag:(\i)="span",ariaHidden:(\i)=!1,\.\.\.(\i)\}=\2,\i=\(\i=(\i)\.useRef\(null\),\{triggerRef:\9\.useCallback\(\i=>\{\i\.current=\i,null!=\4&&\(0,(\i)\.cZ\)\(\4,\i\)\},\[\4\]\),targetElementRef:\i\}\),\i=\9\.useId\(\),\{isVisible:\i,triggerProps:\i\}=function\(\i\)\{let\{targetElementRef:\i,shouldShow:\i=!0,delay:\i,onTooltipShow:\i,onTooltipHide:\i,forceOpen:\i=!1,overflowOnly:\i=!1,hideOnClick:\i=!0\}=\i,\{keyboardModeEnabled:\i\}=\9\.useContext\((\i)\.C\),.{0,300}?new (\i)\.Ep,.{0,400}?\(0,(\i)\.vq\)\(\i,HTMLElement\).{0,2800}?return\{tooltipId:\i,isVisible:\i,targetElementRef:\i\.targetElementRef,trigger:\i\?\?\i,describedById:\i\}\}/,
                replace: 'function $1($2){let{children:$3,targetElementRef:$4,asContainer:$5=!1,containerTag:$6="span",ariaHidden:$7=!1,shouldShow:_vcSS=!0,delay:_vcD,onTooltipShow:_vcOS,onTooltipHide:_vcOH,forceOpen:_vcFO=!1,overflowOnly:_vcOO=!1,hideOnClick:_vcHC=!0}=$2,_vcId=$9.useId(),{keyboardModeEnabled:_vcKM}=$9.useContext($11.C),[_vcH,_vcSH]=$9.useState(!1),_vcBox=$9.useRef(null),_st=_vcBox.current;if(null===_st){_st={el:{current:null},p:null,m:!1,N:$4,d:_vcD,os:_vcOS,oh:_vcOH,oo:_vcOO,hc:_vcHC,km:_vcKM,cr:null,br:null,ir:null,tr:null,st:null,mr:null,bmr:null,imr:null,sh:null,hi:null,vp:null};_st.tr=e=>{_st.el.current=e,null!=_st.N&&(0,$10.cZ)(_st.N,e)};_st.st=e=>{null==e?_st.tr(null):"function"==typeof e.getBoundingClientRect&&_st.tr(e)};_st.mr=e=>{(0,$10.cZ)(_st.cr,e),_st.st(e)};_st.bmr=e=>{(0,$10.cZ)(_st.br,e),_st.mr(e)};_st.imr=e=>{(0,$10.cZ)(_st.ir,e),_st.mr(e)};_st.sh=()=>{if(_st.m||_st.oo&&null==_st.el.current)return;if(_st.oo&&null!=_st.el.current){let _e=_st.el.current;if((0,$13.vq)(_e,HTMLElement)&&_e.offsetWidth>=_e.scrollWidth)return}let _dl=Vencord.Api.ContextMenu._getTooltipSweepDelay(_st.d);(_st.p??=new $12.Ep).start(_dl,()=>{_vcSH(!0),_st.os?.()},!1)};_st.hi=()=>{_st.p?.stop(),_vcSH(!1),_st.oh?.()};let _cl=()=>{_st.hc&&_st.hi()},_en=e=>{null==_st.el.current&&(_st.el.current=e.currentTarget),_st.m=!1,_st.sh()},_fo=e=>{_st.km&&(null==_st.el.current&&(_st.el.current=e.currentTarget),_st.m=!1,_st.sh())},_lv=()=>{Vencord.Api.ContextMenu._markTooltipLeave(),_st.p?.stop(),_st.hi()};_st.vp={onMouseEnter:_en,onMouseLeave:_lv,onFocus:_fo,onBlur:_st.hi,onContextMenu:_st.hi,onClick:_cl};_vcBox.current=_st}else{if(_st.N!==$4&&null!=_st.el.current&&null!=$4)(0,$10.cZ)($4,_st.el.current);_st.N=$4,_st.d=_vcD,_st.os=_vcOS,_st.oh=_vcOH,_st.oo=_vcOO,_st.hc=_vcHC,_st.km=_vcKM}$9.useEffect(()=>()=>{_st.p?.stop()},[]);let _vcVis=!1!==_vcSS&&(_vcH||_vcFO)&&null!=_st.el.current&&!_st.m;$9.useEffect(()=>{if(!_vcVis)return;let _doc=_st.el.current?.ownerDocument??document;function _kd(e){("Escape"===e.key||"Esc"===e.key)&&(_st.m=!0,_st.hi())}function _ck(){_st.hi()}return _doc.addEventListener("keydown",_kd),_doc.addEventListener("click",_ck),()=>{_doc.removeEventListener("keydown",_kd),_doc.removeEventListener("click",_ck)}},[_vcVis]);let _vcP=$7?void 0:_vcId,_vcTrig;if($5){let _vh=_st.vp,_o=$7?_vh:{..._vh,onFocus:(0,$10.cy)(_vh.onFocus,e=>{let _t=e.target;if(null!=_t){let _v=(0,$10.iO)(_t.getAttribute("aria-describedby")??void 0,_vcId);_t.setAttribute("aria-describedby",_v)}}),onBlur:(0,$10.cy)(_vh.onBlur,e=>{let _t=e.target;if(null!=_t){let _v=_t.getAttribute("aria-describedby");if(null!=_v){let _n=_v.split(" ").filter(x=>x!==_vcId);_n.length>0?_t.setAttribute("aria-describedby",_n.join(" ")):_t.removeAttribute("aria-describedby")}}})};_vcTrig=(0,$10.EE)({tag:$6,children:$3,triggerHandlers:_o,triggerRef:_st.tr})}else{let _el=$9.isValidElement($3)?$3:$9.createElement("span"),_pr=_el.props,_vh=_st.vp;_st.cr=_pr.ref,_st.br=_pr.buttonRef,_st.ir=_pr.innerRef;let _np={onMouseEnter:null!=_pr.onMouseEnter?(0,$10.cy)(_pr.onMouseEnter,_vh.onMouseEnter):_vh.onMouseEnter,onMouseLeave:null!=_pr.onMouseLeave?(0,$10.cy)(_pr.onMouseLeave,_vh.onMouseLeave):_vh.onMouseLeave,onFocus:null!=_pr.onFocus?(0,$10.cy)(_pr.onFocus,_vh.onFocus):_vh.onFocus,onBlur:null!=_pr.onBlur?(0,$10.cy)(_pr.onBlur,_vh.onBlur):_vh.onBlur,onContextMenu:null!=_pr.onContextMenu?(0,$10.cy)(_pr.onContextMenu,_vh.onContextMenu):_vh.onContextMenu,onClick:null!=_pr.onClick?(0,$10.cy)(_pr.onClick,_vh.onClick):_vh.onClick};null!=_vcP&&""!==_vcP&&(_np["aria-describedby"]=null==_pr["aria-describedby"]||""===_pr["aria-describedby"]?_vcP:(0,$10.iO)(_pr["aria-describedby"],_vcP)),"string"==typeof _el.type?_np.ref=_st.mr:"buttonRef"in _pr?(_np.buttonRef=_st.bmr,_np.ref=_st.mr):"innerRef"in _pr?(_np.innerRef=_st.imr,_np.ref=_st.mr):(_np.ref=_st.mr,"function"==typeof _el.type&&_el.type.prototype?.isReactComponent!=null&&(_np.innerRef=_st.mr)),_vcTrig=$9.cloneElement(_el,_np)}return{tooltipId:_vcId,isVisible:_vcVis,targetElementRef:_st.el,trigger:_vcTrig,describedById:_vcP}}',
            }
        },

        // Mana useTooltipTransition: skip 100ms spring exit animation when a tooltip closes within 80ms
        // of opening during a rapid sweep so ghost fade-outs never pile up in the portal container
        {
            find: /shouldShow:\i,onExitComplete:\i,onAnimationRest:\i/,
            replacement: {
                match: /(\{shouldShow:(\i),onExitComplete:\i,onAnimationRest:\i\}=\i,\{reducedMotion:\i\}=(\i)\.useContext\(\i\.\i\),.{0,90}?;)(return\(0,\i\.\i\)\(\2,\{keys:\i=>\i\?"tooltip":"empty",config:\i,)/,
                replace: "$1let _vcO=$3.useRef(0),_vcP=$3.useRef(!1);$2&&!_vcP.current&&(_vcO.current=performance.now()),_vcP.current=$2;$4immediate:!$2&&_vcO.current>0&&performance.now()-_vcO.current<80,",
            }
        },

        // Legacy VoidTooltip (664343):
        // 1. Lazily mount react-spring useTransition child (y) and Timeout (A.Ep) only once shown
        // 2. Resolve domElementRef before setState and drop flushSync so hover open/close runs in 1 batched commit
        // 3. Coalesce rapid sweeps (32ms when leaving another tooltip within 80ms) while keeping isolated hovers synchronous
        // 4. Skip 100ms spring exit animation when closing within 80ms of opening during a rapid sweep
        {
            find: "VoidTooltip cannot find DOM node",
            replacement: [
                {
                    match: /(function \i\(\i\)\{let\{isVisible:(\i),onAnimationRest:\i,targetElementRef:\i,\.\.\.\i\}=\i,\{reducedMotion:\i\}=(\i)\.useContext\(\i\.\i\);)(return\(0,\i\.\i\)\(\2,\{keys:\i=>\i\?"tooltip":"empty",config:\i,)/,
                    replace: "$1let _vcO=$3.useRef(0),_vcP=$3.useRef(!1);$2&&!_vcP.current&&(_vcO.current=performance.now()),_vcP.current=$2;$4immediate:!$2&&_vcO.current>0&&performance.now()-_vcO.current<80,",
                },
                {
                    match: /showTimeout=new (\i)\.Ep;/,
                    replace: "showTimeout=null;_vcST(){return this.showTimeout??=new $1.Ep}",
                },
                {
                    match: /this\.showTimeout\.stop\(\)/g,
                    replace: "this.showTimeout?.stop()",
                },
                {
                    match: /componentDidUpdate\((\i),(\i)\)\{let (\i)=this\.shouldShowTooltip\(this\.props,this\.state\);\3!==this\.shouldShowTooltip\(\1,\2\)&&\(\3\?this\.setDomElement\(\):this\.hasDomElement=!1\)\}/,
                    replace: "componentDidUpdate($1,$2){this._vcPending=void 0;let $3=this.shouldShowTooltip(this.props,this.state);$3!==this.shouldShowTooltip($1,$2)&&($3?!this.hasDomElement&&this.setDomElement():this.hasDomElement=!1)}",
                },
                {
                    match: /((\i)=this\.shouldShowTooltip\(this\.props,this\.state\)&&this\.hasDomElement,(\i)=null;)/,
                    replace: "$1if($2)this._vcSh=!0;else if(!this._vcSh)return null;",
                },
                {
                    match: /null!=(\i)\?this\.showTimeout\.start\(\1,\(\)=>this\.toggleShow\(!0\),!1\):this\.toggleShow\(!0\)/,
                    replace: "let _vcD=Vencord.Api.ContextMenu._getTooltipSweepDelay($1);null!=$1||_vcD>0?this._vcST().start(_vcD,()=>this.toggleShow(!0),!1):this.toggleShow(!0)",
                },
                {
                    match: /toggleShow\((\i)\)\{this\.state\.shouldShowTooltip!==\1&&\(\1\?this\.props\.onTooltipShow\?\.\(\):this\.props\.onTooltipHide\?\.\(\),\i\.flushSync\(\(\)=>\{this\.setState\(\{shouldShowTooltip:\1\}\)\}\)\)\}/,
                    replace: "toggleShow($1){let _vcP=void 0!==this._vcPending?this._vcPending:this.state.shouldShowTooltip;if(_vcP!==$1){this._vcPending=$1;$1?this.props.onTooltipShow?.():this.props.onTooltipHide?.();if($1&&!this.hasDomElement&&null!=this.props.text){let _vcE=null!=this.props.targetElementRef?this.props.targetElementRef.current:this.siblingDomRef.current?.previousElementSibling;if(_vcE&&1===_vcE.nodeType){this.domElementRef.current=_vcE;this.hasDomElement=!0}}else !$1&&!this.state.shouldShowTooltip&&(this.hasDomElement=!1);this.setState({shouldShowTooltip:$1},()=>{this._vcPending===$1&&(this._vcPending=void 0)})}}",
                },
                {
                    match: /handleMouseLeave=\(\)=>\{(\(\i\.\i\|\|\i\.\i\)&&!0===this\.props\.clickableOnMobile)\|\|this\.hide\(\)\}/,
                    replace: "handleMouseLeave=()=>{$1||(Vencord.Api.ContextMenu._markTooltipLeave(),this.hide())}",
                },
            ]
        },

        // Collapse FocusRing (559106) from 11 hooks + 5 effects to 4 hooks + 1 layout effect:
        // - Keep latest props and stable onBlur/onFocus handlers in a single ref (0 useCallback, 0 useMemo)
        // - Share frozen default options {className:undefined,offset:0}
        // - Only queue ring invalidation when ringsEnabled && visible
        // - Drop redundant {...w} prop spread before cloneElement and skip classnames() when unfocused
        {
            find: "FocusRing was given a focusTarget",
            replacement: {
                match: /(oP:(\i),vN:)function\((\i)\)\{let\{within:(\i)=!1,enabled:(\i)=!0,focused:(\i),offset:(\i)=0,focusTarget:(\i),ringTarget:(\i),ringClassName:(\i),focusClassName:(\i),focusWithinClassName:(\i),children:(\i)\}=\3;null!=\8&&(\i)\(null!=\9,"FocusRing was given a focusTarget but the required ringTarget was not provided\. A ringTarget is required to avoid ambiguity of where the ring will be applied\."\),null!=\6&&\14\(null!=\9,"FocusRing was given a controlled focused prop but no ringTarget to apply the ring to\. A ringTarget is required since it cannot be inferred through regular focus events\."\);let \i=(\i)\.useRef\(!1\),\[(\i),(\i)\]=\15\.useState\(!1\),(\i)=\15\.useContext\((\i)\),(\i)=\15\.Children\.only\(\13\),\{onBlur:\i,onFocus:\i,\.\.\.\i\}=\20\.props,\i=\15\.useMemo\(\(\)=>\(\{className:\10,offset:\7\}\),\[\10,\7\]\);(\i)\(\(\)=>\{\5&&\18\.invalidate\(\)\}\),\15\.useEffect\(\(\)=>\{\5\|\|\18\.hide\(\)\},\[\5,\18\]\),\15\.useEffect\(\(\)=>\(\)=>\{\i\.current&&\18\.hide\(\)\},\[\18\]\),\15\.useEffect\(\(\)=>\{let \i=null==\9\?void 0:\9\.current;null==\6\|\|null==\i\|\|\(\i\.current=\6,\6\?\18\.showElement\(\i,\i\):!1===\6&&\18\.hide\(\)\)\},\[\6,\i,\18,\9\]\),\21\(\(\)=>\{if\(null!=\6\)return;let \i=null==\8\?void 0:\8\.current,\i=null==\9\?void 0:\9\.current;if\(null!=\i&&null!=\i\)return \i\.addEventListener\("focusin",\i,!0\),\i\.addEventListener\("focusout",\i,!0\),(\(\)=>\{\i\.removeEventListener\("focusin",\i,!0\),\i\.removeEventListener\("focusout",\i,!0\)\});function \i\(\i\)\{if\(null!=\i\)\{if\(\i\.currentTarget===\i\.target\)\{\i\.current=!0,\18\.showElement\(\i,\i\);return\}\17\(!0\),\4&&\18\.showElement\(\i,\i\)\}\}function \i\(\)\{\18\.hide\(\),\i\.current=!1,\17\(!1\)\}\},\[\4,\i,\6,\18,\8,\9\]\);let \i=\15\.useCallback\(\i=>\{\18\.hide\(\),\i\.current=!1,\17\(!1\),null==\i\|\|\i\(\i\)\},\[\i,\18\]\),\i=\15\.useCallback\(\i=>\{let \i=null==\9\?void 0:\9\.current;\i\.currentTarget===\i\.target\?\(\i\.current=!0,\18\.showElement\(null!=\i\?\i:\i\.currentTarget,\i\)\):\(\17\(!0\),\4&&\18\.showElement\(null!=\i\?\i:\i\.currentTarget,\i\)\),null==\i\|\|\i\(\i\)\},\[\9,\4,\i,\18,\i\]\);return \5&&null==\8&&null==\6\?\15\.cloneElement\(\20,\{\.\.\.\i,className:(\i)\(\i\.className,\i\.current\?\11:void 0,\16\?\12:void 0\),onBlur:\i,onFocus:\i\}\):\20\}/,
                replace: '$1function($3){let{within:$4=!1,enabled:$5=!0,focused:$6,offset:$7=0,focusTarget:$8,ringTarget:$9,ringClassName:$10,focusClassName:$11,focusWithinClassName:$12,children:$13}=$3;null!=$8&&$14(null!=$9,"FocusRing was given a focusTarget but the required ringTarget was not provided. A ringTarget is required to avoid ambiguity of where the ring will be applied."),null!=$6&&$14(null!=$9,"FocusRing was given a controlled focused prop but no ringTarget to apply the ring to. A ringTarget is required since it cannot be inferred through regular focus events.");let $18=$15.useContext($19),[$16,$17]=$15.useState(!1),_vcR=$15.useRef(null),$20=$15.Children.only($13),_vcP=$20.props,_vcS=_vcR.current;if(null===_vcS){let _def=$2._vcDE||($2._vcDE=Object.freeze({className:void 0,offset:0}));_vcS={d:!1,n:$5,e:$4,i:$6,a:$8,s:$9,l:$10,r:$7,v:$18,b:_vcP.onBlur,x:_vcP.onFocus,E:void 0===$10&&0===$7?_def:{className:$10,offset:$7},S:ev=>{(_vcS.d||_vcS.v.visible)&&_vcS.v.hide(),_vcS.d=!1,$17(!1),null==_vcS.b||_vcS.b(ev)},T:ev=>{let _rt=null==_vcS.s?void 0:_vcS.s.current;ev.currentTarget===ev.target?(_vcS.d=!0,_vcS.v.showElement(null!=_rt?_rt:ev.currentTarget,_vcS.E)):($17(!0),_vcS.e&&_vcS.v.showElement(null!=_rt?_rt:ev.currentTarget,_vcS.E)),null==_vcS.x||_vcS.x(ev)}};_vcR.current=_vcS}else{_vcS.n=$5,_vcS.e=$4,_vcS.i=$6,_vcS.a=$8,_vcS.s=$9,_vcS.v=$18,_vcS.b=_vcP.onBlur,_vcS.x=_vcP.onFocus;if(_vcS.l!==$10||_vcS.r!==$7){_vcS.l=$10,_vcS.r=$7,_vcS.E=void 0===$10&&0===$7?($2._vcDE||($2._vcDE=Object.freeze({className:void 0,offset:0}))):{className:$10,offset:$7}}}if($5&&$2.ringsEnabled&&$18.visible){queueMicrotask(()=>{$2.ringsEnabled&&$18.visible&&$18.invalidate()})}$21(()=>{let _st=_vcR.current;if(!_st.n){_st.v.visible&&_st.v.hide();return}if(null!=_st.i){let _rt=null==_st.s?void 0:_st.s.current;null!=_rt&&(_st.d=_st.i,_st.i?_st.v.showElement(_rt,_st.E):!1===_st.i&&_st.v.hide());return()=>{_st.d&&_st.v.hide()}}if(null!=_st.a){let _ft=_st.a.current,_rt=null==_st.s?void 0:_st.s.current;if(null!=_ft&&null!=_rt){let _fi=ev=>{if(ev.currentTarget===ev.target){_st.d=!0,_st.v.showElement(_rt,_st.E);return}$17(!0),_st.e&&_st.v.showElement(_rt,_st.E)},_fo=()=>{(_st.d||_st.v.visible)&&_st.v.hide(),_st.d=!1,$17(!1)};return _ft.addEventListener("focusin",_fi,!0),_ft.addEventListener("focusout",_fo,!0),()=>{_ft.removeEventListener("focusin",_fi,!0),_ft.removeEventListener("focusout",_fo,!0),_st.d&&_st.v.hide()}}}return()=>{_st.d&&_st.v.hide()}},[$5,$6,$8,$9,$18]);if(!$5||null!=$8||null!=$6)return $20;if(!_vcS.d&&!$16){return"string"==typeof _vcP.className?$15.cloneElement($20,{onBlur:_vcS.S,onFocus:_vcS.T}):$15.cloneElement($20,{className:$23(_vcP.className),onBlur:_vcS.S,onFocus:_vcS.T})}return $15.cloneElement($20,{className:$23(_vcP.className,_vcS.d?$11:void 0,$16?$12:void 0),onBlur:_vcS.S,onFocus:_vcS.T})}',
            }
        },

        // Skip FocusLock initial focus/TreeWalker and focusin/focusout listeners when disable: true (e.g. ManaPopover context menus),
        // preventing redundant pre-paint focus() calls while keeping stack registration active so underlying modal locks pause cleanly
        {
            find: 'return"lock-"+',
            replacement: {
                match: /(var (\i)=\i\.disable,.+?\(0,\i\.useLayoutEffect\)\(function\(\)\{)(return \i\.add\((\i),function\(\i\)\{return \i\.current=\i\}\),function\(\)\{return \i\.remove\(\4\)\}\},\[)\4(\]\),\i\);\(0,\i\.useEffect\)\(function\(\)\{\2&&\(\i\.current=!1\)\},\[\2,\i\]\),\(0,\i\.useLayoutEffect\)\(function\(\)\{)(var \i=\i\.current;.+?removeEventListener\("focusout",\i,\{capture:!0\}\)\}\},\[)(\i,\i,\i,\i)(\]\))/,
                replace: "$1$3$4$5if($2)return;$6$7,$2$8",
            }
        },

        // Replace DisambiguatedEmojiContext's 1-entry _lastInstance cache with an 8-entry LRU Map
        // so cross-guild or null-guild queries don't evict the active guild and force a ~7-12ms full emoji rebuild on message right-click
        {
            find: "resetFrequentlyUsedReactionEmojis",
            replacement: {
                match: /static get\((\i)\)\{return void 0===\1&&\(\1=null\),\(null==(\i)\._lastInstance\|\|\2\._lastInstance\.guildId!==\1\)&&\(\2\._lastInstance=new \2\(\1\)\),\2\._lastInstance\}static reset\(\)\{\2\._lastInstance=null\}static resetFrequentlyUsed\(\)\{null!=\2\._lastInstance&&\(\2\._lastInstance\.frequentlyUsed=null\)\}static resetFrequentlyUsedReactionEmojis\(\)\{null!=\2\._lastInstance&&\(\2\._lastInstance\.frequentlyUsedReactionEmojis=null,\2\._lastInstance\.frequentlyUsedReactionNamesAndIds=null\)\}static clear\((\i)\)\{null!=\2\._lastInstance&&\2\._lastInstance\.guildId===\3&&\(\2\._lastInstance=null\)\}/,
                replace: "static get($1){void 0===$1&&($1=null);let _vcM=$2._vcCache||($2._vcCache=new Map),_vcI=_vcM.get($1);if(null!=_vcI){_vcM.delete($1);_vcM.set($1,_vcI)}else{_vcI=new $2($1);_vcM.set($1,_vcI);if(_vcM.size>8)_vcM.delete(_vcM.keys().next().value)}return $2._lastInstance=_vcI}static reset(){$2._lastInstance=null;$2._vcCache?.clear()}static resetFrequentlyUsed(){$2._vcCache?.forEach(_vcI=>{_vcI.frequentlyUsed=null});null!=$2._lastInstance&&($2._lastInstance.frequentlyUsed=null)}static resetFrequentlyUsedReactionEmojis(){$2._vcCache?.forEach(_vcI=>{_vcI.frequentlyUsedReactionEmojis=null;_vcI.frequentlyUsedReactionNamesAndIds=null});null!=$2._lastInstance&&($2._lastInstance.frequentlyUsedReactionEmojis=null,$2._lastInstance.frequentlyUsedReactionNamesAndIds=null)}static clear($3){$2._vcCache?.clear();null!=$2._lastInstance&&$2._lastInstance.guildId===$3&&($2._lastInstance=null)}",
            }
        },
    ],

    start() {
        Vencord.Api.ContextMenu._initDevtoolsCommitDefer();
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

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
            find: "MESSAGE_POPOUT_MENU_OPENED_DESKTOP,{message_id:",
            replacement: {
                match: /(\i\.default\.track\(\i\.HAw\.MESSAGE_POPOUT_MENU_OPENED_DESKTOP,\{message_id:\i,channel:\i,location:"right_click"\}\)),(\i)\(\{contextMenu:!0\}\),(\(0,\i\.\i\)\((\i),async\(\)=>\{let\{default:(\i)\}=await Promise\.all\(\[[^\]]+\]\)\.then\((\i)\.bind\(\6,(\d+)\)\);return (\i)=>(.+?)\},\{onClose:\(\)=>\2\(\{contextMenu:!1\}\),context:(\i)\}\))/,
                replace: "(()=>{let _vcLoaded=$6.c[$7]?.exports?.default;if(_vcLoaded){$4.preventDefault();$4.stopPropagation();let _vcEv={preventDefault(){},stopPropagation(){},currentTarget:$4.currentTarget,target:$4.target,pageX:$4.pageX,pageY:$4.pageY,nativeEvent:$4.nativeEvent};let _vcClosed=!1;queueMicrotask(()=>{Vencord.Webpack.Common.ContextMenuApi.openContextMenu(_vcEv,$8=>{let $5=_vcLoaded;return $9},{onClose:()=>{_vcClosed=!0,$2({contextMenu:!1})},context:$10});setTimeout(()=>{$1;_vcClosed||$2({contextMenu:!0})},16)})}else{$1;$2({contextMenu:!0});$3}})()",
            }
        },

        // Supply overrideTargetRect or DOM reference via initial useFloating elements to avoid redundant synchronous setReference re-render
        {
            find: "data-popover-layer",
            replacement: {
                match: /(\{refs:(\i),floatingStyles:\i,placement:\i,middlewareData:\i,update:\i,context:(\i)\}=\(0,\i\.\i\)\(\{)(nodeId:\i,placement:\i,open:\i,onOpenChange:\i,strategy:\i,middleware:\i,whileElementsMounted:.{0,180}?:void 0)(\}\);)(\i)\.useLayoutEffect\(\(\)=>\{null!=(\i)\?\2\.setPositionReference\(\{getBoundingClientRect:\(\)=>\7\}\):null!=(\i)&&\2\.setReference\(\8\)/,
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

        // Mana Tooltip: pass active ref to useTargetElementRef and track exit-animation persistence in a ref
        // instead of useState + useEffect (eliminates a redundant React commit on every tooltip open)
        {
            find: /__unsupportedReactNodeAsText:\i,asContainer:\i=!1/,
            replacement: [
                {
                    match: /(\{targetElement:\i,setTargetElementRef:\i\}=\(0,\i\.\i\)\((\i),(\i))(\),\{tooltipId:\i,isVisible:(\i),targetElementRef:\i,trigger:\i\}=\(0,\i\.\i\)\(\{children:\i,targetElementRef:\i,asContainer:\i,containerTag:\i,ariaHidden:\i,\.\.\.(\i)\}\)),\[(\i),(\i)\]=(\i)\.useState\(!1\),/,
                    replace: "_vcAct=$9.useRef(!!$6.forceOpen),$1,_vcAct$4,_vcSetAct=(_vcAct.current=$5||!!$6.forceOpen),_vcM=$9.useRef(!1),",
                },
                {
                    match: /(\i)=(\i)\|\|(\i);(\i)\.useEffect\(\(\)=>\{\2&&(\i)\?(\i)\(!0\):\5\|\|\6\(!1\)\},\[\2,\5\]\);let (\i)=\4\.useCallback\(\(\)=>\{\6\(!1\)\},\[\]\),/,
                    replace: "$3=($2&&$5?(_vcM.current=!0):$5||(_vcM.current=!1),_vcM.current),$1=$2||$3;let $7=$4.useCallback(()=>{_vcM.current=!1},[]),",
                },
            ]
        },

        // Mana RichTooltip: pass active ref to useTargetElementRef so closed mounts skip setState
        {
            find: "isRichTooltip:!0,richTooltipPadding:",
            replacement: {
                match: /(\{targetElement:\i,setTargetElementRef:\i\}=\(0,\i\.\i\)\(\i,\i)(\),\{tooltipId:\i,isVisible:(\i),targetElementRef:\i,trigger:\i\}=\(0,\i\.\i\)\(\{children:\i,targetElementRef:\i,asContainer:\i,containerTag:\i,ariaHidden:\i,\.\.\.(\i)\}\))(?=.{0,80}!(\i)\.isValidElement\()/,
                replace: "_vcAct=$5.useRef(!!$4.forceOpen),$1,_vcAct$2,_vcSetAct=(_vcAct.current=$3||!!$4.forceOpen)",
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

        // Mana useTooltipTrigger: coalesce rapid cursor sweeps across adjacent icons/buttons (32ms when
        // leaving another tooltip within 80ms) while keeping isolated single hovers at 0ms
        {
            find: /overflowOnly:\i=!1,hideOnClick:\i=!0/,
            replacement: [
                {
                    match: /(let \i=)(\i)\?\?0(,\i=\i\.current;null!=\i&&\i\.start\(\i,\(\)=>\{\i\(!0\),\i\?\.\(\)\},!1\))/,
                    replace: "$1Vencord.Api.ContextMenu._getTooltipSweepDelay($2)$3",
                },
                {
                    match: /(\i=\i\.useCallback\(\(\)=>\{)(\i\.current\?\.stop\(\),\i\(\)\},\[\i\]\),\i=\i\.useMemo\(\(\)=>\(\{onMouseEnter:\i,onMouseLeave:\i,)/,
                    replace: "$1Vencord.Api.ContextMenu._markTooltipLeave(),$2",
                },
            ]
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

        // Legacy VoidTooltip:
        // 1. Resolve domElementRef before setState and drop flushSync so hover open/close runs in 1 batched commit
        // 2. Coalesce rapid sweeps (32ms when leaving another tooltip within 80ms) while keeping isolated hovers synchronous
        // 3. Skip 100ms spring exit animation when closing within 80ms of opening during a rapid sweep
        {
            find: "VoidTooltip cannot find DOM node",
            replacement: [
                {
                    match: /(function \i\(\i\)\{let\{isVisible:(\i),onAnimationRest:\i,targetElementRef:\i,\.\.\.\i\}=\i,\{reducedMotion:\i\}=(\i)\.useContext\(\i\.\i\);)(return\(0,\i\.\i\)\(\2,\{keys:\i=>\i\?"tooltip":"empty",config:\i,)/,
                    replace: "$1let _vcO=$3.useRef(0),_vcP=$3.useRef(!1);$2&&!_vcP.current&&(_vcO.current=performance.now()),_vcP.current=$2;$4immediate:!$2&&_vcO.current>0&&performance.now()-_vcO.current<80,",
                },
                {
                    match: /componentDidUpdate\((\i),(\i)\)\{let (\i)=this\.shouldShowTooltip\(this\.props,this\.state\);\3!==this\.shouldShowTooltip\(\1,\2\)&&\(\3\?this\.setDomElement\(\):this\.hasDomElement=!1\)\}/,
                    replace: "componentDidUpdate($1,$2){this._vcPending=void 0;let $3=this.shouldShowTooltip(this.props,this.state);$3!==this.shouldShowTooltip($1,$2)&&($3?!this.hasDomElement&&this.setDomElement():this.hasDomElement=!1)}",
                },
                {
                    match: /null!=(\i)\?this\.showTimeout\.start\(\1,\(\)=>this\.toggleShow\(!0\),!1\):this\.toggleShow\(!0\)/,
                    replace: "let _vcD=Vencord.Api.ContextMenu._getTooltipSweepDelay($1);null!=$1||_vcD>0?this.showTimeout.start(_vcD,()=>this.toggleShow(!0),!1):this.toggleShow(!0)",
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

        // Skip FocusRing useLayoutEffect invalidations when rings are disabled or no focus ring is visible,
        // preventing dozens of SyncLane setState({}) calls on every context menu open
        {
            find: "FocusRing was given a focusTarget",
            replacement: {
                match: /(oP:(\i),vN:function\(.+?(\i)\(\(\)=>\{(\i)&&)(\i)(\.invalidate\(\)\}\))/,
                replace: "$1$2.ringsEnabled&&$5.visible&&$5$6",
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

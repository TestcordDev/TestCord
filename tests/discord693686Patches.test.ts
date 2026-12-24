/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import ts from "typescript";

import { runtimeHashMessageKey } from "../src/utils/intlHash";
import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";
import type { Patch } from "../src/utils/types";

function getPatch(file: string, marker: string, alternativeFormatting = true): Patch {
    const content = readFileSync(new URL(`../src/plugins/${file}`, import.meta.url), "utf8");
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const plugin = source.statements.find(ts.isExportAssignment)?.expression;
    assert.ok(plugin && ts.isCallExpression(plugin));
    const [definition] = plugin.arguments;
    assert.ok(ts.isObjectLiteralExpression(definition));
    const patches = definition.properties.find(property => property.name?.getText(source) === "patches");
    assert.ok(patches && ts.isPropertyAssignment(patches) && ts.isArrayLiteralExpression(patches.initializer));
    const patch = patches.initializer.elements.find(element => element.getText(source).includes(marker));
    assert.ok(patch);
    return vm.runInNewContext(`(${patch.getText(source)})`, { settings: { store: { alternativeFormatting } } });
}

function matchesModule(patch: Patch, source: string) {
    const find = canonicalizeMatch(patch.find);
    return typeof find === "string" ? source.includes(find) : find.test(source);
}

function applyPatch(patch: Patch, source: string) {
    assert.ok(matchesModule(patch, source), String(patch.find));
    for (const replacement of [patch.replacement].flat()) {
        if (replacement.predicate && !replacement.predicate()) continue;
        const match = canonicalizeMatch(replacement.match);
        const replace = canonicalizeReplace(replacement.replace, "plugin");
        assert.ok(typeof match !== "string" && typeof replace === "string");
        assert.equal([...source.matchAll(new RegExp(match.source, "g"))].length, 1, String(match));
        source = source.replace(match, replace);
    }
    return source;
}

test("RelationshipNotifier forwards both removal callback signatures", () => {
    const patch = getPatch("relationshipNotifier/index.ts", "$self.removeFriend(");
    for (const params of ["e,t,n", "e,t,n,i"]) {
        const args = params.split(",");
        const source = `({removeRelationship:(${params})=>native(${params})})`;
        const calls: string[] = [];
        const actions = vm.runInNewContext(applyPatch(patch, source), {
            plugin: { removeFriend: (id: string) => calls.push(id) },
            native: (...values: string[]) => values,
        });
        assert.deepEqual(actions.removeRelationship(...args), args);
        assert.deepEqual(calls, [args[0]]);
    }
});

test("TypingTweaks keeps the render props in scope for the nested typing formatter", () => {
    const several = "SEVERAL_USERS_TYPING_STRONG";
    const multiple = "MULTIPLE_USERS_TYPING_STRONG";
    const silentTyping = getPatch("silentTyping/index.tsx", "$self.shouldHideChatBarTypingIndicators()");
    const format = (key: string) => `J.intl.format(J.t${canonicalizeMatch(`#{intl::${key}}`)},{})`;
    const users = ["a", "b", "c", "d", "e"];
    for (const body of [
        `let D=function(e,t){return e.length>3?${format(several)}:""}(n,null);`,
        `let D="";n.length>3&&(D=${format(several)});`
    ]) {
        const source = `(function(p){function eS(e){let{activityInviteEducationActivity:t,isFocused:s,typingUsers:n,customTypingIndicator:r,className:u,channel:o,isThreadCreation:d}=e;${body}let M=n.length<=3?${format(multiple)}:D;return {"stop-animation":!0,ref:n,children:[{"aria-hidden":!0,children:M}]}}function ex(e){let{channel:g,isThreadCreation:A=!1,...p}=e,h=p.names;return eS({...p,channel:g,typingUsers:A?[]:h,})}return ex(p)})`;
        for (const alternative of [true, false]) {
            const patch = getPatch("typingTweaks/index.tsx", several, alternative);
            for (const fixture of [source, applyPatch(silentTyping, source)]) {
                let hide = false;
                const render = vm.runInNewContext(applyPatch(patch, fixture), {
                    J: { intl: { format: (text: string) => text }, t: { [runtimeHashMessageKey(several)]: "several", [runtimeHashMessageKey(multiple)]: "multiple" } },
                    plugin: {
                        useTypingUsers: () => users,
                        renderTypingUsers: ({ children }: { children: string; }) => children,
                        buildSeveralUsers: ({ users, count, guildId }: { users: string[]; count: number; guildId: string; }) => `${users[0]} + ${count} in ${guildId}`,
                        shouldHideChatBarTypingIndicators: () => hide,
                    },
                });
                const channel = { guild_id: "guild" };
                assert.equal(render({ channel, names: users }).children[0].children, alternative ? "a + 3 in guild" : "several");
                assert.equal(render({ channel, names: users.slice(0, 3) }).children[0].children, "multiple");
                hide = true;
                if (fixture !== source) assert.equal(render({ channel, names: users }).children.length, 0);
            }
        }
    }
});

test("Message context menu and hover patches skip the expanding-buttons module", () => {
    const contextMenu = getPatch("_api/contextMenu.ts", "_vcLoaded");
    const hover = getPatch("_core/hoverPerformance.ts", "_vcLML");
    const popover = 'function e(){a.default.track(b.HAw.MESSAGE_POPOUT_MENU_OPENED_DESKTOP,{message_id:n.id,channel:n.channel_id,location:"expanding_buttons"});const{handleMouseEnter:k,handleMouseLeave:L,hasHovered:P,isHovered:O}=(0,t.yp)({groupId:f,message:n,defaultValue:N})}';
    assert.equal(matchesModule(contextMenu, popover), false);
    assert.equal(matchesModule(hover, popover), false);

    const menuHook = 'function U(e){v.A.track(p.S.MESSAGE_POPOUT_MENU_OPENED_DESKTOP,{location:"right_click",channel:d,message_id:u}),s({contextMenu:!0}),(0,a.L3)(e,async()=>{let{default:t}=await Promise.all([n.e(1),n.e(2)]).then(n.bind(n,3));return e=>(0,j.jsx)(t,{...e})},{onClose:()=>s({contextMenu:!1}),context:g})}';
    const hoverHook = 'function F(e){let{groupId:t,message:n,defaultValue:i}=e,s=n.author.id,r=`${t}:${s}`,a=l.useRef(i),[o,d]=l.useState(i);a.current=o||a.current;let c=l.useCallback(()=>{(0,x.f)(),o||(C.A.dispatchKeyed(p.S.ANIMATE_CHAT_AVATAR,r,!0),d(!0))},[o,r]),u=l.useCallback(()=>{C.A.dispatchKeyed(p.S.ANIMATE_CHAT_AVATAR,r,!1),d(!1)},[r]);return{hasHovered:a.current,isHovered:o,handleMouseEnter:c,handleMouseLeave:u}}';
    const patched = applyPatch(hover, applyPatch(contextMenu, `${menuHook}${hoverHook}`));
    assert.doesNotThrow(() => new vm.Script(patched));
});

test("SilentTyping context menu labels explicitly indicate hiding indicators and slash command handles chat-bar-indicators", () => {
    const source = readFileSync(new URL("../src/plugins/silentTyping/index.tsx", import.meta.url), "utf8");
    assert.match(source, /id="vc-silent-typing-chat-bar-indicators"\s+label="Hide Chat Bar Indicators"\s+checked=\{hideChatBoxTypingIndicators\}/);
    assert.match(source, /id="vc-silent-typing-members-list-indicators"\s+label="Hide Members List Indicators"\s+checked=\{hideMembersListTypingIndicators\}/);
    assert.match(source, /id="vc-silent-typing-dm-list-indicators"\s+label="Hide DM List Indicators"\s+checked=\{hideDmListTypingIndicators\}/);
    assert.match(source, /findOption\(args,\s*"chat-bar-indicators"\)/);
    assert.match(source, /settings\.store\.hideChatBoxTypingIndicators\s*=\s*hideChatBoxTypingIndicators/);
    assert.match(source, /if\s*\(locationId\)\s*\{\s*updated\s*=\s*true;\s*toggleLocation\(locationId,/);
});

test("WPMTracker positions its badge on the right side and offsets for slowmode", () => {
    const source = readFileSync(new URL("../src/testcordplugins/WPMTracker/index.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(source, /badge\.style\.left\s*=/);
    assert.match(source, /badge\.style\.right\s*=\s*`\$\{BASE_RIGHT_OFFSET_PX\}px`/);
    assert.match(source, /findCssClassesLazy\("cooldownWrapper",\s*"cooldownText"\)/);
    assert.match(source, /computeRightOffset\(badge\.parentElement\)/);
});

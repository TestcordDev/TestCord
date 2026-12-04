/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), "utf8");

function patch(path: string, marker: string, last = false) {
    const text = source(path);
    const at = last ? text.lastIndexOf(marker) : text.indexOf(marker);
    assert.ok(at >= 0);
    const literal = text.slice(at, at + 2500).match(/\bmatch:\s*(\/(?:\\.|[^/])+\/[a-z]*)/)?.[1];
    assert.ok(literal);
    const pattern = Function(`return ${literal.replaceAll("\\i", "[A-Za-z_$][\\w$]*")}`)() as RegExp;
    const replace = text.slice(at, at + 2500).match(/\breplace:\s*"([^"]+)"/)?.[1];
    assert.ok(replace);
    return { pattern, replace };
}

test("ServerListAPI captures the real guildless item export", () => {
    const api = source("src/plugins/_api/serverList.ts");
    assert.ok(api.includes('find: \'="DOWNLOAD_APPS"\''));
    const exportPatch = patch("src/plugins/_api/serverList.ts", "DOWNLOAD_APPS");
    const bindingPatch = patch("src/plugins/_api/serverList.ts", "match: /(?<=let )");
    const fixture = '656232(e,t,n){n.d(t,{A:()=>i4});var x=1;let tY=function(e){let{ref:t,...n}=e,{id:a,tooltip:_,lowerBadgeSize:f};return n},tK="DOWNLOAD_APPS",';
    const patched = fixture.replace(exportPatch.pattern, exportPatch.replace).replace(bindingPatch.pattern, bindingPatch.replace);
    assert.ok(patched.includes("GuildlessServerListItemComponent:()=>vcGuildlessServerListItem"));
    assert.ok(patched.includes("let vcGuildlessServerListItem,tY=vcGuildlessServerListItem=function"));
});

test("Questify subscribes before returning the quest tile provider", () => {
    const { pattern, replace } = patch("src/equicordplugins/questify/index.tsx", "questNameHeadingId", true);
    const fixture = 'return(0,s.jsx)(G.f.Provider,{value:y,children:(0,s.jsxs)("article",{id:eJ(t.id,l),ref:e=>{}})})';
    assert.equal(fixture.replace(pattern, replace), `void $self.useQuestRerender();${fixture}`);
    assert.doesNotMatch(fixture.replace(".Provider,", ".ProviderContainer,"), pattern);
});

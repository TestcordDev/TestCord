/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { transformSync } from "esbuild";

import { canonicalizeMatch, canonicalizeReplace } from "../src/utils/patches";

const pluginSource = transformSync(readFileSync(new URL("../src/plugins/customIdle/index.ts", import.meta.url), "utf8")
    .replace(/^import .*;?\r?\n/gm, "")
    .replace(/^export (?=(?:async )?(?:function|const|let|var|type|interface)\b)/gm, "")
    .replace(/^export default /m, "globalThis.plugin = "), { loader: "ts" }).code;

const accountPopout = 'function iA(e){let{status:t,currentStatus:n}=e;return{action:()=>{(0,iu.A)({nextStatus:t,prevStatus:n})}}}function ig(e){let N=(0,c.bG)([nB.A],()=>nB.A.getStatus(e.id)),C=ih(nL.CY.useSetting());return{action:"PRESS_SET_STATUS",iconStatus:N,select:t=>iA({status:t,currentStatus:N}).action()}}';

type Notice = {
    message: string;
    buttonText: string;
    callback: (event: { dismiss(): void; }) => void;
};

function harness(activeNotice?: Notice) {
    let idle = true;
    let status = "online";
    const SelfPresenceStore = { getStatus: () => idle && status === "online" ? "idle" : status };
    const sandbox = {
        IS_WEB: true,
        IS_DISCORD_DESKTOP: false,
        IS_VESKTOP: false,
        IS_EQUIBOP: false,
        definePlugin: (plugin: unknown) => plugin,
        definePluginSettings: () => ({ store: { remainInIdle: true } }),
        makeRange: () => [],
        OptionType: {},
        Devs: {},
        currentNotice: activeNotice,
        noticesQueue: [] as Notice[],
        popNotice: () => {
            sandbox.currentNotice = sandbox.noticesQueue.shift();
        },
        showNotice(options: NoticeOptions) {
            const notice: Notice = {
                ...options,
                callback: ({ dismiss }) => options.callback({ dismiss })
            };
            if (sandbox.currentNotice) sandbox.noticesQueue.push(notice);
            else sandbox.currentNotice = notice;
        },
        FluxDispatcher: { dispatch: (action: { idle: boolean; }) => { idle = action.idle; } },
        IdleStore: { isIdle: () => idle },
        SelfPresenceStore,
        useStateFromStores: (stores: unknown[], read: () => string) => {
            assert.equal(stores[0], SelfPresenceStore);
            return read();
        },
        iu: { A: ({ nextStatus }: { nextStatus: string; }) => { status = nextStatus; } },
        c: { bG: (_stores: unknown[], read: () => string) => read() },
        nB: { A: { getStatus: () => status } },
        nL: { CY: { useSetting: () => null } },
        ih: () => null
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(pluginSource, context);
    const plugin = context.plugin as {
        patches: Array<{ find: string; replacement: Array<{ match: RegExp; replace: string; }>; }>;
        handleOnline(): void;
    };
    const patch = plugin.patches.find(({ find }) => accountPopout.includes(find));
    const source = patch?.replacement.reduce((source, { match, replace }) => {
        const pattern = canonicalizeMatch(match);
        assert.equal([...source.matchAll(new RegExp(pattern.source, "g"))].length, 1);
        return source.replace(pattern, canonicalizeReplace(replace, "plugin"));
    }, accountPopout) ?? accountPopout;
    const popout = vm.runInContext(`${source}; () => ig({id:"self"})`, context) as () => { iconStatus: string; select(status: string): void; };
    return { sandbox, plugin, popout, isIdle: () => idle, status: () => SelfPresenceStore.getStatus() };
}

test("selecting Online clears the auto-idle hold and dismisses its notice", () => {
    const { plugin, sandbox, popout, status } = harness();
    plugin.handleOnline();
    assert.equal(sandbox.currentNotice?.buttonText, "Exit idle");
    assert.equal(popout().iconStatus, "idle");
    popout().select("online");
    assert.equal(status(), "online");
    assert.equal(popout().iconStatus, "online");
    assert.equal(sandbox.currentNotice, undefined);
});

test("selecting Online removes the queued idle notice without dismissing another notice", () => {
    const unrelatedNotice: Notice = { message: "Unrelated", buttonText: "OK", callback: () => {} };
    const { plugin, sandbox, popout } = harness(unrelatedNotice);
    plugin.handleOnline();
    assert.equal(sandbox.noticesQueue.length, 1);
    popout().select("online");
    assert.equal(sandbox.noticesQueue.length, 0);
    assert.equal(sandbox.currentNotice, unrelatedNotice);
});

test("other status selections still use the native handler, and Exit idle still works", () => {
    const { plugin, sandbox, popout, status, isIdle } = harness();
    for (const choice of ["idle", "dnd", "invisible"]) {
        popout().select(choice);
        assert.equal(status(), choice);
        assert.equal(isIdle(), true);
    }
    plugin.handleOnline();
    sandbox.currentNotice?.callback({ dismiss: () => sandbox.popNotice() });
    assert.equal(isIdle(), false);
    assert.equal(status(), "invisible");
});

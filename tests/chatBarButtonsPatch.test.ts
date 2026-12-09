import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import { canonicalizeMatch, wrapFactorySource } from "../src/utils/patches.ts";
import type { Patch, PatchReplacement } from "../src/utils/types.ts";

test("the first matching factory is the composer, not expression picker search", () => {
    const source = readFileSync(new URL("../src/plugins/_api/chatButtons.ts", import.meta.url), "utf8");
    const { code } = transformSync(source, { loader: "ts", format: "cjs" });
    const module = { exports: { default: { patches: [] as Patch[] } } };
    runInNewContext(code, {
        module,
        require(name: string) {
            if (name === "@utils/types") return (value: object) => value;
            if (name === "@utils/constants") return { Devs: { Ven: {} } };
            throw new Error(`Unexpected import: ${name}`);
        }
    });

    // Minimized Canary build 689875 factories, in the order that caused the failure.
    const picker = '201087(e,t,n){t.search=tW=>tW.indexOf("sticker")}';
    const composer = '12764(e,t,n){const l=n(1),$={Uo:"buttons"};t.render=function(e){const K=[];"ChannelTextAreaButtons";return(K.push((0,l.jsx)("button",{},"sticker")),K.push((0,l.jsx)("button",{},"submit")),0===K.length)?null:(0,l.jsx)("div",{className:$.Uo,children:K})}}';
    const [patch] = module.exports.default.patches;
    const find = canonicalizeMatch(patch.find);
    const target = [picker, composer].find(factory => typeof find === "string" ? factory.includes(find) : find.test(factory));
    assert.equal(target, composer, "the expression picker must not consume the chat-input patch");

    let patched = wrapFactorySource(composer);
    for (const { match, replace } of patch.replacement as PatchReplacement[]) {
        const next = patched.replace(canonicalizeMatch(match) as RegExp, replace as string);
        assert.notEqual(next, patched, `replacement did not apply: ${match}`);
        patched = next;
    }

    const props = { disabled: false };
    const exports = { render: (_props: typeof props): unknown => null };
    const factory = runInNewContext(patched, {
        Vencord: { Api: { ChatButtons: {
            _injectButtons(buttons: unknown[], received: typeof props) {
                assert.equal(received, props);
                buttons.unshift("plugin button");
            },
            _wrapButtons: (buttons: unknown[]) => Array.from(buttons, button => button)
        } } }
    });
    factory({}, exports, () => ({ jsx: (tag: string, props: object, key?: string) => key ?? { tag, ...props } }));
    assert.deepEqual(exports.render(props), { tag: "div", className: "buttons", children: ["plugin button", "sticker", "submit"] });
});

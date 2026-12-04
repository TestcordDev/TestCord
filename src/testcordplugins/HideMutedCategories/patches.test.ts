/**
 * Offline check for the ChannelListStore patch: apply this plugin's model patch to a
 * compact fixture shaped like Discord's minified channel model, then assert the injected
 * hook hides an ordinary row in a muted category while keeping selected/mentioned rows.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import esbuild from "esbuild";
import ts from "typescript";

import { filterMutedCategoryRows, RENDER_LEVEL } from "./model";

const PLUGIN_FILE = new URL("./index.tsx", import.meta.url);

function pluginPatches() {
    const source = ts.createSourceFile("index.tsx", readFileSync(PLUGIN_FILE, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let patchesProp: ts.ObjectLiteralElementLike | undefined;
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(source) === "definePlugin") {
            const [arg] = node.arguments;
            if (arg && ts.isObjectLiteralExpression(arg)) patchesProp = arg.properties.find(p => p.name?.getText(source) === "patches");
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    assert.ok(patchesProp, "patches property missing");

    const code = esbuild.transformSync(`module.exports = {${patchesProp.getText(source)}};`, { loader: "tsx", format: "cjs" }).code;
    const sandbox = { module: { exports: {} as any }, exports: {} };
    vm.runInNewContext(code, sandbox);
    return sandbox.module.exports.patches as { find: string; replacement: any[]; }[];
}

const canonicalize = (source: string) => source.replaceAll(/(\\*)\\i/g, (m, esc: string) => esc.length % 2 === 0 ? `${esc}(?:[A-Za-z_$][\\w$]*)` : m.slice(1));

/** Minimal stand-in for Discord's channel model factory. */
function fixture() {
    return `291513(e,t,n){"use strict";let ee="placeholder-channel-id";class es{constructor(e){this.guild=e}guild;isMuted=!1;channels={};shownChannelIds=null;getRows(){let e=this.getShownChannelIds();return 0===e.length&&this.shouldShowEmptyCategory()?[ee]:e}shouldShowEmptyCategory(){return!1}getShownChannelIds(){return null==this.shownChannelIds&&(this.shownChannelIds=Object.values(this.channels).filter(e=>4===e.renderLevel).map(e=>e.id)),this.shownChannelIds}}class eE{category;record;id;renderLevel=1;constructor(e,t,n){this.category=e,this.record=t,this.id=t.id;let{renderLevel:i,threadIds:r}=this.computeState(n);this.renderLevel=i,this.threadIds=r}updateChannel(e,t){let n=!1;null!=e&&e!==this.record&&(this.record=e,n=!0);let i=this.computeState(t);return i.renderLevel===this.renderLevel||(this.renderLevel=i.renderLevel,n=!0),n}computeState(e){return{renderLevel:4,threadIds:[]}}}return{es,eE}}`;
}

function patchModel(source: string, patch: { find: string; replacement: any[]; }) {
    let out = source;
    assert.ok(out.includes(patch.find), `find anchor missing: ${patch.find}`);
    for (const rep of [patch.replacement].flat()) {
        const re = new RegExp(canonicalize(rep.match.source), rep.match.flags);
        const hits = [...out.matchAll(new RegExp(re.source, "g"))].length;
        assert.equal(hits, 1, `${rep.match} should match once`);
        const replace = typeof rep.replace === "function" ? rep.replace : rep.replace.replaceAll("$self", "Vencord.Plugins.plugins.HideMutedCategories");
        out = out.replace(re, replace);
    }
    return out;
}

function loadModel(patched: string, mentions: Record<string, number>) {
    const Vencord = {
        Plugins: {
            plugins: {
                HideMutedCategories: {
                    filterRenderLevel(renderLevel: number, category: any, record: { id: string; }, state: any) {
                        return filterMutedCategoryRows([{ id: record.id, renderLevel, mentionCount: mentions[record.id] ?? 0 }], {
                            hideMutedChannels: category.guild.hideMutedChannels === true,
                            categoryMuted: category.isMuted === true,
                            selectedChannelId: state?.selectedChannel?.id,
                            selectedVoiceChannelId: state?.selectedVoiceChannelId,
                        }).rows[0].renderLevel;
                    },
                },
            },
        },
    };
    const factory = vm.runInNewContext(`(0,function${patched.slice(patched.indexOf("("))})`, { Vencord });
    return factory({}, {}, {}) as { es: new (guild: any) => any; eE: new (category: any, record: any, state: any) => any; };
}

test("model patch hides ordinary rows in a muted category, keeps selected and mentioned rows", () => {
    const [modelPatch] = pluginPatches();
    const { es, eE } = loadModel(patchModel(fixture(), modelPatch), { mentioned: 2 });

    const guild = { hideMutedChannels: true, mutedChannelIds: new Set(["cat"]) };
    const category = new es(guild);
    category.isMuted = true;

    const build = (id: string) => new eE(category, { id, parent_id: "cat" }, { selectedChannel: { id: "selected" } });
    category.channels = { ordinary: build("ordinary"), selected: build("selected"), mentioned: build("mentioned") };
    for (const channel of Object.values<any>(category.channels)) channel.computeState = () => ({ renderLevel: RENDER_LEVEL.SHOW, threadIds: [] });

    // Recompute through updateChannel so the second (recompute) hook is exercised too.
    for (const channel of Object.values<any>(category.channels)) channel.updateChannel(channel.record, { selectedChannel: { id: "selected" } });

    assert.deepEqual([...category.getShownChannelIds()], ["selected", "mentioned"]);
    assert.equal(category.channels.ordinary.renderLevel, RENDER_LEVEL.CAN_NOT_SHOW);
});

test("model patch leaves rows alone when muted channels are not hidden", () => {
    const [modelPatch] = pluginPatches();
    const { es, eE } = loadModel(patchModel(fixture(), modelPatch), {});
    const category = new es({ hideMutedChannels: false, mutedChannelIds: new Set(["cat"]) });
    category.isMuted = true;

    const channel = new eE(category, { id: "ordinary", parent_id: "cat" }, {});
    assert.equal(channel.renderLevel, RENDER_LEVEL.SHOW);
});

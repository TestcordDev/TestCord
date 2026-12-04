// Run: node src/userplugins/EnrichedHeader/layout.test.mjs (bundles layout.ts with esbuild)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(mkdtempSync(join(tmpdir(), "enriched-")), "layout.mjs");
execFileSync("node_modules/.bin/esbuild", ["src/testcordplugins/EnrichedHeader/layout.ts", "--format=esm", "--outfile=" + out]);
const { classifyHeaderMode, createHeaderLayoutRegistry } = await import(out);

assert.equal(classifyHeaderMode({ channelId: "1", path: "/channels/1/2" }), "channel");
assert.equal(classifyHeaderMode({ channelId: null, path: "@@settings" }), "virtual");
assert.equal(classifyHeaderMode({ channelId: null, path: "/store" }), "route");
assert.equal(classifyHeaderMode({ channelId: null, path: "/foo" }), "unknown");

const reg = createHeaderLayoutRegistry();
const ctx = { active: true, guildId: "g", channelId: "c", path: "/channels/g/c", mode: "channel" };
reg.setContext(ctx);

let rendered = 0;
const el = () => { rendered++; return { dataset: {} }; };
const a = reg.registerItem({ id: "a:one", zone: "title", priority: 2, render: el });
reg.registerItem({ id: "b:two", zone: "title", priority: 1, render: el });
reg.registerItem({ id: "c:hidden", zone: "title", render: el, visible: () => false });

assert.deepEqual(reg.getItemsForZone("title", ctx).map(i => i.id), ["b:two", "a:one"], "priority order, hidden filtered");
assert.equal(reg.getItemsForZone("toolbar", ctx).length, 0);
assert.ok(reg.renderItem("a:one", ctx));
assert.equal(rendered, 1, "render called once, then updated");

const sub = reg.registerItem({ id: "d:sub", zone: "trailing", render: el });
reg.setTitleOverride("t:main", { label: "Hi", priority: 1 });
reg.setTitleOverride("t:low", { label: "Lo", priority: 0 });
assert.equal(reg.getTitleOverride().label, "Hi", "highest priority title wins");
a.dispose();
assert.equal(reg.getItemsForZone("title", ctx).length, 1, "dispose removes the item");
sub.dispose();
reg.clear();
assert.equal(reg.getTitleOverride(), null);

console.log("EnrichedHeader layout: ok");

// Run: node --test src/userplugins/EditRoles/logic.test.mjs (bundles logic.ts with esbuild)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(mkdtempSync(join(tmpdir(), "editroles-")), "logic.mjs");
execFileSync("node_modules/.bin/esbuild", ["src/testcordplugins/EditRoles/logic.ts", "--format=esm", "--outfile=" + out]);
const { normalizeColor, applyRoleOverride } = await import(out);

assert.equal(normalizeColor("#abc"), "#AABBCC");
assert.equal(normalizeColor(" #ff0000 "), "#FF0000");
assert.equal(normalizeColor("red"), undefined);
assert.equal(normalizeColor("#12345"), undefined);

const base = { id: "1", name: "Mod", color: 0, colorString: "#000000", icon: "old" };
assert.deepEqual(applyRoleOverride(base, undefined), base, "no override is identity");
assert.equal(applyRoleOverride(base, { name: " Boss " }).name, "Boss");
assert.equal(applyRoleOverride(base, { color: "#00ff00" }).colorString, "#00FF00");
assert.equal(applyRoleOverride(base, { color: "#00ff00" }).color, 0x00ff00);
assert.equal(applyRoleOverride(base, { color: "nope" }).colorString, "#000000", "invalid colour is ignored");
assert.equal(applyRoleOverride(base, { icon: null }).icon, null, "null removes icon");
assert.equal(base.name, "Mod", "input object is not mutated");
writeFileSync(out + ".ok", "1");
console.log("EditRoles logic: ok");

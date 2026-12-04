import assert from "node:assert/strict";

import { EN_STRINGS, initialState, reduce, sanitizeConfig, view } from "./boot";

assert.equal(sanitizeConfig({ accent: "not-a-color" }).accent, "white");
const state = reduce(initialState("1.0"), { t: "hello", evi: "TestCord", themes: ["Night"], safe: false, plugins: [{ id: "p", name: "Plugin" }] });
assert.equal(view(state, EN_STRINGS, { showPlugins: true, accent: "white", compact: false }).rows.at(-1)?.label, "Plugin");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const css = source.match(/export const CSS = '([^']+)'/)?.[1];

test("fullscreen selector targets the nested chat form", () => {
    assert.ok(css, "plugin exports its injected CSS rule");
    assert.match(css!, /^body:has\(\[class\*=\\?"fullScreen_\\?"\]\)\s+\[class\*=\\?"form_\\?"\]\{display:none!important;\}$/);
});

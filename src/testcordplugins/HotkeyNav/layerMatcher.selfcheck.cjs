/* eslint-disable */
/*
 * Self-check for HotkeyNav's dependency-free layer matcher (upstream delegated
 * this to the absent window.__keybindRegistry).
 * Run: node src/userplugins/HotkeyNav/layerMatcher.selfcheck.cjs
 */
const assert = require("assert");

// Same parse as index.tsx#parseModifier / matchesLayer.
function parseModifier(str) {
    const parts = str.toLowerCase().split("+").map(s => s.trim());
    return {
        ctrl: parts.includes("ctrl"),
        shift: parts.includes("shift"),
        alt: parts.includes("alt"),
        meta: parts.includes("meta")
    };
}

function matchesLayer(e, layerMod) {
    const mods = parseModifier(layerMod);
    return mods.ctrl === !!e.ctrlKey && mods.alt === !!e.altKey && mods.shift === !!e.shiftKey && mods.meta === !!e.metaKey;
}

const key = (code, mods = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

assert.strictEqual(matchesLayer(key("Digit1", { altKey: true }), "alt"), true, "alt+1 matches the DM layer");
assert.strictEqual(matchesLayer(key("Digit1", { altKey: true, ctrlKey: true }), "alt"), false, "extra ctrl must not fire the DM layer");
assert.strictEqual(matchesLayer(key("Digit1", { altKey: true, shiftKey: true }), "alt+shift"), true, "alt+shift matches the server layer");
assert.strictEqual(matchesLayer(key("Digit1", { ctrlKey: true }), "ctrl"), true, "ctrl matches the channel layer");
assert.strictEqual(matchesLayer(key("Digit1"), "ctrl+alt"), false, "bare digit must not fire a layer");
assert.strictEqual(matchesLayer(key("Digit1", { metaKey: true }), "ctrl"), false, "meta is not ctrl");
assert.deepStrictEqual("Digit3".match(/^Digit([1-9])$/)[1], "3", "digit capture parses the position");
assert.strictEqual("Digit0".match(/^Digit([1-9])$/), null, "Digit0 is out of range");

console.log("OK layerMatcher: 8/8 assertions passed");

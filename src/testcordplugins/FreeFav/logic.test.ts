import assert from "node:assert/strict";
import test from "node:test";

import { CATEGORY, chooseServerIds, countChannels, overlay, PlainFavorite, toSaved } from "./logic";

function fav(id: string, order: number, parentId: string | null = null, type = 0): PlainFavorite {
    return { id, nickname: null, type, order, parentId };
}

test("categories are not counted against the free quota", () => {
    assert.equal(countChannels({ a: fav("a", 0), cat: fav("cat", 1, null, CATEGORY) }), 1);
});

test("only three channel slots are written to Discord, with their parents", () => {
    const items = {
        cat: fav("cat", 0, null, CATEGORY),
        a: fav("a", 1, "cat"),
        b: fav("b", 2),
        c: fav("c", 3),
        d: fav("d", 4)
    };
    const serverIds = chooseServerIds(items, new Set(["d"]));
    const channels = serverIds.filter(id => id !== "cat");
    assert.equal(channels.length, 3);
    assert.ok(channels.includes("d"), "an already-synced channel keeps its slot");
    assert.ok(serverIds.includes("cat"), "parent category is retained");
});

test("favorites beyond the free quota are persisted locally", () => {
    const items = { a: fav("a", 0), b: fav("b", 1), c: fav("c", 2), d: fav("d", 3) };
    const saved = toSaved(items, ["a", "b", "c"]);
    assert.ok(saved);
    assert.equal(saved!.order.length, 4);
    assert.equal(toSaved({ a: fav("a", 0) }, ["a"]), null);
});

test("overlay restores locally stored favorites that the server dropped", () => {
    const saved = toSaved({ a: fav("a", 0), b: fav("b", 1), c: fav("c", 2), d: fav("d", 3) }, ["a", "b", "c"]);
    const merged = overlay({ a: { ...fav("a", 0), nickname: "live" } }, saved);
    assert.deepEqual(Object.keys(merged), ["a", "b", "c", "d"]);
    assert.equal(merged.a.nickname, "live");
    assert.equal(merged.d.order, 3);
});

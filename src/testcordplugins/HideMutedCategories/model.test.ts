import assert from "node:assert/strict";
import test from "node:test";
import { filterMutedCategoryRows, RENDER_LEVEL } from "./model";

test("muted categories hide ordinary rows but retain selection and mentions", () => {
    const result = filterMutedCategoryRows([
        { id: "ordinary", renderLevel: RENDER_LEVEL.SHOW },
        { id: "selected", renderLevel: RENDER_LEVEL.SHOW },
        { id: "mentioned", renderLevel: RENDER_LEVEL.SHOW, mentionCount: 1 },
        { id: "permission-hidden", renderLevel: RENDER_LEVEL.DO_NOT_SHOW },
    ], {
        hideMutedChannels: true,
        categoryMuted: true,
        selectedChannelId: "selected",
    });

    assert.deepEqual(result.rows.map(row => [row.id, row.renderLevel]), [
        ["ordinary", RENDER_LEVEL.CAN_NOT_SHOW],
        ["selected", RENDER_LEVEL.SHOW],
        ["mentioned", RENDER_LEVEL.SHOW],
        ["permission-hidden", RENDER_LEVEL.DO_NOT_SHOW],
    ]);
    assert.deepEqual(result.shownChannelIds, ["selected", "mentioned"]);
});

test("disabled mute hiding leaves rows unchanged", () => {
    const rows = [{ id: "ordinary", renderLevel: RENDER_LEVEL.SHOW }];
    assert.deepEqual(filterMutedCategoryRows(rows, {
        hideMutedChannels: false,
        categoryMuted: true,
    }).rows, rows);
});

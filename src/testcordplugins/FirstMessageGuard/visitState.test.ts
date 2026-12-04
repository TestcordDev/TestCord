import assert from "node:assert/strict";
import test from "node:test";

import { confirmCurrentVisit, createVisitState, ensureActiveChannel, resetVisit, selectChannel } from "./visitState";

test("re-selecting the active channel keeps the visit confirmation", () => {
    const state = createVisitState();
    selectChannel(state, "a");
    assert.equal(confirmCurrentVisit(state, "a", state.sequence), true);
    selectChannel(state, "a");
    assert.equal(state.confirmed, true);
});

test("a new channel visit requires a fresh confirmation", () => {
    const state = createVisitState();
    selectChannel(state, "a");
    confirmCurrentVisit(state, "a", state.sequence);
    selectChannel(state, "b");
    assert.equal(state.confirmed, false);
    assert.equal(confirmCurrentVisit(state, "a", state.sequence), false);
});

test("leaving and re-entering the same channel starts a new visit", () => {
    const state = createVisitState();
    selectChannel(state, "a");
    const firstVisit = state.sequence;
    confirmCurrentVisit(state, "a", firstVisit);
    selectChannel(state, null);
    selectChannel(state, "a");
    assert.equal(confirmCurrentVisit(state, "a", firstVisit), false);
    assert.equal(state.confirmed, false);
});

test("startup send before CHANNEL_SELECT establishes the active visit", () => {
    const state = createVisitState();
    ensureActiveChannel(state, "dm1");
    assert.equal(state.activeChannelId, "dm1");
    assert.equal(confirmCurrentVisit(state, "dm1", state.sequence), true);
});

test("reset invalidates an in-flight confirmation", () => {
    const state = createVisitState();
    selectChannel(state, "a");
    const visit = state.sequence;
    resetVisit(state);
    assert.equal(confirmCurrentVisit(state, "a", visit), false);
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { shouldSyncPlayback } from "../src/equicordplugins/voiceMessagesInBackground/playbackGate.ts";

test("background playback cache polls only while detached, playing, and visible", () => {
    assert.equal(shouldSyncPlayback({ attached: false, paused: false }, false), true);
    assert.equal(shouldSyncPlayback({ attached: true, paused: false }, false), false);
    assert.equal(shouldSyncPlayback({ attached: false, paused: true }, false), false);
    assert.equal(shouldSyncPlayback({ attached: false, paused: false }, true), false);
    assert.equal(shouldSyncPlayback(undefined, false), false);
});

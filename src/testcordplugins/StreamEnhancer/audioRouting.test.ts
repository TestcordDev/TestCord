/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { applicationsOnOutput, isPlaybackId, parsePlaybackOutputs, parsePlaybackSessions } from "./audioRouting";

const outputs = JSON.stringify([
    { index: 0, name: "alsa_output.speakers", description: "Speakers" },
    { index: 3, name: "alsa_output.headset", description: "Headset" },
    { index: "bad", name: "ignored" }
]);

// Shaped exactly like live `pactl -f json list sink-inputs` output, including a quoted client id.
const sessions = JSON.stringify([
    { index: 41, sink: 0, client: "7", properties: { "application.name": "Game", "application.process.id": "900", "media.role": "game" } },
    { index: 42, sink: 0, client: "7", properties: { "application.name": "Game", "application.process.id": "900", "media.role": "game" } },
    { index: 43, sink: 3, client: "8", properties: { "application.name": "Browser", "application.process.id": "901" } },
    { index: 44, sink: 0, client: "9", properties: { "application.name": "Discord", "media.role": "filter" } },
    { index: 45, sink: 0, client: "10", properties: { "media.name": "internal", "node.always-process": "true" } },
    { index: 46, sink: 4294967295, client: "11", properties: { "application.name": "Nowhere" } },
    { index: "bad", sink: 0, client: "1", properties: { "application.name": "ignored" } }
]);

test("reads only valid playback outputs and rejects non-integer ids", () => {
    assert.deepEqual(parsePlaybackOutputs(outputs), [
        { id: 0, name: "alsa_output.speakers", label: "Speakers" },
        { id: 3, name: "alsa_output.headset", label: "Headset" }
    ]);
    assert.equal(isPlaybackId(3), true);
    assert.equal(isPlaybackId("3"), false);
    assert.equal(isPlaybackId(-1), false);
    assert.equal(isPlaybackId(4294967295), false);
});

test("groups sessions per application on the captured output only", () => {
    const parsed = parsePlaybackSessions(sessions);
    assert.deepEqual(parsed.map(session => session.id), [41, 42, 43]);
    const apps = applicationsOnOutput(parsed, 0);
    assert.equal(apps.length, 1);
    assert.equal(apps[0].label, "Game");
    assert.deepEqual(apps[0].sessions.map(session => session.id), [41, 42]);
});

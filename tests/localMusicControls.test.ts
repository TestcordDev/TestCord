/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { isAbsolute, relative, sep } from "node:path";
import test from "node:test";

import {
    formatLocalTime,
    parseLocalTrackFilename,
    pickNextTrackIndex,
    stripExtension,
} from "../src/testcordplugins/PanelLayout/modules/musicControls/local/utils";

test("stripExtension strips only the final file extension and preserves dotfiles", () => {
    assert.equal(stripExtension("01 - Song.mp3"), "01 - Song");
    assert.equal(stripExtension("Artist - Track.v2.flac"), "Artist - Track.v2");
    assert.equal(stripExtension("/music/folder/Daft Punk - One More Time.opus"), "Daft Punk - One More Time");
    assert.equal(stripExtension("C:\\Music\\Track.wav"), "Track");
    assert.equal(stripExtension(".hidden"), ".hidden");
    assert.equal(stripExtension("noext"), "noext");
});

test("parseLocalTrackFilename extracts artist and title when separated by ' - '", () => {
    assert.deepEqual(parseLocalTrackFilename("Daft Punk - Digital Love.flac"), {
        artist: "Daft Punk",
        title: "Digital Love",
    });
    assert.deepEqual(parseLocalTrackFilename("Artist - Title - Live Mix.mp3"), {
        artist: "Artist",
        title: "Title - Live Mix",
    });
    assert.deepEqual(parseLocalTrackFilename("Instrumental Track.ogg"), {
        artist: "",
        title: "Instrumental Track",
    });
    assert.deepEqual(parseLocalTrackFilename(" - Missing Artist.mp3"), {
        artist: "",
        title: "- Missing Artist",
    });
});

test("pickNextTrackIndex handles playlist, track, off, and shuffle modes", () => {
    assert.equal(pickNextTrackIndex(0, 0, 1, false, "playlist", false), null);

    // Manual next/prev wraps around cleanly
    assert.equal(pickNextTrackIndex(2, 3, 1, false, "playlist", false), 0);
    assert.equal(pickNextTrackIndex(0, 3, -1, false, "playlist", false), 2);
    assert.equal(pickNextTrackIndex(2, 3, 1, false, "off", false), 0);

    // Auto-advance on ended respects repeat mode
    assert.equal(pickNextTrackIndex(2, 3, 1, false, "playlist", true), 0);
    assert.equal(pickNextTrackIndex(2, 3, 1, false, "off", true), null);
    assert.equal(pickNextTrackIndex(1, 3, 1, false, "off", true), 2);
    assert.equal(pickNextTrackIndex(1, 3, 1, false, "track", true), 1);
    assert.equal(pickNextTrackIndex(1, 3, 1, true, "track", true), 1);

    // Shuffle never re-picks the current track when multiple tracks exist
    for (let current = 0; current < 4; current++) {
        for (const r of [0, 0.25, 0.5, 0.99]) {
            const next = pickNextTrackIndex(current, 4, 1, true, "playlist", true, () => r);
            assert.notEqual(next, current);
            assert.ok(next !== null && next >= 0 && next < 4);
        }
    }

    // Single-track shuffle edge cases
    assert.equal(pickNextTrackIndex(0, 1, 1, true, "playlist", true), 0);
    assert.equal(pickNextTrackIndex(0, 1, 1, true, "off", true), null);
});

test("formatLocalTime formats milliseconds safely as MM:SS", () => {
    assert.equal(formatLocalTime(0), "00:00");
    assert.equal(formatLocalTime(-500), "00:00");
    assert.equal(formatLocalTime(Number.NaN), "00:00");
    assert.equal(formatLocalTime(Number.POSITIVE_INFINITY), "00:00");
    assert.equal(formatLocalTime(65_000), "01:05");
    assert.equal(formatLocalTime(3_661_000), "61:01");
});

test("path containment check blocks traversal outside music directory", () => {
    const isPathInsideDir = (root: string, target: string) => {
        const rel = relative(root, target);
        return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
    };

    const root = sep === "\\" ? "C:\\Users\\test\\EasyMusic" : "/home/test/EasyMusic";
    assert.equal(isPathInsideDir(root, `${root}${sep}song.mp3`), true);
    assert.equal(isPathInsideDir(root, root), true);
    assert.equal(isPathInsideDir(root, sep === "\\" ? "C:\\Users\\test\\EasyMusic2\\song.mp3" : "/home/test/EasyMusic2/song.mp3"), false);
    assert.equal(isPathInsideDir(root, sep === "\\" ? "C:\\Users\\test\\secret.txt" : "/home/test/secret.txt"), false);
});

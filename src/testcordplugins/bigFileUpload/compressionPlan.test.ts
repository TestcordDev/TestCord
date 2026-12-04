/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { buildEncodingPlan, isCompressibleVideo, uploadLimitBytes } from "./compressionPlan";

const MiB = 1024 * 1024;

test("plan targets the requested size and never exceeds the source bitrate", () => {
    const plan = buildEncodingPlan({ duration: 60, width: 1920, height: 1080, originalBytes: 200 * MiB, targetBytes: 10 * MiB });
    assert.ok(plan.estimatedBytes <= 10 * MiB * 1.05, `estimate ${plan.estimatedBytes} over target`);
    assert.ok(plan.videoBitrate > 0 && plan.videoBitrate >= 72_000);
    assert.equal(plan.width % 2, 0);
    assert.equal(plan.height % 2, 0);
    assert.ok(plan.width <= 1920 && plan.height <= 1080);
});

test("already-small sources are not assigned a bitrate above their own", () => {
    const plan = buildEncodingPlan({ duration: 10, width: 640, height: 360, originalBytes: 2 * MiB, targetBytes: 10 * MiB });
    assert.ok(plan.videoBitrate + plan.audioBitrate <= (2 * MiB * 0.96 * 8) / 10 + 1);
    assert.equal(plan.width, 640);
});

test("rejects nonsense inputs instead of emitting a broken plan", () => {
    for (const bad of [
        { duration: 0, width: 640, height: 360, originalBytes: MiB, targetBytes: MiB },
        { duration: 10, width: -1, height: 360, originalBytes: MiB, targetBytes: MiB },
        { duration: 10, width: 640, height: 360, originalBytes: MiB, targetBytes: 1 },
        { duration: NaN, width: 640, height: 360, originalBytes: MiB, targetBytes: MiB },
    ]) assert.throws(() => buildEncodingPlan(bad));
    assert.throws(() => uploadLimitBytes(0));
    assert.throws(() => uploadLimitBytes(501));
});

test("video detection follows mime type and extension", () => {
    assert.equal(isCompressibleVideo({ type: "video/mp4", name: "a.bin" } as File), true);
    assert.equal(isCompressibleVideo({ type: "", name: "clip.MKV" } as File), true);
    assert.equal(isCompressibleVideo({ type: "image/png", name: "a.png" } as File), false);
});

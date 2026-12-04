/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * Adapted from Evi's Side Browser (BleedDev/evi), 2026.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
    clampWidth, classifyUrl, DEFAULT_WIDTH, discordLinkTarget, displayHost, GESTURE_MS,
    HANDOFF_GAP_MS, HandoffGate, hostMatches, intersects, MIN_CHAT, MIN_WIDTH,
    opensInPanel, parseSiteRules, ruleHost, samplePoints, sameRect, toViewBounds
} from "./links";
import type { Gesture, Mode } from "./links";

test("classifies web, Discord, malformed, credentialed, and non-web URLs", () => {
    assert.deepEqual(classifyUrl("https://EXAMPLE.com./a"), { kind: "web", href: "https://example.com/a", host: "example.com" });
    for (const url of ["https://discord.com/channels/1/2", "https://canary.discord.com/", "https://discord.gg/abc", "https://cdn.discordapp.com/image.png"])
        assert.equal(classifyUrl(url).kind, "discord");
    for (const url of ["https://discord.com.evil.example", "https://notdiscord.com", "ftp://example.com", "file:///tmp/a", "javascript:alert(1)", "data:text/html,hi", "mailto:a@b.c", "not a URL", "https://user:pass@example.com", `https://example.com/${"a".repeat(9000)}`])
        assert.equal(classifyUrl(url).kind, "refused");
    assert.equal(classifyUrl(null).kind, "refused");
});

test("Discord app authorization and login links route outside; ordinary Discord routes remain local", () => {
    assert.equal(discordLinkTarget("https://discord.com/oauth2/authorize?client_id=1"), "browser");
    assert.equal(discordLinkTarget("https://discord.com/api/v10/oauth2/authorize?client_id=1"), "browser");
    assert.equal(discordLinkTarget("https://discord.com/ra/abc"), "browser");
    assert.equal(discordLinkTarget("https://discord.com/channels/1/2"), "discord");
    assert.equal(discordLinkTarget("https://discord.gg/invite"), "discord");
    assert.equal(discordLinkTarget("not a URL"), "browser");
});

test("site rules normalize hostnames, subdomains and comments without accepting deceptive suffixes", () => {
    assert.equal(ruleHost("*.Example.com/path"), "example.com");
    assert.equal(ruleHost("https://www.example.com/a?q=1"), "www.example.com");
    assert.equal(ruleHost("bücher.de"), "xn--bcher-kva.de");
    assert.equal(ruleHost("two words.example"), null);
    assert.equal(hostMatches("a.b.example.com", "*.example.com"), true);
    assert.equal(hostMatches("notexample.com", "example.com"), false);
    assert.deepEqual(parseSiteRules("youtube.com\n!github.com, example.org # note\nyoutube.com\n!!bad"), {
        open: ["youtube.com", "example.org"], never: ["github.com"]
    });
    assert.deepEqual(parseSiteRules(undefined), { open: [], never: [] });
});

test("all, modifier, and site modes invert only for explicit modifier clicks", () => {
    const decide = (mode: Mode, gesture: Gesture, url = "https://example.com", sites = "") =>
        opensInPanel(url, { mode, gesture, rules: parseSiteRules(sites) });
    assert.equal(decide("all", "click"), true);
    assert.equal(decide("all", "modified"), false);
    assert.equal(decide("modifier", "none"), false);
    assert.equal(decide("modifier", "middle"), true);
    assert.equal(decide("sites", "click", "https://sub.youtube.com", "youtube.com"), true);
    assert.equal(decide("sites", "modified", "https://youtube.com", "youtube.com"), false);
    assert.equal(decide("sites", "modified", "https://example.com", "youtube.com"), true);
    for (const mode of ["all", "modifier", "sites"] as Mode[])
        for (const gesture of ["click", "modified", "middle", "none"] as Gesture[])
            assert.equal(decide(mode, gesture, "https://gist.github.com/a", "!github.com"), false);
    assert.equal(decide("all", "click", "https://discord.com/", "discord.com"), false);
    assert.equal(decide("all", "click", "javascript:alert(1)"), false);
});

test("panel host, width and hit-testing geometry stay bounded", () => {
    assert.equal(displayHost("https://www.example.com/path"), "example.com");
    assert.equal(displayHost("mailto:a@b.c"), "");
    assert.equal(clampWidth(undefined, 2000), DEFAULT_WIDTH);
    assert.equal(clampWidth(100, 2000), MIN_WIDTH);
    assert.equal(clampWidth(5000, 2000), 2000 - MIN_CHAT);
    assert.equal(clampWidth(600.4, 2000), 600);
    assert.equal(clampWidth(500, 500), MIN_WIDTH);
    const a = { x: 0, y: 0, width: 10, height: 10 };
    assert.equal(intersects(a, { x: 5, y: 5, width: 10, height: 10 }), true);
    assert.equal(intersects(a, { x: 10, y: 0, width: 1, height: 1 }), false);
    assert.equal(sameRect(a, { ...a }), true);
    assert.equal(sameRect(a, null), false);
    const points = samplePoints({ x: 100, y: 50, width: 400, height: 600 });
    assert.equal(points.length, 35);
    assert.deepEqual(points[0], [102, 52]);
    assert.deepEqual(points.at(-1), [498, 648]);
    assert.deepEqual(samplePoints({ x: 0, y: 0, width: 2, height: 2 }), []);
    const content = { width: 1600, height: 900 };
    assert.deepEqual(toViewBounds({ x: 880, y: 40, width: 400, height: 680, viewportWidth: 1280 }, content), { x: 1100, y: 50, width: 500, height: 850 });
    assert.deepEqual(toViewBounds({ x: 1500, y: 800, width: 400, height: 400, viewportWidth: 1600 }, content), { x: 1500, y: 800, width: 100, height: 100 });
    assert.equal(toViewBounds({ x: 0, y: 0, width: 0, height: 100, viewportWidth: 1600 }, content), null);
    assert.equal(toViewBounds(null, content), null);
});

test("the isolated page can hand off one item only after a recent, visible user gesture", () => {
    let now = 10_000;
    const gate = new HandoffGate(() => now);
    assert.equal(gate.take(true), false);
    gate.gesture();
    assert.equal(gate.take(false), false);
    assert.equal(gate.take(true), true);
    assert.equal(gate.take(true), false);
    gate.gesture();
    now += HANDOFF_GAP_MS - 1;
    assert.equal(gate.take(true), false);
    now++;
    assert.equal(gate.take(true), true);
    gate.gesture();
    now += GESTURE_MS + 1;
    assert.equal(gate.take(true), false);
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadModule } from "./updaterHarness.ts";

const health = new Map([
    ["Questify", {
        patchFailures: [{ kind: "noEffect", find: "questNameHeadingId", match: "/article/", moduleId: "731388", sourceContext: "children: [reward, title]" }],
        runtimeErrors: []
    }],
    ["StreamEnhancer", {
        patchFailures: [],
        runtimeErrors: [{ source: "start", error: "Stream failed & needs attention.", at: 1794580568023 }]
    }]
]);
const { buildIssueUrl, generateGitHubIssueBody } = loadModule<typeof import("../src/utils/debugReport.ts")>("utils/debugReport.ts", {
    "@api/PluginHealth": { PluginHealth: { getAll: () => health, get: (name: string) => health.get(name) } },
    "@api/PluginManager": { isPluginEnabled: () => true },
    "@equicordplugins/equicordHelper/utils": { platformName: () => "Windows" },
    "@shared/vencordUserAgent": { gitHash: "a".repeat(40), gitHashShort: "a".repeat(9) },
    "@utils/misc": {},
    "~plugins": { __esModule: true, default: {}, PluginMeta: {} }
}, {
    URLSearchParams,
    IS_DISCORD_DESKTOP: false,
    IS_STANDALONE: false,
    IS_WEB: true,
    VERSION: "2.3.6.1",
    BUILD_TIMESTAMP: 1794580553333,
    window: { GLOBAL_ENV: { RELEASE_CHANNEL: "stable" } }
});

test("report URLs open a new GitLab Issue rather than the work item list", () => {
    const url = new URL(buildIssueUrl("Plugin health report", "Report body", ["bug"]));
    assert.equal(url.origin, "https://git.testcord.dev");
    assert.equal(url.pathname, "/testcord-devs/testcord/-/work_items/new");
    assert.equal(url.searchParams.get("type"), "Issue");
});

test("GitLab draft URLs preserve the complete title and Markdown description", () => {
    const title = "[Questify] Bug report: 日本語 & + # %";
    const body = "## Recorded issues\n\n```js\nchildren: [a, b] // & + # % 日本語\n```\n".repeat(200);
    const url = new URL(buildIssueUrl(title, body));
    assert.equal(url.searchParams.get("issue[title]"), title);
    assert.equal(url.searchParams.get("issue[description]"), body);
    assert.equal(url.hash, "");
});

test("the global report includes every unhealthy plugin and the current environment", () => {
    const body = generateGitHubIssueBody({ excludeConflicts: true, excludeSourceChanges: true });
    const url = new URL(buildIssueUrl("Plugin health report", body));
    assert.match(body, /### Questify/);
    assert.match(body, /### StreamEnhancer/);
    assert.match(body, /questNameHeadingId/);
    assert.match(body, /Stream failed & needs attention\./);
    assert.match(body, /\*\*Discord channel\*\*: stable/);
    assert.equal(url.searchParams.get("issue[description]"), body);
});

test("per-plugin Report buttons prefill only the requested plugin's failures", () => {
    const body = generateGitHubIssueBody({ pluginName: "Questify", excludeConflicts: true, excludeSourceChanges: true });
    const url = new URL(buildIssueUrl("[Questify] Bug report", body));
    assert.match(body, /### Questify/);
    assert.doesNotMatch(body, /### StreamEnhancer/);
    assert.equal(url.searchParams.get("issue[title]"), "[Questify] Bug report");
    assert.equal(url.searchParams.get("issue[description]"), body);
});

test("the Overview GitLab action generates a report when clicked instead of opening the issue list", () => {
    const source = readFileSync(new URL("../src/components/settings/tabs/health/index.tsx", import.meta.url), "utf8");
    assert.ok(!source.includes('href="https://git.testcord.dev/testcord-devs/testcord/-/issues"'), "GitLab must not open the issue list");
    assert.ok(source.includes("onClick={openHealthReport}>GitLab"), "GitLab must generate a report on click");
    const handler = source.match(/const openHealthReport = \(\) => \{[\s\S]*?\n    \};/);
    assert.ok(handler);
    assert.match(handler[0], /generateGitHubIssueBody\(\{ excludeConflicts: conflictsHidden, excludeSourceChanges: ignoreSourceHealth \}\)/);
    assert.match(handler[0], /buildIssueUrl\("Plugin health report", body/);
    assert.match(handler[0], /VencordNative\.native\.openExternal\(url\)/);
});

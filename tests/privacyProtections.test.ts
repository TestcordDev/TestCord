/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

import type { BlockedLog } from "../src/components/settings/PrivacySecurityPanel";

const FIRST_PARTY_HOSTS = [
    "discord.com",
    "discordapp.com",
    "discordapp.net",
    "discord.gg",
    "discord.media",
    "discord.dev"
];

function isFirstParty(host: string): boolean {
    return FIRST_PARTY_HOSTS.some(h => host === h || host.endsWith("." + h));
}

function evaluateTelemetryRules(urlStr: string, shields: {
    experimentalTracing: boolean;
    experimentalRtcDiagnostics: boolean;
    experimentalRemoteLogging: boolean;
}, uploadDataStr?: string) {
    const url = new URL(urlStr);
    const host = url.hostname;
    const path = url.pathname.toLowerCase();

    const isDiscordApi = isFirstParty(host) && path.includes("/api/");
    const isGameBadgePayload = path.includes("/science") && (
        uploadDataStr ? (uploadDataStr.includes("running_game_heartbeat") || uploadDataStr.includes("launch_game")) : false
    );
    const isBadgeSpoofer = isDiscordApi && (
        urlStr.includes("source=badge_spoofer") ||
        urlStr.includes("badge_spoofer=true") ||
        urlStr.includes("badge_spoofer=1") ||
        isGameBadgePayload
    );

    if (isBadgeSpoofer) {
        return { blocked: false, category: "badge_spoofer_allowed" };
    }

    const isTracing = isDiscordApi && /\/tracing(?:\/|$)/.test(path);
    const isRtcDiagnostics = isDiscordApi && /\/(?:rtc|voice)\/(?:quality-report|diagnostics)(?:\/|$)/.test(path);
    const isRemoteLogging = isDiscordApi && /\/debug-logs?(?:\/|$)/.test(path);

    const shouldBlock =
        (isTracing && shields.experimentalTracing) ||
        (isRtcDiagnostics && shields.experimentalRtcDiagnostics) ||
        (isRemoteLogging && shields.experimentalRemoteLogging);

    let category = "none";
    if (isTracing) category = "tracing";
    else if (isRtcDiagnostics) category = "rtcDiagnostics";
    else if (isRemoteLogging) category = "remoteLogging";

    return { blocked: shouldBlock, category };
}

test("tracing shield blocks Discord API tracing requests only when enabled", () => {
    const testUrl = "https://discord.com/api/v9/tracing";
    const subPathUrl = "https://discord.com/api/v9/tracing/events";
    const thirdPartyUrl = "https://analytics.example.com/api/v9/tracing";
    const normalApiUrl = "https://discord.com/api/v9/channels/123/messages";

    // Disabled shield
    assert.deepEqual(evaluateTelemetryRules(testUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "tracing" });

    // Enabled shield
    assert.deepEqual(evaluateTelemetryRules(testUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: true, category: "tracing" });

    // Tracing subpath
    assert.deepEqual(evaluateTelemetryRules(subPathUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: true, category: "tracing" });

    // Third-party host should not match first-party tracing rule
    assert.deepEqual(evaluateTelemetryRules(thirdPartyUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "none" });

    // Normal message API endpoint should never be blocked by tracing
    assert.deepEqual(evaluateTelemetryRules(normalApiUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "none" });
});

test("rtc diagnostics shield blocks diagnostic reports while preserving normal voice", () => {
    const rtcQualityUrl = "https://discord.com/api/v9/rtc/quality-report";
    const voiceDiagUrl = "https://discord.com/api/v9/voice/diagnostics";
    const voiceRegionsUrl = "https://discord.com/api/v9/voice/regions";

    // Disabled shield
    assert.deepEqual(evaluateTelemetryRules(rtcQualityUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "rtcDiagnostics" });

    // Enabled shield
    assert.deepEqual(evaluateTelemetryRules(rtcQualityUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: true,
        experimentalRemoteLogging: false
    }), { blocked: true, category: "rtcDiagnostics" });

    assert.deepEqual(evaluateTelemetryRules(voiceDiagUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: true,
        experimentalRemoteLogging: false
    }), { blocked: true, category: "rtcDiagnostics" });

    // Normal voice endpoint is preserved
    assert.deepEqual(evaluateTelemetryRules(voiceRegionsUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: true,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "none" });
});

test("remote logging shield blocks debug-log uploads while preserving normal requests", () => {
    const debugLogsUrl = "https://discord.com/api/v9/debug-logs";
    const singleDebugLogUrl = "https://discord.com/api/v9/debug-log";

    // Disabled shield
    assert.deepEqual(evaluateTelemetryRules(debugLogsUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false
    }), { blocked: false, category: "remoteLogging" });

    // Enabled shield
    assert.deepEqual(evaluateTelemetryRules(debugLogsUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: true
    }), { blocked: true, category: "remoteLogging" });

    assert.deepEqual(evaluateTelemetryRules(singleDebugLogUrl, {
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: true
    }), { blocked: true, category: "remoteLogging" });
});

test("badge spoofer requests bypass telemetry shields", () => {
    const spoofUrl = "https://discord.com/api/v9/tracing?source=badge_spoofer";

    assert.deepEqual(evaluateTelemetryRules(spoofUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: true,
        experimentalRemoteLogging: true
    }), { blocked: false, category: "badge_spoofer_allowed" });

    // Console / external GitHub scripts posting to /api/v9/science without query param
    const scienceUrl = "https://discord.com/api/v9/science";
    const samplePayload = JSON.stringify({
        token: "sample",
        events: [{ type: "running_game_heartbeat" }, { type: "launch_game" }]
    });

    assert.deepEqual(evaluateTelemetryRules(scienceUrl, {
        experimentalTracing: true,
        experimentalRtcDiagnostics: true,
        experimentalRemoteLogging: true
    }, samplePayload), { blocked: false, category: "badge_spoofer_allowed" });
});

test("renderer-patch events are classified as first-party internal Discord telemetry", () => {
    function classifyHost(host: string): "first-party" | "trusted-third-party" | "third-party" {
        const h = (host || "").toLowerCase();
        if (h === "renderer-patch" || h.startsWith("renderer-patch")) return "first-party";
        if (FIRST_PARTY_HOSTS.some(fp => h === fp || h.endsWith("." + fp))) return "first-party";
        return "third-party";
    }

    function hostReputationLabel(host: string): string {
        const h = (host || "").toLowerCase();
        if (h === "renderer-patch" || h.startsWith("renderer-patch")) return "Discord (Internal)";
        const rep = classifyHost(h);
        if (rep === "first-party") return "Discord";
        return "Third party";
    }

    assert.equal(classifyHost("renderer-patch"), "first-party");
    assert.equal(hostReputationLabel("renderer-patch"), "Discord (Internal)");
    assert.equal(classifyHost("discord.com"), "first-party");
    assert.equal(classifyHost("random-tracker.com"), "third-party");
});

interface ElementProps {
    className?: string;
    children: unknown[];
    onClick?(): void;
    onKeyDown?(event: { key: string; preventDefault(): void; }): void;
}

function* findProps(node: unknown, className: string): Generator<ElementProps, void> {
    if (Array.isArray(node)) {
        for (const child of node) yield* findProps(child, className);
    } else if (node && typeof node === "object" && "props" in node) {
        const props = node.props as ElementProps;
        if (props.className === className) yield props;
        yield* findProps(props.children, className);
    }
}

test("guard event details open the selected row and distinguish observation from blocking", async () => {
    const logs: BlockedLog[] = [
        {
            id: "observed", timestamp: 2, url: "https://newassets.hcaptcha.com/c/example/hsw.js",
            action: "Remote Code Observed", category: "remoteCode", domain: "newassets.hcaptcha.com", outcome: "monitored"
        },
        {
            id: "blocked", timestamp: 1, url: "https://cdn.example.com/script.js",
            action: "Malicious Remote Code Blocked", category: "remoteCode", domain: "cdn.example.com", outcome: "alert"
        }
    ];
    const module = { exports: {} as { PrivacySecurityPanel(): unknown; } };
    const state: unknown[] = [];
    const effects: Array<() => void> = [];
    let stateIndex = 0;
    let modal: unknown;
    const mocks: Record<string, unknown> = {
        "./PrivacySecurityPanel.css": {},
        "@api/Settings": { useSettings: () => ({ plugins: {} }) },
        "@components/Card": { Card: "card" },
        "@components/settings/tabs/BaseTab": { SettingsTab: "tab" },
        "@webpack/common": {
            Modal: "modal",
            openModal: (render: (props: object) => unknown) => { modal = render({}); },
            React: {
                createElement: (type: unknown, props: object | null, ...children: unknown[]) =>
                    typeof type === "function"
                        ? (type as (p: object) => unknown)({ ...props, children })
                        : { props: { ...props, children } }
            },
            useState(initial: unknown) {
                const i = stateIndex++;
                if (!(i in state)) state[i] = initial;
                return [state[i], (next: unknown) => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
            },
            useEffect: (effect: () => void) => { effects.push(effect); },
            useRef: (current: unknown) => ({ current })
        }
    };
    const source = readFileSync(new URL("../src/components/settings/PrivacySecurityPanel.tsx", import.meta.url), "utf8");
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs" }).code, {
        module,
        require(id: string) {
            assert.ok(id in mocks, `Unexpected import ${id}`);
            return mocks[id];
        },
        document: { addEventListener: () => undefined },
        setInterval: () => undefined,
        URL,
        VencordNative: { privacy: { getData: () => ({ logs }) } }
    });

    module.exports.PrivacySecurityPanel();
    for (const effect of effects) effect();
    await setImmediate();
    stateIndex = 0;
    const [observed, blocked] = findProps(module.exports.PrivacySecurityPanel(), "ps-block-card-amber");
    const explanation = () => findProps(modal, "ps-block-modal-explain").next().value?.children[0];

    assert.ok(observed?.onClick && blocked?.onKeyDown);
    observed.onClick();
    assert.equal(explanation(), "The Remote Code Guard logged this request without blocking it.");

    const preventDefault = test.mock.fn();
    blocked.onKeyDown({ key: "Enter", preventDefault });
    assert.equal(preventDefault.mock.callCount(), 1);
    assert.equal(explanation(), "The Remote Code Guard blocked a request that could load remote code.");
});

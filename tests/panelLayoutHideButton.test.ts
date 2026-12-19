/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { transformSync } from "esbuild";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import puppeteer from "puppeteer-core";

const source = readFileSync(new URL("../src/testcordplugins/PanelLayout/index.tsx", import.meta.url), "utf8");
const detection = readFileSync(new URL("../src/testcordplugins/PanelLayout/modules/buttonDetection.ts", import.meta.url), "utf8");

const detectionChunk = detection
    .slice(detection.indexOf("export const NATIVE_BUTTON_LABELS"), detection.indexOf("export function getLabelFromDescribedBy"))
    .replaceAll("export ", "");

const cssCode = transformSync(
    detectionChunk
    + source.slice(source.indexOf("function getBtnCfg("), source.indexOf("// ─── Global Keybind Logic"))
    + source.slice(source.indexOf("function gridCSS("), source.indexOf("function apply()"))
    + "({ base: buildCSS(), custom: buildCustomCSS() });",
    { loader: "ts" }
).code;

interface Config {
    label: string;
    order?: number;
    hidden?: boolean;
}

function buildStyles(
    layout: string,
    configs: Record<string, Config>,
    overrides: Record<string, unknown> = {},
): { base: string; custom: string; } {
    return runInNewContext(cssCode, {
        settings: {
            store: {
                userPanelLayout: layout,
                pluginsCollapsed: false,
                buttonGap: 6,
                callControlsLayout: "default",
                iconSize: 20,
                buttonContainerSize: 36,
                panelOpacity: 100,
                buttonStyle: "default",
                hoverEffect: "default",
                hideLine: true,
                showDrawerLabel: false,
                ...overrides,
            },
        },
        buttonConfigs: configs,
        getUserAreaOrder: () => [],
        getTestcordIconColor: () => null,
        applyColorAlpha: (c: string) => c,
        classNameToSelector: (c: string) => `.${c}`,
        VoicePanelClasses: { wrapper: "wrapper_voice", container: "container_voice", actionButtons: "actionButtons_voice" },
        PanelSubtextClasses: { panelSubtextContainer: "panelSubtextContainer_fixture" },
        HoverRollClasses: { hoverRoll: "hoverRoll_fixture", hovered: "hovered_fixture", default: "default_fixture" },
    });
}

function makeFixture(opts: { collapseAria?: string; muteAria?: string; deafenAria?: string; } = {}) {
    const collapseAria = opts.collapseAria ?? "Hide Plugin Panel";
    const muteAria = opts.muteAria ?? "Mute";
    const deafenAria = opts.deafenAria ?? "Deafen";
    return `
        <style>
            .container_fixture { display: flex; width: 600px; align-items: center; }
            .buttons_fixture { display: flex; gap: 6px; }
            .audioButtonParent_fixture { display: flex; }
            button { width: 32px; height: 32px; flex-shrink: 0; }
            .accountPopoutButtonWrapper_fixture { width: 80px; }
        </style>
        <section class="panels_fixture" data-vc-pl-panels="">
            <div class="actionButtons_fixture" data-vc-pl-call-controls="">
                <button class="button_fixture" type="button" aria-label="Turn On Camera" data-vc-pl-btn="" data-deracul-label="Camera">Cam</button>
            </div>
            <div class="container_fixture" data-vc-pl-panel-container="">
                <div class="accountPopoutButtonWrapper_fixture" data-vc-pl-account-wrapper="">Profile</div>
                <div class="buttons_fixture" data-vc-pl-panel-buttons="">
                    <button class="button_fixture" aria-label="Enable Game Activity" data-vc-pl-btn="" data-deracul-label="Game Activity">Game</button>
                    <button class="button_fixture" aria-label="Turn off Spotify activity" data-vc-pl-btn="" data-deracul-label="Spotify Activity">Spotify</button>
                    <button class="button_fixture vc-panel-collapse-button icon-color-fix" aria-label="${collapseAria}" data-vc-pl-btn="" data-deracul-label="Toggle Plugin Panel">^</button>
                    <div class="audioButtonParent_fixture" data-vc-pl-audio-parent="" data-deracul-pair="Mute">
                        <button class="button_fixture" aria-label="${muteAria}" data-vc-pl-btn="" data-deracul-label="Mute">Mute</button>
                        <button class="button_fixture buttonChevron_fixture" aria-label="Input Options" data-vc-pl-btn="" data-vc-pl-chevron="" data-deracul-label="Input Options">v</button>
                    </div>
                    <div class="audioButtonParent_fixture" data-vc-pl-audio-parent="" data-deracul-pair="Deafen">
                        <button class="button_fixture" aria-label="${deafenAria}" data-vc-pl-btn="" data-deracul-label="Deafen">Deafen</button>
                        <button class="button_fixture buttonChevron_fixture" aria-label="Output Options" data-vc-pl-btn="" data-vc-pl-chevron="" data-deracul-label="Output Options">v</button>
                    </div>
                    <button class="button_fixture" aria-label="User Settings" data-vc-pl-btn="" data-deracul-label="User Settings">Gear</button>
                </div>
            </div>
        </section>
    `;
}

const executablePath = [
    process.env.PANEL_LAYOUT_TEST_BROWSER,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
].find((path): path is string => Boolean(path && existsSync(path)));

test("hiding PanelLayout buttons overrides container sizing and drawer rules even when aria-label differs from canonical label", { skip: !executablePath }, async t => {
    const root = process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? tmpdir(), "Temp", "opencode") : tmpdir();
    const profile = await mkdtemp(join(root, "panel-layout-hide-"));
    const browser = await puppeteer.launch({ executablePath, headless: true, userDataDir: profile });
    try {
        const page = await browser.newPage();

        await t.test("hiding Toggle Plugin Panel hides the collapse button in both expanded and collapsed states and with drawer label", async () => {
            for (const { collapseAria, showDrawerLabel } of [
                { collapseAria: "Hide Plugin Panel", showDrawerLabel: false },
                { collapseAria: "Show Plugin Panel", showDrawerLabel: false },
                { collapseAria: "Hide Plugin Panel", showDrawerLabel: true },
            ]) {
                const { base, custom } = buildStyles(
                    "split_row",
                    { "Toggle Plugin Panel": { label: "Toggle Plugin Panel", hidden: true } },
                    { buttonContainerSize: 36, showDrawerLabel },
                );
                await page.setContent(`${makeFixture({ collapseAria })}<style id="deracul-panel-layout">${base}</style><style id="deracul-panel-custom">${custom}</style>`);

                const result = await page.evaluate(() => {
                    const collapse = document.querySelector<HTMLElement>(".vc-panel-collapse-button")!;
                    const mute = document.querySelector<HTMLElement>('[data-deracul-label="Mute"]')!;
                    return {
                        collapseDisplay: getComputedStyle(collapse).display,
                        collapseWidth: collapse.getBoundingClientRect().width,
                        muteDisplay: getComputedStyle(mute).display,
                        muteWidth: mute.getBoundingClientRect().width,
                    };
                });

                assert.equal(result.collapseDisplay, "none");
                assert.equal(result.collapseWidth, 0);
                assert.equal(result.muteDisplay, "flex");
                assert.ok(result.muteWidth > 0);
            }
        });

        await t.test("hiding toggle-prefixed plugin, audio, and call buttons stays hidden across aria-label state flips", async () => {
            const configs: Record<string, Config> = {
                "Game Activity": { label: "Game Activity", hidden: true },
                "Spotify Activity": { label: "Spotify Activity", hidden: true },
                "Mute": { label: "Mute", hidden: true },
                "Deafen": { label: "Deafen", hidden: true },
                "Camera": { label: "Camera", hidden: true },
            };
            const { base, custom } = buildStyles("split_row", configs, { buttonContainerSize: 36 });
            await page.setContent(
                `${makeFixture({ muteAria: "Unmute", deafenAria: "Undeafen" })}<style id="deracul-panel-layout">${base}</style><style id="deracul-panel-custom">${custom}</style>`
            );

            const displays = await page.evaluate(() =>
                ["Game Activity", "Spotify Activity", "Mute", "Deafen", "Camera", "User Settings", "Input Options"].map(label => {
                    const el = document.querySelector<HTMLElement>(`[data-deracul-label="${label}"]`)!;
                    return [label, getComputedStyle(el).display];
                })
            );

            assert.deepEqual(displays, [
                ["Game Activity", "none"],
                ["Spotify Activity", "none"],
                ["Mute", "none"],
                ["Deafen", "none"],
                ["Camera", "none"],
                ["User Settings", "flex"],
                ["Input Options", "flex"],
            ]);
        });

        await t.test("custom order on Toggle Plugin Panel overrides split layout default collapse order", async () => {
            const configs: Record<string, Config> = {
                "Mute": { label: "Mute", order: 10 },
                "Input Options": { label: "Input Options", order: 20 },
                "Deafen": { label: "Deafen", order: 30 },
                "Output Options": { label: "Output Options", order: 40 },
                "User Settings": { label: "User Settings", order: 50 },
                "Toggle Plugin Panel": { label: "Toggle Plugin Panel", order: 60 },
            };
            const { base, custom } = buildStyles("split_row", configs, { buttonContainerSize: 36 });
            await page.setContent(`${makeFixture()}<style id="deracul-panel-layout">${base}</style><style id="deracul-panel-custom">${custom}</style>`);

            const order = await page.evaluate(() => {
                const collapse = document.querySelector<HTMLElement>(".vc-panel-collapse-button")!;
                const settingsBtn = document.querySelector<HTMLElement>('[data-deracul-label="User Settings"]')!;
                return {
                    collapseOrder: getComputedStyle(collapse).order,
                    collapseX: collapse.getBoundingClientRect().x,
                    settingsX: settingsBtn.getBoundingClientRect().x,
                };
            });

            assert.equal(order.collapseOrder, "40060");
            assert.ok(order.collapseX > order.settingsX);
        });
    } finally {
        await browser.close();
        await rm(profile, { recursive: true, force: true });
    }
});

test("getCanonicalLabel resolves localized Discord i18n labels and refreshes when locale changes", () => {
    const detectionCode = transformSync(
        detectionChunk + "\n({ getCanonicalLabel });",
        { loader: "ts" }
    ).code;

    const jaStrings: Record<string, string> = {
        w4m945: "ミュート",
        YqAjXy: "ミュート解除",
        wjcRFX: "スピーカーミュート",
        "2US872": "スピーカーミュート解除",
        fRzCbB: "入力オプション",
        aA4Vce: "出力オプション",
        cduTBL: "ユーザー設定",
        kgIe9a: "カメラをオンにする",
        "4xAQ5w": "カメラをオフにする",
        "8jSzSe": "カメラ利用不可",
        fjBNo1: "画面を共有する",
        GFr0GR: "画面共有は利用できません",
        uQn9B8: "このチャンネルでは配信できません。",
        qJvTKQ: "アクティビティを開始する",
        "6EJvHt": "サウンドボードを開く",
        X1lQli: "スピーカーミュート中はサウンドボードが無効になります",
    };

    const deStrings: Record<string, string> = {
        cduTBL: "Benutzereinstellungen",
        kgIe9a: "Kamera einschalten",
    };

    let currentLocale = "ja";
    let activeStrings = jaStrings;

    const { getCanonicalLabel } = runInNewContext(detectionCode, {
        i18n: {
            intl: {
                get currentLocale() { return currentLocale; },
                string(msg: { key: string; }) { return activeStrings[msg.key] ?? ""; },
            },
            t: new Proxy({}, { get: (_, prop: string) => ({ key: prop }) }),
        },
    }) as { getCanonicalLabel: (label: string) => string; };

    assert.equal(getCanonicalLabel("カメラをオンにする"), "Camera");
    assert.equal(getCanonicalLabel("カメラをオフにする"), "Camera");
    assert.equal(getCanonicalLabel("画面を共有する"), "Screen Share");
    assert.equal(getCanonicalLabel("アクティビティを開始する"), "Activity");
    assert.equal(getCanonicalLabel("サウンドボードを開く"), "Soundboard");
    assert.equal(getCanonicalLabel("ユーザー設定"), "User Settings");
    assert.equal(getCanonicalLabel("ミュート"), "Mute");
    assert.equal(getCanonicalLabel("スピーカーミュート"), "Deafen");
    assert.equal(getCanonicalLabel("入力オプション"), "Input Options");
    assert.equal(getCanonicalLabel("出力オプション"), "Output Options");
    assert.equal(getCanonicalLabel("Turn off Camera"), "Camera");

    currentLocale = "de";
    activeStrings = deStrings;
    assert.equal(getCanonicalLabel("Benutzereinstellungen"), "User Settings");
    assert.equal(getCanonicalLabel("Kamera einschalten"), "Camera");
});

test("PanelLayout call button styling matches both direct and wrapper-nested call bar buttons", () => {
    const { base } = buildStyles("split_grid4", {}, {
        buttonStyle: "outlined",
        callButtonStylingCamera: true,
        callButtonStylingScreenShare: true,
        callButtonStylingActivity: true,
        callButtonStylingSoundboard: true,
    });

    for (const label of ["Camera", "Screen Share", "Activity", "Soundboard"]) {
        assert.ok(base.includes(`[data-deracul-label="${label}"]`), `missing direct selector for ${label}`);
        assert.ok(
            base.includes(`[data-deracul-label="${label}"] [data-vc-pl-btn][type="button"]`),
            `missing wrapped selector for ${label}`
        );
    }
});


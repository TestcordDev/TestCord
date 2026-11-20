/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as cryptoModule from "../src/plugins/_api/badges/badgeCrypto";
import { decryptBadgeLayoutBlob, encryptBadgeLayoutBlob, randomBytes } from "../src/plugins/_api/badges/badgeCrypto";
import * as layoutModule from "../src/plugins/_api/badges/layoutModel";
import { applyBadgeOrder, badgeLayoutKey, moveLayoutBadge, parsePersonalBadgeLayout, safeCosmeticIcon } from "../src/plugins/_api/badges/layoutModel";

function badgePatches(find: string) {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const start = source.indexOf(`find: "${find}"`);
    assert.notEqual(start, -1);
    const next = source.indexOf("\n        {\n            find:", start + 1);
    const section = source.slice(start, next < 0 ? source.indexOf("\n    ],", start) : next);
    return [...section.matchAll(/match: (\/[^\n]+\/g?),\s*\n\s*replace: ("[^\n]+")/g)].map(match => {
        const literal = match[1];
        const end = literal.lastIndexOf("/");
        return { pattern: new RegExp(literal.slice(1, end).replaceAll("\\i", "[$A-Za-z_][$\\w]*"), literal.slice(end + 1)), replacement: JSON.parse(match[2]) as string };
    });
}

test("profile and directory identities match, stay stable across tiers, and separate cosmetics from verified badges", () => {
    for (const [profile, directory] of [["premium", 1], ["premium_tenure_6_month", 1], ["guild_booster_lvl8", 12], ["account_age", 18]] as const) {
        assert.equal(badgeLayoutKey({ id: profile }), badgeLayoutKey({ badge_id: directory }));
        assert.equal(badgeLayoutKey({ id: profile, cosmetic: true }), `cosmetic:discord:${directory}`);
    }
    assert.equal(badgeLayoutKey({ id: "external_badge_cat" }), badgeLayoutKey({ badge_id: "vc-1464279455844274188-external_badge_cat" }));
    assert.notEqual(badgeLayoutKey({ id: "premium" }), badgeLayoutKey({ id: "premium", cosmetic: true }));
});

test("one saved order sorts native, custom and cosmetic badges without hiding newly acquired badges or mutating inputs", () => {
    const original = [{ id: "premium" }, { id: "external_cat" }, { id: "account_age", cosmetic: true }, { id: "staff" }];
    const order = ["cosmetic:discord:18", "profile:external_cat", "discord:1"];
    assert.deepEqual(applyBadgeOrder(original, order), [original[2], original[1], original[0], original[3]]);
    const directory = [{ badge_id: 1 }, { badge_id: "vc-1464279455844274188-external_cat" }, { badge_id: 18, cosmetic: true }, { badge_id: 22 }];
    assert.deepEqual(applyBadgeOrder(directory, order).map(badgeLayoutKey), applyBadgeOrder(original, order).map(badgeLayoutKey));
    assert.deepEqual(moveLayoutBadge(original, 3, 0), [original[3], original[0], original[1], original[2]]);
    assert.equal(moveLayoutBadge(original, -1, 0), original);
    assert.equal(original[0].id, "premium");
});

test("shared snapshots accept only cosmetic identities and safe image data, stripping executable and privilege fields", () => {
    const layout = { version: 1, order: ["discord:1", "cosmetic:discord:18"], cosmetics: [{ key: "cosmetic:discord:18", name: "Primordial", iconSrc: "https://cdn.discordapp.com/assets/content/age.svg", onClick: "evil", verified: true }] };
    const parsed = parsePersonalBadgeLayout(layout);
    assert.ok(parsed);
    assert.equal("onClick" in parsed.cosmetics[0], false);
    assert.equal("verified" in parsed.cosmetics[0], false);
    assert.equal(parsePersonalBadgeLayout({ ...layout, order: ["discord:1", "discord:1"] }), null);
    assert.equal(parsePersonalBadgeLayout({ ...layout, cosmetics: [{ ...layout.cosmetics[0], key: "discord:1" }] }), null);
    assert.equal(parsePersonalBadgeLayout({ ...layout, version: 2 }), null);
    for (const url of ["javascript:alert(1)", "http://cdn.discordapp.com/a.png", "data:image/svg+xml,<svg/>", "https://example.com/tracker", "https://user:password@cdn.discordapp.com/a.png"]) {
        assert.equal(safeCosmeticIcon(url), false);
        assert.equal(parsePersonalBadgeLayout({ ...layout, cosmetics: [{ ...layout.cosmetics[0], iconSrc: url }] }), null);
    }
});

test("personal layouts are encrypted in a separate user-bound domain and cannot decrypt for another account", async () => {
    const userId = "1464279455844274188";
    const key = randomBytes(32);
    const layout = { version: 1, order: ["discord:1", "profile:cat"], cosmetics: [] };
    const blob = await encryptBadgeLayoutBlob(userId, layout, key);
    assert.equal(blob.length, 2077);
    assert.deepEqual(await decryptBadgeLayoutBlob(userId, blob, key), layout);
    await assert.rejects(decryptBadgeLayoutBlob("996137713432530976", blob, key));
    await assert.rejects(decryptBadgeLayoutBlob(userId, blob, randomBytes(32)));
    await assert.rejects(encryptBadgeLayoutBlob(userId, { text: "x".repeat(17_000) }, key));
});

function layoutClientHarness() {
    const owner = "1464279455844274188";
    const visual = "996137713432530976";
    let actual = owner;
    const storage = new Map<string, unknown>();
    const requests: Array<{ path: string; payload: Record<string, unknown>; headers: Record<string, string> }> = [];
    let response: object = {};
    const session = { sessionToken: "lookup-only-session", clientBlindSalt: randomBytes(32), badgeClientKey: randomBytes(32) };
    const source = readFileSync(new URL("../src/plugins/_api/badges/personalLayouts.ts", import.meta.url), "utf8");
    const module = { exports: {} };
    const mocks: Record<string, unknown> = {
        "@api/DataStore": { get: async (key: string) => storage.get(key), set: async (key: string, value: unknown) => { storage.set(key, value); }, del: async (key: string) => storage.delete(key) },
        "@utils/Logger": { Logger: class { debug() {} } },
        "@webpack/common": { AuthenticationStore: { getId: () => actual }, UserStore: { getCurrentUser: () => ({ id: visual }) }, UserProfileStore: { emitChange() {} } },
        "./layoutModel": layoutModule,
        "./encryptedBadges": { getBadgeSessionForLayouts: async () => session, TESTCORD_BADGE_API_BASE: "https://api.testcord.dev", TESTCORD_BADGE_SERVER_PUB_KEY: cryptoModule.bytesToBase64Url(randomBytes(32)) },
        "./badgeCrypto": { ...cryptoModule, sealClientEnvelope: async (_key: Uint8Array, _path: string, payload: object) => ({ wireBytes: new TextEncoder().encode(JSON.stringify(payload)), openResponse: async (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) }) },
    };
    runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText, {
        module, exports: module.exports, Date, AbortController, AbortSignal, URL,
        require: (name: string) => { assert.ok(name in mocks, name); return mocks[name]; },
        fetch: async (path: string, options: { body: ArrayBuffer; headers: Record<string, string> }) => {
            requests.push({ path, payload: JSON.parse(new TextDecoder().decode(options.body)), headers: options.headers });
            return new Response(JSON.stringify(response), { status: 200 });
        },
    });
    const client = module.exports as typeof import("../src/plugins/_api/badges/personalLayouts");
    return { client, owner, visual, session, storage, requests, setAccount: (id: string) => { actual = id; }, setResponse: (value: object) => { response = value; } };
}

test("local layouts stay on the real account even while FakeUserSwitcher changes the displayed identity", async () => {
    const harness = layoutClientHarness();
    const layout = { version: 1 as const, order: ["cosmetic:discord:18", "discord:1"], cosmetics: [] };
    await harness.client.saveLocalBadgeLayout(harness.owner, layout);
    assert.equal(JSON.stringify(harness.client.getPersonalBadgeLayout(harness.visual)), JSON.stringify(layout));
    assert.equal(harness.client.getPersonalBadgeLayout("123456789012345678"), undefined);
    assert.equal(harness.requests.length, 0);
    harness.setAccount("123456789012345678");
    await assert.rejects(harness.client.saveLocalBadgeLayout(harness.owner, layout), /account changed/);
});

test("OAuth and publication use identify authorization codes and an owner capability, never the visual account or a Discord account token", async () => {
    const harness = layoutClientHarness();
    const start = { clientId: "123456789012345678", state: "expected-state", ticket: "server-ticket", redirectUri: "https://api.testcord.dev/v1/badges/layouts/oauth/callback" };
    const location = start.redirectUri + "?code=identify-only-code&state=" + start.state;
    harness.setResponse({ ownerToken: "scoped-layout-owner-token", expiresAt: Date.now() + 3_600_000, clientBlindToken: await cryptoModule.computeClientBlindToken(harness.visual, harness.session.clientBlindSalt) });
    await assert.rejects(harness.client.finishLayoutAuthorization(harness.owner, start, location), /different account/);
    assert.equal(harness.client.hasLayoutAuthorization(harness.owner), false);
    harness.setResponse({ ownerToken: "scoped-layout-owner-token", expiresAt: Date.now() + 3_600_000, clientBlindToken: await cryptoModule.computeClientBlindToken(harness.owner, harness.session.clientBlindSalt) });
    await harness.client.finishLayoutAuthorization(harness.owner, start, location);
    harness.setResponse({ revision: 456 });
    await harness.client.publishBadgeLayout(harness.owner, { version: 1, order: ["discord:1"], cosmetics: [] }, 0);
    const write = harness.requests.at(-1);
    assert.ok(write);
    assert.equal(write.payload.ownerToken, "scoped-layout-owner-token");
    assert.equal(typeof write.payload.encryptedPayload, "string");
    assert.equal("discordId" in write.payload, false);
    assert.equal("clientBlindToken" in write.payload, false);
    assert.equal(JSON.stringify(harness.requests).includes(harness.owner), false);
    assert.equal(JSON.stringify(harness.requests).includes(harness.visual), false);
    assert.equal(harness.storage.size, 0);
    await assert.rejects(harness.client.publishBadgeLayout(harness.visual, { version: 1, order: [], cosmetics: [] }, 0), /real Discord account/);
});

test("the live profile and directory patches wrap full badge arrays and intercept native customization", () => {
    const profile = "class Profile{constructor(){this.userId='self';this._userProfile={badges:[{id:'premium'}]}}getBadges(){return[...this._userProfile.badges??[],...this._guildMemberProfile?.badges??[]]}getLegacyUsername(){return ''}};new Profile().getBadges()";
    const profilePatch = badgePatches("getLegacyUsername(){")[0];
    assert.match(profile, profilePatch.pattern);
    const result = runInNewContext(profile.replace(profilePatch.pattern, profilePatch.replacement), { $self: { getBadges: () => [{ id: "custom" }], applyProfileLayout: (badges: Array<{ id: string }>) => badges.toReversed() } });
    assert.equal(JSON.stringify(result), JSON.stringify([{ id: "premium" }, { id: "custom" }]));
    const directory = "function ej(e){let{displayedUserId:r}=e,h=i.useMemo(()=>null!=r?j.Ay.getBadges(r):[],[r]),{earnable:v,owned:y}=i.useMemo(()=>(0,p.in)(h),[h]);return y}let M=i.useMemo(()=>null!=R?j.Ay.getBadges(R):[],[R]),el=i.useCallback(()=>{null!=B&&(E({actionName:\"customize_your_badges_pressed\"}),et(),I.A.setState({isOpen:!0}),(0,b.openUserProfileModal)({userId:B}))},[B])";
    const replacements = badgePatches("badge_directory_closed");
    assert.equal([...directory.matchAll(replacements[0].pattern)].length, 2);
    assert.match(directory, replacements[1].pattern);
    assert.match(directory, replacements[2].pattern);
    const changed = replacements.reduce((text, patch) => text.replace(patch.pattern, patch.replacement), directory);
    assert.match(changed, /applyDirectoryGroups/);
    assert.match(changed, /openBadgeEditorChooser\(\(\)=>\{/);
    assert.match(changed, /setState\(\{isOpen:!0\}\)/);
});

test("customization prompts defer Discord's native editor and preserve its already-open profile check", () => {
    const patch = badgePatches("badge_directory_closed")[2];
    for (const alreadyOpen of [false, true]) {
        const calls: string[] = [];
        let nativeChoice: (() => void) | undefined;
        const original = '(()=>{E({actionName:"customize_your_badges_pressed"}),et(),I.A.setState({isOpen:!0}),(0,h.kN)(B)||(0,b.openUserProfileModal)({userId:B})})()';
        assert.match(original, patch.pattern);
        runInNewContext(original.replace(patch.pattern, patch.replacement), {
            E: () => calls.push("analytics"), et: () => calls.push("close-directory"), B: "self",
            I: { A: { setState: () => calls.push("native-editor") } }, h: { kN: () => alreadyOpen }, b: { openUserProfileModal: () => calls.push("open-profile") },
            $self: { openBadgeEditorChooser: (callback: () => void) => { calls.push("chooser"); nativeChoice = callback; } },
        });
        assert.deepEqual(calls, ["analytics", "close-directory", "chooser"]);
        assert.ok(nativeChoice);
        nativeChoice();
        assert.deepEqual(calls, ["analytics", "close-directory", "chooser", "native-editor", ...alreadyOpen ? [] : ["open-profile"]]);
    }
});

test("the profile customization button and coachmark prompt on opening but still close normally", () => {
    const profile = 'function eE(e){if(B.A.setState({isOpen:e}),!e){closeFocus()}}';
    const profilePatch = badgePatches("BadgeCustomizationPopout")[0];
    assert.match(profile, profilePatch.pattern);
    assert.match(profile.replace(profilePatch.pattern, profilePatch.replacement), /chooseBadgeEditorWhenOpening\(B\.A,e\)/);
    const coachmark = 'y.A.setState({isOpen:!0});y.A.setState({isOpen:!1})';
    const coachmarkPatch = badgePatches("BadgeCustomizationProfileCoachmark")[0];
    const changed = coachmark.replace(coachmarkPatch.pattern, coachmarkPatch.replacement);
    assert.match(changed, /chooseBadgeEditorWhenOpening\(y\.A,!0\)/);
    assert.match(changed, /y\.A\.setState\(\{isOpen:!1\}\)/);

    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("    chooseBadgeEditorWhenOpening(");
    const end = source.indexOf("\n    },", start);
    const method = "function " + source.slice(start, end).trimStart() + "\n}";
    const request = runInNewContext(ts.transpileModule(method, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\nchooseBadgeEditorWhenOpening;");
    const updates: boolean[] = [];
    const choices: Array<() => void> = [];
    const store = { setState: ({ isOpen }: { isOpen: boolean }) => updates.push(isOpen) };
    const plugin = { openBadgeEditorChooser: (choice: () => void) => choices.push(choice) };
    request.call(plugin, store, false);
    assert.deepEqual(updates, [false]);
    assert.equal(choices.length, 0);
    request.call(plugin, store, true);
    assert.deepEqual(updates, [false]);
    assert.equal(choices.length, 1);
    choices[0]();
    assert.deepEqual(updates, [false, true]);
});

test("the chooser opens only the selected editor and cancel changes nothing", () => {
    interface Element { type: string; props: { children: Array<Element | string>; onClick?: () => void } }
    const source = readFileSync(new URL("../src/plugins/_api/badges/BadgeLayoutEditor.tsx", import.meta.url), "utf8");
    const component = source.slice(source.indexOf("function BadgeEditorChoice("), source.indexOf("\nconst SafeBadgeEditorChoice"));
    const render = runInNewContext(ts.transpileModule(component, { compilerOptions: { target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.React } }).outputText + "\nBadgeEditorChoice;", {
        React: { createElement: (type: string, props: object, ...children: unknown[]) => ({ type, props: { ...props, children } }) },
        ...Object.fromEntries(["ModalRoot", "ModalHeader", "ModalContent", "ModalFooter", "ModalCloseButton", "Heading", "Paragraph", "Button"].map(name => [name, name])),
    });
    function findButton(node: Element, label: string): Element | undefined {
        if (node.type === "Button" && node.props.children.includes(label)) return node;
        for (const child of node.props.children) {
            if (typeof child !== "object") continue;
            const match = findButton(child, label);
            if (match) return match;
        }
        return undefined;
    }
    for (const [label, expected] of [["Discord Editor", "discord"], ["Testcord Editor", "testcord"], ["Cancel", undefined]]) {
        const calls: string[] = [];
        const tree = render({ modalProps: { onClose: () => calls.push("close-chooser") }, openDiscord: () => calls.push("discord"), openTestcord: () => calls.push("testcord") });
        assert.deepEqual(calls, []);
        const button = findButton(tree, label ?? "");
        assert.ok(button?.props.onClick);
        button.props.onClick();
        assert.deepEqual(calls, ["close-chooser", ...expected ? [expected] : []]);
    }
});

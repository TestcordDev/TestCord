/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes as nodeRandomBytes } from "node:crypto";
import * as fs from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as cryptoModule from "../src/plugins/_api/badges/badgeCrypto";
import { decryptBadgeLayoutBlob, encryptBadgeLayoutBlob, randomBytes } from "../src/plugins/_api/badges/badgeCrypto";
import * as layoutModule from "../src/plugins/_api/badges/layoutModel";
import { applyBadgeOrder, badgeLayoutKey, moveLayoutBadge, parsePersonalBadgeLayout, safeCosmeticIcon } from "../src/plugins/_api/badges/layoutModel";
import type { OwnerScope, OwnerSession } from "../src/plugins/_api/badges/native";
import { canonicalizeMatch } from "../src/utils/patches";

function badgePatches(find: string) {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const doubleStart = source.indexOf(`find: "${find}"`);
    const start = doubleStart !== -1 ? doubleStart : source.indexOf(`find: '${find}'`);
    assert.notEqual(start, -1);
    const next = source.indexOf("\n        {\n            find:", start + 1);
    const section = source.slice(start, next < 0 ? source.indexOf("\n    ],", start) : next);
    return [...section.matchAll(/match: (\/[^\n]+\/g?),\s*\n\s*replace: ("[^\n]+")/g)].map(match => {
        const literal = match[1];
        const end = literal.lastIndexOf("/");
        return { pattern: canonicalizeMatch(new RegExp(literal.slice(1, end), literal.slice(end + 1))), replacement: JSON.parse(match[2]) as string };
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

function loadBadgeModule<T>(name: string, globals: Record<string, unknown>, mocks: Record<string, unknown>): T {
    const source = readFileSync(new URL(`../src/plugins/_api/badges/${name}.ts`, import.meta.url), "utf8");
    const module = { exports: {} };
    runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText, {
        module, exports: module.exports, Date, AbortController, AbortSignal, URL, ...globals,
        require: (name: string) => { assert.ok(name in mocks, name); return mocks[name]; },
    });
    return module.exports as T;
}

function layoutClientHarness(
    secureStorage = new Map<string, OwnerSession>(),
    loadOwnerSession = async (scope: OwnerScope, id: string) => secureStorage.get(`${scope}:${id}`) ?? null,
) {
    const owner = "1464279455844274188";
    const visual = "996137713432530976";
    let actual = owner;
    const storage = new Map<string, unknown>();
    const helperSettings: { showGlobalSpoofedBadges?: boolean; showSharedCosmeticBadges?: boolean; } = {};
    const requests: Array<{ path: string; payload: Record<string, unknown>; headers: Record<string, string> }> = [];
    let response: object = {};
    const session = { sessionToken: "lookup-only-session", clientBlindSalt: randomBytes(32), badgeClientKey: randomBytes(32) };
    const stores = { AuthenticationStore: { getId: () => actual }, UserStore: { getCurrentUser: () => ({ id: visual }) }, UserProfileStore: { emitChange() {} } };
    const logger = { Logger: class { debug() {} } };
    const ownerSessions = loadBadgeModule<typeof import("../src/plugins/_api/badges/ownerSessions")>("ownerSessions", {
        IS_WEB: false,
        VencordNative: { pluginHelpers: { BadgeAPI: {
            loadOwnerSession,
            saveOwnerSession: async (scope: string, id: string, token: string, expiresAt: number) => { secureStorage.set(`${scope}:${id}`, { token, expiresAt }); return true; },
            forgetOwnerSession: async (scope: string, id: string, token?: string) => {
                const key = `${scope}:${id}`;
                if (token === undefined || secureStorage.get(key)?.token === token) return secureStorage.delete(key);
                return false;
            },
        } } },
    }, { "@utils/Logger": logger, "@webpack/common": stores });

    const cachedCustomBadges = new Map<string, cryptoModule.EncryptedBadgeRecord[]>();
    const mocks: Record<string, unknown> = {
        "@api/DataStore": { get: async (key: string) => storage.get(key), set: async (key: string, value: unknown) => { storage.set(key, value); }, del: async (key: string) => storage.delete(key) },
        "@api/Settings": { PlainSettings: { plugins: { TestcordHelper: helperSettings } } },
        "@utils/Logger": logger,
        "@webpack/common": stores,
        "./ownerSessions": ownerSessions,
        "./layoutModel": layoutModule,
        "./encryptedBadges": {
            getBadgeSessionForLayouts: async () => session,
            getCachedEncryptedCustomBadges: (id: string) => (cachedCustomBadges.get(id) ?? []).map(b => ({ ...b })),
            syncCachedCustomBadgeOrder: (id: string, next: cryptoModule.EncryptedBadgeRecord[]) => { cachedCustomBadges.set(id, next.map(b => ({ ...b }))); },
            TESTCORD_BADGE_API_BASE: "https://api.testcord.dev",
            TESTCORD_BADGE_SERVER_PUB_KEY: cryptoModule.bytesToBase64Url(randomBytes(32)),
        },
        "./badgeCrypto": { ...cryptoModule, sealClientEnvelope: async (_key: Uint8Array, _path: string, payload: object) => ({ wireBytes: new TextEncoder().encode(JSON.stringify(payload)), openResponse: async (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) }) },
    };
    let responseStatus = 200;
    const client = loadBadgeModule<typeof import("../src/plugins/_api/badges/personalLayouts")>("personalLayouts", {
        fetch: async (path: string, options: { body: ArrayBuffer; headers: Record<string, string> }) => {
            requests.push({ path, payload: JSON.parse(new TextDecoder().decode(options.body)), headers: options.headers });
            return new Response(JSON.stringify(response), { status: responseStatus });
        },
    }, mocks);
    return { client, ownerSessions, owner, visual, session, storage, requests, helperSettings, secureStorage, cachedCustomBadges, setAccount: (id: string) => { actual = id; }, setResponse: (value: object, status = 200) => { response = value; responseStatus = status; } };
}

test("publishBadgeLayout syncs customBadgeSlotHashes in shared order without leaking Discord IDs", async () => {
    const harness = layoutClientHarness();
    const { owner, session, cachedCustomBadges, ownerSessions } = harness;
    const badges = [
        { tooltip: "Owner", badge: "owner.png" },
        { tooltip: "Cat", badge: "cat.png" },
        { tooltip: "OG", badge: "ogbadge.png" },
    ];
    cachedCustomBadges.set(owner, badges);
    await ownerSessions.rememberOwnerSession("layout-owner", owner, "layout-owner-token", Date.now() + 3_600_000);
    harness.setResponse({ revision: 777 });

    const keyOf = (b: { tooltip: string; badge: string }) => `profile:external_badge_${encodeURIComponent(JSON.stringify([b.tooltip, b.badge]))}`;
    await harness.client.publishBadgeLayout(owner, {
        version: 1,
        order: ["discord:1", keyOf(badges[2]), keyOf(badges[0])],
        cosmetics: [],
    }, 0);

    const write = harness.requests.at(-1);
    assert.ok(write);
    const expectedSlots = await Promise.all([badges[2], badges[0], badges[1]].map(async b =>
        cryptoModule.bytesToBase64Url(await cryptoModule.computeBadgeSlotHash(owner, `${b.tooltip}:${b.badge}`, session.badgeClientKey))
    ));
    assert.deepEqual(write.payload.customBadgeSlotHashes, expectedSlots);
    assert.equal(JSON.stringify(harness.requests).includes(owner), false);
    assert.deepEqual(cachedCustomBadges.get(owner), [badges[2], badges[0], badges[1]]);
});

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

    const restarted = layoutClientHarness(harness.secureStorage);
    await restarted.ownerSessions.restoreOwnerSessions(restarted.owner);
    assert.equal(restarted.client.getLayoutOwnerToken(restarted.owner), "scoped-layout-owner-token");
    assert.equal(restarted.requests.length, 0);
    restarted.setResponse({}, 403);
    await assert.rejects(restarted.client.publishBadgeLayout(restarted.owner, { version: 1, order: ["discord:1"], cosmetics: [] }, 0), /authorize again/);
    assert.equal(restarted.client.hasLayoutAuthorization(restarted.owner), false);
    assert.equal(harness.secureStorage.size, 0);
});

test("owner sessions stay scoped to the signed-in account, ignore expired grants, and clear on logout", async () => {
    const harness = layoutClientHarness();
    const { owner, visual, ownerSessions, secureStorage } = harness;
    await ownerSessions.rememberOwnerSession("layout-owner", owner, "layout-token", Date.now() - 1);
    await ownerSessions.rememberOwnerSession("user-badge-owner", owner, "badge-token", Date.now() + 3_600_000);
    harness.setAccount(visual);
    assert.equal(ownerSessions.getOwnerToken("user-badge-owner", owner), null);
    await ownerSessions.restoreOwnerSessions(visual);
    assert.equal(ownerSessions.getOwnerToken("user-badge-owner", visual), null);
    harness.setAccount(owner);
    await ownerSessions.restoreOwnerSessions(owner);
    assert.equal(ownerSessions.getOwnerToken("layout-owner", owner), null);
    assert.equal(ownerSessions.getOwnerToken("user-badge-owner", owner), "badge-token");
    harness.setAccount("");
    ownerSessions.resetOwnerSessions(true);
    assert.equal(secureStorage.size, 0);
    assert.equal(ownerSessions.getOwnerToken("user-badge-owner", owner), null);
});

test("owner session restoration retries startup misses without duplicating in-flight reads", async () => {
    const attempts: OwnerScope[] = [];
    const expiresAt = Date.now() + 3_600_000;
    let ready = false;
    const { ownerSessions, owner, requests } = layoutClientHarness(undefined, async scope => {
        attempts.push(scope);
        if (ready) return { token: `${scope}-token`, expiresAt };
        if (scope === "layout-owner") return null;
        throw new Error("Secure storage is not ready");
    });
    await Promise.all([ownerSessions.restoreOwnerSessions(owner), ownerSessions.restoreOwnerSessions(owner)]);
    assert.deepEqual(attempts, ["layout-owner", "user-badge-owner"]);
    assert.equal(ownerSessions.getOwnerToken("layout-owner", owner), null);

    ready = true;
    await ownerSessions.restoreOwnerSessions(owner);
    assert.equal(ownerSessions.getOwnerToken("layout-owner", owner), "layout-owner-token");
    assert.equal(ownerSessions.getOwnerToken("user-badge-owner", owner), "user-badge-owner-token");
    await ownerSessions.restoreOwnerSessions(owner);
    assert.deepEqual(attempts, ["layout-owner", "user-badge-owner", "layout-owner", "user-badge-owner"]);
    assert.equal(requests.length, 0);
});

test("a pending restore cannot bring back a forgotten owner session", async () => {
    const pending = Promise.withResolvers<OwnerSession>();
    const { ownerSessions, owner } = layoutClientHarness(undefined, async scope => scope === "layout-owner" ? pending.promise : null);
    const expiresAt = Date.now() + 3_600_000;
    const restore = ownerSessions.restoreOwnerSessions(owner);
    await ownerSessions.rememberOwnerSession("layout-owner", owner, "new-token", expiresAt);
    await ownerSessions.forgetOwnerSession("layout-owner", owner, "new-token");
    pending.resolve({ token: "old-token", expiresAt });
    await restore;
    assert.equal(ownerSessions.getOwnerToken("layout-owner", owner), null);
});

test("desktop storage encrypts owner sessions and rejects expired, misplaced or untrusted requests", t => {
    const dataDir = fs.mkdtempSync(path.join(tmpdir(), "badge-owner-test-"));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const key = nodeRandomBytes(32);
    let available = true;
    let backend = "basic_text";
    const mocks = {
        "@main/utils/constants": { DATA_DIR: dataDir },
        crypto: { randomUUID: () => "test" }, fs, path,
        electron: { safeStorage: {
            isEncryptionAvailable: () => available,
            getSelectedStorageBackend: () => backend,
            encryptString(value: string) {
                const iv = nodeRandomBytes(12);
                const cipher = createCipheriv("aes-256-gcm", key, iv);
                const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
                return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
            },
            decryptString(value: Buffer) {
                const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
                decipher.setAuthTag(value.subarray(12, 28));
                return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
            },
        } },
    };
    const loadNative = (platform: string) => loadBadgeModule<typeof import("../src/plugins/_api/badges/native")>("native", { process: { platform } }, mocks);
    const native = loadNative("win32");
    const frame = (origin: string) => ({ senderFrame: { origin, parent: null } }) as Electron.IpcMainInvokeEvent;
    const trusted = frame("https://discord.com");
    const owner = "1464279455844274188";
    const other = "996137713432530976";
    const token = "owner-token." + "a".repeat(43);
    const expiresAt = Date.now() + 60_000;
    const scope = "layout-owner";
    const stored = (id: string) => path.join(dataDir, "badge-owner-sessions", `${scope}-${id}.enc`);

    assert.equal(native.saveOwnerSession(trusted, scope, "../invalid", token, expiresAt), false);
    assert.equal(native.saveOwnerSession(trusted, scope, owner, token, expiresAt), true);
    assert.equal(fs.readFileSync(stored(owner)).includes(token), false);
    assert.equal(loadNative("win32").loadOwnerSession(trusted, scope, owner)?.token, token);
    assert.equal(native.loadOwnerSession(frame("https://example.com"), scope, owner), null);
    fs.copyFileSync(stored(owner), stored(other));
    assert.equal(native.loadOwnerSession(trusted, scope, other), null);
    assert.equal(native.forgetOwnerSession(trusted, scope, owner, "other-token." + "a".repeat(43)), false);

    const linux = loadNative("linux");
    assert.equal(linux.saveOwnerSession(trusted, scope, owner, token, expiresAt), false);
    backend = "gnome_libsecret";
    assert.equal(linux.loadOwnerSession(trusted, scope, owner)?.token, token);
    available = false;
    assert.equal(native.saveOwnerSession(trusted, scope, other, token, expiresAt), false);
    available = true;
    assert.equal(native.saveOwnerSession(trusted, scope, owner, token, Date.now() + 20_000), true);
    assert.equal(native.loadOwnerSession(trusted, scope, owner), null);
    assert.equal(fs.existsSync(stored(owner)), false);
});

test("the live profile and directory patches wrap full badge arrays and intercept native customization", () => {
    const profile = "class Profile{constructor(){this.userId='self';this._userProfile={badges:[{id:'premium'}]}}getBadges(){return[...this._userProfile.badges??[],...this._guildMemberProfile?.badges??[]]}getLegacyUsername(){return ''}};new Profile().getBadges()";
    const profilePatch = badgePatches("getLegacyUsername(){")[0];
    assert.match(profile, profilePatch.pattern);
    const result = runInNewContext(profile.replace(profilePatch.pattern, profilePatch.replacement), { $self: { getBadges: () => [{ id: "custom" }], applyProfileLayout: (badges: Array<{ id: string }>) => badges.toReversed() } });
    assert.equal(JSON.stringify(result), JSON.stringify([{ id: "premium" }, { id: "custom" }]));
    const directory = "function ej(e){let{displayedUserId:r}=e,h=i.useMemo(()=>null!=r?j.Ay.getBadges(r):[],[r]),{earnable:v,owned:y}=i.useMemo(()=>(0,p.in)(h),[h]);return y}let M=i.useMemo(()=>null!=R?j.Ay.getBadges(R):[],[R]),el=i.useCallback(()=>{null!=B&&(E({actionName:\"customize_your_badges_pressed\"}),et(),I.A.setState({isOpen:!0}),(0,b.openUserProfileModal)({userId:B}))},[B])";
    const replacements = badgePatches('"BadgeDirectoryPanel"');
    assert.equal([...directory.matchAll(replacements[0].pattern)].length, 2);
    assert.match(directory, replacements[1].pattern);
    assert.match(directory, replacements[2].pattern);
    const changed = replacements.reduce((text, patch) => text.replace(patch.pattern, patch.replacement), directory);
    assert.match(changed, /applyDirectoryGroups\(\(0,p\.in\)\(h\),h\)/);
    assert.doesNotMatch(changed, /\$[1-9]/);
    assert.match(changed, /openBadgeEditorChooser\(\(\)=>\{/);
    assert.match(changed, /setState\(\{isOpen:!0\}\)/);
    const wrappedByEquiTweaks = directory.replace(/(\(\)=>null!=([A-Za-z_$][\w$]*)\?)(j\.Ay\.getBadges\(\2\))(?=:\[\],\[\2\]\))/g, "$1$et.filterBadges($3,$2)");
    assert.equal([...wrappedByEquiTweaks.matchAll(replacements[0].pattern)].length, 2);
    assert.equal(
        wrappedByEquiTweaks.replace(replacements[0].pattern, replacements[0].replacement),
        directory.replace(replacements[0].pattern, replacements[0].replacement)
            .replace(/(\(\)=>null!=([A-Za-z_$][\w$]*)\?)(\$self\.getCombinedDirectoryBadges\(j\.Ay\.getBadges\(\2\),\2\))(?=:\[\],\[\2\]\))/g, "$1$et.filterBadges($3,$2)")
    );
});

test("badge refresh sits next to Close and uses the displayed user even when no badge is selected", () => {
    const patch = badgePatches('"BadgeDirectoryPanel"').find(p => p.replacement.includes("renderDirectoryCloseControls"));
    assert.ok(patch);
    const dialog = 'function detail(e){return(0,l.jsxs)("div",{role:"tabpanel",children:[(0,l.jsx)("div",{className:s.detail,children:(0,l.jsx)(o.J,{onClick:e.onClose,size:"sm"})})]})}'
        + 'function shell(e){let q=!1,Q=!1,J=null;return(0,l.jsxs)("div",{children:[(q||Q||null==J)&&(0,l.jsx)("div",{className:s.close,children:(0,l.jsx)(o.J,{size:"sm",onClick:e.onClose})})]})}';
    assert.equal([...dialog.matchAll(patch.pattern)].length, 2);
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const start = source.indexOf("    renderDirectoryCloseControls(");
    const method = "function " + source.slice(start, source.indexOf("\n    },", start)).trimStart() + "\n}";
    const { outputText } = ts.transpileModule(method, { compilerOptions: { target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.React } });
    const jsx = (_: unknown, props: unknown) => props;
    const { detail, shell } = runInNewContext(
        outputText + "\nconst $self = { renderDirectoryCloseControls };\n" + dialog.replace(patch.pattern, patch.replacement) + ";({ detail, shell });",
        {
            l: { jsx, jsxs: jsx }, s: { detail: "detail", close: "close" }, o: { J: "CloseButton" },
            React: { createElement: (type: string, props: unknown, ...children: unknown[]) => ({ type, props, children }) },
            Flex: "Flex", BadgeDirectoryRefreshButton: "RefreshButton", UserStore: { getCurrentUser: () => ({ id: "self" }) },
        }
    );

    const onClose = () => "close";
    for (const [render, props, userId] of [
        [detail, { displayedUserId: "other-user" }, "other-user"],
        [shell, { targetUserId: "other-user" }, "other-user"],
        [shell, { targetUserId: "other-user", viewingCurrentUserBadges: true }, "self"],
        [shell, {}, "self"],
    ] as const) {
        const { children: [{ children: { children: [refresh, close] } }] } = render({ ...props, onClose });
        assert.equal(refresh.type, "RefreshButton");
        assert.equal(refresh.props.userId, userId);
        assert.equal(close.onClick, onClose);
    }
});

test("refresh waits for a forced lookup of the displayed user's badges and updates open views on success", async () => {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const refresh = source.slice(source.indexOf("interface BadgeDirectoryRefreshButtonProps"), source.indexOf("export default definePlugin("));
    const invalidate = source.slice(source.indexOf("function updateBadgeLayoutViews()"), source.indexOf("const EMPTY_BADGES"));
    const { outputText } = ts.transpileModule(invalidate + refresh, { compilerOptions: { target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.React } });
    const calls: [string, boolean][] = [];
    const changes: string[] = [];
    const toasts: string[] = [];
    let refreshing = false;
    let pending = Promise.withResolvers<boolean>();
    const tickBadgesCache = new Map([["other-user", "stale"]]);
    const tickDirectoryIdCache = new Map([["other-user", "stale"]]);
    const render: () => {
        props: { text: string; };
        child(props: object): { props: { disabled: boolean; "aria-label": string; onClick(): Promise<void>; }; child: { type: string; }; };
    } = runInNewContext(
        outputText + '\n() => BadgeDirectoryRefreshButton({ userId: "other-user" });',
        {
            ErrorBoundary: { wrap: (component: unknown) => component }, Button: "Button", Tooltip: "Tooltip", RestartIcon: "RestartIcon",
            React: { createElement: (type: string, props: unknown, child: unknown) => ({ type, props, child }) },
            useState: () => [refreshing, (value: boolean) => { refreshing = value; }],
            lookupUserBadgesNow: (id: string, force: boolean) => { calls.push([id, force]); return pending.promise; },
            DirectoryBadges: {}, HydratedNativeDirectoryBadges: new Map(), tickBadgesCache, tickDirectoryIdCache,
            UserProfileStore: { emitChange: () => changes.push("profile") }, nativeDirectoryStore: { emitChange: () => changes.push("directory") },
            showToast: (_: string, type: string) => toasts.push(type), Toasts: { Type: { SUCCESS: "success", FAILURE: "failure" } },
        }
    );

    const button = () => render().child({});
    assert.equal(render().props.text, "Refresh Testcord Badges");
    assert.equal(button().props["aria-label"], "Refresh Testcord Badges");
    assert.equal(button().child.type, "RestartIcon");
    const success = button().props.onClick();
    assert.equal(button().props.disabled, true);
    assert.deepEqual(calls, [["other-user", true]]);
    assert.deepEqual(changes, []);
    pending.resolve(true);
    await success;
    assert.equal(button().props.disabled, false);
    assert.deepEqual(changes, ["profile", "directory"]);
    assert.equal(tickBadgesCache.size + tickDirectoryIdCache.size, 0);

    for (const unavailable of [false, new Error("offline")]) {
        pending = Promise.withResolvers<boolean>();
        const failure = button().props.onClick();
        if (unavailable === false) pending.resolve(false);
        else pending.reject(unavailable);
        await failure;
        assert.equal(button().props.disabled, false);
    }
    assert.deepEqual(changes, ["profile", "directory"]);
    assert.deepEqual(toasts, ["success", "failure", "failure"]);
});

test("customization prompts defer Discord's native editor and preserve its already-open profile check", () => {
    const patch = badgePatches('"BadgeDirectoryPanel"')[2];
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

test("shared native cosmetics hydrate full Discord catalog tiers, rarity and labels for both new and legacy snapshots", () => {
    const primordialIcon = "https://cdn.discordapp.com/assets/content/1d8caace0299b12bcc469c35ce927e838abd9c645a22fe7c556f4394e57fa79b.svg";
    const baseAccountAge = {
        badge_id: 18,
        name: "Account Age",
        description: "Have an active Discord account for 1 year to unlock this badge.",
        owned: false,
        rarity: 1,
        tiers: [
            { key: "account_age_1", name: "Seed", rarity: 1, owned: false, simple_icon_url: "https://cdn.discordapp.com/assets/content/seed.svg" },
            { key: "account_age_10", name: "Primordial", rarity: 5, owned: false, simple_icon_url: primordialIcon, complex_icon_static_url: "https://cdn.discordapp.com/assets/content/tree.png" },
        ],
    };

    // Legacy snapshot without currentTier/infoLabel/rarity still matches Primordial via icon/description/date
    const legacyHydrated = layoutModule.hydrateSharedNativeDirectoryBadge(baseAccountAge, {
        key: "cosmetic:discord:18",
        name: "Account Age",
        iconSrc: primordialIcon,
        detail: "Have an active Discord account for 1 year to unlock this badge.",
        description: "Account Age Primordial",
        obtainedAt: "2016-04-08T12:00:00.000Z",
    });
    assert.equal(legacyHydrated.owned, true);
    assert.equal(legacyHydrated.cosmetic, true);
    assert.equal(legacyHydrated.layoutKey, "cosmetic:discord:18");
    assert.equal(legacyHydrated.current_tier, "account_age_10");
    assert.equal(legacyHydrated.next_tier, undefined);
    assert.equal(legacyHydrated.rarity, 5);
    assert.match(legacyHydrated.info_label ?? "", /\d+ years old/);
    assert.deepEqual(legacyHydrated.tiers?.map(t => t.owned), [true, true]);
    assert.deepEqual(legacyHydrated.progress, []);

    // New snapshot preserves explicit infoLabel, rarity and currentTier
    const parsed = parsePersonalBadgeLayout({
        version: 1,
        order: ["cosmetic:discord:18"],
        cosmetics: [{
            key: "cosmetic:discord:18",
            name: "Account Age",
            iconSrc: primordialIcon,
            infoLabel: "10 years old",
            rarity: 5,
            currentTier: "account_age_10",
            obtainedAt: "2016-04-08T12:00:00.000Z",
        }],
    });
    assert.ok(parsed);
    const hydrated = layoutModule.hydrateSharedNativeDirectoryBadge(baseAccountAge, parsed.cosmetics[0]);
    assert.equal(hydrated.info_label, "10 years old");
    assert.equal(hydrated.current_tier, "account_age_10");
    assert.equal(hydrated.rarity, 5);
});

test("profiles and directories show shared cosmetics once and can hide them for other users without hiding earned badges", async () => {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const extractMethod = (name: string, nextName: string) => {
        const start = source.indexOf(`    ${name}(`);
        const end = source.indexOf(`    ${nextName}`, start);
        return "function " + source.slice(start, end).trimStart().replace(/,\s*$/, "");
    };
    const sharedLayout = {
        version: 1 as const,
        order: ["cosmetic:profile:external_owner", "cosmetic:discord:18", "cosmetic:profile:external_spoof_only"],
        cosmetics: [
            { key: "cosmetic:profile:external_owner", name: "Testcord Owner", iconSrc: "https://git.testcord.dev/owner.png" },
            { key: "cosmetic:discord:18", name: "Account Age", iconSrc: "https://cdn.discordapp.com/assets/content/primordial.svg", infoLabel: "10 years old", rarity: 5, currentTier: "account_age_10", obtainedAt: "2016-04-08T12:00:00.000Z" },
            { key: "cosmetic:profile:external_spoof_only", name: "Spoof Only", iconSrc: "https://git.testcord.dev/spoof.png" },
        ],
    };
    const { client, owner, visual, session, helperSettings } = layoutClientHarness();
    const otherUser = "123456789012345678";
    const key = session.badgeClientKey;
    const payload = cryptoModule.bytesToBase64Url(await encryptBadgeLayoutBlob(otherUser, sharedLayout, key));
    await client.acceptSyncedBadgeLayout(otherUser, { payload, revision: 1 }, key);
    await client.saveLocalBadgeLayout(owner, sharedLayout);
    const directoryOwners = new WeakMap<object, string>();
    const HydratedNativeDirectoryBadges = new Map<string, unknown>();
    const tickDirectoryIdCache = new Map();
    const ctx = {
        ...layoutModule,
        ...client,
        PlainSettings: { plugins: { TestcordHelper: helperSettings } },
        UserStore: { getCurrentUser: () => ({ id: visual }) },
        EMPTY_BADGES: [],
        DirectoryBadges: {},
        directoryOwners,
        HydratedNativeDirectoryBadges,
        tickDirectoryIdCache,
        scheduleTickBadgeCacheClear: () => queueMicrotask(() => tickDirectoryIdCache.clear()),
        toDirectoryBadge: (b: { id: string; name?: string; iconSrc?: string; layoutKey?: string; cosmetic?: boolean }, uid: string) => ({
            badge_id: `vc-${uid}-${b.id}`, layoutKey: b.layoutKey ?? layoutModule.badgeLayoutKey(b), cosmetic: b.cosmetic, name: b.name, owned: true, simple_icon_url: b.iconSrc,
        }),
    };
    const helpers = source.slice(source.indexOf("function globalSpoofsVisible("), source.indexOf("\nfunction getCurrentBadgeCandidates("));
    const methods = [
        extractMethod("getDirectoryBadge", "getDirectoryBadges"),
        extractMethod("getDirectoryBadges", "openBadgeLayoutEditor"),
        extractMethod("applyProfileLayout", "getCombinedDirectoryBadges"),
        extractMethod("getCombinedDirectoryBadges", "applyDirectoryGroups"),
        extractMethod("getDirectoryBadgeId", "renderBadgeComponent"),
    ];
    const { getDirectoryBadge, getDirectoryBadges, applyProfileLayout, getCombinedDirectoryBadges, getDirectoryBadgeId } = runInNewContext(
        ts.transpileModule([helpers, ...methods].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText
        + "\n({ getDirectoryBadge, getDirectoryBadges, applyProfileLayout, getCombinedDirectoryBadges, getDirectoryBadgeId });", ctx
    );

    // Other viewer sees user's real Testcord Owner + real Account Age (tier 1) + shared layout
    const viewerPlugin = {
        getBadges: () => [{ id: "external_owner", name: "Testcord Owner", iconSrc: "https://git.testcord.dev/owner.png" }],
        getDirectoryBadges,
    };
    const earnedProfile = [
        { id: "account_age", description: "Account Age Seed" },
        { id: "external_owner", name: "Testcord Owner", iconSrc: "https://git.testcord.dev/owner.png" },
    ];
    const earnedNative = { badge_id: 18, name: "Account Age", owned: true, current_tier: "account_age_1", tiers: [{ key: "account_age_1", name: "Seed", owned: true }, { key: "account_age_10", name: "Primordial", owned: false, rarity: 5 }] };
    assert.deepEqual(applyProfileLayout(earnedProfile, otherUser), earnedProfile.toReversed());
    const earnedDir = getCombinedDirectoryBadges.call(viewerPlugin, [earnedNative], otherUser);
    assert.equal(earnedDir.length, 2);
    assert.equal(earnedDir[0], earnedNative);
    assert.equal(earnedDir[1].name, "Testcord Owner");

    helperSettings.showGlobalSpoofedBadges = true;
    const viewerProfile = applyProfileLayout(earnedProfile, otherUser);
    assert.equal(viewerProfile.length, 3);
    assert.deepEqual(viewerProfile.map((b: { name?: string }) => b.name), ["Testcord Owner", "Account Age", "Spoof Only"]);
    assert.equal(getDirectoryBadgeId.call(viewerPlugin, viewerProfile[1].id, otherUser), 18);

    const viewerDir = getCombinedDirectoryBadges.call(viewerPlugin, [earnedNative], otherUser);
    assert.equal(viewerDir.filter((b: { owned?: boolean }) => b.owned).length, 3);
    const hydratedAge = viewerDir.find((b: { badge_id: number | string }) => b.badge_id === 18);
    assert.equal(hydratedAge.current_tier, "account_age_10");
    assert.equal(hydratedAge.info_label, "10 years old");

    await Promise.resolve();
    helperSettings.showSharedCosmeticBadges = false;
    assert.deepEqual(applyProfileLayout(earnedProfile, otherUser), earnedProfile.toReversed());
    const filteredDir = getCombinedDirectoryBadges.call(viewerPlugin, [earnedNative], otherUser);
    assert.equal(filteredDir.length, 2);
    assert.equal(filteredDir[0], earnedNative);
    assert.equal(filteredDir[1].name, "Testcord Owner");
    assert.equal(getDirectoryBadgeId.call(viewerPlugin, viewerProfile[1].id, otherUser), undefined);
    assert.equal(getDirectoryBadge(18, otherUser), undefined);

    helperSettings.showGlobalSpoofedBadges = false;
    // Self viewer with FakeUserSwitcher active sees local spoofed badges once, never doubled
    const selfPlugin = {
        getBadges: () => [{ id: "external_owner", cosmetic: true, name: "Testcord Owner", iconSrc: "https://git.testcord.dev/owner.png" }],
        getDirectoryBadges,
    };
    const selfDir = getCombinedDirectoryBadges.call(selfPlugin, [
        { badge_id: 18, name: "Account Age", cosmetic: true, owned: true, current_tier: "account_age_10", info_label: "10 years old" },
    ], visual);
    assert.equal(selfDir.filter((b: { owned?: boolean }) => b.owned).length, 3);
    assert.equal(selfDir.filter((b: { name?: string }) => b.name === "Account Age").length, 1);
    assert.equal(selfDir.filter((b: { name?: string }) => b.name === "Testcord Owner").length, 1);

    helperSettings.showGlobalSpoofedBadges = true;
    helperSettings.showSharedCosmeticBadges = true;
    assert.deepEqual(applyProfileLayout(earnedProfile, otherUser), viewerProfile);
});

test("getDirectoryBadge and getDirectoryBadgeId never re-enter nativeDirectoryStore.getBadges", () => {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const extractMethod = (name: string, nextName: string) => {
        const start = source.indexOf(`    ${name}(`);
        const end = source.indexOf(`    ${nextName}`, start);
        return "function " + source.slice(start, end).trimStart().replace(/,\s*$/, "");
    };
    const sharedLayout = {
        version: 1 as const,
        order: ["cosmetic:discord:18"],
        cosmetics: [
            { key: "cosmetic:discord:18", name: "Account Age", iconSrc: "https://cdn.discordapp.com/assets/content/primordial.svg", infoLabel: "10 years old", rarity: 5, currentTier: "account_age_10" },
        ],
    };
    const sharedProfiles = [{ id: "tc-shared-cosmetic:discord:18", layoutKey: "cosmetic:discord:18", cosmetic: true, name: "Account Age", iconSrc: "https://cdn.discordapp.com/assets/content/primordial.svg" }];
    const HydratedNativeDirectoryBadges = new Map<string, unknown>();
    const directoryOwners = new WeakMap<object, string>();
    const ctx = {
        ...layoutModule,
        DirectoryBadges: { "vc-custom": { badge_id: "vc-custom", name: "Custom" } },
        HydratedNativeDirectoryBadges,
        directoryOwners,
        tickDirectoryIdCache: new Map(),
        scheduleTickBadgeCacheClear: () => undefined,
        nativeDirectoryStore: {
            getBadges() {
                throw new Error("Re-entrant nativeDirectoryStore.getBadges call would recurse with FakeUserSwitcher");
            },
        },
        getPersonalBadgeLayout: () => sharedLayout,
        getSharedCosmeticBadges: () => sharedProfiles,
        getVisibleBadgeLayoutCosmetics: () => sharedLayout.cosmetics,
        globalSpoofsVisible: () => true,
        sharedCosmeticsFor: () => sharedProfiles,
        toDirectoryBadge: (b: { id: string; name?: string; iconSrc?: string; layoutKey?: string; cosmetic?: boolean }, uid: string) => ({
            badge_id: `vc-${uid}-${b.id}`, layoutKey: b.layoutKey ?? layoutModule.badgeLayoutKey(b), cosmetic: b.cosmetic, name: b.name, owned: true, simple_icon_url: b.iconSrc,
        }),
    };
    const getDirectoryBadge = runInNewContext(ts.transpileModule(extractMethod("getDirectoryBadge", "getDirectoryBadges"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetDirectoryBadge;", ctx);
    const getDirectoryBadges = runInNewContext(ts.transpileModule(extractMethod("getDirectoryBadges", "openBadgeLayoutEditor"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetDirectoryBadges;", ctx);
    const getCombinedDirectoryBadges = runInNewContext(ts.transpileModule(extractMethod("getCombinedDirectoryBadges", "applyDirectoryGroups"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetCombinedDirectoryBadges;", ctx);
    const getDirectoryBadgeId = runInNewContext(ts.transpileModule(extractMethod("getDirectoryBadgeId", "renderBadgeComponent"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetDirectoryBadgeId;", ctx);

    // Calling getDirectoryBadge before hydration returns undefined without calling nativeDirectoryStore.getBadges
    assert.equal(getDirectoryBadge(18, "user-1"), undefined);
    assert.deepEqual(getDirectoryBadge("vc-custom", "user-1"), { badge_id: "vc-custom", name: "Custom" });

    // getDirectoryBadgeId resolves shared native badge ID without calling nativeDirectoryStore.getBadges
    const plugin = { getBadges: () => [], getDirectoryBadges };
    assert.equal(getDirectoryBadgeId.call(plugin, "tc-shared-cosmetic:discord:18", "user-1"), 18);

    // After directory hydration for another viewer, getDirectoryBadge returns the cached hydrated badge
    getCombinedDirectoryBadges.call(plugin, [{ badge_id: 18, name: "Account Age", owned: false, tiers: [{ key: "account_age_10", name: "Primordial", owned: false, rarity: 5 }] }], "user-1");
    assert.equal(getDirectoryBadge(18, "user-1")?.current_tier, "account_age_10");

    // When FakeUserSwitcher owns the cosmetic locally, stale hydrated entry is evicted
    getCombinedDirectoryBadges.call(plugin, [{ badge_id: 18, name: "Account Age", cosmetic: true, owned: true, current_tier: "account_age_10" }], "user-1");
    assert.equal(getDirectoryBadge(18, "user-1"), undefined);
});

test("shared Account Age hydrates full tiers for other viewers even when target nativeBadges omits or lacks tiers", () => {
    const source = readFileSync(new URL("../src/plugins/_api/badges/index.tsx", import.meta.url), "utf8");
    const extractMethod = (name: string, nextName: string) => {
        const start = source.indexOf(`    ${name}(`);
        const end = source.indexOf(`    ${nextName}`, start);
        return "function " + source.slice(start, end).trimStart().replace(/,\s*$/, "");
    };
    const primordialIcon = "https://cdn.discordapp.com/assets/content/1d8caace0299b12bcc469c35ce927e838abd9c645a22fe7c556f4394e57fa79b.svg";
    const primordialArt = "https://cdn.discordapp.com/assets/content/primordial-tree.png";
    const sharedLayout = {
        version: 1 as const,
        order: ["cosmetic:discord:18"],
        cosmetics: [{
            key: "cosmetic:discord:18",
            name: "Account Age",
            iconSrc: primordialIcon,
            largeIconSrc: primordialArt,
            detail: "Have an active Discord account for 1 year to unlock this badge.",
            description: "Account Age Primordial",
            infoLabel: "10 years old",
            rarity: 5,
            obtainedAt: "2016-04-08T12:00:00.000Z",
        }],
    };
    const sharedProfiles = [{ id: "tc-shared-cosmetic:discord:18", layoutKey: "cosmetic:discord:18", cosmetic: true, name: "Account Age", iconSrc: primordialIcon, largeIconSrc: primordialArt, detail: sharedLayout.cosmetics[0].detail, infoLabel: "10 years old", rarity: 5, obtainedAt: "2016-04-08T12:00:00.000Z" }];

    // Case 1: target user's nativeBadges does NOT include badge 18, viewer's catalog has it
    const Hydrated1 = new Map<string, unknown>();
    const ctx1 = {
        ...layoutModule,
        HydratedNativeDirectoryBadges: Hydrated1,
        NativeCatalogTemplates: new Map<number, unknown>(),
        directoryOwners: new WeakMap<object, string>(),
        UserStore: { getCurrentUser: () => ({ id: "viewer-1" }) },
        // Viewing another user's shared cosmetics is the opt-in global-spoof feature.
        Settings: { plugins: { TestcordHelper: { showGlobalSpoofedBadges: true } } },
        nativeDirectoryStore: {
            getBadgeById(id: number, uid?: string) {
                if (id !== 18 || uid === "target-1") return undefined;
                return {
                    badge_id: 18,
                    name: "Account Age",
                    description: "Have an active Discord account for 1 year to unlock this badge.",
                    tier_obtained_at: { one_year: "2025-01-01T00:00:00.000Z" },
                    progress: [{ progress_type: 1, current: 10, floor: 0, threshold: 365, unit: "days", window: null, progress_helper_text: "355 days" }],
                    tiers: [
                        { key: "one_year", name: "Seed", rarity: 1, owned: true, simple_icon_url: "https://cdn.discordapp.com/assets/content/seed.svg" },
                        { key: "ten_years", name: "Primordial", rarity: 5, owned: false, simple_icon_url: primordialIcon, complex_icon_static_url: primordialArt },
                    ],
                };
            },
            getBadges: () => [],
        },
        getPersonalBadgeLayout: () => sharedLayout,
        getSharedCosmeticBadges: () => sharedProfiles,
        getVisibleBadgeLayoutCosmetics: () => sharedLayout.cosmetics,
        globalSpoofsVisible: () => true,
        sharedCosmeticsFor: () => sharedProfiles,
        toDirectoryBadge: (b: { id: string; name?: string; iconSrc?: string; layoutKey?: string; cosmetic?: boolean }, uid: string) => ({
            badge_id: `vc-${uid}-${b.id}`, layoutKey: b.layoutKey ?? layoutModule.badgeLayoutKey(b), cosmetic: b.cosmetic, name: b.name, owned: true, simple_icon_url: b.iconSrc, tiers: [],
        }),
    };
    const getDirectoryBadges1 = runInNewContext(ts.transpileModule(extractMethod("getDirectoryBadges", "openBadgeLayoutEditor"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetDirectoryBadges;", ctx1);
    const getCombined1 = runInNewContext(ts.transpileModule(extractMethod("getCombinedDirectoryBadges", "applyDirectoryGroups"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetCombinedDirectoryBadges;", ctx1);
    const result1 = getCombined1.call({ getBadges: () => [], getDirectoryBadges: getDirectoryBadges1 }, [], "target-1");
    assert.equal(result1.length, 1);
    assert.equal(result1[0].badge_id, 18);
    assert.equal(result1[0].current_tier, "ten_years");
    assert.equal(result1[0].tiers.length, 2);
    assert.deepEqual(result1[0].tiers.map((t: { owned?: boolean }) => t.owned), [true, true]);
    assert.deepEqual(result1[0].tier_obtained_at, {});
    assert.deepEqual(result1[0].progress, []);
    assert.equal(Hydrated1.get("target-1:18"), result1[0]);

    // Case 2: neither target nativeBadges nor viewer nativeDirectoryStore has badge 18 yet -> built-in 10-tier fallback
    const Hydrated2 = new Map<string, unknown>();
    const ctx2 = {
        ...ctx1,
        HydratedNativeDirectoryBadges: Hydrated2,
        NativeCatalogTemplates: new Map<number, unknown>(),
        directoryOwners: new WeakMap<object, string>(),
        nativeDirectoryStore: { getBadgeById: () => undefined, getBadges: () => [] },
    };
    const getDirectoryBadges2 = runInNewContext(ts.transpileModule(extractMethod("getDirectoryBadges", "openBadgeLayoutEditor"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetDirectoryBadges;", ctx2);
    const getCombined2 = runInNewContext(ts.transpileModule(extractMethod("getCombinedDirectoryBadges", "applyDirectoryGroups"), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText + "\ngetCombinedDirectoryBadges;", ctx2);
    const result2 = getCombined2.call({ getBadges: () => [], getDirectoryBadges: getDirectoryBadges2 }, [{ badge_id: 18, name: "Account Age", owned: false, tiers: [] }], "target-1");
    assert.equal(result2.length, 1);
    assert.equal(result2[0].badge_id, 18);
    assert.equal(result2[0].current_tier, "ten_years");
    assert.equal(result2[0].tiers.length, 10);
    assert.equal(result2[0].tiers[9].name, "Primordial");
    assert.equal(result2[0].tiers[9].complex_icon_static_url, primordialArt);
    assert.equal(result2[0].tiers.every((t: { owned?: boolean }) => t.owned === true), true);
    assert.deepEqual(result2[0].progress, []);
});

function encryptedBadgeClientHarness() {
    const source = readFileSync(new URL("../src/plugins/_api/badges/encryptedBadges.ts", import.meta.url), "utf8");
    const module = { exports: {} };
    const layouts = new Map<string, { layout: object; revision: number }>();
    const authorizations = new Map<string, cryptoModule.VerifiedUserBadgeRecord>();
    const queries: Array<Record<string, unknown>> = [];
    const mirror: Record<string, cryptoModule.EncryptedBadgeRecord[]> = {};
    let response: cryptoModule.BadgeQueryResponse = { badges: {} };
    let changes = 0;
    let blindTokenCalls = 0;
    let sessionCount = 0;
    const mocks: Record<string, unknown> = {
        "@shared/vencordUserAgent": { gitHashShort: "test" },
        "@utils/Logger": { Logger: class { debug() {} } },
        "./badgeCrypto": {
            ...cryptoModule,
            computeClientBlindToken: async (userId: string) => { blindTokenCalls++; return userId; },
            computeClientAttestation: async () => "attestation",
            solvePowChallenge: async () => "0",
            sealClientEnvelope: async (_key: Uint8Array, _path: string, payload: Record<string, unknown>) => ({
                wireBytes: new Uint8Array(),
                openResponse: async () => {
                    if (payload.type === "init") return { type: "challenge", challenge: "challenge", powPrefix: "prefix", difficulty: 0 };
                    if (payload.type === "verify") return {
                        type: "session", sessionToken: `session-${++sessionCount}`, expiresAt: Date.now() + 600_000,
                        clientBlindSalt: cryptoModule.bytesToBase64Url(new Uint8Array(32)), badgeClientKey: cryptoModule.bytesToBase64Url(new Uint8Array(32)),
                    };
                    queries.push(payload);
                    return response;
                },
            }),
        },
        "./personalLayouts": {
            getSyncedBadgeLayout: (userId: string) => layouts.get(userId),
            acceptSyncedBadgeLayout: async (userId: string, record?: { payload: string; revision: number }) => {
                if (record) layouts.set(userId, { layout: JSON.parse(record.payload), revision: record.revision });
                else layouts.delete(userId);
            },
        },
        "./userBadgeAuth": {
            getVerifiedUserBadgeAuth: (userId: string) => authorizations.get(userId),
            clearSyncedUserBadgeAuthorizations: () => authorizations.clear(),
            acceptSyncedUserBadgeAuth: async (userId: string, blob?: string) => {
                if (blob) authorizations.set(userId, JSON.parse(blob));
                else authorizations.delete(userId);
            },
        },
        "../cosmetics/personalCosmetics": { acceptSyncedProfileCosmetics: async () => {}, clearSyncedProfileCosmetics() {} },
    };
    runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS } }).outputText, {
        module, exports: module.exports, AbortController, Date, VERSION: "test", IS_WEB: false, setTimeout, clearTimeout,
        require: (name: string) => { assert.ok(name in mocks, name); return mocks[name]; },
        fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }),
    });
    const client = module.exports as typeof import("../src/plugins/_api/badges/encryptedBadges");
    client.bindEncryptedBadgesState(mirror, () => changes++);
    return { client, queries, mirror, layouts, authorizations, changes: () => changes, blindTokenCalls: () => blindTokenCalls, setResponse: (value: cryptoModule.BadgeQueryResponse) => { response = value; } };
}

test("encrypted auth and layout changes invalidate profiles without losing the long-lived badge cache", async t => {
    const harness = encryptedBadgeClientHarness();
    t.after(() => harness.client.stopEncryptedBadges());
    const userId = "1464279455844274188";
    const authorization = JSON.stringify({ version: 1, testcordUser: true, og: true, authorizedAt: "2026-11-26T00:00:00.000Z" });
    harness.setResponse({ badges: {}, authorizations: { [userId]: authorization } });
    assert.equal(await harness.client.lookupUserBadgesNow(userId, true), true);
    assert.equal(harness.changes(), 1, "auth-only replies must render the verified badges");
    assert.equal(harness.queries[0].includeAuthorizations, true);
    assert.equal(harness.queries[0].includeLayouts, true);
    assert.equal(harness.queries[0].includeCosmetics, true);
    assert.equal(await harness.client.lookupUserBadgesNow(userId, true), true);
    assert.equal(harness.changes(), 1, "identical replies must not invalidate profiles");
    assert.equal(harness.blindTokenCalls(), 1, "blind tokens remain memoized within the session");
    assert.equal(await harness.client.lookupUserBadgesNow(userId), true);
    assert.equal(harness.queries.length, 2, "cached empty custom badges must not requeue auth queries");

    harness.setResponse({ badges: {}, authorizations: { [userId]: authorization }, layouts: { [userId]: { payload: JSON.stringify({ version: 1, order: ["discord:1"], cosmetics: [] }), revision: 1 } } });
    await harness.client.lookupUserBadgesNow(userId, true);
    assert.equal(harness.changes(), 2, "layout-only replies must refresh the directory");
    harness.setResponse({ badges: {} });
    await harness.client.lookupUserBadgesNow(userId, true);
    assert.equal(harness.changes(), 3, "removed authorizations and layouts must refresh profiles");
    assert.equal(harness.authorizations.size, 0);
    assert.equal(harness.layouts.size, 0);

    await harness.client.getBadgeSessionForLayouts(true);
    await harness.client.lookupUserBadgesNow(userId, true);
    assert.equal(harness.blindTokenCalls(), 2, "a renewed session must use its own blind-token cache");
    harness.client.stopEncryptedBadges();
    assert.equal(await harness.client.lookupUserBadgesNow(userId, true), false);
});

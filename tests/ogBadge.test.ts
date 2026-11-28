/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

// isTestcordOG delegates to the OAuth-verified authorization record, so a user
// is OG only when the badge service says testcordUser && og. The old pronoun
// install-date and cached guild-join paths no longer grant the badge.
const authorizations = new Map<string, { testcordUser: boolean; og: boolean; }>();
const source = readFileSync(new URL("../src/utils/misc.ts", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "ts", format: "cjs" });
const module = { exports: {} as { isTestcordOG(userId: string): boolean; } };

runInNewContext(code, {
    module,
    exports: module.exports,
    console,
    require(id: string) {
        if (id === "@webpack/common") return {};
        if (id === "./constants") return { VencordDevsById: {}, EquicordDevsById: {}, TestcordDevsById: {} };
        if (id === "./testcordAdmins") return { TestcordAdminsById: {}, TestcordArtistsById: {} };
        if (id === "@plugins/_api/badges/userBadgeAuth") return {
            isVerifiedTestcordOG: (userId: string) => {
                const record = authorizations.get(userId);
                return record?.testcordUser === true && record.og === true;
            }
        };
        return {};
    }
});

test("OG needs an authorization record rather than a cached guild join", () => {
    const userId = "[id]";
    assert.equal(module.exports.isTestcordOG(userId), false, "no authorization means no OG");

    authorizations.set(userId, { testcordUser: false, og: true });
    assert.equal(module.exports.isTestcordOG(userId), false, "og alone is not enough");
});

test("OG requires both testcordUser and og on the authorization", () => {
    const userId = "[id]";

    authorizations.set(userId, { testcordUser: true, og: false });
    assert.equal(module.exports.isTestcordOG(userId), false, "linked users without og do not qualify");

    authorizations.set(userId, { testcordUser: true, og: true });
    assert.equal(module.exports.isTestcordOG(userId), true);
});

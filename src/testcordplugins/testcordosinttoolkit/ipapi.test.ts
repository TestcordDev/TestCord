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

const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8");
const start = source.indexOf("type IpProvider");
const end = source.indexOf("function createUserSearchMessage", start);
assert.ok(start >= 0 && end > start);
const compiled = transformSync(source.slice(start, end), { loader: "tsx", format: "cjs", target: "es2022" }).code;
const module = { exports: {} as any };
const settings = { store: { ipProvider: "ipapi-is" } };
runInNewContext(`${compiled}\nmodule.exports.parseProviderResponse = parseProviderResponse; module.exports.createIPMessage = createIPMessage;`, {
    module,
    exports: module.exports,
    settings,
});
const { parseProviderResponse, createIPMessage } = module.exports;

test("ipapi.is short flat response keeps company, ASN, region and timezone", () => {
    const info = parseProviderResponse({
        ip: "8.8.8.8",
        is_bogon: false,
        company: "Google LLC",
        asn: "AS15169 Google LLC",
        city: "Mountain View",
        region: "California",
        country: "United States",
        lat: 37.38605,
        lon: -122.08385,
        timezone: "America/Los_Angeles",
        docs: "https://ipapi.is/free-tier.html?ref=api",
    }, "8.8.8.8");
    assert.equal(info.companyName, "Google LLC");
    assert.equal(info.asn, "AS15169 Google LLC");
    assert.equal(info.state, "California");
    assert.equal(info.city, "Mountain View");
    assert.equal(info.timezone, "America/Los_Angeles");
    assert.equal(info.lat, 37.38605);
    assert.equal(info.lon, -122.08385);
    const message = createIPMessage(info);
    assert.match(message, /Google LLC/);
    assert.match(message, /AS15169 Google LLC/);
    assert.match(message, /California/);
    assert.match(message, /America\/Los_Angeles/);
});

test("ipapi.is nested response remains compatible", () => {
    const info = parseProviderResponse({
        ip: "1.1.1.1",
        company: { name: "Nested Company" },
        asn: { asn: 12345 },
        location: { state: "Nested State", timezone: "Nested/Zone" },
    }, "1.1.1.1");
    assert.equal(info.companyName, "Nested Company");
    assert.equal(info.asn, 12345);
    assert.equal(info.state, "Nested State");
    assert.equal(info.timezone, "Nested/Zone");
});

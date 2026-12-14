/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { transformSync } from "esbuild";

const require = createRequire(import.meta.url);
const root = new URL("../../", import.meta.url);

function load(path, imports, globals = {}) {
    const module = { exports: {} };
    const code = transformSync(readFileSync(new URL(path, root), "utf8"), {
        loader: path.endsWith("tsx") ? "tsx" : "ts", format: "cjs"
    }).code;
    runInNewContext(code, {
        module, exports: module.exports, URL, Response, Error, AbortSignal,
        require: name => name in imports ? imports[name] : require(name), ...globals
    });
    return module.exports;
}

function harness(baseUrl, fetchImpl = fetch) {
    const aiSettings = { provider: "custom", customBaseUrl: baseUrl, customModel: "my-proxy-model" };
    const settings = { plugins: { TestcordAI: aiSettings } };
    const safety = load("main/utils/safeFetch.ts", {}, { fetch: fetchImpl });
    const native = load("testcordplugins/TestcordAI/native.ts", {
        "@main/utils/safeFetch": safety,
        "@main/settings": { RendererSettings: { store: settings } }
    }, { fetch: fetchImpl });
    const manager = load("testcordplugins/TestcordAI/groqManager.ts", {
        "@api/index": { DataStore: {} }, "@utils/misc": { sleep: async () => {} }
    }, { VencordNative: { pluginHelpers: { TestcordAI: {
        groqFetch: (...args) => native.groqFetch(null, ...args)
    } } } });
    const provider = load("testcordplugins/TestcordAI/aiProvider.ts", {
        "@api/Settings": { Settings: settings }, "./groqManager": manager
    });
    const warnings = [];
    const plugin = load("testcordplugins/tsunderetalk/index.tsx", {
        "@api/HeaderBar": {},
        "@api/Settings": { definePluginSettings: () => ({ store: {
            provider: "testcord", groqModel: "llama-3.1-8b-instant", rewriteEnabled: true,
            intensity: "soft", appendTilde: true
        } }) },
        "@components/ErrorBoundary": { wrap: fn => fn },
        "@utils/constants": { TestcordDevs: { x2b: {} } },
        "@utils/Logger": { Logger: class { warn(...args) { warnings.push(args); } } },
        "@utils/types": { __esModule: true, default: value => value, OptionType: {} },
        "../TestcordAI/aiProvider": provider
    }).default;
    return { native, provider, plugin, warnings, aiSettings };
}

test("TsundereTalk rewrites through the HTTP localhost proxy using the configured model", async t => {
    const requests = [];
    const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        requests.push({ url: req.url, body: body ? JSON.parse(body) : null });
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/v1/redirect/models") return res.writeHead(307, { Location: "/elsewhere" }).end();
        res.end(JSON.stringify(req.url.endsWith("/models")
            ? { data: [{ id: "my-proxy-model" }] }
            : { choices: [{ message: { content: "H-hi there~" } }] }));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/v1`;
    const h = harness(base);
    const message = { content: "Hello there" };
    await h.plugin.onBeforeMessageSend("fixture-channel", message);
    assert.equal(message.content, "H-hi there~", String(h.warnings.flat()));
    assert.equal(requests[0].body.model, "my-proxy-model");
    assert.equal(requests[0].url, "/v1/chat/completions");
    assert.equal((await h.provider.fetchCustomModels(base, ""))[0].value, "my-proxy-model");
    assert.equal(h.warnings.length, 0);
    h.aiSettings.customBaseUrl = `${base}/redirect`;
    await assert.rejects(h.provider.fetchCustomModels(h.aiSettings.customBaseUrl, ""));
    assert.deepEqual(requests.map(r => r.url), ["/v1/chat/completions", "/v1/models", "/v1/redirect/models"]);
});

test("Only configured loopback AI routes bypass HTTPS and local redirects are refused", async () => {
    const requests = [];
    const h = harness("http://localhost:20128/v1", async (url, options) => {
        requests.push({ url: String(url), options });
        return new Response("{}", { status: 200 });
    });
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
        h.aiSettings.customBaseUrl = `http://${host}:20128/v1/`;
        const result = await h.native.groqFetch(null, `http://${host}:20128/v1/models`, "GET", {});
        assert.equal(result.status, 200, result.error);
        assert.equal(requests.at(-1).options.redirect, "error");
    }
    h.aiSettings.customBaseUrl = "http://localhost:20128/v1";
    const before = requests.length;
    for (const url of [
        "http://localhost:20129/v1/models", "http://localhost:20128/admin",
        "http://localhost:20128/v1/models/../../admin", "http://localhost.evil.test:20128/v1/models",
        "http://192.168.1.2:20128/v1/models", "http://169.254.169.254/v1/models",
        "http://example.com/v1/models", "file:///etc/passwd"
    ]) assert.ok((await h.native.groqFetch(null, url, "GET", {})).error, url);
    assert.ok((await h.native.groqFetch(null, `${h.aiSettings.customBaseUrl}/models`, "DELETE", {})).error);
    assert.equal(requests.length, before);
});

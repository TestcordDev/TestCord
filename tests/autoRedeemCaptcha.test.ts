/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { buildCaptchaHeaders, extractRestError, formatCaptchaRejectionDetail, parseCaptchaChallenge } from "../src/testcordplugins/autoRedeem/captcha.ts";
import {
    NONECAP_BASE_URL,
    sanitizeUserAgent,
    solveCaptchaRequest,
    testCaptchaSolverRequest,
    validatePageUrl,
    VOIDSOLVER_URL,
} from "../src/testcordplugins/autoRedeem/captchaSolvers.ts";

const SITEKEY = "site-key";
const TOKEN = "captcha-token";
const RQDATA = "rqdata";
const RQTOKEN = "rqtoken";
const SESSION_ID = "session-id";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

test("recognizes any 400 response containing a captcha key", () => {
    const challenge = parseCaptchaChallenge({
        captcha_key: ["response-already-used-error"],
        captcha_service: "HCAPTCHA",
        captcha_sitekey: SITEKEY,
    }, 400);
    assert.equal(challenge?.service, "hcaptcha");
    assert.equal(challenge?.sitekey, SITEKEY);
    assert.equal(parseCaptchaChallenge({ captcha_key: ["captcha-required"] }, 200), null);
    assert.equal(parseCaptchaChallenge({ message: "ordinary error" }, 400), null);
});

test("extracts the challenge fields without confusing rqdata and rqtoken", () => {
    const challenge = parseCaptchaChallenge({
        captcha_key: ["captcha-required"],
        captcha_service: "hcaptcha",
        captcha_sitekey: SITEKEY,
        captcha_rqdata: RQDATA,
        captcha_rqtoken: RQTOKEN,
        captcha_session_id: SESSION_ID,
    }, 400);
    assert.deepEqual(challenge, {
        service: "hcaptcha",
        sitekey: SITEKEY,
        rqdata: RQDATA,
        rqtoken: RQTOKEN,
        sessionId: SESSION_ID,
    });
});

test("extractRestError handles direct, superagent-wrapped, and JSON text errors", () => {
    const direct = extractRestError({
        status: 400,
        body: { captcha_key: ["captcha-required"], captcha_sitekey: SITEKEY },
        headers: { "retry-after": "2" },
    });
    assert.equal(direct.status, 400);
    assert.equal(direct.body?.captcha_sitekey, SITEKEY);
    assert.equal(direct.headers?.["retry-after"], "2");

    const wrapped = extractRestError({
        message: "Bad Request",
        response: {
            status: 400,
            body: { captcha_key: ["captcha-required"], captcha_sitekey: SITEKEY, captcha_rqdata: RQDATA },
            headers: { "retry-after": "5" },
        },
    });
    assert.equal(wrapped.status, 400);
    assert.equal(wrapped.body?.captcha_rqdata, RQDATA);
    assert.equal(wrapped.headers?.["retry-after"], "5");
    assert.equal(parseCaptchaChallenge(wrapped.body, wrapped.status)?.sitekey, SITEKEY);

    const textOnly = extractRestError({
        response: {
            status: 400,
            text: JSON.stringify({ captcha_key: ["captcha-required"], captcha_sitekey: SITEKEY }),
        },
    });
    assert.equal(textOnly.status, 400);
    assert.equal(parseCaptchaChallenge(textOnly.body, textOnly.status)?.sitekey, SITEKEY);
});

test("builds current Discord CAPTCHA headers", () => {
    const challenge = parseCaptchaChallenge({
        captcha_key: ["captcha-required"],
        captcha_sitekey: SITEKEY,
        captcha_rqdata: RQDATA,
        captcha_rqtoken: RQTOKEN,
        captcha_session_id: SESSION_ID,
    }, 400);
    assert.notEqual(challenge, null);
    if (!challenge) return;
    assert.deepEqual(buildCaptchaHeaders(TOKEN, challenge), {
        "X-Captcha-Key": TOKEN,
        "X-Captcha-Session-Id": SESSION_ID,
        "X-Captcha-Rqtoken": RQTOKEN,
    });
});

test("rejects header values containing newlines", () => {
    const challenge = parseCaptchaChallenge({ captcha_key: ["captcha-required"] }, 400);
    assert.notEqual(challenge, null);
    if (!challenge) return;
    assert.throws(() => buildCaptchaHeaders(`${TOKEN}\r\nInjected: yes`, challenge));
});

test("validates Discord page URLs and sanitizes Electron user agents", () => {
    assert.equal(validatePageUrl("https://discord.com/channels/@me"), "https://discord.com/channels/@me");
    assert.equal(validatePageUrl("https://ptb.discord.com/channels/1/2"), "https://ptb.discord.com/channels/1/2");
    assert.equal(validatePageUrl("https://discordapp.com/channels/@me"), "https://discordapp.com/channels/@me");
    assert.equal(validatePageUrl("https://canary.discordapp.com/channels/@me"), "https://canary.discordapp.com/channels/@me");
    assert.equal(validatePageUrl("http://discord.com/channels/@me"), null);
    assert.equal(validatePageUrl("https://evil.example/discord.com"), null);

    assert.equal(
        sanitizeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Electron/32.0.0 Safari/537.36"),
        undefined
    );
    assert.equal(
        sanitizeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) discord/1.0.9165 Chrome/130.0.0.0 Safari/537.36"),
        undefined
    );
    const chromeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
    assert.equal(sanitizeUserAgent(chromeUa), chromeUa);
});

test("VoidSolver uses live api.voidsolver.com domain and polls pending/solving tasks", async () => {
    assert.equal(VOIDSOLVER_URL, "https://api.voidsolver.com");
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown>; }> = [];
    const sleeps: number[] = [];

    const responses = [
        jsonResponse({ taskId: "task-123", status: "pending" }),
        jsonResponse({ taskId: "task-123", status: "solving" }),
        jsonResponse({ taskId: "task-123", status: "success", solvedToken: TOKEN, solveTime: 3.2 }),
    ];

    const result = await solveCaptchaRequest(
        {
            provider: "voidsolver",
            apiKey: "vs_test_key",
            proxy: "http://user:pass@1.2.3.4:8080",
            sitekey: SITEKEY,
            rqdata: RQDATA,
            pageUrl: "https://discord.com/channels/@me",
            userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
        },
        new AbortController().signal,
        {
            fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
                calls.push({
                    url: String(url),
                    method: init?.method ?? "GET",
                    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
                });
                return responses.shift() ?? jsonResponse({ error: "unexpected call" }, 500);
            }) as typeof fetch,
            sleepImpl: async ms => { sleeps.push(ms); },
        }
    );

    assert.equal(result.success, true);
    assert.equal(result.token, TOKEN);
    assert.equal(result.task?.taskId, "task-123");
    assert.deepEqual(sleeps, [2000, 2000]);
    assert.equal(calls[0].url, "https://api.voidsolver.com/createtask");
    assert.deepEqual(calls[0].body, {
        site_url: "https://discord.com/channels/@me",
        site_key: SITEKEY,
        proxy: "http://user:pass@1.2.3.4:8080",
        rqdata: RQDATA,
        pow_type: "hsw",
    });
    assert.equal(calls[1].url, "https://api.voidsolver.com/gettaskresult?taskid=task-123");
    assert.equal(calls[2].url, "https://api.voidsolver.com/gettaskresult?taskid=task-123");
});

test("NoneCap sends hcaptcha_enterprise with proxy, omits Electron UA, and long-polls pending solves", async () => {
    const calls: Array<{ url: string; method: string; body?: Record<string, unknown>; }> = [];
    const sleeps: number[] = [];

    const responses = [
        jsonResponse({ id: "solve-1", status: "pending" }),
        jsonResponse({ id: "solve-1", status: "solved", token: TOKEN }),
    ];

    const result = await solveCaptchaRequest(
        {
            provider: "nonecap",
            apiKey: "nc_live_key",
            proxy: "http://user:pass@1.2.3.4:8080",
            sitekey: SITEKEY,
            rqdata: RQDATA,
            pageUrl: "https://discord.com/channels/@me",
            userAgent: "Mozilla/5.0 Electron/32.0.0 Chrome/130.0.0.0",
        },
        new AbortController().signal,
        {
            fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
                calls.push({
                    url: String(url),
                    method: init?.method ?? "GET",
                    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
                });
                return responses.shift() ?? jsonResponse({ error: "unexpected call" }, 500);
            }) as typeof fetch,
            sleepImpl: async ms => { sleeps.push(ms); },
        }
    );

    assert.equal(result.success, true);
    assert.equal(result.token, TOKEN);
    assert.deepEqual(sleeps, [1000]);
    assert.equal(calls[0].url, `${NONECAP_BASE_URL}/v1/solves?wait=90`);
    assert.deepEqual(calls[0].body, {
        type: "hcaptcha_enterprise",
        sitekey: SITEKEY,
        url: "https://discord.com/channels/@me",
        rqdata: RQDATA,
        proxy: "http://user:pass@1.2.3.4:8080",
    });
    assert.equal(calls[1].url, `${NONECAP_BASE_URL}/v1/solves/solve-1?wait=15`);
});

test("NoCaptchaAI returns an actionable unsupported error instead of hitting broken /createTask", async () => {
    let fetchCalled = false;
    const fetchImpl = (async () => {
        fetchCalled = true;
        return jsonResponse({});
    }) as unknown as typeof fetch;

    const solveResult = await solveCaptchaRequest(
        {
            provider: "nocaptchaai",
            apiKey: "nocap_test",
            sitekey: SITEKEY,
            pageUrl: "https://discord.com/channels/@me",
            userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
        },
        new AbortController().signal,
        { fetchImpl }
    );
    assert.equal(solveResult.success, false);
    assert.match(solveResult.error ?? "", /NoCaptchaAI does not support hCaptcha token tasks/i);
    assert.equal(fetchCalled, false);

    const testResult = await testCaptchaSolverRequest("nocaptchaai", "nocap_test", new AbortController().signal, { fetchImpl });
    assert.equal(testResult.success, false);
    assert.match(testResult.error ?? "", /NoCaptchaAI does not support hCaptcha token tasks/i);
    assert.equal(fetchCalled, false);
});

test("testCaptchaSolverRequest checks account balance for NoneCap and VoidSolver", async () => {
    const noneCapRes = await testCaptchaSolverRequest(
        "nonecap",
        "nc_live_key",
        new AbortController().signal,
        {
            fetchImpl: (async (url: string | URL | Request) => {
                assert.equal(String(url), `${NONECAP_BASE_URL}/v1/me`);
                return jsonResponse({ credits_balance: 420, plan: { remaining_today: 50 } });
            }) as typeof fetch,
        }
    );
    assert.equal(noneCapRes.success, true);
    assert.match(noneCapRes.message ?? "", /420 credits/);
    assert.match(noneCapRes.message ?? "", /50 plan solves left today/);

    const voidRes = await testCaptchaSolverRequest(
        "voidsolver",
        "vs_key",
        new AbortController().signal,
        {
            fetchImpl: (async (url: string | URL | Request) => {
                assert.equal(String(url), `${VOIDSOLVER_URL}/api/balance`);
                return jsonResponse({ balance: 12.5 });
            }) as typeof fetch,
        }
    );
    assert.equal(voidRes.success, true);
    assert.match(voidRes.message ?? "", /\$12\.50/);
});

test("formatCaptchaRejectionDetail logs status, captcha_key, and field presence without leaking secrets", () => {
    const secretSitekey = "secret-sitekey-value";
    const secretRqdata = "secret-rqdata-value";
    const secretRqtoken = "secret-rqtoken-value";
    const secretSessionId = "secret-session-value";
    const body = {
        captcha_key: ["response-already-used-error", "invalid-input"],
        captcha_sitekey: secretSitekey,
        captcha_rqdata: secretRqdata,
        captcha_rqtoken: secretRqtoken,
        captcha_session_id: secretSessionId,
    };
    const challenge = parseCaptchaChallenge(body, 400);
    assert.notEqual(challenge, null);
    if (!challenge) return;

    const detail = formatCaptchaRejectionDetail(body, 400, challenge);
    assert.equal(
        detail,
        "HTTP 400; keys=response-already-used-error,invalid-input; sitekey=true rqdata=true rqtoken=true sessionId=true"
    );
    assert.equal(detail.includes(secretSitekey), false);
    assert.equal(detail.includes(secretRqdata), false);
    assert.equal(detail.includes(secretRqtoken), false);
    assert.equal(detail.includes(secretSessionId), false);
});


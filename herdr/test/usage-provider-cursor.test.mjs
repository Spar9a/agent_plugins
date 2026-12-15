import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const cursor = require("../bin/usage-providers/cursor.cjs");
const { scan, limits, cursorRateModel, cursorLimits, boundaryOverlap, NEEDS_ACCESS } = cursor;

const API = "https://api2.cursor.sh";
const EVENTS = `${API}/aiserver.v1.DashboardService/GetFilteredUsageEvents`;
const NOW = 1781000000000;
// Fixture tokens only: a JWT-shaped string whose payload names a made-up account.
const jwt = (claims = { sub: "auth|demo" }) => `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const ACCOUNT = "2188c26da759c4fae3aa0252fc6d725eff0922ef0b022551e6f0987d02bfab33"; // sha256("auth|demo")

/** A fake Cursor: exchanges any key for `accessToken`, answers membership, and hands usage pages to `answer`. */
function dashboard(answer, { accessToken = jwt(), userId = 1, teamIds = [] } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({ url, method: url.split("/").at(-1), authorization: headers.get("authorization"), init, headers, body: JSON.parse(init.body) });
    if (url.endsWith("/auth/exchange_user_api_key")) return Response.json({ accessToken });
    if (url.endsWith("/GetMe")) return Response.json({ userId });
    if (url.endsWith("/GetTeams")) return Response.json({ teams: teamIds.map((id) => ({ id })) });
    return answer(calls.at(-1));
  };
  return { fetch, calls };
}
const read = (answer, options, env = { CURSOR_API_KEY: "api-key" }) => {
  const d = dashboard(answer, options);
  return scan({ sinceMs: 0, env, allowCredentials: true, fetch: d.fetch, now: NOW }).then((result) => ({ ...result, calls: d.calls }));
};
const event = (o = {}) => ({ timestamp: "1780000000000", model: "gpt-5", conversationId: "c", tokenUsage: { inputTokens: 1 }, ...o });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-cursor-"));

test("module shape", () => {
  assert.equal(cursor.provider, "cursor");
  assert.equal(cursor.label, "Grok Build");
});

test("without allowCredentials nothing is read or sent", async () => {
  const fetch = () => { throw new Error("must not touch the network"); };
  const env = { CURSOR_API_KEY: "api-key", CURSOR_AUTH_TOKEN: "token" };
  for (const allowCredentials of [undefined, false, "yes", 1]) {
    assert.deepEqual(await scan({ sinceMs: 0, home: tmp(), env, allowCredentials, fetch }), {
      records: [],
      source: { provider: "cursor", dir: "cursor-account", status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: NEEDS_ACCESS },
    });
    assert.deepEqual(await limits({ home: tmp(), env, allowCredentials, fetch }), { provider: "cursor", label: "Grok Build", windows: [], unavailable: { reason: "unsupported", message: NEEDS_ACCESS } });
  }
  assert.equal(NEEDS_ACCESS, "Cursor usage needs your Cursor sign-in: run `herdr-usage access allow cursor`.");
});

test("allowed but without an API key there is nothing to read, and nothing is sent", async () => {
  const fetch = () => { throw new Error("must not touch the network"); };
  const { records, source } = await scan({ sinceMs: 0, home: tmp(), env: { CURSOR_API_KEY: "  " }, allowCredentials: true, fetch });
  assert.deepEqual(records, []);
  assert.equal(source.status, "missing");
  assert.match(source.message, /CURSOR_API_KEY/);
  assert.equal(await limits({ home: tmp(), env: {}, allowCredentials: true, fetch }), null);
  const home = tmp();
  fs.mkdirSync(path.join(home, ".cursor"));
  assert.equal((await limits({ home, env: {}, allowCredentials: true, fetch })).unavailable.reason, "unsupported");
});

test("reads paginated account history, including headless calls with separate cache tokens", async () => {
  const accessToken = jwt({ sub: "auth|demo", exp: 4102444800 });
  const { records, source, calls } = await read(({ url, init, headers, body }) => {
    assert.equal(url, EVENTS);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(headers.get("connect-protocol-version"), "1");
    assert.equal(headers.get("content-type"), "application/json");
    assert.equal(headers.get("authorization"), `Bearer ${accessToken}`);
    assert.deepEqual(body, { page: body.page, pageSize: 1000, startDate: "0", endDate: String(NOW) });
    return Response.json({
      totalUsageEventsCount: 1001,
      usageEventsDisplay: Array.from({ length: body.page === 1 ? 1000 : 1 }, (_, i) => ({
        timestamp: String(1780000000000 + ((body.page - 1) * 1000 + i) * 1000),
        model: "claude-sonnet-4-5", conversationId: `conversation-${body.page}`, isHeadless: body.page === 2, chargedCents: 0,
        tokenUsage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, cacheWriteTokens: 2, totalCents: 25 },
      })),
    });
  }, { accessToken });
  assert.deepEqual(source, { provider: "cursor", dir: `cursor-account:${ACCOUNT}`, status: "ok", scannedFiles: 1, cachedFiles: 0, failedFiles: 0, message: null });
  assert.deepEqual(calls.filter((c) => c.url === EVENTS).map((c) => c.body.page), [1, 2]);
  assert.equal(records.length, 1001);
  assert.equal(records.at(-1).session, "conversation-2");
  assert.deepEqual(records[0], {
    provider: "cursor", ts: 1780000000000, model: "claude-sonnet-4-5", rateModel: "claude-sonnet-4-5", session: "conversation-1", speed: "standard",
    // The same key t3code derives for this event.
    key: `cursor-account:${ACCOUNT}:3149aaf8419ad6b66ef7330853d8fe85e6f2e9876e2ad5e85f88bee8c8d6d133:0`,
    input: 10, cacheRead: 30, cacheWrite: 2, output: 5, cacheWrite1h: 0, reportedCostUsd: 0.25,
  });
  assert.ok(!JSON.stringify(source).includes("demo"));
});

test("exchanges the API key with Cursor, then reads with the access token only", async () => {
  const accessToken = jwt();
  const { records, source, calls } = await read(() => Response.json({ totalUsageEventsCount: 1, usageEventsDisplay: [{ timestamp: "1780000000000", model: "gpt-5", tokenUsage: { outputTokens: 4 } }] }), { accessToken }, { CURSOR_API_KEY: " api-key " });
  assert.equal(source.status, "ok");
  assert.deepEqual(calls.map((c) => [c.url, c.authorization]).filter(([url]) => !/Get(Me|Teams)$/.test(url)), [
    [`${API}/auth/exchange_user_api_key`, "Bearer api-key"],
    [EVENTS, `Bearer ${accessToken}`],
  ]);
  assert.ok(calls.every((c) => c.url.startsWith(`${API}/`) && c.init.redirect === "error"));
  assert.equal(records[0].output, 4);
  assert.equal(records[0].session, "");
  assert.equal(records[0].reportedCostUsd, null);
});

test("includes each team's own-user history alongside personal history", async () => {
  const { records, calls } = await read(({ body }) => Response.json({
    totalUsageEventsCount: 1,
    usageEventsDisplay: [{ timestamp: "1780000000000", model: "gpt-5", conversationId: "same-conversation", tokenUsage: { cacheReadTokens: body.teamId !== undefined ? 5000000 : 10 } }],
  }), { userId: 42, teamIds: [7, 8, 7] });
  assert.deepEqual(calls.filter((c) => c.url === EVENTS).map((c) => [c.body.teamId, c.body.userId]), [[undefined, undefined], [7, 42], [8, 42]]);
  assert.equal(records.reduce((sum, r) => sum + r.cacheRead, 0), 10000010);
  assert.equal(new Set(records.map((r) => r.key)).size, 3);
});

test("identical billed rows are all kept; a page-boundary copy is counted once", async () => {
  const twins = await read(() => Response.json({ totalUsageEventsCount: 3, usageEventsDisplay: [event(), event(), event({ tokenUsage: null })] }));
  assert.equal(twins.records.length, 2);
  assert.deepEqual(twins.records.map((r) => r.key.split(":").at(-1)), ["0", "1"]);
  assert.equal(twins.records[0].key.split(":")[2], twins.records[1].key.split(":")[2]);

  // 1000 distinct events; the last of page 1 is served again at the top of page 2.
  const all = Array.from({ length: 1000 }, (_, i) => event({ timestamp: String(1780000000000 + i), conversationId: `c${i}` }));
  const shifted = await read(({ body }) => Response.json({ totalUsageEventsCount: 1000, usageEventsDisplay: body.page === 1 ? all : [all.at(-1)] }));
  assert.equal(shifted.source.status, "ok");
  assert.equal(shifted.records.length, 1000);
  assert.equal(new Set(shifted.records.map((r) => r.key)).size, 1000);
  assert.equal(boundaryOverlap(["a", "b", "c"], ["b", "c", "d"]), 2);
  assert.equal(boundaryOverlap(["a", "b"], ["c"]), 0);
});

test("events outside the window are left out", async () => {
  const d = dashboard(() => Response.json({ totalUsageEventsCount: 3, usageEventsDisplay: [event({ timestamp: "999" }), event({ timestamp: 1500 }), event({ timestamp: String(NOW + 1) })] }));
  const { records } = await scan({ sinceMs: 1000.5, env: { CURSOR_API_KEY: "k" }, allowCredentials: true, fetch: d.fetch, now: NOW });
  assert.deepEqual(records.map((r) => r.ts), [1500]);
  assert.equal(d.calls.at(-1).body.startDate, "1000");
});

test("accepts confirmed empty usage but rejects error envelopes", async () => {
  for (const body of [{}, { totalUsageEventsCount: 0 }, { totalUsageEventsCount: 0, usageEventsDisplay: [] }]) {
    const { records, source } = await read(() => Response.json(body));
    assert.equal(source.status, "ok", JSON.stringify(body));
    assert.deepEqual(records, []);
  }
  for (const body of [{ error: "upstream error" }, { detail: "unknown error envelope" }, { totalUsageEventsCount: 0, error: "upstream error" }, null, [], "invalid", 0]) {
    const { records, source } = await read(() => Response.json(body));
    assert.equal(source.status, "failed", JSON.stringify(body));
    assert.equal(source.message, "Cursor account usage could not be read.");
    assert.deepEqual(records, []);
  }
});

test("truncated pages, bad rows and rejected sign-ins are never presented as history", async () => {
  const token = jwt();
  const failed = async (answer, options) => {
    const { records, source } = await read(answer, { accessToken: token, ...options });
    assert.deepEqual(records, []);
    assert.equal(source.status, "failed");
    assert.equal(source.failedFiles, 1);
    assert.ok(!source.message.includes(token) && !source.message.includes("api-key"));
    return source.message;
  };
  await failed(() => Response.json({ totalUsageEventsCount: 101, usageEventsDisplay: [] }));
  await failed(() => Response.json({ totalUsageEventsCount: 1, usageEventsDisplay: [event({ tokenUsage: { inputTokens: -1 } })] }));
  await failed(() => Response.json({ totalUsageEventsCount: 1, usageEventsDisplay: [event({ model: "" })] }));
  await failed(() => new Response("nope", { status: 500 }));
  await failed(() => { throw new Error(`socket hang up for Bearer ${token}`); });
  await failed(() => Response.json({}), { accessToken: "not-a-jwt" });
  await failed(() => Response.json({}), { userId: 0 });
  await failed(() => Response.json({}), { teamIds: [-3] });
  assert.equal(await failed(() => new Response(token, { status: 401 })), "Sign in to Cursor again to read account usage.");
  assert.equal(await failed(() => new Response(null, { status: 403 })), "Sign in to Cursor again to read account usage.");
});

test("rate model strips Cursor's effort and speed suffixes; Grok maps to xAI", () => {
  assert.equal(cursorRateModel("claude-sonnet-4-5"), "claude-sonnet-4-5");
  assert.equal(cursorRateModel("cursor-gpt-5-high-fast"), "gpt-5");
  assert.equal(cursorRateModel("claude-opus-4-thinking-max"), "claude-opus-4");
  assert.equal(cursorRateModel("grok-4.5-fast"), "xai/grok-4.5");
});

test("limits use the advertised percentages and the billing-cycle reset", () => {
  const resetsAt = "2026-09-20T03:53:06.000Z";
  assert.deepEqual(cursorLimits({ billingCycleEnd: "1789876386000", planUsage: { totalPercentUsed: 72.4, autoPercentUsed: 69.5, apiPercentUsed: 100 } }).windows, [
    { id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 72.4, resetsAt },
    { id: "autoPercentUsed", kind: "monthly", label: "Cursor Models", usedPercent: 69.5, resetsAt },
    { id: "apiPercentUsed", kind: "monthly", label: "Other Models", usedPercent: 100, resetsAt },
  ]);
  const [w] = cursorLimits({ billingCycleStart: 1789876386000 - 30 * 86400000, billingCycleEnd: 1789876386000, planUsage: { totalPercentUsed: 140, autoPercentUsed: "x" } }).windows;
  assert.deepEqual(w, { id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 100, resetsAt, windowDurationMins: 43200 });
  assert.deepEqual(cursorLimits({ billingCycleEnd: "never", planUsage: { totalPercentUsed: 5 } }).windows, [{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 5 }]);
  for (const empty of [{}, { planUsage: {} }, null]) assert.equal(cursorLimits(empty).unavailable.reason, "unsupported");
});

test("limits exchange an API key to read its account limits", async () => {
  const d = dashboard(() => Response.json({ planUsage: { totalPercentUsed: 37 } }), { accessToken: "api-key-access-token" });
  const result = await limits({ home: tmp(), env: { CURSOR_API_KEY: "api-key" }, allowCredentials: true, fetch: d.fetch });
  assert.deepEqual(d.calls.map((c) => [c.url, c.authorization]), [
    [`${API}/auth/exchange_user_api_key`, "Bearer api-key"],
    [`${API}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`, "Bearer api-key-access-token"],
  ]);
  assert.equal(d.calls[1].headers.get("x-cursor-client-type"), "cli");
  assert.equal(d.calls[1].headers.get("connect-protocol-version"), "1");
  assert.ok(d.calls.every((c) => c.init.redirect === "error"));
  assert.deepEqual(result, { provider: "cursor", label: "Grok Build", windows: [{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 37 }] });
});

test("limits use CURSOR_AUTH_TOKEN as is, at the configured endpoint", async () => {
  const d = dashboard(() => Response.json({ planUsage: { apiPercentUsed: 12 } }));
  const result = await limits({ home: tmp(), env: { CURSOR_AUTH_TOKEN: "token", CURSOR_API_KEY: "api-key", CURSOR_API_ENDPOINT: "https://cursor-proxy.example/" }, allowCredentials: true, fetch: d.fetch });
  assert.deepEqual(d.calls.map((c) => [c.url, c.authorization]), [["https://cursor-proxy.example/aiserver.v1.DashboardService/GetCurrentPeriodUsage", "Bearer token"]]);
  assert.equal(result.windows[0].label, "Other Models");
});

test("limits never send an API key to a custom endpoint", async () => {
  const fetch = () => { throw new Error("must not send an API key to a proxy"); };
  for (const CURSOR_API_ENDPOINT of ["http://localhost:3000", "https://cursor-proxy.example"]) {
    const result = await limits({ home: tmp(), env: { CURSOR_API_ENDPOINT, CURSOR_API_KEY: "api-key" }, allowCredentials: true, fetch });
    assert.equal(result.unavailable.reason, "unsupported");
    assert.match(result.unavailable.message, /default Cursor endpoint/);
  }
});

test("a failed limits probe is reported, not thrown, and quotes nothing", async () => {
  for (const answer of [() => new Response("api-key", { status: 500 }), () => { throw new Error("boom api-key"); }, () => new Response("not json")]) {
    const d = dashboard(answer);
    const result = await limits({ home: tmp(), env: { CURSOR_API_KEY: "api-key" }, allowCredentials: true, fetch: d.fetch });
    assert.deepEqual(result, { provider: "cursor", label: "Grok Build", windows: [], unavailable: { reason: "probeFailed", message: "Grok Build could not read usage limits." } });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const { aliasMap, parsePrice, editPrice, claudeResetCredits, readAccess, setAccess, parseRateTable, overrideTable, lookupRate, priceRecord, parseClaudeLine, parseCodexLine, codexState, dedupe, parseTranscript, makeWindow, summarize, claudeLimits, codexLimits, buildSummary, parseFlags } = require("../bin/usage.cjs");

const PRICES = {
  "claude-test-1": { input_cost_per_token: 3e-6, output_cost_per_token: 15e-6, cache_read_input_token_cost: 0.3e-6, cache_creation_input_token_cost: 3.75e-6, cache_creation_input_token_cost_above_1hr: 6e-6, provider_specific_entry: { fast: 2 } },
  "openai/gpt-test": { input_cost_per_token: 1e-6, output_cost_per_token: 10e-6, cache_read_input_token_cost: 0.1e-6 },
  "azure/gpt-test": { input_cost_per_token: 9e-6, output_cost_per_token: 90e-6 },
  "tiered": { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, input_cost_per_token_above_200k_tokens: 2e-6, output_cost_per_token_above_200k_tokens: 4e-6 },
  "no-output": { input_cost_per_token: 1e-6 },
};
const rec = (o) => ({ provider: "claude", ts: 0, model: "claude-test-1", session: "s", speed: "standard", key: null, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cacheWrite1h: 0, reportedCostUsd: null, ...o });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("rate table: first-party alias wins, incomplete entries are dropped", () => {
  const t = parseRateTable(PRICES);
  assert.equal(lookupRate(t, "gpt-test").input, 1e-6);
  assert.equal(lookupRate(t, "GPT-Test[1m]").input, 1e-6);
  assert.equal(lookupRate(t, "no-output"), null);
  assert.equal(lookupRate(t, "opus"), null);
  assert.equal(lookupRate(t, "<synthetic>"), null);
  assert.equal(parseRateTable(null).size, 0);
});

test("priceRecord splits cost by type, with 1h cache writes and cache savings", () => {
  const t = parseRateTable(PRICES);
  const p = priceRecord(t, rec({ input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, cacheWrite1h: 4e5, output: 1e6 }));
  near(p.category.input, 3);
  near(p.category.cacheRead, 0.3);
  near(p.category.cacheWrite, 0.6 * 3.75 + 0.4 * 6);
  near(p.category.output, 15);
  near(p.costUsd, 3 + 0.3 + 4.65 + 15);
  near(p.savingsUsd, 2.7);
  assert.equal(p.source, "modelPriced");
});

test("priceRecord: fast premium, context tiers, unpriced, reported and overrides", () => {
  const t = parseRateTable(PRICES);
  const fast = priceRecord(t, rec({ input: 1e6, speed: "fast" }));
  near(fast.costUsd, 6);
  near(fast.premiumUsd, 3);
  near(priceRecord(t, rec({ model: "tiered", input: 100000, output: 1000 })).costUsd, 0.1 + 0.002);
  near(priceRecord(t, rec({ model: "tiered", input: 300000, output: 1000 })).costUsd, 0.6 + 0.004);
  const unknown = priceRecord(t, rec({ model: "mystery", input: 5 }));
  assert.deepEqual([unknown.costUsd, unknown.source, unknown.category], [0, "unpriced", null]);
  const reported = priceRecord(t, rec({ input: 1e6, reportedCostUsd: 1.5 }));
  assert.equal(reported.source, "providerReported");
  near(reported.costUsd, 1.5);
  near(reported.category.input, 1.5);
  const ov = overrideTable({ mystery: { input: 2, output: 8 }, bad: { input: "x" } });
  near(priceRecord(t, rec({ model: "mystery", input: 1e6, output: 1e6 }), ov).costUsd, 10);
  assert.equal(ov.has("bad"), false);
});

const claudeLine = (o = {}) => JSON.stringify({ type: "assistant", timestamp: "2026-12-10T10:00:00Z", sessionId: "s1", requestId: "r1", message: { id: "m1", model: "claude-test-1", usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 50, output_tokens: 5, cache_creation: { ephemeral_1h_input_tokens: 50 }, speed: "standard" } }, ...o });

test("parseClaudeLine reads usage, skips synthetic and non-assistant lines", () => {
  const [r] = parseClaudeLine(claudeLine());
  assert.deepEqual([r.provider, r.model, r.session, r.key, r.input, r.cacheRead, r.cacheWrite, r.output, r.cacheWrite1h], ["claude", "claude-test-1", "s1", "m1:r1", 10, 100, 50, 5, 50]);
  assert.deepEqual(parseClaudeLine(claudeLine({ type: "user" })), []);
  assert.deepEqual(parseClaudeLine(claudeLine({ message: { id: "m", model: "<synthetic>", usage: {} } })), []);
  assert.deepEqual(parseClaudeLine("not json"), []);
});

test("parseClaudeLine gives advisor iterations their own record", () => {
  const line = JSON.stringify({ type: "assistant", timestamp: "2026-12-10T10:00:00Z", sessionId: "s", requestId: "r", message: { id: "m", model: "claude-test-1", usage: { input_tokens: 1, output_tokens: 1, speed: "fast", iterations: [{ type: "message", input_tokens: 1 }, { type: "advisor_message", model: "claude-advisor", input_tokens: 7, output_tokens: 3 }] } } });
  const rs = parseClaudeLine(line);
  assert.equal(rs.length, 2);
  assert.deepEqual([rs[1].model, rs[1].input, rs[1].output, rs[1].key, rs[1].speed], ["claude-advisor", 7, 3, "m:r:advisor:1", "fast"]);
});

test("dedupe counts a repeated message once at its largest figures", () => {
  const out = dedupe([rec({ key: "a", output: 1 }), rec({ key: "a", output: 9, input: 2 }), rec({ key: null, output: 4 }), rec({ key: null, output: 4 })]);
  assert.equal(out.length, 3);
  assert.deepEqual([out[0].output, out[0].input], [9, 2]);
});

const codexLine = (type, payload, ts = "2026-12-10T10:00:00Z") => JSON.stringify({ timestamp: ts, type, payload });
const usage = (i, c, o) => ({ input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o });

test("parseCodexLine carries the model, splits cached input and skips re-emitted counts", () => {
  const text = [
    codexLine("session_meta", { id: "cs1" }),
    codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(100, 40, 10), total_token_usage: usage(100, 40, 10) } }),
    codexLine("turn_context", { model: "gpt-test" }),
    codexLine("event_msg", { type: "thread_settings_applied", thread_settings: { service_tier: "priority" } }),
    codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(100, 40, 10), total_token_usage: usage(100, 40, 10) } }, "2026-12-10T10:00:05Z"),
    codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(100, 40, 10), total_token_usage: usage(100, 40, 10) } }, "2026-12-10T10:00:06Z"),
    codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(0, 0, 0), total_token_usage: usage(100, 40, 10) } }, "2026-12-10T10:00:07Z"),
    codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(200, 150, 20), total_token_usage: usage(300, 190, 30) } }, "2026-12-10T10:00:09Z"),
  ].join("\n");
  const rs = parseTranscript("codex", text);
  assert.equal(rs.length, 2);
  assert.deepEqual([rs[0].model, rs[0].session, rs[0].speed, rs[0].input, rs[0].cacheRead, rs[0].output], ["gpt-test", "cs1", "fast", 60, 40, 10]);
  assert.deepEqual([rs[1].input, rs[1].cacheRead, rs[1].output], [50, 150, 20]);
});

test("parseCodexLine: identified request records win over snapshots; fork copies are not billed", () => {
  const s = codexState();
  parseCodexLine(codexLine("session_meta", { id: "cs2" }), s);
  parseCodexLine(codexLine("turn_context", { model: "gpt-test" }), s);
  const [r] = parseCodexLine(codexLine("token_usage_record", { response_id: "resp1", usage: usage(10, 0, 2) }), s);
  assert.equal(r.key, JSON.stringify(["codex", "cs2", "resp1"]));
  assert.deepEqual(parseCodexLine(codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(10, 0, 2), total_token_usage: usage(10, 0, 2) } }), s), []);
  const f = codexState();
  parseCodexLine(codexLine("session_meta", { id: "child", forked_from_id: "parent" }, "2026-12-10T10:00:00.000Z"), f);
  parseCodexLine(codexLine("turn_context", { model: "gpt-test" }), f);
  assert.deepEqual(parseCodexLine(codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(10, 0, 2) } }, "2026-12-10T10:00:00.030Z"), f), []);
  assert.equal(parseCodexLine(codexLine("event_msg", { type: "token_count", info: { last_token_usage: usage(20, 0, 4) } }, "2026-12-10T10:00:08.000Z"), f).length, 1);
});

test("makeWindow: hourly for a day, whole local days otherwise", () => {
  const now = new Date(2026, 11, 13, 15, 30, 20).getTime();
  const day = makeWindow(1, now);
  assert.equal(day.resolution, "hour");
  assert.equal(day.untilMs - day.sinceMs, 86400000);
  assert.ok(day.keys.length === 25 || day.keys.length === 24);
  const month = makeWindow(30, now);
  assert.equal(month.keys.length, 30);
  assert.equal(month.keys.at(-1), "2026-12-13");
  assert.equal(month.keys[0], "2026-11-14");
  assert.equal(month.sinceMs, new Date(2026, 10, 14).getTime());
});

test("summarize groups by provider, model and day inside the window", () => {
  const now = new Date(2026, 11, 13, 15).getTime();
  const w = makeWindow(7, now);
  const at = (d, h) => new Date(2026, 11, d, h).getTime();
  const s = summarize([
    rec({ ts: at(12, 9), input: 1e6, session: "a" }),
    rec({ ts: at(12, 23), output: 1e6, session: "a", speed: "fast" }),
    rec({ ts: at(13, 1), model: "mystery", input: 500, session: "b" }),
    rec({ ts: at(1, 1), input: 9e9, session: "old" }),
    rec({ provider: "codex", model: "gpt-test", ts: at(13, 2), input: 1e6, session: "c" }),
  ], w, parseRateTable(PRICES), null);
  const claude = s.providers.find((p) => p.provider === "claude");
  assert.equal(claude.sessions, 2);
  assert.equal(claude.records, 3);
  assert.equal(claude.unpricedRecords, 1);
  assert.equal(claude.unpricedTokens, 500);
  near(claude.costUsd, 3 + 30);
  near(claude.speedCost.fast, 30);
  near(claude.speedCost.premium, 15);
  near(claude.speedCost.standard, 3);
  assert.deepEqual(s.models.map((m) => m.model), ["claude-test-1", "gpt-test", "mystery"]);
  assert.deepEqual(s.periods.map((p) => p.key), ["2026-12-12", "2026-12-13"]);
  near(s.periods[1].byProvider.codex.costUsd, 1);
});

test("claudeLimits maps session, weekly, model-scoped and spend windows", () => {
  const l = claudeLimits({ subscription_type: "max", rate_limits_available: true, rate_limits: {
    five_hour: { utilization: 12, resets_at: "2026-12-13T12:00:00Z" }, seven_day: { utilization: 3, resets_at: "2026-12-19T08:00:00Z" },
    model_scoped: [{ display_name: "Fable", utilization: 6, resets_at: "2026-12-19T08:00:00Z" }, { display_name: "Null", utilization: null }],
    spend: { enabled: true, used: { amount_minor: 1250, currency: "USD", exponent: 2 }, limit: { amount_minor: 5000, currency: "USD", exponent: 2 } } } });
  assert.equal(l.plan, "max");
  assert.deepEqual(l.windows.map((w) => [w.id, w.kind, w.label, w.usedPercent]), [["five_hour", "session", "Session", 12], ["seven_day", "weekly", "Weekly", 3], ["seven_day_fable", "weekly", "Weekly · Fable", 6], ["monthly_spend", "monthly", "Monthly spend", 25]]);
  assert.equal(l.windows[0].windowDurationMins, 300);
  assert.equal(l.windows[1].resetsAt, "2026-12-19T08:00:00.000Z");
  assert.equal(claudeLimits({ rate_limits_available: false }).unavailable.reason, "unsupported");
  assert.equal(claudeLimits({ rate_limits_available: true, rate_limits: null }).unavailable.reason, "probeFailed");
  assert.equal(claudeLimits({ rate_limits_available: true, rate_limits: { spend: { enabled: false, used: { amount_minor: 0 }, limit: { amount_minor: 5000 } } } }).windows.length, 0);
});

test("codexLimits names windows by their length and plan", () => {
  const free = codexLimits({ rateLimits: { limitId: "codex", planType: "free", primary: { usedPercent: 9, windowDurationMins: 43200, resetsAt: 1798103597 }, secondary: null } });
  assert.deepEqual(free.windows.map((w) => [w.id, w.kind, w.label, w.usedPercent]), [["primary", "monthly", "Monthly", 9]]);
  assert.equal(free.windows[0].resetsAt, new Date(1798103597000).toISOString());
  const plus = codexLimits({ rateLimitsByLimitId: { codex: { planType: "plus", primary: { usedPercent: 140 }, secondary: { usedPercent: 20 }, individualLimit: { remainingPercent: 70, resetsAt: 1798103597 } } } });
  assert.deepEqual(plus.windows.map((w) => [w.label, w.usedPercent, w.windowDurationMins]), [["Session", 100, 300], ["Weekly", 20, 10080], ["Monthly credit limit", 30, undefined]]);
  assert.deepEqual(codexLimits({ rateLimits: { limitId: "codex-other", primary: { usedPercent: 1 } } }).windows, []);
});

test("buildSummary reads transcripts from disk, dedupes across files and caches the scan", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-usage-"));
  const saved = { ...process.env };
  try {
    process.env.HERDR_USAGE_HOME = path.join(tmp, "state");
    process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
    process.env.CODEX_HOME = path.join(tmp, "codex");
    process.env.HERDR_USAGE_USER_HOME = path.join(tmp, "home");
    const dir = path.join(tmp, "claude", "projects", "p");
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const line = (id, out) => JSON.stringify({ type: "assistant", timestamp: new Date(now - 3600000).toISOString(), sessionId: "s1", requestId: id, message: { id, model: "claude-test-1", usage: { input_tokens: 1e6, output_tokens: out } } });
    fs.writeFileSync(path.join(dir, "a.jsonl"), [line("m1", 1), line("m1", 1e6), '{"type":"user"}', "broken"].join("\n"));
    fs.writeFileSync(path.join(dir, "b.jsonl"), [line("m1", 1e6), line("m2", 0)].join("\n"));
    const prices = path.join(tmp, "prices.json");
    fs.writeFileSync(prices, JSON.stringify(PRICES));
    const first = await buildSummary({ days: 7, pricesFile: prices, now });
    assert.equal(first.providers.length, 1);
    assert.deepEqual(first.accessRequests.filter((a) => a.provider === "claude"), []);
    assert.equal(first.providers[0].records, 2);
    near(first.providers[0].costUsd, 3 + 15 + 3);
    assert.equal(first.sources.find((s) => s.provider === "claude").scannedFiles, 2);
    assert.equal(first.sources.find((s) => s.provider === "codex").status, "missing");
    assert.equal(first.pricing.status, "cached");
    const second = await buildSummary({ days: 7, pricesFile: prices, now });
    assert.deepEqual([second.sources[0].scannedFiles, second.sources[0].cachedFiles], [0, 2]);
    near(second.providers[0].costUsd, 21);
    fs.writeFileSync(path.join(tmp, "state", "price-overrides.json"), JSON.stringify({ "claude-test-1": { input: 1, output: 1 } }));
    const third = await buildSummary({ days: 7, pricesFile: prices, now });
    near(third.providers[0].costUsd, 3);
    assert.equal(third.pricing.overrides, 1);
  } finally {
    for (const k of ["HERDR_USAGE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HERDR_USAGE_USER_HOME"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseFlags keeps positionals and rejects unknown flags", () => {
  assert.deepEqual(parseFlags(["--days", "7", "--json"]), { days: "7", json: true });
  assert.deepEqual(parseFlags(["set", "m", "--input", "1"]), { _: ["set", "m"], input: "1" });
  assert.throws(() => parseFlags(["--nope"]), /unknown flag/);
  assert.throws(() => parseFlags(["--days"]), /needs a value/);
});

const withState = (fn) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-usage-"));
  const saved = process.env.HERDR_USAGE_HOME;
  process.env.HERDR_USAGE_HOME = tmp;
  try { return fn(tmp); } finally {
    if (saved === undefined) delete process.env.HERDR_USAGE_HOME; else process.env.HERDR_USAGE_HOME = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

test("editPrice sets, maps and removes a model's own price", () => withState(() => {
  assert.deepEqual(editPrice("ls"), {});
  assert.deepEqual(editPrice("set", "m1", { input: "3", output: "15", "cache-read": "0,3" }), { m1: { input: 3, output: 15, cacheRead: 0.3 } });
  assert.deepEqual(editPrice("set", "m2", { "map-to": "m1" }).m2, { mapTo: "m1" });
  assert.deepEqual(editPrice("set", "m3", { input: "0", output: "0", "map-to": "m1" }).m3, { input: 0, output: 0, mapTo: "m1" });
  assert.throws(() => editPrice("set", "m4", { input: "1" }), /--output is needed/);
  assert.throws(() => editPrice("set", "m4", { input: "-1", output: "1" }), /--input must be a price/);
  assert.throws(() => editPrice("set", "m4", { "map-to": "m4" }), /cannot map to itself/);
  assert.throws(() => editPrice("set", "", { input: "1", output: "1" }), /model ID/);
  assert.deepEqual(Object.keys(editPrice("rm", "m1")), ["m2", "m3"]);
  assert.equal(parsePrice(""), undefined);
  assert.equal(parsePrice("abc"), null);
  assert.equal(parsePrice("1e-1"), 0.1);
}));

test("a mapped model's usage counts and prices as the model it maps to", () => {
  const w = makeWindow(7, new Date(2026, 11, 13, 15).getTime());
  const ts = new Date(2026, 11, 13, 9).getTime();
  const s = summarize([rec({ ts, model: "local-alias", input: 1e6 }), rec({ ts, model: "claude-test-1", input: 1e6 })], w, parseRateTable(PRICES), null, aliasMap({ "Local-Alias": { mapTo: "claude-test-1" }, self: { mapTo: "self" } }));
  assert.deepEqual(s.models.map((m) => [m.model, m.records]), [["claude-test-1", 2]]);
  near(s.models[0].costUsd, 6);
  assert.deepEqual(Object.keys(s.periods[0].byModel), ["claude:claude-test-1"]);
  near(s.periods[0].byModel["claude:claude-test-1"].costUsd, 6);
});

test("a record's rateModel prices it when its own name is unknown", () => {
  const p = priceRecord(parseRateTable(PRICES), rec({ model: "gateway/odd-name", rateModel: "claude-test-1", input: 1e6 }));
  near(p.costUsd, 3);
});

test("access is remembered per provider", () => withState(() => {
  assert.deepEqual([...readAccess()], []);
  assert.deepEqual(setAccess("cursor", true), ["cursor"]);
  assert.deepEqual(setAccess("antigravity", true), ["antigravity", "cursor"]);
  assert.deepEqual(setAccess("cursor", false), ["antigravity"]);
  assert.throws(() => setAccess("nope", true), /unknown provider/);
}));

test("reset credits: Claude's grants are grouped, Codex's are counted", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const c = claudeResetCredits({ eligible: true, next_grant_id: "g1", grants: [
    { id: "g1", resets_left: 2, usable_now: true, type: "weekly", ends_at: "2026-12-20T00:00:00Z" },
    { id: "g2", resets_left: 1, usable_now: true, gives_back_weekly: true },
    { id: "g3", resets_left: 1, usable_now: true, clears: ["five_hour"] },
    { id: "g4", resets_left: 5, usable_now: true, paused: true },
    { id: "g5", resets_left: 5, usable_now: true, ends_at: "2026-12-01T00:00:00Z" },
    { id: "g6", resets_left: 0, usable_now: true },
  ] }, now);
  assert.equal(c.availableCount, 4);
  assert.deepEqual(c.options.map((o) => [o.label, o.availableCount, o.creditId]), [["5-hour reset", 1, "g3"], ["Weekly reset", 2, "g1"], ["Fable reset", 1, "g2"]]);
  assert.equal(c.redeemable, undefined);
  assert.equal(claudeResetCredits({ eligible: false, grants: [] }, now), undefined);
  assert.equal(claudeResetCredits(null, now), undefined);
  const x = codexLimits({ rateLimits: { limitId: "codex", planType: "plus", primary: { usedPercent: 1 } }, rateLimitResetCredits: { availableCount: 2, credits: [{ status: "available", expiresAt: 1798103597 }, { status: "used", expiresAt: 5 }] } });
  assert.deepEqual(x.resetCredits, { availableCount: 2, nextExpiresAt: new Date(1798103597000).toISOString(), redeemable: true });
  assert.equal(codexLimits({ rateLimits: { limitId: "codex" }, rateLimitResetCredits: { availableCount: 0, credits: [] } }).resetCredits, undefined);
});

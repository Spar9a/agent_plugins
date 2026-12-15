import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const grok = require("../bin/usage-providers/grok.cjs");
const { parseGrokLine, scan, TICKS_PER_USD } = grok;

const SESSION = "019fec1a-12f7-72f2-9b1f-7778a00aea3c";
const TOTALS = { inputTokens: 20272, outputTokens: 272, totalTokens: 20544, cachedReadTokens: 11264, cacheCreationTokens: 0, reasoningTokens: 180, costUsdTicks: 230272000 };
function turn(o = {}) {
  const modelUsage = "modelUsage" in o ? o.modelUsage : { "grok-4.5-build": TOTALS };
  return JSON.stringify({
    timestamp: o.timestamp ?? 1786372566,
    method: "_x.ai/session/update",
    params: {
      sessionId: o.sessionId ?? SESSION,
      update: { sessionUpdate: o.sessionUpdate ?? "turn_completed", ...(o.promptId === null ? {} : { prompt_id: o.promptId ?? "prompt-1" }), stop_reason: "end_turn", usage: { ...TOTALS, ...(modelUsage === null ? {} : { modelUsage }), ...o.usage } },
      ...(o.agentTimestampMs === null ? {} : { _meta: { eventId: "event-1", agentTimestampMs: o.agentTimestampMs ?? 1786372566485 } }),
    },
  });
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-grok-"));
const write = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.join("\n") + "\n"); };

test("module shape", () => {
  assert.equal(grok.provider, "grok");
  assert.equal(grok.label, "Grok Build (legacy ACP)");
  assert.equal(grok.limits, undefined);
});

test("per-model totals, uncached input, and the provider-reported cost ticks", () => {
  const records = parseGrokLine(turn());
  assert.deepEqual(records, [{
    provider: "grok", ts: 1786372566485, model: "grok-4.5-build", session: SESSION, speed: "standard",
    key: `${SESSION}:prompt-1:1786372566485:grok-4.5-build`,
    input: 20272 - 11264, cacheRead: 11264, cacheWrite: 0, output: 272, cacheWrite1h: 0,
    reportedCostUsd: 230272000 / TICKS_PER_USD,
  }]);
});

test("one record per model when modelUsage has several entries", () => {
  const records = parseGrokLine(turn({ modelUsage: {
    "grok-4.5": { inputTokens: 1000, outputTokens: 50, cachedReadTokens: 400, reasoningTokens: 20, costUsdTicks: 50000000, modelCalls: 8 },
    "grok-composer-2.5-fast": { inputTokens: 200, outputTokens: 30, cachedReadTokens: 100, reasoningTokens: 0, costUsdTicks: 10000000 },
    "idle-model": { inputTokens: 0, outputTokens: 0 },
  } }));
  assert.deepEqual(records.map((r) => r.model).sort(), ["grok-4.5", "grok-composer-2.5-fast"]);
  const big = records.find((r) => r.model === "grok-4.5");
  near(big.reportedCostUsd, 0.005);
  assert.deepEqual([big.input, big.cacheRead, big.output], [600, 400, 50]);
  assert.equal(new Set(records.map((r) => r.key)).size, 2);
});

test("a model without its own ticks gets the turn's unclaimed cost by token share", () => {
  const records = parseGrokLine(turn({ usage: { costUsdTicks: 100000000 }, modelUsage: {
    priced: { inputTokens: 100, outputTokens: 0, costUsdTicks: 40000000 },
    a: { inputTokens: 300, outputTokens: 0 },
    b: { inputTokens: 100, outputTokens: 0 },
  } }));
  const cost = Object.fromEntries(records.map((r) => [r.model, r.reportedCostUsd]));
  near(cost.priced, 0.004);
  near(cost.a, 0.006 * 0.75);
  near(cost.b, 0.006 * 0.25);
  assert.equal(parseGrokLine(turn({ usage: { costUsdTicks: undefined }, modelUsage: { a: { inputTokens: 5 } } }))[0].reportedCostUsd, null);
});

test("falls back to the turn totals as model \"grok\" when no model is listed", () => {
  const [r] = parseGrokLine(turn({ modelUsage: null }));
  assert.equal(r.model, "grok");
  assert.equal(r.input, 20272 - 11264);
  near(r.reportedCostUsd, 0.0230272);
  assert.equal(r.key, `${SESSION}:prompt-1:1786372566485:grok`);
  assert.deepEqual(parseGrokLine(turn({ modelUsage: null, usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0 } })), []);
  assert.equal(parseGrokLine(turn({ modelUsage: null, usage: { costUsdTicks: -1 } }))[0].reportedCostUsd, null);
});

test("timestamps: agent milliseconds first, then the line's seconds; none means no record", () => {
  assert.equal(parseGrokLine(turn({ agentTimestampMs: null }))[0].ts, 1786372566000);
  assert.equal(parseGrokLine(turn({ agentTimestampMs: null, timestamp: 1786372566123 }))[0].ts, 1786372566123);
  assert.deepEqual(parseGrokLine(turn({ agentTimestampMs: null, timestamp: "soon" })), []);
});

test("other lines yield nothing", () => {
  assert.deepEqual(parseGrokLine("not json"), []);
  assert.deepEqual(parseGrokLine("null"), []);
  assert.deepEqual(parseGrokLine(turn({ sessionUpdate: "agent_message_chunk" })), []);
  assert.deepEqual(parseGrokLine(JSON.stringify({ params: { update: { sessionUpdate: "turn_completed" } } })), []);
});

test("a resumed session reusing a prompt id is a new turn; a copied line is the same one", () => {
  const [first] = parseGrokLine(turn({ promptId: "t3-xai-prompt-1" }));
  const [resumed] = parseGrokLine(turn({ promptId: "t3-xai-prompt-1", agentTimestampMs: 1786459000000 }));
  const [copied] = parseGrokLine(turn({ promptId: "t3-xai-prompt-1" }));
  assert.notEqual(resumed.key, first.key);
  assert.equal(copied.key, first.key);
  assert.equal(parseGrokLine(turn({ promptId: null }))[0].key, null);
});

test("scan reads ~/.grok/sessions/**/updates.jsonl, dedupes copies, and honours sinceMs", () => {
  const home = tmp();
  const old = turn({ promptId: "old", agentTimestampMs: 1000 });
  write(path.join(home, ".grok", "sessions", "a", "updates.jsonl"), [turn(), '{"params":{"update":{"sessionUpdate":"agent_message_chunk"}}}', old, "garbage turn_completed"]);
  write(path.join(home, ".grok", "sessions", "b", "nested", "updates.jsonl"), [turn(), turn({ promptId: "prompt-2" }), turn({ promptId: null }), turn({ promptId: null })]);
  write(path.join(home, ".grok", "sessions", "b", "other.jsonl"), [turn({ promptId: "ignored-file" })]);

  const { records, source } = scan({ sinceMs: 2000, home, env: {} });
  assert.deepEqual(source, { provider: "grok", dir: path.join(home, ".grok", "sessions"), status: "ok", scannedFiles: 2, cachedFiles: 0, failedFiles: 0, message: null });
  // prompt-1 once, prompt-2, and both keyless turns (nothing tells them apart, so both count).
  assert.deepEqual(records.map((r) => r.key).sort(), [`${SESSION}:prompt-1:1786372566485:grok-4.5-build`, `${SESSION}:prompt-2:1786372566485:grok-4.5-build`, null, null].sort());
  assert.equal(scan({ sinceMs: 0, home, env: {} }).records.length, 5);
  for (const r of records) for (const k of ["input", "cacheRead", "cacheWrite", "output", "cacheWrite1h"]) assert.ok(Number.isInteger(r[k]) && r[k] >= 0);
});

test("scan honours GROK_HOME (with ~) and reports a missing install cleanly", () => {
  const home = tmp();
  assert.deepEqual(scan({ sinceMs: 0, home, env: {} }), { records: [], source: { provider: "grok", dir: path.join(home, ".grok", "sessions"), status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null } });
  write(path.join(home, "elsewhere", "sessions", "s", "updates.jsonl"), [turn()]);
  const { records, source } = scan({ sinceMs: 0, home, env: { GROK_HOME: " ~/elsewhere " } });
  assert.equal(source.dir, path.join(home, "elsewhere", "sessions"));
  assert.equal(records.length, 1);
});

test("scan reports an unreadable transcript as partial", { skip: process.getuid?.() === 0 }, () => {
  const home = tmp();
  const bad = path.join(home, ".grok", "sessions", "bad", "updates.jsonl");
  write(bad, [turn({ promptId: "hidden" })]);
  write(path.join(home, ".grok", "sessions", "good", "updates.jsonl"), [turn()]);
  fs.chmodSync(bad, 0o000);
  const { records, source } = scan({ sinceMs: 0, home, env: {} });
  fs.chmodSync(bad, 0o644);
  assert.equal(records.length, 1);
  assert.equal(source.status, "partial");
  assert.equal(source.failedFiles, 1);
  assert.match(source.message, /Could not read 1 transcript \(EACCES\)/);
});

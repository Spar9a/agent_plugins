import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
const require = createRequire(import.meta.url);
const pi = require("../bin/usage-providers/pi.cjs");
const { scan, parsePiLine, parsePiTranscript, piState, sessionsDir } = pi;

function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "usage-pi-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (file, lines) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof lines === "string" || Buffer.isBuffer(lines) ? lines : lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  return { home, sessions: path.join(home, ".pi", "agent", "sessions"), write };
}

const TS = "2026-12-10T10:00:00.000Z";
const MS = Date.parse(TS);
const usage = (o = {}) => ({ input: 100, output: 20, cacheRead: 30, cacheWrite: 10, reasoning: 5, cost: { input: 0.1, total: 0.25 }, ...o });
const header = (id = "session-1") => ({ type: "session", version: 3, id, timestamp: TS, cwd: "/work" });
const assistant = (o = {}, m = {}) => ({ type: "message", id: "a1b2c3d4", parentId: null, timestamp: TS, message: { role: "assistant", provider: "anthropic", model: "claude-sonnet-4-5", content: [], usage: usage(), ...m }, ...o });
const parse = (entry, state = piState()) => parsePiLine(JSON.stringify(entry), state);

test("module shape: Pi has no limits in t3code", () => {
  assert.equal(pi.provider, "pi");
  assert.equal(pi.label, "Pi");
  assert.equal(pi.limits, undefined);
});

test("parsePiLine: an assistant reply, named <provider>/<model>, in the session its header named", () => {
  const state = piState();
  assert.deepEqual(parse(header(), state), []);
  assert.deepEqual(parse(assistant(), state), [{
    provider: "pi", ts: MS, model: "anthropic/claude-sonnet-4-5", session: "session-1", speed: "standard",
    key: JSON.stringify(["pi", "a1b2c3d4", TS, "anthropic/claude-sonnet-4-5"]),
    input: 100, cacheRead: 30, cacheWrite: 10, output: 20, cacheWrite1h: 0, reportedCostUsd: 0.25, rateModel: "claude-sonnet-4-5",
  }]);
});

test("parsePiLine: the response model names the record when the gateway reports one", () => {
  const [r] = parse(assistant({}, { provider: "openrouter", model: "auto", responseModel: "openai/gpt-5" }));
  assert.deepEqual([r.model, r.rateModel], ["openrouter/openai/gpt-5", "openai/gpt-5"]);
  assert.deepEqual(parse(assistant({}, { responseModel: "" })), []);
});

test("parsePiLine: standalone usage entries are attributed; tool results and summaries are not", () => {
  const [own] = parse({ type: "usage", id: "u1", timestamp: TS, provider: "openai", model: "gpt-5", responseModel: "ignored", usage: usage() });
  assert.deepEqual([own.model, own.rateModel], ["openai/gpt-5", "gpt-5"]);
  for (const entry of [
    { type: "message", id: "t1", timestamp: TS, message: { role: "toolResult", provider: "x", model: "y", usage: usage() } },
    { type: "compaction", id: "c1", timestamp: TS, usage: usage() },
    { type: "branch_summary", id: "b1", timestamp: TS, usage: usage() },
  ]) {
    const [r] = parse(entry);
    assert.deepEqual([r.model, "rateModel" in r, r.input, r.reportedCostUsd], ["Tools/summaries", false, 100, 0.25]);
    assert.equal(r.key, JSON.stringify(["pi", entry.id, TS, "Tools/summaries"]));
  }
});

test("parsePiLine: cost counts only when positive; token fields are non-negative integers", () => {
  const of = (u) => parse(assistant({}, { usage: u }))[0];
  assert.equal(of(usage({ cost: { total: 0 } })).reportedCostUsd, null);
  assert.equal(of(usage({ cost: { total: "0.5" } })).reportedCostUsd, null);
  assert.equal(of(usage({ cost: undefined })).reportedCostUsd, null);
  const odd = of({ input: 10.9, output: -3, cacheRead: "7", cacheWrite: null });
  assert.deepEqual([odd.input, odd.output, odd.cacheRead, odd.cacheWrite], [10, 0, 0, 0]);
  // No tokens: kept only for a cost the transcript reports.
  assert.equal(of({ cost: { total: 0.01 } }).reportedCostUsd, 0.01);
  assert.equal(of({ cost: { total: 0 } }), undefined);
});

test("parsePiLine: lines that carry no usage record", () => {
  assert.deepEqual(parsePiLine("not json", piState()), []);
  assert.deepEqual(parsePiLine("[1]", piState()), []);
  assert.deepEqual(parse(assistant({ timestamp: "yesterday" })), []);
  assert.deepEqual(parse(assistant({ id: "" })), []);
  assert.deepEqual(parse(assistant({ timestamp: MS })), []);
  assert.deepEqual(parse(assistant({}, { role: "user" })), []);
  assert.deepEqual(parse(assistant({}, { model: "" })), []);
  assert.deepEqual(parse(assistant({}, { provider: undefined })), []);
  assert.deepEqual(parse(assistant({}, { usage: undefined })), []);
  assert.deepEqual(parse(assistant({}, { usage: usage({ cost: 0.25 }) })), []);
  assert.deepEqual(parse({ type: "model_change", id: "m1", timestamp: TS, usage: usage() }), []);
  const state = piState();
  parse({ type: "session", id: "" }, state);
  assert.equal(state.session, "");
});

test("parsePiTranscript: only lines that can matter are parsed, in order", () => {
  const text = [header("s-9"), { type: "message", id: "u", timestamp: TS, message: { role: "user", content: "hi" } }, assistant()].map((l) => JSON.stringify(l)).join("\n");
  assert.deepEqual(parsePiTranscript(text).map((r) => [r.session, r.model]), [["s-9", "anthropic/claude-sonnet-4-5"]]);
});

test("sessionsDir: env, then an absolute sessionDir in settings.json, then <agent dir>/sessions", (t) => {
  const { home, sessions, write } = setup(t);
  assert.equal(sessionsDir({ home, env: {} }), sessions);
  assert.equal(sessionsDir({ home, env: { PI_CODING_AGENT_DIR: "~/pi-agent" } }), path.join(home, "pi-agent", "sessions"));
  assert.equal(sessionsDir({ home, env: { PI_CODING_AGENT_SESSION_DIR: "~/elsewhere", PI_CODING_AGENT_DIR: "/ignored" } }), path.join(home, "elsewhere"));
  const settings = path.join(home, ".pi", "agent", "settings.json");
  // A relative sessionDir follows each launch's cwd, so it names no single folder.
  write(settings, JSON.stringify({ sessionDir: "relative/sessions" }));
  assert.equal(sessionsDir({ home, env: {} }), sessions);
  write(settings, JSON.stringify({ sessionDir: "~/kept" }));
  assert.equal(sessionsDir({ home, env: {} }), path.join(home, "kept"));
  write(settings, "{ not json");
  assert.equal(sessionsDir({ home, env: {} }), sessions);
});

test("scan: a missing sessions dir is a status", (t) => {
  const { home, sessions } = setup(t);
  assert.deepEqual(scan({ sinceMs: 0, home, env: {} }), { records: [], source: { provider: "pi", dir: sessions, status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null } });
});

test("scan: walks session folders, counts a forked entry once, and drops records before the window", (t) => {
  const { home, sessions, write } = setup(t);
  const later = new Date(MS + 60000).toISOString();
  const first = assistant();
  write(path.join(sessions, "--work--", "2026-12-10_session-1.jsonl"), [header("session-1"), first, assistant({ id: "old", timestamp: "2026-01-01T00:00:00Z" })]);
  // A fork keeps its parent's entries (same ids and timestamps) and adds its own.
  write(path.join(sessions, "--work--", "2026-12-10_session-2.jsonl"), [header("session-2"), first, assistant({ id: "e5f6a7b8", timestamp: later }, { usage: usage({ cost: undefined }) })]);
  write(path.join(sessions, "--other--", "nested", "archived.jsonl.zst"), zlib.zstdCompressSync(Buffer.from(JSON.stringify(header("session-3")) + "\n" + JSON.stringify({ type: "compaction", id: "c1", timestamp: later, usage: usage() }) + "\n")));
  write(path.join(sessions, "notes.txt"), "ignored");

  const all = scan({ sinceMs: 0, home, env: {} });
  assert.deepEqual(all.source, { provider: "pi", dir: sessions, status: "ok", scannedFiles: 3, cachedFiles: 0, failedFiles: 0, message: null });
  assert.equal(all.records.length, 4);

  const r = scan({ sinceMs: MS, home, env: {} });
  const rows = r.records.map((x) => [x.model, x.ts, x.input + x.cacheRead + x.cacheWrite + x.output, x.reportedCostUsd]).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
  assert.deepEqual(rows, [
    ["anthropic/claude-sonnet-4-5", MS, 160, 0.25],
    ["Tools/summaries", MS + 60000, 160, 0.25],
    ["anthropic/claude-sonnet-4-5", MS + 60000, 160, null],
  ]);
  // The shared entry belongs to whichever file was read first; it is one record either way.
  assert.equal(r.records.filter((x) => x.key === JSON.stringify(["pi", "a1b2c3d4", TS, "anthropic/claude-sonnet-4-5"])).length, 1);
  assert.deepEqual(scan({ sinceMs: Date.now() + 60000, home, env: {} }).records, []);
});

test("scan: an unreadable transcript is partial and keeps the rest", (t) => {
  const { home, sessions, write } = setup(t);
  write(path.join(sessions, "good.jsonl"), [header(), assistant()]);
  write(path.join(sessions, "broken.jsonl.zst"), "not zstd");
  const r = scan({ sinceMs: 0, home, env: {} });
  assert.equal(r.records.length, 1);
  assert.deepEqual([r.source.status, r.source.scannedFiles, r.source.failedFiles], ["partial", 1, 1]);
  assert.match(r.source.message, /^Could not read 1 transcript \(/);
});

test("scan never throws", () => {
  const r = scan({ sinceMs: 0, home: undefined, env: {} });
  assert.deepEqual([r.records, r.source.status, typeof r.source.message], [[], "failed", "string"]);
});

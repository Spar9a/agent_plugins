import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const muse = require("../bin/usage-providers/muse.cjs");
const { parseMuseLine, scan, museEnvironment } = muse;

const entry = (o = {}) => ({
  schema_version: 1, record_type: "event", payload_type: "runtime.session", payload_schema_version: 1,
  id: "envelope-1", recorded_at: 1785578400123456, stream: { kind: "session", id: "session-1" },
  payload: {
    source_run_record_id: "inference-1",
    event: { kind: "model_completed", model: "muse-wonder-full-1.0", usage: { input_tokens: 100, cached_tokens: 60, cache_read_tokens: 60, cache_write_tokens: 10, output_tokens: 20, reasoning_tokens: 8 } },
  },
  ...o,
});
const withEvent = (event) => { const e = entry(); return { ...e, payload: { ...e.payload, event: { ...e.payload.event, ...event } } }; };
const parse = (v) => parseMuseLine(JSON.stringify(v));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-muse-"));
const write = (file, entries) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n"); };

test("module shape", () => {
  assert.equal(muse.provider, "muse");
  assert.equal(muse.label, "Muse Code");
  assert.equal(muse.limits, undefined);
});

test("inclusive cache and reasoning counters are not counted twice", () => {
  const [record] = parse(entry());
  assert.deepEqual(record, {
    provider: "muse", ts: Date.parse("2026-08-01T10:00:00.123Z"), model: "muse-wonder-full-1.0", session: "session-1", speed: "standard",
    key: JSON.stringify(["muse", "inference-1"]),
    input: 30, cacheRead: 60, cacheWrite: 10, output: 20, cacheWrite1h: 0, reportedCostUsd: null,
  });
  assert.equal(record.input + record.cacheRead + record.cacheWrite + record.output, 120);
  // Older logs name the cache read differently.
  assert.deepEqual(parse(withEvent({ usage: { input_tokens: 100, cached_tokens: 60, cache_write_tokens: 10, output_tokens: 20 } })), [record]);
  assert.deepEqual(parse(withEvent({ usage: { input_tokens: 100, cached_input_tokens: 60, cache_write_tokens: 10, output_tokens: 20 } })), [record]);
  // Counters larger than the input they are part of are capped by it.
  const [capped] = parse(withEvent({ usage: { input_tokens: 50, cache_read_tokens: 40, cache_write_tokens: 30, output_tokens: 1 } }));
  assert.deepEqual([capped.input, capped.cacheRead, capped.cacheWrite], [0, 40, 10]);
});

test("an inference keeps its identity across copied parent/child envelopes", () => {
  const [first] = parse(entry());
  const [copy] = parse(entry({ id: "copy", stream: { kind: "session", id: "child" } }));
  assert.equal(copy.key, first.key);
  assert.equal(copy.session, "child");
  const next = entry();
  next.payload.source_run_record_id = "inference-2";
  assert.notEqual(parse(next)[0].key, first.key);
  const { source_run_record_id: _source, ...payload } = entry().payload;
  assert.equal(parse(entry({ payload }))[0].key, JSON.stringify(["muse", "envelope-1"]));
});

test("automated reviews and structured model ids count; other rows do not", () => {
  const [review] = parse({ ...withEvent({ kind: "automated_review_completed", model: { model_id: "muse-review-1" } }), payload_schema_version: 3 });
  assert.equal(review.model, "muse-review-1");
  for (const bad of [
    entry({ schema_version: 2 }), entry({ record_type: "state" }), entry({ payload_type: "runtime.turn" }), entry({ payload_schema_version: 2 }),
    entry({ id: "" }), entry({ recorded_at: -1 }), entry({ recorded_at: 1.5 }), entry({ recorded_at: "now" }),
    entry({ stream: { kind: "turn", id: "session-1" } }), entry({ stream: { kind: "session", id: "" } }),
    withEvent({ kind: "model_started" }), withEvent({ model: "" }), withEvent({ model: {} }), withEvent({ usage: null }),
    withEvent({ usage: { input_tokens: 0, output_tokens: 0 } }),
  ]) assert.deepEqual(parse(bad), [], JSON.stringify(bad).slice(0, 120));
  assert.deepEqual(parseMuseLine("not json"), []);
});

test("scan reads <museHome>/sessions/**/session.jsonl, dedupes copies, and honours sinceMs", async () => {
  const museHome = tmp();
  const old = entry({ id: "old", recorded_at: 1000000, payload: { event: entry().payload.event } });
  write(path.join(museHome, "sessions", "parent", "session.jsonl"), [entry(), old, { record_type: "state" }]);
  write(path.join(museHome, "sessions", "parent", "children", "child", "session.jsonl"), [entry({ id: "copy", stream: { kind: "session", id: "child" } }), entry({ id: "e2", payload: { source_run_record_id: "inference-2", event: entry().payload.event } })]);
  write(path.join(museHome, "sessions", "parent", "notes.jsonl"), [entry({ id: "ignored-file" })]);

  const { records, source } = await scan({ sinceMs: 2000, museHome, env: {} });
  assert.deepEqual(source, { provider: "muse", dir: path.join(museHome, "sessions"), status: "ok", scannedFiles: 2, cachedFiles: 0, failedFiles: 0, message: null });
  assert.deepEqual(records.map((r) => r.key).sort(), [JSON.stringify(["muse", "inference-1"]), JSON.stringify(["muse", "inference-2"])]);
  assert.equal((await scan({ sinceMs: 0, museHome, env: {} })).records.length, 3);
  assert.equal((await scan({ sinceMs: 0, museHome: tmp(), env: {} })).source.status, "missing");
});

test("scan reports no history, without starting anything, when the CLI is not installed", async () => {
  const { records, source } = await scan({ sinceMs: 0, home: tmp(), env: { PATH: tmp() } });
  assert.deepEqual(records, []);
  assert.deepEqual(source, { provider: "muse", dir: "muse", status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null });
});

// A stand-in `muse` that answers initialize like the real host and records how it was started.
function fakeMuse(dir, result) {
  const bin = path.join(dir, "muse");
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("fs");
fs.writeFileSync(${JSON.stringify(path.join(dir, "started.json"))}, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(path.join(dir, "frames.jsonl"))}, line + "\\n");
  if ("id" in frame) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: ${JSON.stringify(result)} }) + "\\n");
});
`);
  fs.chmodSync(bin, 0o755);
  return bin;
}

test("scan asks a read-only `muse serve` for its home, without the API key in its environment", { skip: process.platform === "win32" }, async () => {
  const bin = tmp(), museHome = tmp();
  fakeMuse(bin, { schema: { version: 1, fingerprint: "fixture" }, grantedCapabilities: [], museHome });
  write(path.join(museHome, "sessions", "s", "session.jsonl"), [entry()]);
  const { records, source } = await scan({ sinceMs: 0, home: tmp(), env: { PATH: bin, META_API_KEY: "secret", Meta_Api_Key: "secret", MUSE_NO_AUTO_UPDATE: "0", KEEP: "1", GONE: undefined } });
  assert.equal(source.status, "ok");
  assert.equal(source.dir, path.join(museHome, "sessions"));
  assert.equal(records.length, 1);
  const started = JSON.parse(fs.readFileSync(path.join(bin, "started.json"), "utf8"));
  assert.deepEqual(started.args, ["serve", "--disable-shell", "--disable-write", "--no-session-log"]);
  assert.equal(started.env.KEEP, "1");
  assert.equal(started.env.MUSE_NO_AUTO_UPDATE, "1");
  assert.equal(started.env.MISE_OFFLINE, "1");
  assert.ok(!Object.keys(started.env).some((k) => k.toUpperCase() === "META_API_KEY"));
  const [init] = fs.readFileSync(path.join(bin, "frames.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(init.method, "initialize");
  assert.deepEqual(init.params.capabilities, { requestedCapabilities: [] });
});

test("a CLI that answers with an unsupported envelope, or dies, is a failed source", { skip: process.platform === "win32" }, async () => {
  const bin = tmp();
  fakeMuse(bin, { schema: { version: 2 }, museHome: "/somewhere" });
  const { records, source } = await scan({ sinceMs: 0, home: tmp(), env: { PATH: bin } });
  assert.deepEqual(records, []);
  assert.equal(source.status, "failed");
  assert.equal(source.message, "Muse did not report its data directory.");
  fs.writeFileSync(path.join(bin, "muse"), `#!${process.execPath}\nprocess.exit(3);\n`);
  assert.equal((await scan({ sinceMs: 0, home: tmp(), env: { PATH: bin } })).source.status, "failed");
});

test("museEnvironment drops META_API_KEY in any case and undefined values", () => {
  assert.deepEqual(museEnvironment({ A: "1", meta_api_key: "x", B: undefined }), { A: "1", MUSE_NO_AUTO_UPDATE: "1", MISE_OFFLINE: "1" });
});

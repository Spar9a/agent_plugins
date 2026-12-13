import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const antigravity = require("../bin/usage-providers/antigravity.cjs");
const { scan, limits, fields, rateModel, modelName, dataDirs, parseLimits, findAgy } = antigravity;

// ------------------------------------------------------------------ fixtures

const varint = (n) => { const out = []; do { const b = n % 128; n = Math.floor(n / 128); out.push(b + (n > 0 ? 128 : 0)); } while (n > 0); return out; };
const num = (field, value) => [...varint(field * 8), ...varint(value)];
const bytes = (field, body) => [...varint(field * 8 + 2), ...varint(body.length), ...body];
const text = (field, value) => bytes(field, [...Buffer.from(value)]);

const TABLES = "CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)";

/** A temp home with ~/.gemini/antigravity/conversations; `db(name, {gens, steps})` seeds a store there. */
function fixture() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "herdr-agy-")));
  const dir = path.join(home, ".gemini", "antigravity", "conversations");
  fs.mkdirSync(dir, { recursive: true });
  const db = (name, { schema = TABLES, gens = [], steps = [] } = {}) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new DatabaseSync(file);
    d.exec(schema);
    for (const [idx, blob] of gens) d.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(idx, blob === null ? null : new Uint8Array(blob));
    for (const [idx, blob] of steps) d.prepare("INSERT INTO steps VALUES (?, ?)").run(idx, blob === null ? null : new Uint8Array(blob));
    d.close();
    return file;
  };
  return { home, dir, db, scan: (sinceMs = 0, env = {}) => scan({ sinceMs, home, env, allowCredentials: false }) };
}

// ------------------------------------------------------------------ scan

test("exports the provider contract", () => {
  assert.equal(antigravity.provider, "antigravity");
  assert.equal(antigravity.label, "Antigravity");
  assert.equal(typeof scan, "function");
  assert.equal(typeof limits, "function");
});

test("dedupes generation and step usage, keeps the retry's model and the token buckets", () => {
  const f = fixture();
  const stamp = num(1, 1780000000);
  const usage = [...num(2, 100), ...num(3, 40), ...num(4, 5), ...num(5, 20), ...num(9, 10), ...text(11, "response-1")];
  const retry = [...num(1, 1026), ...num(2, 12), ...num(3, 3), ...text(11, "retry-1")];
  f.db("session-1.db", {
    gens: [[0, bytes(1, [...bytes(4, usage), ...text(19, "Gemini 3 Pro"), ...bytes(9, bytes(4, stamp))])]],
    steps: [[0, [...bytes(9, usage), ...bytes(8, stamp), ...bytes(28, bytes(2, retry))]]],
  });
  const { records, source } = f.scan();
  assert.deepEqual(source, { provider: "antigravity", dir: f.dir, status: "ok", scannedFiles: 1, cachedFiles: 0, failedFiles: 0, message: null });
  assert.equal(records.length, 2);
  assert.deepEqual(records.find((r) => r.model === "gemini-3-pro"), {
    provider: "antigravity", ts: 1780000000000, model: "gemini-3-pro", session: "session-1", speed: "standard", key: "antigravity:11:response-1",
    input: 100, cacheRead: 20, cacheWrite: 5, output: 40, cacheWrite1h: 0, reportedCostUsd: null,
  });
  const retried = records.find((r) => r.model === "claude-opus-4-6");
  assert.equal(retried.input, 12);
  assert.equal(retried.output, 3);
  assert.equal(retried.key, "antigravity:11:retry-1");
  assert.deepEqual(f.scan(1780000000000).records.length, 2);
  assert.deepEqual(f.scan(1780000000001).records, []);
});

test("output counts thinking plus response tokens when they exceed the reported output", () => {
  const f = fixture();
  f.db("s.db", { steps: [[0, bytes(9, [...num(2, 1), ...num(3, 5), ...num(9, 30), ...num(10, 12)])]] });
  assert.equal(f.scan().records[0].output, 42);
});

test("uses the matching generation's model for each model-less step", () => {
  const f = fixture();
  const names = ["Gemini 3 Pro", "Claude Opus 4.6"];
  f.db("model-switch.db", {
    gens: names.map((name, idx) => [idx, bytes(1, text(19, name))]),
    steps: names.map((_, idx) => [idx, bytes(9, num(2, 10 + idx))]),
  });
  const { records, source } = f.scan();
  assert.equal(source.status, "ok");
  assert.deepEqual(records.map((r) => [r.model, r.input, r.key]), [
    ["gemini-3-pro", 10, "antigravity:model-switch:step:0:0"],
    ["claude-opus-4-6", 11, "antigravity:model-switch:step:1:0"],
  ]);
});

test("effort and routing variants carry their base model as rateModel", () => {
  const f = fixture();
  f.db("variants.db", {
    gens: [
      [0, bytes(1, text(19, "Gemini 3.7 Flash Control"))],
      [3, bytes(1, [...text(19, "Gemini 3.8 Flash High"), ...bytes(4, [...num(2, 100), ...text(11, "response")])])],
    ],
    steps: [
      [0, bytes(9, num(2, 10))],
      [1, bytes(9, [...num(1, 1319), ...num(2, 11)])],
      [2, bytes(9, [...num(1, 1132), ...num(2, 12)])],
      // A model-less step that only learns its model by merging with a named generation.
      [5, bytes(9, [...num(2, 100), ...text(11, "response")])],
    ],
  });
  assert.deepEqual(f.scan().records.map((r) => [r.model, r.rateModel, r.input]), [
    ["gemini-3.7-flash-control", "gemini-3.7-flash", 10],
    ["gemini-3.8-flash-medium", "gemini-3.8-flash", 11],
    ["gemini-3.5-flash-high", "gemini-3.5-flash", 12],
    ["gemini-3.8-flash-high", "gemini-3.8-flash", 100],
  ]);
});

test("reads step-only stores, skips index files and null steps, reports malformed databases as partial", () => {
  const f = fixture();
  // agy 1.5.x keeps this index beside its conversations; it is not a conversation store.
  f.db("conversation_summaries.db", { schema: "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, step_count INTEGER)" });
  const usage = [...num(1, 246), ...num(2, 10), ...num(3, 5)];
  f.db("steps.db", { schema: "CREATE TABLE steps (idx INTEGER, metadata BLOB)", steps: [[0, [...bytes(9, usage), ...bytes(8, num(1, 1780000000))]], [1, null]] });
  fs.writeFileSync(path.join(f.dir, "broken.db"), "not a sqlite database");
  fs.writeFileSync(path.join(f.dir, "legacy.pb"), "ignored");
  const { records, source } = f.scan();
  assert.equal(source.status, "partial");
  assert.equal(source.scannedFiles, 2);
  assert.equal(source.failedFiles, 1);
  assert.match(source.message, /could not be read/);
  assert.equal(records.length, 1);
  assert.equal(records[0].model, "gemini-2.5-pro");
  assert.equal(records[0].output, 5);
  assert.equal(records[0].rateModel, undefined);
});

test("a store with a corrupt metadata blob fails as a whole, and alone makes the scan failed", () => {
  const f = fixture();
  f.db("bad.db", { steps: [[0, [0x4a, 0x7f, 1]]] });
  const { records, source } = f.scan();
  assert.deepEqual(records, []);
  assert.equal(source.status, "failed");
  assert.equal(source.failedFiles, 1);
});

test("timestamps fall back to the trajectory, then to the file's mtime", () => {
  const f = fixture();
  f.db("traj.db", {
    schema: `${TABLES}; CREATE TABLE trajectory_metadata_blob (data BLOB)`,
    steps: [[0, bytes(9, num(2, 1))]],
  });
  const d = new DatabaseSync(path.join(f.dir, "traj.db"));
  d.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(new Uint8Array(bytes(2, [...num(1, 1770000000), ...num(2, 5000000)])));
  d.close();
  const plain = f.db("plain.db", { steps: [[0, bytes(9, num(2, 2))]] });
  fs.utimesSync(plain, 1760000000, 1760000000);
  const byInput = Object.fromEntries(f.scan().records.map((r) => [r.input, r.ts]));
  assert.deepEqual(byInput, { 1: 1770000000005, 2: 1760000000000 });
});

test("the same response in two stores is counted once, owned by the first store in walk order", () => {
  const f = fixture();
  const stamp1 = num(1, 1780000000), stamp2 = num(1, 1780500000);
  f.db("cached-session.db", {
    gens: [[0, bytes(1, [...bytes(4, [...num(1, 1026), ...num(2, 50), ...text(11, "r-1")]), ...text(19, "Claude Opus 4.6"), ...bytes(9, bytes(4, stamp1))])]],
    steps: [[0, [...bytes(9, [...num(1, 1026), ...num(2, 80), ...text(11, "r-2")]), ...bytes(8, stamp2)]]],
  });
  f.db("empty-session.db");
  // `a/nested.db` is walked before its sibling `a-db.db`.
  f.db(path.join("a", "nested.db"), { steps: [[0, [...bytes(9, [...num(1, 1026), ...num(2, 30), ...text(11, "r-shared")]), ...bytes(8, stamp1)]]] });
  f.db("a-db.db", { steps: [[0, [...bytes(9, [...num(1, 246), ...num(2, 30), ...num(3, 7), ...text(11, "r-shared")]), ...bytes(8, stamp1)]]] });
  const { records, source } = f.scan();
  assert.equal(source.scannedFiles, 4);
  assert.deepEqual(records.map((r) => [r.key, r.input]), [["antigravity:11:r-shared", 30], ["antigravity:11:r-2", 80], ["antigravity:11:r-1", 50]]);
  const shared = records[0];
  assert.equal(shared.session, "nested");
  assert.equal(shared.model, "claude-opus-4-6");
  assert.equal(shared.output, 7); // each channel keeps the larger of the two copies
  assert.deepEqual(f.scan(1780400000000).records.map((r) => r.key), ["antigravity:11:r-2"]);
});

test("unknown model ids get a placeholder name; a name learned in one store names the id everywhere", () => {
  const f = fixture();
  f.db("a.db", { steps: [[0, bytes(9, [...num(1, 9999), ...num(2, 1)])], [1, bytes(9, [...num(1, 8888), ...num(2, 2)])], [2, bytes(9, num(2, 3))]] });
  f.db("b.db", { gens: [[0, bytes(1, [...num(3, 8888), ...text(19, "Gemini 9 Ultra")])]] });
  assert.deepEqual(f.scan().records.map((r) => r.model), ["antigravity-model-9999", "gemini-9-ultra", "antigravity-unknown"]);
});

test("missing data is a status, ANTIGRAVITY_DATA_DIR overrides the defaults, and scan never throws", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-agy-none-"));
  const missing = scan({ sinceMs: 0, home: empty, env: {} });
  assert.deepEqual(missing.records, []);
  assert.equal(missing.source.status, "missing");
  assert.equal(missing.source.scannedFiles, 0);

  const f = fixture();
  f.db("s.db", { steps: [[0, bytes(9, num(2, 4))]] });
  assert.deepEqual(dataDirs(empty, { ANTIGRAVITY_DATA_DIR: ` ${path.join(f.home, ".gemini", "antigravity")} , ~/x` }), [f.dir, path.join(empty, "x")]);
  const redirected = scan({ sinceMs: 0, home: empty, env: { ANTIGRAVITY_DATA_DIR: path.join(f.home, ".gemini", "antigravity") } });
  assert.equal(redirected.records.length, 1);
  assert.equal(redirected.source.dir, f.dir);

  assert.doesNotThrow(() => scan());
  assert.equal(scan({ home: undefined, env: {} }).source.status, "failed");
});

test("symlinked stores are not followed", { skip: process.platform === "win32" }, () => {
  const f = fixture();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-agy-out-"));
  const real = path.join(outside, "real.db");
  const d = new DatabaseSync(real);
  d.exec(TABLES);
  d.prepare("INSERT INTO steps VALUES (?, ?)").run(0, new Uint8Array(bytes(9, num(2, 4))));
  d.close();
  fs.symlinkSync(real, path.join(f.dir, "link.db"));
  assert.deepEqual(f.scan().records, []);
});

// ------------------------------------------------------------------ pure helpers

test("fields decodes varints and length-delimited values, and rejects truncated input", () => {
  const msg = fields(new Uint8Array([...num(1, 300), ...text(2, "hi"), ...num(1, 7)]));
  assert.deepEqual(msg.get(1), [300, 7]);
  assert.equal(Buffer.from(msg.get(2)[0]).toString(), "hi");
  assert.equal(fields(new Uint8Array([...num(1, 300), ...text(2, "hi")]), new Set([1])).has(2), false);
  assert.throws(() => fields(new Uint8Array([0x12, 5, 1])));
  assert.throws(() => fields(new Uint8Array([0x0b])));
});

test("modelName and rateModel", () => {
  assert.equal(modelName("Claude 4.5 Sonnet (Thinking)"), "claude-sonnet-4-5-thinking");
  assert.equal(modelName("Claude Opus 4.6"), "claude-opus-4-6");
  assert.equal(modelName("Gemini 3.1 Pro (High)"), "gemini-3.1-pro-high");
  assert.equal(modelName(""), "");
  for (const [model, rate] of [
    ["gemini-3.1-pro-high", "gemini-3.1-pro"], ["claude-sonnet-4-5-thinking", "claude-sonnet-4-5"], ["gemini-3-flash", "gemini-3-flash-preview"],
    ["gemini-3-flash-agent-a", "gemini-3.5-flash"], ["gemini-3-flash-b", "gemini-3.5-flash"], ["gemini-3.7-flash-safety-le", "gemini-3.7-flash"],
    ["gemini-pro-orchestrator-neon", "gemini-4-neon"], ["gemini-pro-orchestrator-g1-pro", "gemini-4-argon"], ["gemini-pro-orchestrator", "gemini-4-carbon"],
    ["gemini-4-hydrogen-orchestrator", "gemini-4-hydrogen"], ["claude-opus-4-6", "claude-opus-4-6"],
  ]) assert.equal(rateModel(model), rate, model);
});

// ------------------------------------------------------------------ limits

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const GEMINI = { name: "Gemini Models", buckets: [
  { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.4327886402606964, reset_time: "2026-12-08T06:54:52Z" },
  { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0, reset_time: "2026-12-02T20:37:12Z" },
] };
const usageOutput = (groups) => JSON.stringify({ conversation_id: "", status: "SUCCESS", response: "", command: { name: "usage", data: { groups } } });
const USAGE_OUTPUT = usageOutput([GEMINI, { name: "Claude and GPT models", buckets: [{ id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }] }]);
const fakeRun = (result, calls = []) => async (...args) => { calls.push(args); if (result instanceof Error) throw result; return { code: 0, stdout: "", stderr: "", ...result }; };

test("parseLimits maps `agy usage --json`, Gemini windows first and an untouched bucket without a reset", () => {
  const l = parseLimits(USAGE_OUTPUT);
  assert.equal(l.provider, "antigravity");
  assert.equal(l.label, "Antigravity");
  assert.equal(l.unavailable, undefined);
  assert.ok(Math.abs(l.windows[1].usedPercent - 56.72) < 0.01);
  assert.deepEqual(l.windows.map((w) => ({ ...w, usedPercent: Math.round(w.usedPercent) })), [
    { id: "gemini-5h", kind: "session", label: "Gemini Models · 5-hour", usedPercent: 100, resetsAt: "2026-12-02T20:37:12.000Z", windowDurationMins: 300 },
    { id: "gemini-weekly", kind: "weekly", label: "Gemini Models · Weekly", usedPercent: 57, resetsAt: "2026-12-08T06:54:52.000Z", windowDurationMins: 10080 },
    { id: "3p-5h", kind: "session", label: "Claude and GPT models · 5-hour", usedPercent: 0, windowDurationMins: 300 },
  ]);
});

test("parseLimits groups Gemini 5-hour and weekly ahead of Claude and GPT windows, and labels unknown windows", () => {
  const l = parseLimits(usageOutput([
    { name: "Claude and GPT models", buckets: [
      { id: "3p-weekly", window: "weekly", remaining_fraction: 0.6, reset_time: "2026-12-08T06:54:52Z" },
      { id: "3p-5h", window: "5h", remaining_fraction: 0.9, reset_time: "2026-12-02T20:37:12Z" },
    ] },
    GEMINI,
    { buckets: [{ id: "credits", name: " Monthly credits ", window: "30d", remaining_fraction: 1.5 }, { id: "skipped" }] },
  ]));
  assert.deepEqual(l.windows.map((w) => [w.id, w.label, w.kind]), [
    ["gemini-5h", "Gemini Models · 5-hour", "session"],
    ["gemini-weekly", "Gemini Models · Weekly", "weekly"],
    ["3p-5h", "Claude and GPT models · 5-hour", "session"],
    ["3p-weekly", "Claude and GPT models · Weekly", "weekly"],
    ["credits", "Antigravity · Monthly credits", "other"],
  ]);
  assert.equal(l.windows[4].usedPercent, 0);
  assert.equal(l.windows[4].windowDurationMins, undefined);
});

test("limits: without allowCredentials nothing is run", async () => {
  const calls = [];
  for (const allowCredentials of [false, undefined, "true"]) {
    const l = await limits({ home: "/h", env: {}, allowCredentials, executable: "/x/agy", run: fakeRun({ stdout: USAGE_OUTPUT }, calls) });
    assert.deepEqual(l, { provider: "antigravity", label: "Antigravity", windows: [], unavailable: { reason: "unsupported", message: "Antigravity limits need your Antigravity sign-in: run `herdr-usage access allow antigravity`." } });
  }
  assert.equal(calls.length, 0);
});

test("limits: null when agy is not installed", async () => {
  const calls = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-agy-path-"));
  assert.equal(await limits({ home: dir, env: { PATH: dir }, allowCredentials: true, run: fakeRun({ stdout: USAGE_OUTPUT }, calls) }), null);
  assert.equal(await limits({ home: dir, env: {}, allowCredentials: false }), null);
  assert.equal(calls.length, 0);
});

test("limits: runs `agy usage --json` in the user's home with other Google credentials removed", async () => {
  const calls = [];
  const env = { PATH: "/usr/bin", HOME: "/elsewhere", GEMINI_API_KEY: "k", google_api_key: "k", GEMINI_HOME: "/g", KEEP: "1" };
  const l = await limits({ home: "/h", env, allowCredentials: true, executable: "/x/agy", run: fakeRun({ stdout: USAGE_OUTPUT }, calls) });
  assert.equal(l.windows.length, 3);
  assert.equal(calls.length, 1);
  const [command, args, options] = calls[0];
  assert.equal(command, "/x/agy");
  assert.deepEqual(args, ["usage", "--json"]);
  assert.equal(options.cwd, "/h");
  assert.equal(options.timeoutMs, 30000);
  const expected = { PATH: "/usr/bin", KEEP: "1", HOME: "/h", USERPROFILE: "/h", SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  for (const [k, v] of Object.entries(expected)) assert.equal(options.env[k], v, k);
  for (const k of ["GEMINI_API_KEY", "google_api_key", "GEMINI_HOME"]) assert.equal(k in options.env, false, k);
});

for (const [name, result, reason, message] of [
  ["an unversioned runtime without the subcommand", { code: 1, stderr: 'Error: unexpected argument "usage".' }, "unsupported", /1\.5\.22/],
  ["a signed-out CLI", { code: 1, stderr: "Error: Please sign in to view account usage." }, "unsupported", /Sign in/],
  ["a failed read", { code: 1, stderr: "Error: network unreachable" }, "probeFailed", /Could not read/],
  ["an unexpected payload", { stdout: '{"status":"SUCCESS","command":{"name":"usage","data":{}}}' }, "probeFailed", /Could not read/],
  ["a non-success status", { stdout: USAGE_OUTPUT.replace("SUCCESS", "ERROR") }, "probeFailed", /Could not read/],
  ["no usable buckets", { stdout: usageOutput([{ name: "Gemini Models" }]) }, "probeFailed", /usable quota/],
  ["a CLI that cannot start or times out", new Error("spawn failed"), "probeFailed", /Could not read/],
]) {
  test(`limits: reports ${name} as unavailable`, async () => {
    const l = await limits({ home: "/h", env: {}, allowCredentials: true, executable: "/x/agy", run: fakeRun(result) });
    assert.deepEqual(l.windows, []);
    assert.equal(l.unavailable.reason, reason);
    assert.match(l.unavailable.message, message);
  });
}

// The fake agy is a POSIX shell script: nothing here leaves the machine.
test("limits: finds agy on PATH and reads its output and exit status", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-agy-bin-"));
  const out = path.join(dir, "out.json");
  fs.writeFileSync(out, USAGE_OUTPUT);
  const script = (body) => fs.writeFileSync(path.join(dir, "agy"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = { PATH: `${dir}:/usr/bin:/bin`, GEMINI_API_KEY: "k" };
  script(`[ "$1 $2" = "usage --json" ] || exit 9\n[ "$HOME" = "${dir}" ] || exit 8\n[ -z "$GEMINI_API_KEY" ] || exit 7\ncat "${out}"`);
  assert.equal(findAgy(env), path.join(dir, "agy"));
  const ok = await limits({ home: dir, env, allowCredentials: true });
  assert.equal(ok.unavailable, undefined);
  assert.deepEqual(ok.windows.map((w) => w.id), ["gemini-5h", "gemini-weekly", "3p-5h"]);
  script("echo 'Error: Please sign in to view account usage.' >&2; exit 1");
  assert.equal((await limits({ home: dir, env, allowCredentials: true })).unavailable.reason, "unsupported");
  assert.equal((await limits({ home: dir, env, allowCredentials: false })).unavailable.reason, "unsupported");
});

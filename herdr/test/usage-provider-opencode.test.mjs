import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const opencode = require("../bin/usage-providers/opencode.cjs");
const { scan, limits, parseMessage, dataDirs, goLimits } = opencode;

// A temp home with an OpenCode data dir; `db` opens (and creates) a database in it.
function setup(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "usage-opencode-")));
  const dir = path.join(home, ".local", "share", "opencode");
  fs.mkdirSync(dir, { recursive: true });
  const open = [];
  t.after(() => { open.forEach((d) => d.close()); fs.rmSync(home, { recursive: true, force: true }); });
  const db = (name = "opencode.db") => { const d = new DatabaseSync(path.join(dir, name)); open.push(d); return d; };
  return { home, dir, db };
}

// The tables as OpenCode creates them (1.x `message`; 2.x `session_v2` and `session_message`).
const MESSAGE_TABLE = "CREATE TABLE `message` (`id` text PRIMARY KEY, `session_id` text NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `data` text NOT NULL)";
const SESSION_MESSAGE_TABLE = "CREATE TABLE `session_message` (`id` text PRIMARY KEY, `session_id` text NOT NULL, `type` text NOT NULL, `seq` integer NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL, `data` text NOT NULL)";
const SESSION_V2_TABLE = "CREATE TABLE `session_v2` (`id` text PRIMARY KEY, `project_id` text NOT NULL, `fork_session_id` text, `fork_boundary` text, `slug` text NOT NULL, `directory` text NOT NULL, `version` text NOT NULL, `time_created` integer NOT NULL, `time_updated` integer NOT NULL)";
const CREDENTIAL_TABLE = "CREATE TABLE `credential` (`id` text PRIMARY KEY, `integration_id` text, `label` text NOT NULL, `value` text NOT NULL, `connector_id` text, `method_id` text, `active` integer, `time_created` integer NOT NULL, `time_updated` integer NOT NULL)";

const T0 = 1780000000000;
const message = (o = {}) => ({ id: "msg-1", sessionID: "session-1", role: "assistant", modelID: "claude-sonnet-4-5", time: { created: T0 }, cost: 0.25, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } }, ...o });
const insertMessage = (db, m) => db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(m.id, m.sessionID, m.time.created, m.time.created, JSON.stringify(m));
const insertSessionMessage = (db, id, session, type, seq, created, data) =>
  db.prepare("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, session, type, seq, created, created, JSON.stringify(data));

test("module shape", () => {
  assert.equal(opencode.provider, "opencode");
  assert.equal(opencode.label, "OpenCode");
});

test("parseMessage: uncached input, cache, output with reasoning, reported cost", () => {
  assert.deepEqual(parseMessage(JSON.stringify(message())), {
    provider: "opencode", ts: T0, model: "claude-sonnet-4-5", session: "session-1", speed: "standard", key: "opencode:msg-1",
    input: 100, cacheRead: 30, cacheWrite: 10, output: 25, cacheWrite1h: 0, reportedCostUsd: 0.25,
  });
  // The row's id, session and creation time win over the body's.
  const row = parseMessage(JSON.stringify({ tokens: { input: 1.9, output: -4 }, model: { id: "m", providerID: "p" } }), { id: "row", session: "ses", ts: 5 });
  assert.deepEqual([row.key, row.session, row.ts, row.input, row.output], ["opencode:row", "ses", 5, 1, 0]);
});

test("parseMessage: rows that are not billed replies", () => {
  assert.equal(parseMessage("not json"), null);
  assert.equal(parseMessage(JSON.stringify(message({ role: "user" }))), null);
  assert.equal(parseMessage(JSON.stringify(message({ modelID: undefined }))), null);
  assert.equal(parseMessage(JSON.stringify(message({ time: {} }))), null);
  assert.equal(parseMessage(JSON.stringify(message({ tokens: { input: 0, output: 0 } }))), null);
  assert.equal(parseMessage(JSON.stringify(message({ id: undefined }))).key, null);
});

test("parseMessage: zero cost is reported only for the gateways' free models; Go models get a rate model", () => {
  const of = (o) => parseMessage(JSON.stringify(message({ modelID: undefined, ...o })));
  assert.equal(of({ cost: 0 , modelID: "claude-sonnet-4-5" }).reportedCostUsd, null);
  assert.equal(of({ cost: 0, model: { id: "big-pickle-free", providerID: "opencode" } }).reportedCostUsd, 0);
  assert.equal(of({ cost: 0, model: { id: "big-pickle-free", providerID: "openrouter" } }).reportedCostUsd, null);
  assert.equal(of({ cost: 0, model: { id: "big-pickle", providerID: "opencode" } }).reportedCostUsd, null);
  assert.equal(of({ cost: "1", model: { id: "m", providerID: "p" } }).reportedCostUsd, null);
  const go = of({ model: { modelID: "glm-5", providerID: "opencode-go" } });
  assert.deepEqual([go.model, go.rateModel], ["glm-5", "opencode_go/glm-5"]);
  assert.equal(of({ model: { id: "z/glm-5", providerID: "opencode-go" } }).rateModel, undefined);
  assert.equal("rateModel" in of({ providerID: "anthropic", modelID: "m" }), false);
});

test("dataDirs: OPENCODE_DATA_DIR list, then an absolute XDG_DATA_HOME, then ~/.local/share", (t) => {
  const { home, dir } = setup(t);
  assert.deepEqual(dataDirs({ home, env: {} }), [dir]);
  assert.deepEqual(dataDirs({ home, env: { XDG_DATA_HOME: "relative" } }), [dir]);
  assert.deepEqual(dataDirs({ home, env: { XDG_DATA_HOME: path.join(home, "xdg") } }), [path.join(home, "xdg", "opencode")]);
  // The same root named twice (once through ~) is scanned once.
  assert.deepEqual(dataDirs({ home, env: { OPENCODE_DATA_DIR: ` ${dir} , ~/.local/share/opencode,~/other`, XDG_DATA_HOME: "/ignored" } }), [dir, path.join(home, "other")]);
});

test("scan: a missing data dir is a status, not an error", (t) => {
  const { home } = setup(t);
  const r = scan({ sinceMs: 0, home: path.join(home, "nobody"), env: {} });
  assert.deepEqual(r.records, []);
  assert.deepEqual(r.source, { provider: "opencode", dir: path.join(home, "nobody", ".local", "share", "opencode"), status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null });
  assert.equal(scan({ sinceMs: 0, home, env: {} }).source.status, "missing");
});

test("scan: counts migrated messages once and sees subsequent WAL writes", (t) => {
  const { home, dir, db } = setup(t);
  const d = db();
  d.exec("PRAGMA journal_mode = WAL");
  d.exec("PRAGMA wal_autocheckpoint = 0");
  d.exec(MESSAGE_TABLE);
  insertMessage(d, message());
  insertMessage(d, message({ id: "user-1", role: "user" }));
  const legacy = path.join(dir, "storage", "message", "session-1");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "msg-1.json"), JSON.stringify(message()));

  const first = scan({ sinceMs: 0, home, env: {} });
  assert.deepEqual(first.source, { provider: "opencode", dir, status: "ok", scannedFiles: 1, cachedFiles: 0, failedFiles: 0, message: null });
  assert.equal(first.records.length, 1);
  const { input, cacheRead, cacheWrite, output, reportedCostUsd, session } = first.records[0];
  assert.deepEqual({ input, cacheRead, cacheWrite, output, reportedCostUsd, session }, { input: 100, cacheRead: 30, cacheWrite: 10, output: 25, reportedCostUsd: 0.25, session: "session-1" });

  insertMessage(d, message({ id: "msg-2", time: { created: T0 + 1000 } }));
  assert.ok(fs.statSync(path.join(dir, "opencode.db-wal")).size > 0);
  const next = scan({ sinceMs: T0 + 1000, home, env: {} });
  assert.equal(next.source.status, "ok");
  assert.deepEqual(next.records.map((r) => r.key), ["opencode:msg-2"]);
});

test("scan: legacy message files without a database, across channel databases, skipping symlinks", (t) => {
  const { home, dir, db } = setup(t);
  const legacy = path.join(dir, "storage", "message", "session-9");
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, "old-1.json"), JSON.stringify(message({ id: "ignored", sessionID: "session-9" })));
  fs.writeFileSync(path.join(legacy, "user-1.json"), JSON.stringify(message({ role: "user" })));
  fs.writeFileSync(path.join(legacy, "broken.json"), "{");
  fs.symlinkSync(path.join(legacy, "old-1.json"), path.join(legacy, "link.json"));
  let r = scan({ sinceMs: 0, home, env: {} });
  assert.deepEqual(r.records.map((x) => [x.key, x.session]), [["opencode:old-1", "session-9"]]);
  assert.deepEqual([r.source.status, r.source.scannedFiles], ["ok", 3]);
  // A file last written before the window holds nothing in it.
  assert.deepEqual(scan({ sinceMs: Date.now() + 60000, home, env: {} }).records, []);

  // opencode.db is read first; a channel database repeats its message and adds one.
  for (const [name, ids] of [["opencode-beta.db", ["msg-1", "msg-b"]], ["opencode.db", ["msg-1"]]]) {
    const d = db(name);
    d.exec(MESSAGE_TABLE);
    for (const id of ids) insertMessage(d, message({ id }));
  }
  db("unrelated.db").exec(MESSAGE_TABLE);
  r = scan({ sinceMs: 0, home, env: {} });
  assert.deepEqual(r.records.map((x) => x.key), ["opencode:msg-1", "opencode:msg-b", "opencode:old-1"]);
  assert.deepEqual([r.source.status, r.source.scannedFiles], ["ok", 5]);
});

// Rows t3code recorded from an isolated OpenCode 2.1.2 data dir: one session with a single assistant
// reply, a fork of it, and a fork of that fork. Every assistant row is the same provider request.
const SOURCE = "ses_e9f85baeeffec3vOG8D972DJeK", FORK = "ses_e9f854c73ffezSCt9xY4yA99bP", CONTINUATION = "ses_e9f847594ffetYJnuLwILjFktF";
const SOURCE_ASSISTANT = "msg_usageproofassistant0000001";
const FORK_T = 1792619988283;
const userData = { time: { created: FORK_T }, text: "Say usage proof" };
const assistantData = { time: { created: FORK_T + 1, completed: FORK_T + 2 }, agent: "build", model: { id: "claude-sonnet-4-5", providerID: "anthropic" }, content: [{ type: "text", text: "usage proof" }], finish: "stop", cost: 0.01, tokens: { input: 1000, output: 200, reasoning: 0, cache: { read: 300, write: 0 } } };

function forkDatabase(d) {
  d.exec(SESSION_V2_TABLE);
  d.exec(SESSION_MESSAGE_TABLE);
  const session = d.prepare("INSERT INTO session_v2 (id, project_id, fork_session_id, fork_boundary, slug, directory, version, time_created, time_updated) VALUES (?, 'project', ?, ?, 'slug', '/work', '2.1.2', ?, ?)");
  session.run(SOURCE, null, null, 1792619988283, 1792620016405);
  session.run(FORK, SOURCE, JSON.stringify({ type: "through", messageID: SOURCE_ASSISTANT }), 1792620016526, 1792620016526);
  session.run(CONTINUATION, FORK, JSON.stringify({ type: "through", messageID: "msg_fork_2" }), 1792620071533, 1792620071833);
  for (const [ses, userId, assistantId] of [[SOURCE, "msg_usageproofuser0000000000001", SOURCE_ASSISTANT], [FORK, "msg_fork_1", "msg_fork_2"], [CONTINUATION, "msg_cont_1", "msg_cont_2"]]) {
    insertSessionMessage(d, userId, ses, "user", 1, FORK_T, userData);
    insertSessionMessage(d, assistantId, ses, "assistant", 2, FORK_T + 1, assistantData);
  }
  insertSessionMessage(d, "msg_idle", CONTINUATION, "idle", 7, 1792620071845, { time: { created: 1792620071845 }, outcome: "succeeded" });
}

test("scan: counts a reply once across the sessions forked from it", (t) => {
  const { home, db } = setup(t);
  const d = db();
  forkDatabase(d);
  // A reply sent after the second fork is a new provider request.
  insertSessionMessage(d, "msg_continuationassistant00001", CONTINUATION, "assistant", 8, 1792620090000, { ...assistantData, time: { created: 1792620090000 }, cost: 0.02, tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 1500, write: 0 } } });
  const r = scan({ sinceMs: 0, home, env: {} });
  assert.equal(r.source.status, "ok");
  assert.deepEqual(r.records.map((x) => [x.key, x.session]), [[`opencode:${SOURCE_ASSISTANT}`, SOURCE], ["opencode:msg_continuationassistant00001", CONTINUATION]]);
  const { input, cacheRead, cacheWrite, output, reportedCostUsd } = r.records[0];
  assert.deepEqual({ input, cacheRead, cacheWrite, output, reportedCostUsd }, { input: 1000, cacheRead: 300, cacheWrite: 0, output: 200, reportedCostUsd: 0.01 });
});

test("scan: a fork whose boundary message is gone keeps its usage", (t) => {
  const { home, db } = setup(t);
  const d = db();
  forkDatabase(d);
  d.prepare("UPDATE session_v2 SET fork_boundary = ? WHERE id = ?").run(JSON.stringify({ type: "through", messageID: "msg_deleted" }), FORK);
  const r = scan({ sinceMs: 0, home, env: {} });
  // The continuation still resolves to the fork it copied; the fork no longer resolves to the source.
  assert.deepEqual(r.records.map((x) => x.session), [SOURCE, FORK]);
});

test("scan: counts OpenCode 2 compaction requests alongside assistant replies", (t) => {
  const { home, db } = setup(t);
  const d = db();
  d.exec("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT)");
  const model = { id: "big-pickle", providerID: "opencode" };
  const insert = (seq, id, type, data) => d.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)").run(id, "session-1", type, seq, T0 + seq, JSON.stringify({ time: { created: T0 + seq }, ...data }));
  insert(1, "user-1", "user", { text: "hello", tokens: { input: 9, output: 9 }, model });
  insert(2, "assistant-1", "assistant", { agent: "build", model, content: [], cost: 0.02, tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } } });
  insert(3, "compaction-1", "compaction", { status: "completed", reason: "auto", model, summary: "Summary", recent: "", cost: 0.5, tokens: { input: 40000, output: 1500, reasoning: 0, cache: { read: 0, write: 0 } } });
  insert(4, "compaction-2", "compaction", { status: "running", reason: "manual", summary: "", recent: "" });
  const r = scan({ sinceMs: 0, home, env: {} });
  assert.equal(r.source.status, "ok");
  assert.deepEqual(r.records.map((x) => [x.key, x.model, x.reportedCostUsd]), [["opencode:assistant-1", "big-pickle", 0.02], ["opencode:compaction-1", "big-pickle", 0.5]]);
  assert.deepEqual([r.records[1].input, r.records[1].output, r.records[1].ts], [40000, 1500, T0 + 3]);
});

test("scan: an unreadable database is partial and keeps what the others hold", (t) => {
  const { home, dir, db } = setup(t);
  const d = db();
  d.exec(MESSAGE_TABLE);
  insertMessage(d, message());
  d.prepare("INSERT INTO message VALUES ('bad', 'session-1', ?, ?, 'not json')").run(T0, T0);
  fs.writeFileSync(path.join(dir, "opencode-broken.db"), "this is not a sqlite file, however long it gets".repeat(40));
  db("opencode-empty.db").exec("CREATE TABLE other (id TEXT)");
  const r = scan({ sinceMs: 0, home, env: {} });
  assert.deepEqual(r.records.map((x) => x.key), ["opencode:msg-1"]);
  assert.deepEqual(r.source, { provider: "opencode", dir, status: "partial", scannedFiles: 3, cachedFiles: 0, failedFiles: 2, message: "Some OpenCode history could not be read." });
});

test("scan never throws", () => {
  const r = scan({ sinceMs: 0, home: undefined, env: {} });
  assert.deepEqual([r.records, r.source.status, typeof r.source.message], [[], "failed", "string"]);
});

// ------------------------------------------------------------------ limits

const GO_BODY = { usage: { rolling: { percent: 12.5, resetsAt: "2026-12-13T15:00:00Z" }, weekly: { percent: 140, resetsAt: "2026-12-20T00:00:00.000Z" }, monthly: { percent: -3, resetsAt: "2027-01-01T00:00:00Z" } } };
const GO_WINDOWS = [
  { id: "go_rolling", kind: "session", label: "Go · Session", usedPercent: 12.5, resetsAt: "2026-12-13T15:00:00.000Z", windowDurationMins: 300 },
  { id: "go_weekly", kind: "weekly", label: "Go · Weekly", usedPercent: 100, resetsAt: "2026-12-20T00:00:00.000Z", windowDurationMins: 10080 },
  { id: "go_monthly", kind: "monthly", label: "Go · Monthly", usedPercent: 0, resetsAt: "2027-01-01T00:00:00.000Z" },
];
// A stand-in for fetch that answers per bearer key and records what it was asked.
function fakeFetch(byKey) {
  const calls = [];
  const fetch = async (url, init) => {
    const key = init.headers.authorization.replace(/^Bearer /, "");
    calls.push([url, key]);
    const [status, body] = byKey[key] ?? [401, {}];
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { fetch, calls };
}

test("goLimits: three windows with clamped percentages, or null for another shape", () => {
  assert.deepEqual(goLimits(GO_BODY), GO_WINDOWS);
  assert.equal(goLimits({}), null);
  assert.equal(goLimits({ usage: { ...GO_BODY.usage, weekly: { percent: "1", resetsAt: "2026-12-20T00:00:00Z" } } }), null);
  assert.equal(goLimits({ usage: { ...GO_BODY.usage, monthly: { percent: 1, resetsAt: "soon" } } }), null);
});

test("limits: null without OpenCode; no credential is read or sent unless allowed", async (t) => {
  const { home, dir } = setup(t);
  const { fetch, calls } = fakeFetch({});
  assert.equal(await limits({ home: path.join(home, "nobody"), env: {}, allowCredentials: true, fetch }), null);
  fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: "go-key" } }));
  for (const allowCredentials of [false, undefined, "yes"]) {
    const r = await limits({ home, env: {}, allowCredentials, fetch });
    assert.deepEqual([r.provider, r.label, r.windows, r.unavailable.reason], ["opencode", "OpenCode", [], "unsupported"]);
    assert.match(r.unavailable.message, /Allow .*API key.*opencode\.ai/);
  }
  assert.deepEqual(calls, []);
});

test("limits: the Go key from auth.json wins over OPENCODE_API_KEY and is sent only to opencode.ai", async (t) => {
  const { home, dir } = setup(t);
  fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "never-sent" }, "opencode-go": { type: "api", key: " go-key " } }));
  const { fetch, calls } = fakeFetch({ "go-key": [200, GO_BODY] });
  const r = await limits({ home, env: { OPENCODE_API_KEY: "env-key" }, allowCredentials: true, fetch });
  assert.deepEqual(r, { provider: "opencode", label: "OpenCode", windows: GO_WINDOWS });
  assert.deepEqual(calls, [["https://opencode.ai/zen/go/v1/usage", "go-key"]]);
});

test("limits: stored console keys come first, a rejected key falls through to the next", async (t) => {
  const { home, dir, db } = setup(t);
  const d = db();
  d.exec(CREDENTIAL_TABLE);
  const insert = d.prepare("INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES (?, ?, 'l', ?, ?, ?, 0)");
  insert.run("c1", "opencode", JSON.stringify({ type: "key", key: "inactive-key" }), 0, 9);
  insert.run("c2", "opencode", JSON.stringify({ type: "key", key: "zen-key", metadata: { server: "https://opencode.ai/console/" } }), 1, 1);
  insert.run("c3", "opencode-go", JSON.stringify({ type: "key", key: "self-hosted-key", metadata: { server: "https://example.test/console" } }), 1, 1);
  fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: "go-key" } }));
  let { fetch, calls } = fakeFetch({ "zen-key": [403, {}], "go-key": [200, GO_BODY] });
  assert.deepEqual((await limits({ home, env: {}, allowCredentials: true, fetch })).windows, GO_WINDOWS);
  assert.deepEqual(calls.map((c) => c[1]), ["zen-key", "go-key"]);

  // Inline auth overrides local credentials, including the stored console connection.
  ({ fetch, calls } = fakeFetch({ "inline-key": [200, GO_BODY] }));
  const inline = { OPENCODE_AUTH_CONTENT: JSON.stringify({ "opencode-go": { type: "api", key: "inline-key" } }) };
  assert.deepEqual((await limits({ home, env: inline, allowCredentials: true, fetch })).windows, GO_WINDOWS);
  assert.deepEqual(calls.map((c) => c[1]), ["inline-key"]);
});

test("limits: no key, no Go subscription, and failed probes", async (t) => {
  const { home, dir } = setup(t);
  const reason = async (env, byKey, fetch = fakeFetch(byKey).fetch) => (await limits({ home, env, allowCredentials: true, fetch })).unavailable;
  assert.equal((await reason({}, {})).reason, "unsupported");
  assert.equal((await reason({ OPENCODE_API_KEY: "zen" }, { zen: [403, {}] })).reason, "unsupported");
  const failed = { reason: "probeFailed", message: "OpenCode Go could not read usage." };
  assert.deepEqual(await reason({ OPENCODE_API_KEY: "old" }, { old: [401, {}] }), failed);
  assert.deepEqual(await reason({ OPENCODE_API_KEY: "k" }, { k: [500, {}] }), failed);
  assert.deepEqual(await reason({ OPENCODE_API_KEY: "k" }, { k: [200, { usage: {} }] }), failed);
  assert.deepEqual(await reason({ OPENCODE_API_KEY: "secret-k" }, {}, async () => { throw new Error("network down for secret-k"); }), failed);
  fs.writeFileSync(path.join(dir, "auth.json"), "{ not json");
  assert.deepEqual(await reason({ OPENCODE_API_KEY: "k" }, { k: [200, GO_BODY] }), failed);
});

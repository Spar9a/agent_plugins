import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "..", "bin", "herdr-harness.cjs");
const FAKE_HC = path.join(here, "..", "fixtures", "fake-hc.cjs");

const EXAMPLE = { name: "claude-qwen", base: "claude", endpoint: { base_url: "http://localhost:4000", api_key: { from: "env", name: "LITELLM_KEY" } }, models: { main: "qwen3-coder-480b", fast: "qwen3-coder-30b" }, env: { API_TIMEOUT_MS: "600000", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } };
const PREVIEW = 'ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_AUTH_TOKEN="$LITELLM_KEY" ANTHROPIC_MODEL=qwen3-coder-480b ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3-coder-30b API_TIMEOUT_MS=600000 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 claude';

let tmp, hhome, apphome, cfg, swarms, log, state;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-"));
  hhome = path.join(tmp, "harnesses"); apphome = path.join(tmp, "app"); cfg = path.join(tmp, "cfg"); swarms = path.join(tmp, "swarms");
  log = path.join(tmp, "hc.log"); state = path.join(tmp, "state.json");
  fs.mkdirSync(apphome); fs.writeFileSync(log, ""); fs.writeFileSync(state, JSON.stringify({ terminals: [] }));
});
const setState = (s) => fs.writeFileSync(state, JSON.stringify(s));
const hcLog = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).filter((a) => a !== "--json"));
const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, HERDR_HARNESSES_HOME: hhome, HERDR_APP_HOME: apphome, SWARM_CONFIG_HOME: cfg, SWARM_HOME: swarms, HARNESS_WHICH: "claude:codex", HARNESS_HC: FAKE_HC, FAKE_HC_LOG: log, FAKE_HC_STATE: state, HC_TERMINAL_ID: "", LITELLM_KEY: "", ...env } });
const ok = (args, env) => { const r = run(args, env); assert.equal(r.status, 0, r.stderr || r.stdout); return r.stdout; };
const json = (args, env) => JSON.parse(ok(args, env));
const file = (name) => path.join(hhome, `${name}.toml`);
const set = (h = EXAMPLE) => ok(["set", h.name, "--json", JSON.stringify(h)]);
const programs = () => JSON.parse(fs.readFileSync(path.join(apphome, "programs.json"), "utf8"));

test("set writes the TOML in the task's shape and a programs.json entry", () => {
  set();
  const text = fs.readFileSync(file("claude-qwen"), "utf8");
  assert.match(text, /^name = "claude-qwen"\nbase = "claude"\nversion = 1\n\n\[endpoint\]\nbase_url = "http:\/\/localhost:4000"\napi_key = \{ from = "env", name = "LITELLM_KEY" \}\n\n\[models\]\nmain = "qwen3-coder-480b"\nfast = "qwen3-coder-30b"\n\n\[env\]\nAPI_TIMEOUT_MS = "600000"\nCLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"\n\n\[meta\]\ncreated = "20\d\d-\S+Z"\nupdated = "20\d\d-\S+Z"\n$/);
  assert.deepEqual(programs().programs["claude-qwen"], { name: "claude-qwen", icon: "icons/claude.svg", run: ["herdr-harness", "exec", "claude-qwen"] });
});

test("set merges over an existing harness and keeps created", () => {
  set();
  const before = fs.readFileSync(file("claude-qwen"), "utf8").match(/created = "([^"]+)"/)[1];
  fs.writeFileSync(path.join(apphome, "programs.json"), JSON.stringify({ programs: { lazygit: { name: "Git" }, "claude-qwen": { name: "old" } }, shells: ["xonsh"] }));
  ok(["set", "claude-qwen", "--json", JSON.stringify({ models: { main: "kimi-k2" } })]);
  const h = json(["show", "claude-qwen", "--json"]);
  assert.equal(h.models.main, "kimi-k2"); assert.equal(h.models.fast, "qwen3-coder-30b"); assert.equal(h.endpoint.base_url, "http://localhost:4000");
  assert.equal(h.meta.created, before);
  const p = programs();
  assert.deepEqual(p.shells, ["xonsh"]); assert.equal(p.programs.lazygit.name, "Git"); assert.deepEqual(p.programs["claude-qwen"].run, ["herdr-harness", "exec", "claude-qwen"]);
});

test("set refuses reserved names, missing adapters and bad fields", () => {
  let r = run(["set", "claude", "--json", JSON.stringify({ ...EXAMPLE, name: "claude" })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /reserved/);
  r = run(["set", "x", "--json", JSON.stringify({ ...EXAMPLE, name: "x", base: "pi" })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /no adapter for pi yet/);
  r = run(["set", "x", "--json", JSON.stringify({ ...EXAMPLE, name: "x", endpoint: { base_url: "nope" } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /base_url/);
  r = run(["set", "x", "--json", "{not json"]);
  assert.equal(r.status, 2); assert.match(r.stderr, /JSON/);
  assert.deepEqual(fs.existsSync(hhome) ? fs.readdirSync(hhome) : [], []);
});

test("set with a name in --json that differs from the argument is refused", () => {
  const r = run(["set", "a", "--json", JSON.stringify(EXAMPLE)]);
  assert.equal(r.status, 2); assert.match(r.stderr, /name/);
});

test("list shows built-ins with install status and virtual rows with host and errors", () => {
  set();
  fs.writeFileSync(file("broken"), 'name = "broken"\nbase = "claude"\nthis is not toml\n');
  fs.writeFileSync(file("invalid"), 'name = "invalid"\nbase = "claude"\nversion = 1\n[endpoint]\nbase_url = "ftp://x"\n[models]\nmain = "m"\n');
  const rows = json(["list", "--json"]);
  const claude = rows.find((r) => r.name === "claude");
  assert.deepEqual([claude.builtin, claude.installed], [true, true]);
  assert.equal(rows.find((r) => r.name === "pi").installed, false);
  const q = rows.find((r) => r.name === "claude-qwen");
  assert.equal(q.builtin, false); assert.equal(q.base, "claude"); assert.equal(q.host, "localhost:4000"); assert.equal(q.main_model, "qwen3-coder-480b"); assert.equal(q.error, null);
  assert.equal(q.endpoint.api_key.name, "LITELLM_KEY"); assert.equal(q.tested, null);
  const b = rows.find((r) => r.name === "broken");
  assert.match(b.error, /line 3/); assert.equal(b.line, 3);
  const i = rows.find((r) => r.name === "invalid");
  assert.match(i.error, /base_url/);
  const text = ok(["list"]);
  assert.match(text, /claude\s+built-in\s+installed/); assert.match(text, /claude-qwen\s+claude → localhost:4000/); assert.match(text, /broken.*line 3/);
});

test("show, show --command and preview agree", () => {
  set();
  assert.equal(ok(["show", "claude-qwen", "--command"]).trim(), PREVIEW);
  assert.equal(ok(["preview", "--json", JSON.stringify(EXAMPLE)]).trim(), PREVIEW);
  assert.equal(ok(["preview", "--json", JSON.stringify(EXAMPLE), "--", "--model", "x"]).trim(), `${PREVIEW} --model x`);
  const shown = json(["show", "claude-qwen", "--json"]);
  assert.equal(shown.name, "claude-qwen"); assert.equal(shown.command, PREVIEW);
  assert.match(ok(["show", "claude-qwen"]), /claude-qwen/);
  const r = run(["show", "nope"]);
  assert.equal(r.status, 2); assert.match(r.stderr, /no harness "nope"/);
});

test("show of a broken file fails with its line", () => {
  fs.mkdirSync(hhome, { recursive: true });
  fs.writeFileSync(file("broken"), 'name = "broken"\nbase = "claude"\nthis is not toml\n');
  const r = run(["show", "broken", "--command"]);
  assert.equal(r.status, 2); assert.match(r.stderr, /line 3/);
});

test("preview reports a draft's errors", () => {
  const r = run(["preview", "--json", JSON.stringify({ ...EXAMPLE, endpoint: { base_url: "" } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /base_url/);
});

test("duplicate copies with a new name and fresh meta; rm removes file and programs entry", () => {
  set();
  ok(["set", "claude-qwen", "--json", JSON.stringify({ meta: { tested: "2026-01-01T00:00:00Z", test_ok: true } })]);
  ok(["duplicate", "claude-qwen", "claude-kimi"]);
  const k = json(["show", "claude-kimi", "--json"]);
  assert.equal(k.name, "claude-kimi"); assert.equal(k.models.main, "qwen3-coder-480b"); assert.equal(k.meta.tested, undefined);
  assert.ok(programs().programs["claude-kimi"]);
  assert.equal(run(["duplicate", "claude-qwen", "claude-kimi"]).status, 2);
  ok(["rm", "claude-kimi"]);
  assert.ok(!fs.existsSync(file("claude-kimi")));
  assert.equal(programs().programs["claude-kimi"], undefined);
  assert.ok(programs().programs["claude-qwen"]);
  assert.equal(run(["rm", "claude-kimi"]).status, 2);
});

test("invalid programs.json is left alone with a warning", () => {
  fs.writeFileSync(path.join(apphome, "programs.json"), "{ nope");
  const r = run(["set", "claude-qwen", "--json", JSON.stringify(EXAMPLE)]);
  assert.equal(r.status, 0); assert.match(r.stderr, /programs.json/);
  assert.equal(fs.readFileSync(path.join(apphome, "programs.json"), "utf8"), "{ nope");
});

test("help and unknown commands", () => {
  assert.match(ok(["help"]), /herdr-harness/);
  const r = run(["bogus"]);
  assert.equal(r.status, 2);
});

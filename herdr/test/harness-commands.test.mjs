import { test, beforeEach } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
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

// ---------------------------------------------------------------- links

function linkFixtures(updated) {
  fs.mkdirSync(path.join(cfg, "roles"), { recursive: true }); fs.mkdirSync(path.join(cfg, "templates"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "roles", "worker.md"), "---\nharness: claude-qwen\nmodel: \n---\nYou are a worker.\n");
  fs.writeFileSync(path.join(cfg, "roles", "verifier.md"), "---\nharness: claude\n---\nYou verify.\n");
  fs.writeFileSync(path.join(cfg, "templates", "feature-team.json"), JSON.stringify({ description: "d", roster: [{ role: "worker", count: 2 }], default_harness: "claude-qwen" }));
  fs.writeFileSync(path.join(cfg, "templates", "pair.json"), JSON.stringify({ description: "d", roster: [], default_harness: "claude" }));
  for (const [id, status, extra] of [["20261213-100000-auth", "live", { harness_override: "claude-qwen" }], ["20261213-110000-docs", "live", { members: { w1: { harness: "claude-qwen", role: "worker" }, v1: { harness: "claude" } } }], ["20261213-090000-old", "stopped", { harness_override: "claude-qwen" }]]) {
    fs.mkdirSync(path.join(swarms, id), { recursive: true });
    fs.writeFileSync(path.join(swarms, id, "swarm.json"), JSON.stringify({ id, title: id.slice(16), status, ...extra }));
  }
  setState({ terminals: [
    { address: "t5", name: "qwen-pane", labels: { harness: "claude-qwen", "harness.rev": updated }, state: "live", status: { state: "idle" } },
    { address: "t6", name: "stale", labels: { harness: "claude-qwen", "harness.rev": "2020-01-01T00:00:00Z" }, state: "live", status: { state: "working" } },
    { address: "t7", name: "other", labels: { harness: "claude-kimi" }, state: "live", status: { state: "idle" } },
  ] });
}

test("links finds roles, template defaults, running swarms and labelled terminals", () => {
  set();
  linkFixtures(json(["show", "claude-qwen", "--json"]).meta.updated);
  const l = json(["links", "claude-qwen", "--json"]);
  assert.deepEqual(l.roles.map((r) => r.role), ["worker"]);
  assert.deepEqual(l.templates.map((t) => t.template), ["feature-team"]);
  assert.deepEqual(l.swarms.map((s) => [s.id.slice(16), s.kind, s.member ?? null]), [["auth", "override", null], ["docs", "member", "w1"]]);
  assert.deepEqual(l.terminals.map((t) => [t.address, t.outdated]), [["t5", false], ["t6", true]]);
  assert.equal(l.count, 6);
  const text = ok(["links", "claude-qwen"]);
  assert.match(text, /role worker/); assert.match(text, /template feature-team/); assert.match(text, /terminal t6 stale \(outdated\)/);
  assert.equal(json(["list", "--json"]).find((r) => r.name === "claude-qwen").links, 6);
});

test("links survives an unreachable core", () => {
  set(); linkFixtures("x");
  setState({ lsFails: true, terminals: [] });
  const l = json(["links", "claude-qwen", "--json"]);
  assert.deepEqual(l.terminals, []); assert.equal(l.roles.length, 1);
});

test("rm is refused while linked, lists the links, and works with --force", () => {
  set(); linkFixtures("x");
  const r = run(["rm", "claude-qwen"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /role worker/); assert.match(r.stderr, /template feature-team/); assert.match(r.stderr, /swarm 20261213-100000-auth/); assert.match(r.stderr, /relink claude-qwen/);
  assert.ok(fs.existsSync(file("claude-qwen")));
  ok(["rm", "claude-qwen", "--force"]);
  assert.ok(!fs.existsSync(file("claude-qwen")));
});

test("relink rewrites every link; rm then succeeds", () => {
  set(); set({ ...EXAMPLE, name: "claude-kimi" }); linkFixtures("x");
  const out = ok(["relink", "claude-qwen", "claude-kimi"]);
  assert.match(out, /4 links/);
  assert.match(fs.readFileSync(path.join(cfg, "roles", "worker.md"), "utf8"), /^---\nharness: claude-kimi\nmodel: \n---\nYou are a worker.\n$/);
  assert.match(fs.readFileSync(path.join(cfg, "roles", "verifier.md"), "utf8"), /harness: claude\n/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cfg, "templates", "feature-team.json"), "utf8")).default_harness, "claude-kimi");
  assert.equal(JSON.parse(fs.readFileSync(path.join(swarms, "20261213-100000-auth", "swarm.json"), "utf8")).harness_override, "claude-kimi");
  assert.equal(JSON.parse(fs.readFileSync(path.join(swarms, "20261213-110000-docs", "swarm.json"), "utf8")).members.w1.harness, "claude-kimi");
  assert.equal(JSON.parse(fs.readFileSync(path.join(swarms, "20261213-090000-old", "swarm.json"), "utf8")).harness_override, "claude-qwen");
  const l = json(["links", "claude-qwen", "--json"]);
  assert.deepEqual([l.roles, l.templates, l.swarms], [[], [], []]);
  assert.equal(run(["relink", "claude-qwen", "nope"]).status, 2);
  assert.equal(run(["relink", "claude-qwen", "claude"]).status, 0, "relinking to a built-in is allowed");
  assert.match(ok(["rm", "claude-qwen"]), /running agents keep/, "terminals do not block once file links are switched");
});

test("rename moves the file, rewrites links and the programs entry", () => {
  set(); linkFixtures("x");
  ok(["rename", "claude-qwen", "claude-q2"]);
  assert.ok(!fs.existsSync(file("claude-qwen"))); assert.ok(fs.existsSync(file("claude-q2")));
  assert.equal(json(["show", "claude-q2", "--json"]).name, "claude-q2");
  assert.match(fs.readFileSync(path.join(cfg, "roles", "worker.md"), "utf8"), /harness: claude-q2\n/);
  assert.equal(programs().programs["claude-qwen"], undefined); assert.deepEqual(programs().programs["claude-q2"].run, ["herdr-harness", "exec", "claude-q2"]);
  assert.equal(run(["rename", "claude-q2", "claude"]).status, 2);
  set(); assert.equal(run(["rename", "claude-q2", "claude-qwen"]).status, 2, "target exists");
});

// ---------------------------------------------------------------- exec

const FAKE_SECURITY = path.join(here, "..", "fixtures", "fake-security.cjs");
const FAKE_AGENT = path.join(here, "..", "fixtures", "fake-agent.sh");
function fakeBin(...names) {
  const bin = path.join(tmp, "bin"); fs.mkdirSync(bin, { recursive: true });
  for (const n of names) if (!fs.existsSync(path.join(bin, n))) fs.symlinkSync(FAKE_AGENT, path.join(bin, n));
  return bin;
}
const execEnv = (extra = {}) => ({ PATH: `${fakeBin("claude", "codex")}:${process.env.PATH}`, HARNESS_WHICH: "", HARNESS_KEYCHAIN_CMD: `${process.execPath} ${FAKE_SECURITY}`, ...extra });

test("exec resolves an env key, exports the adapter env and runs the base binary with the caller's flags", () => {
  set();
  const r = run(["exec", "claude-qwen", "--", "--model", "x y"], execEnv({ LITELLM_KEY: "sekrit" }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ANTHROPIC_AUTH_TOKEN=sekrit$/m);
  assert.match(r.stdout, /^ANTHROPIC_BASE_URL=http:\/\/localhost:4000$/m);
  assert.match(r.stdout, /^ANTHROPIC_MODEL=qwen3-coder-480b$/m);
  assert.match(r.stdout, /^ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3-coder-30b$/m);
  assert.match(r.stdout, /^API_TIMEOUT_MS=600000$/m);
  assert.match(r.stdout, /^argv: --model x y$/m);
  assert.ok(!r.stderr.includes("sekrit"));
  assert.ok(!r.stdout.split("\n").some((l) => l.includes("sekrit") && !l.startsWith("ANTHROPIC_AUTH_TOKEN=")));
});

test("exec refuses before spawning when the env variable is unset", () => {
  set();
  const r = run(["exec", "claude-qwen"], execEnv({ LITELLM_KEY: "" }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /LITELLM_KEY is not set/);
  assert.ok(!r.stdout.includes("argv:"));
  const r2 = run(["exec", "claude-qwen"], { ...execEnv(), LITELLM_KEY: undefined });
  assert.equal(r2.status, 1); assert.match(r2.stderr, /LITELLM_KEY is not set/);
});

test("exec reads a keychain item and refuses a missing one", () => {
  set({ ...EXAMPLE, endpoint: { base_url: "http://localhost:4000", api_key: { from: "keychain", item: "herdr/claude-qwen" } } });
  const r = run(["exec", "claude-qwen"], execEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ANTHROPIC_AUTH_TOKEN=fake-secret$/m);
  set({ ...EXAMPLE, endpoint: { base_url: "http://localhost:4000", api_key: { from: "keychain", item: "herdr/other" } } });
  const r2 = run(["exec", "claude-qwen"], execEnv());
  assert.equal(r2.status, 1); assert.match(r2.stderr, /keychain item herdr\/other not found or access denied/); assert.match(r2.stderr, /from = "env"/);
  assert.ok(!r2.stdout.includes("argv:"));
});

test("exec with no key source and a codex base", () => {
  set({ ...EXAMPLE, base: "codex", endpoint: { base_url: "http://localhost:4000", api_key: { from: "none" } }, env: {} });
  const r = run(["exec", "claude-qwen", "--", "-a", "never"], execEnv());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^argv: --no-daemon -c model_providers.claude-qwen.name=claude-qwen -c model_providers.claude-qwen.base_url=http:\/\/localhost:4000 -c model_provider=claude-qwen -m qwen3-coder-480b -a never$/m);
  assert.ok(!/HERDR_HARNESS_KEY/.test(r.stdout));
});

test("exec labels its own terminal with the harness and its revision", () => {
  set();
  const updated = json(["show", "claude-qwen", "--json"]).meta.updated;
  setState({ terminals: [{ address: "t9", labels: {}, state: "live" }] });
  const r = run(["exec", "claude-qwen"], execEnv({ LITELLM_KEY: "k", HC_TERMINAL_ID: "t9" }));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(hcLog().some((a) => a[0] === "label" && a[1] === "t9" && a.includes("harness=claude-qwen") && a.includes(`harness.rev=${updated}`)), JSON.stringify(hcLog()));
  assert.ok(!hcLog().some((a) => a.some((x) => String(x).includes("k=") || x === "k")));
});

test("exec refuses a missing base binary, a broken file and an unknown harness", () => {
  set();
  const r = run(["exec", "claude-qwen"], { ...execEnv({ LITELLM_KEY: "k" }), PATH: "/nonexistent" });
  assert.equal(r.status, 1); assert.match(r.stderr, /base harness claude is not installed/);
  fs.writeFileSync(file("broken"), "nope\n");
  assert.match(run(["exec", "broken"], execEnv()).stderr, /line 1/);
  assert.match(run(["exec", "nope"], execEnv()).stderr, /no harness "nope"/);
});

// ---------------------------------------------------------------- test and models (fake gateway)

import { spawn } from "node:child_process";
import { before, after } from "node:test";
const FAKE_GATEWAY = path.join(here, "..", "fixtures", "fake-gateway.cjs");
let gateway, port, gwLog;
before(async () => {
  gwLog = path.join(os.tmpdir(), `gateway-${process.pid}.log`); fs.writeFileSync(gwLog, "");
  gateway = spawn(process.execPath, [FAKE_GATEWAY], { env: { ...process.env, FAKE_GATEWAY_LOG: gwLog }, stdio: ["ignore", "pipe", "inherit"] });
  port = await new Promise((resolve) => gateway.stdout.once("data", (d) => resolve(JSON.parse(String(d)).port)));
});
after(() => { gateway?.kill(); try { fs.unlinkSync(gwLog); } catch { /* gone */ } });
const gwSeen = () => fs.readFileSync(gwLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
import net from "node:net";
/** A closed port (not a browser-blocked one like 9): bound then released. */
const closedPort = () => new Promise((resolve) => { const srv = net.createServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); }); });
const gw = (extra = {}) => ({ ...EXAMPLE, endpoint: { base_url: `http://127.0.0.1:${port}/`, api_key: { from: "env", name: "LITELLM_KEY" } }, ...extra });

test("models lists the endpoint's ids (trailing slash in base_url is fine)", () => {
  set(gw());
  assert.deepEqual(json(["models", "claude-qwen", "--json"], { LITELLM_KEY: "sekrit" }), ["qwen3-coder-480b", "kimi-k2"]);
  assert.equal(ok(["models", "claude-qwen"], { LITELLM_KEY: "sekrit" }).trim(), "qwen3-coder-480b\nkimi-k2");
  const seen = gwSeen().filter((r) => r.path === "/v1/models");
  assert.ok(seen.length >= 1 && seen.every((r) => r.auth));
  assert.deepEqual(json(["models", "--json", JSON.stringify(gw())], { LITELLM_KEY: "sekrit" }), ["qwen3-coder-480b", "kimi-k2"], "a draft works too");
});

test("models with a bad key reports the status and body", () => {
  set(gw());
  const r = run(["models", "claude-qwen"], { LITELLM_KEY: "wrong" });
  assert.equal(r.status, 1); assert.match(r.stderr, /401/); assert.match(r.stderr, /bad key/); assert.ok(!r.stderr.includes("wrong"));
});

test("test connection: ok, records tested/test_ok, shows status, latency and model", () => {
  set(gw());
  const t = json(["test", "claude-qwen", "--json"], { LITELLM_KEY: "sekrit" });
  assert.equal(t.ok, true); assert.equal(t.status, 200); assert.equal(t.model, "qwen3-coder-480b"); assert.equal(typeof t.ms, "number");
  const h = json(["show", "claude-qwen", "--json"]);
  assert.equal(h.meta.test_ok, true); assert.match(h.meta.tested, /^20\d\d-/);
  const call = gwSeen().filter((r) => r.path === "/v1/messages").pop();
  assert.equal(call.model, "qwen3-coder-480b"); assert.equal(call.auth, true);
  assert.match(ok(["test", "claude-qwen"], { LITELLM_KEY: "sekrit" }), /200 .*qwen3-coder-480b/);
  const rows = json(["list", "--json"]);
  assert.equal(rows.find((r) => r.name === "claude-qwen").test_ok, true);
});

test("test connection: wrong key fails with the gateway's message and marks the harness failing", () => {
  set(gw());
  const r = run(["test", "claude-qwen", "--json"], { LITELLM_KEY: "wrong" });
  assert.equal(r.status, 1);
  const t = JSON.parse(r.stdout);
  assert.equal(t.ok, false); assert.equal(t.status, 401); assert.match(t.error, /bad key/);
  assert.equal(json(["show", "claude-qwen", "--json"]).meta.test_ok, false);
});

test("test connection: codex base posts to chat/completions; unreachable and non-JSON bodies are reported", async () => {
  set(gw({ base: "codex", env: {} }));
  const t = json(["test", "claude-qwen", "--json"], { LITELLM_KEY: "sekrit" });
  assert.equal(t.ok, true); assert.equal(gwSeen().filter((r) => r.path === "/v1/chat/completions").length >= 1, true);
  const dead = run(["test", "--json", JSON.stringify(gw({ endpoint: { base_url: `http://127.0.0.1:${await closedPort()}`, api_key: { from: "none" } } }))]);
  assert.equal(dead.status, 1); const d = JSON.parse(dead.stdout); assert.equal(d.ok, false); assert.match(d.error, /ECONNREFUSED/);
  const html = run(["test", "--json", JSON.stringify(gw({ endpoint: { base_url: `http://127.0.0.1:${port}/html`, api_key: { from: "none" } } }))]);
  assert.equal(html.status, 1); const hb = JSON.parse(html.stdout); assert.equal(hb.status, 502); assert.match(hb.error, /502/); assert.match(hb.error, /Bad gateway from nginx/); assert.ok(hb.error.length < 360, "body is cut to 300 chars");
});

test("test connection: a draft is tested without saving; an unset key refuses", () => {
  const draft = gw();
  const t = json(["test", "--json", JSON.stringify(draft)], { LITELLM_KEY: "sekrit" });
  assert.equal(t.ok, true); assert.ok(!fs.existsSync(file("claude-qwen")));
  const r = run(["test", "--json", JSON.stringify(draft)], { LITELLM_KEY: "" });
  assert.equal(r.status, 1); assert.match(r.stderr + r.stdout, /LITELLM_KEY is not set/);
});

// ---------------------------------------------------------------- review fixes

test("rm: labelled terminals are listed but do not block once file links are switched", () => {
  set(); set({ ...EXAMPLE, name: "claude-kimi" }); linkFixtures("x");
  assert.equal(run(["rm", "claude-qwen"]).status, 2);
  ok(["relink", "claude-qwen", "claude-kimi"]);
  const out = ok(["rm", "claude-qwen"]);
  assert.match(out, /removed/); assert.match(out, /2 running agents? keep/);
  assert.ok(!fs.existsSync(file("claude-qwen")));
});

test("test: a refused connection is not reported as a timeout", async () => {
  const dead = run(["test", "--json", JSON.stringify(gw({ endpoint: { base_url: `http://127.0.0.1:${await closedPort()}`, api_key: { from: "none" } } }))]);
  const d = JSON.parse(dead.stdout);
  assert.equal(d.ok, false); assert.match(d.error, /ECONNREFUSED/); assert.doesNotMatch(d.error, /timed out/);
});

test("set refuses unknown api_key fields and keys it could not read back", () => {
  let r = run(["set", "leak", "--json", JSON.stringify({ ...EXAMPLE, name: "leak", endpoint: { base_url: "http://x", api_key: { from: "env", name: "K", value: "sekrit-value" } } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /api_key.*value/); assert.ok(!r.stderr.includes("sekrit-value"));
  assert.ok(!fs.existsSync(file("leak")));
  r = run(["set", "leak", "--json", JSON.stringify({ ...EXAMPLE, name: "leak", meta: { "bad key": 1 } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /meta.*bad key/);
  r = run(["set", "leak", "--json", JSON.stringify({ ...EXAMPLE, name: "leak", env: { ANTHROPIC_API_KEY: "sk-x" } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /ANTHROPIC_API_KEY/); assert.ok(!r.stderr.includes("sk-x"));
});

test("relink keeps $ patterns in role files intact and sees CRLF role files", () => {
  set(); set({ ...EXAMPLE, name: "claude-kimi" });
  fs.mkdirSync(path.join(cfg, "roles"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "roles", "worker.md"), "---\nharness: claude-qwen\ndescription: cost $& and $$ here\n---\nBody $' stays.\n");
  fs.writeFileSync(path.join(cfg, "roles", "crlf.md"), "---\r\nharness: claude-qwen\r\n---\r\nWindows.\r\n");
  assert.deepEqual(json(["links", "claude-qwen", "--json"]).roles.map((r) => r.role), ["crlf", "worker"]);
  ok(["relink", "claude-qwen", "claude-kimi"]);
  assert.equal(fs.readFileSync(path.join(cfg, "roles", "worker.md"), "utf8"), "---\nharness: claude-kimi\ndescription: cost $& and $$ here\n---\nBody $' stays.\n");
  assert.equal(fs.readFileSync(path.join(cfg, "roles", "crlf.md"), "utf8"), "---\r\nharness: claude-kimi\r\n---\r\nWindows.\r\n");
});

test("exec drops an inherited ANTHROPIC_API_KEY when the harness brings its own key", () => {
  set();
  const r = run(["exec", "claude-qwen"], execEnv({ LITELLM_KEY: "sekrit", ANTHROPIC_API_KEY: "sk-real" }));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /ANTHROPIC_API_KEY=/);
  assert.match(r.stdout, /^ANTHROPIC_AUTH_TOKEN=sekrit$/m);
  set({ ...EXAMPLE, endpoint: { base_url: "http://localhost:4000", api_key: { from: "none" } } });
  const r2 = run(["exec", "claude-qwen"], execEnv({ ANTHROPIC_API_KEY: "sk-real" }));
  assert.match(r2.stdout, /^ANTHROPIC_API_KEY=sk-real$/m, "with no key source the inherited login is what the user asked for");
});

// ---------------------------------------------------------------- layout: footer button

const layoutWith = (footer) => ({ id: "root", type: "row", cloned_from: { name: "main", version: "0.1.21" }, children: [
  { id: "sidebar", type: "column", size: { px: 268 }, children: [{ id: "sidebar-top", type: "block" }, { id: "sidebar-lists", type: "column", children: [] }, footer] },
  { id: "work", type: "column", children: [] } ] });
const FOOT = { id: "sidebar-footer", type: "block", size: { px: 32 }, content: { mod: "sheet-side", props: { part: "foot" } } };
const ROW = { id: "sidebar-footer-row", type: "row", size: { px: 32 }, resizable: false, children: [{ ...FOOT, size: { weight: 1 } }, { id: "usage-button", type: "block", size: { px: 34 }, content: { mod: "usage", props: { view: "button" } } }] };
const findIn = (node, id) => node.id === id ? node : (node.children ?? []).map((c) => findIn(c, id)).find(Boolean);
const BUTTON = { id: "harnesses-button", type: "block", size: { px: 34 }, content: { mod: "harnesses", props: { view: "button" } } };

test("layout add-button appends to an existing footer row, once; rm-button removes it", () => {
  const f = path.join(tmp, "main-usage.json");
  fs.writeFileSync(f, JSON.stringify(layoutWith(ROW)));
  assert.match(ok(["layout", "add-button", "--layout", f]), /added/);
  let row = findIn(JSON.parse(fs.readFileSync(f, "utf8")), "sidebar-footer-row");
  assert.deepEqual(row.children.map((c) => c.id), ["sidebar-footer", "usage-button", "harnesses-button"]);
  assert.deepEqual(row.children[2], BUTTON);
  assert.match(ok(["layout", "add-button", "--layout", f]), /already there/);
  assert.equal(findIn(JSON.parse(fs.readFileSync(f, "utf8")), "sidebar-footer-row").children.length, 3);
  assert.match(ok(["layout", "rm-button", "--layout", f]), /removed/);
  row = findIn(JSON.parse(fs.readFileSync(f, "utf8")), "sidebar-footer-row");
  assert.deepEqual(row.children.map((c) => c.id), ["sidebar-footer", "usage-button"]);
  assert.match(ok(["layout", "rm-button", "--layout", f]), /no Harnesses button/);
});

test("layout add-button wraps a bare footer block into a row, like the Usage button does", () => {
  const f = path.join(tmp, "main-swarm.json");
  fs.writeFileSync(f, JSON.stringify(layoutWith(FOOT)));
  ok(["layout", "add-button", "--layout", f]);
  const l = JSON.parse(fs.readFileSync(f, "utf8"));
  const row = findIn(l, "sidebar-footer-row");
  assert.deepEqual(row.size, { px: 32 }); assert.equal(row.resizable, false);
  assert.deepEqual(row.children.map((c) => c.id), ["sidebar-footer", "harnesses-button"]);
  assert.deepEqual(row.children[0].size, { weight: 1 });
  assert.deepEqual(findIn(l, "sidebar").children.map((c) => c.id), ["sidebar-top", "sidebar-lists", "sidebar-footer-row"]);
});

test("layout add-button refuses shipped layouts and layouts without a footer", () => {
  const f = path.join(tmp, "main.json");
  const shipped = layoutWith(ROW); delete shipped.cloned_from;
  fs.writeFileSync(f, JSON.stringify(shipped));
  let r = run(["layout", "add-button", "--layout", f]);
  assert.equal(r.status, 2); assert.match(r.stderr, /shipped/);
  fs.writeFileSync(f, JSON.stringify({ ...layoutWith(ROW), children: [] }));
  r = run(["layout", "add-button", "--layout", f]);
  assert.equal(r.status, 2); assert.match(r.stderr, /footer/);
  assert.equal(run(["layout", "add-button"]).status, 2);
});

// ---------------------------------------------------------------- endpoint prefixes (z.ai-style gateways)

test("models falls back to <base>/models when <base>/v1/models is missing", () => {
  set(gw({ endpoint: { base_url: `http://127.0.0.1:${port}/api/paas/v4`, api_key: { from: "env", name: "LITELLM_KEY" } } }));
  assert.deepEqual(json(["models", "claude-qwen", "--json"], { LITELLM_KEY: "sekrit" }), ["qwen3-coder-480b", "kimi-k2"]);
  const paths = gwSeen().map((r) => r.path);
  assert.ok(paths.includes("/api/paas/v4/v1/models") && paths.includes("/api/paas/v4/models"));
});

test("test: a 404 on /v1/messages explains the Anthropic-compatible prefix, naming the known one for the host", () => {
  const r = run(["test", "--json", JSON.stringify(gw({ endpoint: { base_url: `http://127.0.0.1:${port}/api/paas/v4`, api_key: { from: "env", name: "LITELLM_KEY" } } }))], { LITELLM_KEY: "sekrit" });
  assert.equal(r.status, 1);
  const t = JSON.parse(r.stdout);
  assert.equal(t.status, 404);
  assert.match(t.error, /Claude Code calls .*\/api\/paas\/v4\/v1\/messages/);
  assert.match(t.error, /Anthropic-compatible/);
  const { anthropicBaseHint } = require("../bin/herdr-harness.cjs");
  assert.equal(anthropicBaseHint("https://api.z.ai/api/paas/v4"), "https://api.z.ai/api/anthropic");
  assert.equal(anthropicBaseHint("https://openrouter.ai/api/v1"), "https://openrouter.ai/api");
  assert.equal(anthropicBaseHint("https://api.moonshot.ai/v1"), "https://api.moonshot.ai/anthropic");
  assert.equal(anthropicBaseHint("http://localhost:4000/v1"), null);
});

// ---------------------------------------------------------------- key: keychain management

test("key status / set --stdin / rm round-trip through the keychain, never printing the secret", () => {
  const stateFile = path.join(tmp, "keychain.json"); fs.writeFileSync(stateFile, "{}");
  const env = { HARNESS_KEYCHAIN_CMD: `${process.execPath} ${FAKE_SECURITY}`, FAKE_SECURITY_STATE: stateFile };
  let s = JSON.parse(run(["key", "status", "z-ai-coding", "--json"], env).stdout);
  assert.deepEqual([s.item, s.found], ["z-ai-coding", false]);
  assert.match(run(["key", "status", "z-ai-coding"], env).stdout, /not in the keychain/);
  const r = spawnSync(process.execPath, [CLI, "key", "set", "z-ai-coding", "--stdin"], { encoding: "utf8", input: "s3cret-value\n", env: { ...process.env, HERDR_HARNESSES_HOME: hhome, HERDR_APP_HOME: apphome, ...env } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes("s3cret") && !r.stderr.includes("s3cret"));
  assert.match(r.stdout, /stored/);
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, "utf8")), { "z-ai-coding": "s3cret-value" });
  s = JSON.parse(run(["key", "status", "z-ai-coding", "--json"], env).stdout);
  assert.equal(s.found, true); assert.ok(!JSON.stringify(s).includes("s3cret"));
  // exec reads what key set stored
  set({ ...EXAMPLE, endpoint: { base_url: "http://localhost:4000", api_key: { from: "keychain", item: "z-ai-coding" } } });
  const e = run(["exec", "claude-qwen"], { ...execEnv(), ...env });
  assert.match(e.stdout, /^ANTHROPIC_AUTH_TOKEN=s3cret-value$/m);
  assert.match(run(["key", "rm", "z-ai-coding"], env).stdout, /removed/);
  assert.equal(JSON.parse(run(["key", "status", "z-ai-coding", "--json"], env).stdout).found, false);
  assert.equal(run(["key", "rm", "z-ai-coding"], env).status, 1);
  const empty = spawnSync(process.execPath, [CLI, "key", "set", "z-ai-coding", "--stdin"], { encoding: "utf8", input: "\n", env: { ...process.env, ...env } });
  assert.equal(empty.status, 2); assert.match(empty.stderr, /empty/);
  assert.equal(run(["key", "status"]).status, 2);
  assert.match(run(["key", "status", "z-ai-coding"], env).stdout, /security add-generic-password -a "\$USER" -s z-ai-coding -w/);
});

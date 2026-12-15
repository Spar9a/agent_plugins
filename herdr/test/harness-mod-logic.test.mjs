import { test } from "node:test";
import assert from "node:assert/strict";
import { hostOf, listRows, linkLines, varsFor, draftFromHarness, draftToJson, BASES, emptyDraft } from "../mods/harnesses/logic.js";

const row = (o) => ({ name: "claude-qwen", builtin: false, base: "claude", endpoint: { base_url: "http://localhost:4000", api_key: { from: "env", name: "LITELLM_KEY" } }, models: { main: "qwen3-coder-480b", fast: "qwen3-coder-30b" }, env: { API_TIMEOUT_MS: "600000" }, meta: {}, host: "localhost:4000", main_model: "qwen3-coder-480b", tested: null, test_ok: null, links: 0, error: null, ...o });

test("hostOf", () => {
  assert.equal(hostOf("http://localhost:4000/"), "localhost:4000");
  assert.equal(hostOf("https://openrouter.ai/api/v1"), "openrouter.ai");
  assert.equal(hostOf("garbage"), "garbage");
});

test("listRows splits built-ins and virtual rows with warnings", () => {
  const rows = listRows([
    { name: "claude", builtin: true, installed: true }, { name: "pi", builtin: true, installed: false },
    row({ links: 3 }), row({ name: "claude-kimi", tested: "2026-12-13T09:00:00Z", test_ok: false }), row({ name: "ok", tested: "x", test_ok: true }),
    { name: "broken", builtin: false, error: "line 3: expected key = value", line: 3 },
  ]);
  assert.deepEqual(rows.builtin.map((r) => [r.name, r.installed]), [["claude", true], ["pi", false]]);
  assert.deepEqual(rows.virtual.map((r) => [r.name, r.sub, r.linksText, r.warn]), [
    ["claude-qwen", "claude → localhost:4000", "3 links", "never tested"],
    ["claude-kimi", "claude → localhost:4000", "unused", "failing"],
    ["ok", "claude → localhost:4000", "unused", null],
    ["broken", "line 3: expected key = value", "", "error"],
  ]);
  assert.equal(listRows([]).virtual.length, 0);
});

test("linkLines turns links into labelled rows with an Open command", () => {
  const lines = linkLines({
    roles: [{ role: "worker", file: "/r/worker.md" }],
    templates: [{ template: "feature-team", file: "/t/feature-team.json" }],
    swarms: [{ id: "20261213-100000-auth", title: "refactor-auth", status: "live", kind: "override" }, { id: "20261213-110000-docs", title: "docs", status: "paused", kind: "member", member: "w1" }],
    terminals: [{ address: "t5", name: "qwen-pane", status: "idle", rev: "a", outdated: false }, { address: "t6", name: null, status: "working", rev: "b", outdated: true }],
  });
  assert.deepEqual(lines.map((l) => [l.kind, l.label, l.open?.command, l.outdated, l.restart ?? null]), [
    ["role", "Swarm role worker", "tab.new", false, null],
    ["template", "Swarm template feature-team", "tab.new", false, null],
    ["swarm", "Swarm refactor-auth (running) · default for all members", "tab.new", false, null],
    ["swarm", "Swarm docs (paused) · member @w1", "tab.new", false, { swarm: "20261213-110000-docs", member: "w1" }],
    ["terminal", "Agent qwen-pane · idle", "pane.focus", false, null],
    ["terminal", "Agent t6 · working", "pane.focus", true, null],
  ]);
  assert.deepEqual(lines[0].open.args, { name: "Swarm", mod: "swarm", props: { tab: "config" } });
  assert.deepEqual(lines[2].open.args, { name: "Swarm", mod: "swarm", props: { swarm: "20261213-100000-auth" } });
  assert.deepEqual(lines[4].open.args, { terminal: "t5" });
});

test("varsFor names the variables each base sets", () => {
  assert.deepEqual(varsFor("claude"), { base_url: "sets ANTHROPIC_BASE_URL", api_key: "sets ANTHROPIC_AUTH_TOKEN · never written to config", main: "sets ANTHROPIC_MODEL", fast: "sets ANTHROPIC_DEFAULT_HAIKU_MODEL" });
  assert.match(varsFor("codex").base_url, /model_providers/);
  assert.deepEqual(BASES.map((b) => [b.name, b.ready]), [["claude", true], ["codex", true], ["opencode", false], ["pi", false]]);
});

test("draftFromHarness and draftToJson round-trip; emptyDraft is a claude harness with an env key", () => {
  const d = draftFromHarness(row());
  assert.deepEqual([d.name, d.base, d.base_url, d.keyFrom, d.keyName, d.keyItem, d.main, d.fast], ["claude-qwen", "claude", "http://localhost:4000", "env", "LITELLM_KEY", "", "qwen3-coder-480b", "qwen3-coder-30b"]);
  assert.deepEqual(d.env, [{ key: "API_TIMEOUT_MS", value: "600000" }]);
  assert.deepEqual(draftToJson(d), { name: "claude-qwen", base: "claude", endpoint: { base_url: "http://localhost:4000", api_key: { from: "env", name: "LITELLM_KEY" } }, models: { main: "qwen3-coder-480b", fast: "qwen3-coder-30b" }, env: { API_TIMEOUT_MS: "600000" } });
  assert.deepEqual(draftToJson({ ...d, keyFrom: "keychain", keyItem: "herdr/x" }).endpoint.api_key, { from: "keychain", item: "herdr/x" });
  assert.deepEqual(draftToJson({ ...d, keyFrom: "none" }).endpoint.api_key, { from: "none" });
  assert.deepEqual(draftToJson({ ...d, env: [{ key: " ", value: "x" }, { key: "A", value: " 1 " }] }).env, { A: "1" }, "blank keys are dropped, values trimmed");
  const e = emptyDraft();
  assert.deepEqual([e.name, e.base, e.keyFrom, e.env], ["", "claude", "env", []]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseToml, serializeToml, validHarnessName, normalizeHarness, harnessErrors, commandPreview, launchPlan, shellQuote, ADAPTERS, adapterOwnedVars, endpointUrl } = require("../bin/herdr-harness.cjs");

const EXAMPLE = `name = "claude-qwen"          # unique, [a-z0-9-], used as the link id
base = "claude"               # claude | codex | opencode | pi
version = 1                   # schema version

[endpoint]
base_url = "http://localhost:4000"
api_key = { from = "env", name = "LITELLM_KEY" }

[models]
main = "qwen3-coder-480b"
fast = "qwen3-coder-30b"      # optional; empty = same as main

[env]                          # extra variables, passed as-is
API_TIMEOUT_MS = "600000"
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"

[meta]
created = "2026-12-13T09:00:00Z"
updated = "2026-12-13T09:00:00Z"
`;

test("parseToml reads the task's example", () => {
  const h = parseToml(EXAMPLE);
  assert.equal(h.name, "claude-qwen");
  assert.equal(h.version, 1);
  assert.deepEqual(h.endpoint.api_key, { from: "env", name: "LITELLM_KEY" });
  assert.equal(h.models.fast, "qwen3-coder-30b");
  assert.equal(h.env.API_TIMEOUT_MS, "600000");
  assert.equal(h.meta.updated, "2026-12-13T09:00:00Z");
});

test("parseToml reports the line of a syntax error", () => {
  assert.throws(() => parseToml('name = "a"\nbase = "claude"\nthis is not toml\n'), (e) => e.line === 3 && /line 3/.test(e.message));
  assert.throws(() => parseToml('[endpoint]\nbase_url = "x\n'), (e) => e.line === 2);
});

test("serializeToml round-trips and keeps the task's table order", () => {
  const h = parseToml(EXAMPLE);
  const text = serializeToml(h);
  assert.deepEqual(parseToml(text), h);
  assert.match(text, /^name = "claude-qwen"\nbase = "claude"\nversion = 1\n\n\[endpoint\]\nbase_url = "http:\/\/localhost:4000"\napi_key = \{ from = "env", name = "LITELLM_KEY" \}\n\n\[models\]/);
  assert.ok(text.indexOf("[env]") < text.indexOf("[meta]"));
});

test("serializeToml escapes quotes and backslashes", () => {
  const text = serializeToml({ name: "a", base: "claude", version: 1, endpoint: { base_url: "http://x", api_key: { from: "none" } }, models: { main: 'q"m\\' }, env: {}, meta: {} });
  assert.equal(parseToml(text).models.main, 'q"m\\');
});

test("validHarnessName and reserved names", () => {
  assert.ok(validHarnessName("claude-qwen"));
  assert.ok(!validHarnessName("Claude"));
  assert.ok(!validHarnessName("1x"));
  assert.ok(!validHarnessName("a_b"));
  assert.ok(!validHarnessName("x".repeat(33)));
  for (const r of ["claude", "codex", "pi", "opencode", "cursor-agent", "goose", "default", "none"]) assert.ok(!validHarnessName(r), r);
});

test("normalizeHarness fills defaults", () => {
  const h = normalizeHarness({ name: "a", base: "claude", endpoint: { base_url: "http://x" } });
  assert.equal(h.version, 1);
  assert.deepEqual(h.endpoint.api_key, { from: "none" });
  assert.deepEqual(h.models, { main: "", fast: "" });
  assert.deepEqual(h.env, {});
  assert.deepEqual(h.meta, {});
});

test("harnessErrors", () => {
  assert.deepEqual(harnessErrors(parseToml(EXAMPLE)), []);
  const errs = (o) => harnessErrors(normalizeHarness(o)).join("\n");
  assert.match(errs({ name: "claude", base: "claude", endpoint: { base_url: "http://x" }, models: { main: "m" } }), /reserved/);
  assert.match(errs({ name: "a", base: "pi", endpoint: { base_url: "http://x" }, models: { main: "m" } }), /no adapter for pi yet/);
  assert.match(errs({ name: "a", base: "nope", endpoint: { base_url: "http://x" }, models: { main: "m" } }), /base must be one of/);
  assert.match(errs({ name: "a", base: "claude", endpoint: { base_url: "localhost:4000" }, models: { main: "m" } }), /base_url must start with http/);
  assert.match(errs({ name: "a", base: "claude", endpoint: { base_url: "http://x", api_key: { from: "env" } }, models: { main: "m" } }), /api_key.name/);
  assert.match(errs({ name: "a", base: "claude", endpoint: { base_url: "http://x", api_key: { from: "keychain" } }, models: { main: "m" } }), /api_key.item/);
  assert.match(errs({ name: "a", base: "claude", endpoint: { base_url: "http://x", api_key: { from: "file" } }, models: { main: "m" } }), /api_key.from/);
  assert.match(errs({ name: "a", base: "claude", endpoint: { base_url: "http://x" }, models: { main: "" } }), /main model/);
  const e = errs({ name: "a", base: "claude", endpoint: { base_url: "http://x" }, models: { main: "m" }, env: { "bad-name": "1", ANTHROPIC_MODEL: "x", OK: "a\nb" } });
  assert.match(e, /bad-name/); assert.match(e, /ANTHROPIC_MODEL is set by the claude adapter/); assert.match(e, /OK must be a single line/);
});

const QWEN = () => parseToml(EXAMPLE);

test("commandPreview matches the task's generated command", () => {
  assert.equal(commandPreview(QWEN(), []), 'ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_AUTH_TOKEN="$LITELLM_KEY" ANTHROPIC_MODEL=qwen3-coder-480b ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3-coder-30b API_TIMEOUT_MS=600000 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 claude');
  assert.equal(commandPreview(QWEN(), ["--model", "x y"]), 'ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_AUTH_TOKEN="$LITELLM_KEY" ANTHROPIC_MODEL=qwen3-coder-480b ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3-coder-30b API_TIMEOUT_MS=600000 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 claude --model \'x y\'');
});

test("commandPreview: keychain, none, no fast model", () => {
  const h = QWEN(); h.endpoint.api_key = { from: "keychain", item: "herdr/claude-qwen" }; h.models.fast = ""; h.env = {};
  assert.equal(commandPreview(h, []), 'ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_AUTH_TOKEN="$(keychain:herdr/claude-qwen)" ANTHROPIC_MODEL=qwen3-coder-480b claude');
  h.endpoint.api_key = { from: "none" };
  assert.equal(commandPreview(h, []), "ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_MODEL=qwen3-coder-480b claude");
});

test("launchPlan: claude env with secret markers", () => {
  const p = launchPlan(QWEN(), ["--model", "m"]);
  assert.equal(p.binary, "claude");
  assert.deepEqual(p.args, ["--model", "m"]);
  assert.deepEqual(p.env.ANTHROPIC_AUTH_TOKEN, { secret: "env", name: "LITELLM_KEY" });
  assert.equal(p.env.ANTHROPIC_MODEL, "qwen3-coder-480b");
  assert.equal(p.env.API_TIMEOUT_MS, "600000");
});

test("launchPlan: codex provider flags", () => {
  const h = QWEN(); h.base = "codex";
  const p = launchPlan(h, ["-a", "never"]);
  assert.equal(p.binary, "codex");
  assert.deepEqual(p.env.HERDR_HARNESS_KEY_CLAUDE_QWEN, { secret: "env", name: "LITELLM_KEY" });
  assert.deepEqual(p.args, ["--no-daemon", "-c", "model_providers.claude-qwen.name=claude-qwen", "-c", "model_providers.claude-qwen.base_url=http://localhost:4000", "-c", "model_providers.claude-qwen.env_key=HERDR_HARNESS_KEY_CLAUDE_QWEN", "-c", "model_provider=claude-qwen", "-m", "qwen3-coder-480b", "-a", "never"]);
  assert.match(commandPreview(h, []), /^HERDR_HARNESS_KEY_CLAUDE_QWEN="\$LITELLM_KEY" API_TIMEOUT_MS=600000 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 codex --no-daemon -c /);
  h.endpoint.api_key = { from: "none" };
  assert.ok(!launchPlan(h, []).args.some((a) => a.includes("env_key")));
});

test("shellQuote, adapterOwnedVars, endpointUrl", () => {
  assert.equal(shellQuote("plain-1.2:/x"), "plain-1.2:/x");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.deepEqual(adapterOwnedVars("claude"), ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"]);
  assert.equal(endpointUrl("http://localhost:4000/", "/v1/models"), "http://localhost:4000/v1/models");
  assert.equal(endpointUrl("http://h/base//", "/v1/messages"), "http://h/base/v1/messages");
  assert.ok(Object.keys(ADAPTERS).includes("claude") && Object.keys(ADAPTERS).includes("codex"));
});

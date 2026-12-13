import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseRoleFile, serializeRoleFile, BUILTIN_ROLES, BUILTIN_HARNESSES, mergeHarnesses, launchCommand, validRole } = require("../bin/swarm.cjs");

test("role file round trips, with colons in values and --- in the body", () => {
  const meta = { harness: "pi", model: "anthropic/claude:high", args: "--thinking high", description: "a: b" };
  const prompt = "First line.\n\n---\n\nStill the prompt, after a rule.\n";
  const text = serializeRoleFile(meta, prompt);
  assert.ok(text.startsWith("---\n"));
  const back = parseRoleFile(text);
  assert.deepEqual(back.meta, meta);
  assert.equal(back.prompt, prompt);
});

test("role file without frontmatter is all prompt", () => {
  const r = parseRoleFile("just a prompt\n");
  assert.deepEqual(r.meta, {});
  assert.equal(r.prompt, "just a prompt\n");
});

test("built-in roles and harnesses", () => {
  assert.deepEqual(Object.keys(BUILTIN_ROLES).sort(), ["coordinator", "integrator", "monitor", "verifier", "worker"]);
  for (const r of Object.values(BUILTIN_ROLES)) { assert.equal(r.harness, "claude"); assert.ok(r.prompt.length > 40); }
  assert.deepEqual(Object.keys(BUILTIN_HARNESSES).sort(), ["claude", "codex", "cursor-agent", "goose", "opencode", "pi"]);
});

test("mergeHarnesses overrides one field and adds a harness", () => {
  const m = mergeHarnesses(BUILTIN_HARNESSES, { codex: { workerArgs: "-a never" }, mine: { command: "mine" } });
  assert.equal(m.codex.workerArgs, "-a never");
  assert.equal(m.codex.command, BUILTIN_HARNESSES.codex.command);
  assert.equal(m.mine.command, "mine");
});

test("launchCommand per harness", () => {
  const h = BUILTIN_HARNESSES;
  const home = "/h";
  assert.equal(launchCommand(h.claude, { model: "opus", kind: "worker", home }), `claude --model opus ${h.claude.workerArgs}`);
  const codex = launchCommand(h.codex, { model: "gpt-5.4", kind: "worker", home });
  assert.ok(codex.startsWith("codex --no-daemon -m gpt-5.4 "));
  assert.ok(codex.includes(`-c 'sandbox_workspace_write.writable_roots=["/h/.herdr"]'`) && codex.includes("network_access=true"), codex);
  assert.equal(launchCommand(h.goose, { model: "gpt-4o", kind: "worker", home }), "env GOOSE_MODEL=gpt-4o goose session");
  assert.equal(launchCommand(h.pi, { model: null, kind: "worker", home, args: "--thinking high" }), "pi --thinking high");
  const oc = launchCommand(h.opencode, { model: "openai/gpt-5", kind: "coordinator", home });
  assert.ok(oc.includes('"hc *":"allow"') && oc.endsWith("opencode -m openai/gpt-5"), oc);
});

test("validRole accepts coordinator (roles are not member names)", () => {
  assert.equal(validRole("reviewer"), true);
  assert.equal(validRole("coordinator"), true);
  assert.equal(validRole("Reviewer"), false);
  assert.equal(validRole("with space"), false);
});

test("codex coordinator may write templates; opencode has an explicit binary", () => {
  const c = launchCommand(BUILTIN_HARNESSES.codex, { model: null, kind: "coordinator", home: "/h" });
  assert.ok(c.includes('"/h/.herdr","/h/.config/herdr-core"'), c);
  assert.equal(BUILTIN_HARNESSES.opencode.binary, "opencode");
});

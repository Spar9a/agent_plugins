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

// ---------------------------------------------------------------- plans (members + typed edges)

const { normalizePlan, planFromRoster, rosterFromPlan, routeFor, connectionsText, planText, EDGE_KINDS } = require("../bin/swarm.cjs");
const ROLES = { coordinator: {}, worker: {}, verifier: {}, integrator: {}, monitor: {} };

test("planFromRoster names members and connects workers to every verifier and integrator", () => {
  const p = planFromRoster([{ role: "worker", count: 2 }, { role: "verifier", count: 1 }, { role: "integrator", count: 1 }]);
  assert.deepEqual(p.members.map((m) => [m.name, m.role]), [["worker-1", "worker"], ["worker-2", "worker"], ["verifier-1", "verifier"], ["integrator-1", "integrator"]]);
  const e = (from) => p.edges.filter((x) => x.from === from).map((x) => `${x.kind}:${x.to}`).sort();
  assert.deepEqual(e("worker-1"), ["merges:integrator-1", "reports:coordinator", "verifies:verifier-1"]);
  assert.deepEqual(e("verifier-1"), ["reports:coordinator"]);
  assert.deepEqual(e("integrator-1"), ["reports:coordinator"]);
  assert.deepEqual(rosterFromPlan(p), [{ role: "worker", count: 2 }, { role: "verifier", count: 1 }, { role: "integrator", count: 1 }]);
  assert.deepEqual(planFromRoster([]), { members: [], edges: [] });
  assert.deepEqual(EDGE_KINDS, ["reports", "verifies", "merges"]);
});

test("normalizePlan fills the default reports edge and refuses bad plans with every problem named", () => {
  const ok = normalizePlan({ members: [{ name: "w1", role: "worker", harness: "claude-qwen", goal: "parser" }, { name: "v1", role: "verifier" }], edges: [{ from: "w1", to: "v1", kind: "verifies" }] }, ROLES);
  assert.deepEqual(ok.members[0], { name: "w1", role: "worker", harness: "claude-qwen", model: "", goal: "parser" });
  assert.deepEqual(ok.edges.filter((e) => e.kind === "reports").map((e) => [e.from, e.to]), [["w1", "coordinator"], ["v1", "coordinator"]]);
  const err = (plan) => { try { normalizePlan(plan, ROLES); return ""; } catch (e) { return e.message; } };
  assert.match(err({ members: [{ name: "w1", role: "ghost" }] }), /unknown role "ghost"/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }, { name: "w1", role: "worker" }] }), /duplicate/);
  assert.match(err({ members: [{ name: "coordinator", role: "worker" }] }), /coordinator/);
  assert.match(err({ members: [{ name: "Bad Name", role: "worker" }] }), /invalid name/);
  assert.match(err({ members: [{ name: "worker", role: "worker" }] }), /role name/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }], edges: [{ from: "w1", to: "nope", kind: "verifies" }] }), /unknown member "nope"/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }], edges: [{ from: "w1", to: "w1", kind: "reports" }] }), /itself/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }, { name: "w2", role: "worker" }], edges: [{ from: "w1", to: "w2", kind: "reports" }, { from: "w1", to: "coordinator", kind: "reports" }] }), /one reports/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }, { name: "w2", role: "worker" }], edges: [{ from: "w1", to: "w2", kind: "reports" }, { from: "w2", to: "w1", kind: "reports" }] }), /cycle/);
  assert.match(err({ members: [{ name: "w1", role: "worker" }], edges: [{ from: "w1", to: "coordinator", kind: "likes" }] }), /kind/);
  const many = err({ members: [{ name: "w1", role: "ghost" }, { name: "w1", role: "worker" }] });
  assert.ok(many.includes("ghost") && many.includes("duplicate"), many);
});

test("routeFor: DONE goes to the reports target, verifiers and mergers; BLOCKED/QUESTION to the reports target", () => {
  const members = { w1: { reports_to: "coordinator", edges: [{ to: "v1", kind: "verifies" }, { to: "i1", kind: "merges" }] }, v1: { reports_to: "w1", edges: [] } };
  assert.deepEqual(routeFor(members, "w1", "done"), ["coordinator", "v1", "i1"]);
  assert.deepEqual(routeFor(members, "w1", "blocked"), ["coordinator"]);
  assert.deepEqual(routeFor(members, "v1", "question"), ["w1"]);
  assert.deepEqual(routeFor(members, "v1", "done"), ["w1"]);
  assert.deepEqual(routeFor(members, "stranger", "done"), ["coordinator"]);
  assert.deepEqual(routeFor(members, "coordinator", "done"), []);
});

test("connectionsText and planText say who hears from whom", () => {
  const p = normalizePlan({ members: [{ name: "worker-1", role: "worker", harness: "claude-qwen", model: "glm-5.4", goal: "the parser" }, { name: "verifier-1", role: "verifier" }, { name: "integrator-1", role: "integrator" }], edges: [{ from: "worker-1", to: "verifier-1", kind: "verifies" }, { from: "worker-1", to: "integrator-1", kind: "merges" }, { from: "verifier-1", to: "coordinator", kind: "reports" }] }, ROLES);
  assert.equal(connectionsText(p, "worker-1"), "You report to @coordinator. Your DONE also reaches @verifier-1 (verifies your work) and @integrator-1 (merges your branch).");
  assert.equal(connectionsText(p, "verifier-1"), "You report to @coordinator. You verify @worker-1's work: their DONE posts reach you.");
  assert.equal(connectionsText(p, "integrator-1"), "You report to @coordinator. You merge @worker-1's branch: their DONE posts reach you.");
  const text = planText(p);
  assert.match(text, /- @worker-1: `swarm add worker-1 -- "<brief>"` \(worker on claude-qwen, model glm-5.4; goal: the parser\)/);
  assert.match(text, /@verifier-1 verifies @worker-1/);
  assert.match(text, /@integrator-1 merges @worker-1/);
});

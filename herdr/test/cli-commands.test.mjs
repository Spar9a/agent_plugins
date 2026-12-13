import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "..", "bin", "swarm.cjs");
const FAKE = path.join(here, "..", "fixtures", "fake-hc.cjs");
const HARNESS_CLI = path.join(here, "..", "bin", "herdr-harness.cjs");

let tmp, home, log, state;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-"));
  home = path.join(tmp, "swarms");
  log = path.join(tmp, "hc.log");
  state = path.join(tmp, "state.json");
  fs.writeFileSync(log, "");
  setState({ terminals: [{ address: "t1", name: null, labels: {}, state: "live", status: { state: "working" } }] });
});
const setState = (s) => fs.writeFileSync(state, JSON.stringify(s));
const hcLog = () => fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).filter((a) => a !== "--json"));
const swarm = (args, env = {}) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, SWARM_HOME: home, SWARM_CONFIG_HOME: path.join(tmp, "cfg"), SWARM_TEMPLATES: path.join(tmp, "templates"), SWARM_WHICH: "claude:codex:pi", SWARM_HERDR_APP: "/nonexistent/herdr-app", SWARM_HC: FAKE, FAKE_HC_LOG: log, FAKE_HC_STATE: state, HC_TERMINAL_ID: "t1", SWARM_HARNESS_CLI: HARNESS_CLI, HERDR_HARNESSES_HOME: path.join(tmp, "harnesses"), HERDR_APP_HOME: path.join(tmp, "app"), HARNESS_WHICH: "claude:codex", ...env } });
const swarmDirs = () => (fs.existsSync(home) ? fs.readdirSync(home) : []);
const readJson = (id) => JSON.parse(fs.readFileSync(path.join(home, id, "swarm.json"), "utf8"));
const board = (id) => fs.readFileSync(path.join(home, id, "board.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const posts = (id) => JSON.parse(swarm(["board", "--swarm", id, "--json"], { HC_TERMINAL_ID: "" }).stdout);
const newSwarm = () => { const r = swarm(["new", "Date utils", "--cwd", tmp]); assert.equal(r.status, 0, r.stderr); return swarmDirs()[0]; };

test("new creates folder, labels caller, posts system note", () => {
  const id = newSwarm();
  assert.match(id, /^\d{8}-\d{6}-date-utils$/);
  const meta = readJson(id);
  assert.equal(meta.title, "Date utils"); assert.equal(meta.coordinator, "t1"); assert.equal(meta.status, "live"); assert.equal(meta.cwd, tmp);
  assert.deepEqual(board(id).map((p) => [p.seq, p.kind, p.from]), [[1, "system", "coordinator"]]);
  assert.ok(hcLog().some((a) => a[0] === "label" && a[1] === "t1" && a.includes(`swarm=${id}`) && a.includes("swarm.name=coordinator") && a.includes("swarm.role=coordinator")));
});

test("post routes to mentioned live members and records undelivered", () => {
  const id = newSwarm();
  setState({ sendFail: ["t3"], terminals: [
    { address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } },
    { address: "t2", name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker" }, state: "live", status: { state: "idle" } },
    { address: "t3", name: "docs", labels: { swarm: id, "swarm.name": "docs", "swarm.role": "worker" }, state: "live", status: { state: "blocked" } },
  ] });
  const r = swarm(["post", "@parser @docs please sync"]);
  assert.equal(r.status, 0, r.stderr);
  const p = posts(id)[1];
  assert.equal(p.seq, 2); assert.equal(p.from, "coordinator"); assert.deepEqual(p.to, ["parser", "docs"]);
  assert.deepEqual(p.delivered, ["parser"]); assert.deepEqual(p.undelivered, ["docs"]);
  assert.ok(hcLog().some((a) => a[0] === "send" && a[1] === "t2" && a[2] === "@parser board #2 from @coordinator: @parser @docs please sync"));
  assert.match(r.stdout, /undelivered: @docs/);
});

test("post with no mention and no swarm exits 2", () => {
  const r = swarm(["post", "hello"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not in a swarm/);
});

test("add launches through a per-launch template with labels and posts assign", () => {
  const id = newSwarm();
  const r = swarm(["add", "parser", "--role", "worker", "--model", "opus", "--permission-mode", "acceptEdits", "--", "Own src/parse.js. Run npm test."]);
  assert.equal(r.status, 0, r.stderr);
  const run = hcLog().find((a) => a[0] === "run");
  assert.ok(run.includes("--bg") && run.includes("--outlive-parent"));
  assert.equal(run[run.indexOf("--name") + 1], "parser");
  assert.ok(run.includes(`swarm=${id}`) && run.includes("swarm.name=parser") && run.includes("swarm.role=worker") && run.includes("swarm.model=opus") && run.includes("swarm.harness=claude"));
  assert.ok(!run.includes("--") && !run.includes("claude"), "no argv launch: " + run.join(" "));
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.name, /^swarm-parser-\d+$/);
  assert.match(last.template.content, /^---\nname: swarm-parser-\d+\n/);
  assert.match(last.template.content, /\ncommand: claude --model opus --allowedTools "Bash\(swarm post:\*\) [^\n]*" --permission-mode acceptEdits\n/);
  const body = last.template.content.split("\n---\n")[1];
  assert.ok(body.startsWith("You are a worker."), body.slice(0, 40));
  assert.ok(body.includes("# Swarm worker protocol"));
  assert.ok(last.template.task.startsWith(`You are @parser in swarm "Date utils" (${id}).`), last.template.task);
  assert.ok(last.template.task.endsWith("Own src/parse.js. Run npm test."));
  assert.equal(fs.existsSync(path.join(tmp, "templates", last.template.name + ".md")), false, "template removed after launch");
  const p = board(id)[1];
  assert.equal(p.kind, "assign"); assert.deepEqual(p.to, ["parser"]); assert.deepEqual(p.delivered, ["parser"]);
});

test("add rejects bad or taken names", () => {
  newSwarm();
  assert.equal(swarm(["add", "You", "--", "x"]).status, 2);
  assert.equal(swarm(["add", "p1", "--", "x"]).status, 0);
  assert.equal(swarm(["add", "p1", "--", "x"]).status, 2);
});

test("board --since and --mentions filter", () => {
  const id = newSwarm();
  swarm(["post", "@all plan"]); swarm(["post", "--as", "parser", "DONE parsing"]); swarm(["post", "--as", "docs", "QUESTION @parser why"]);
  const since = swarm(["board", "--since", "2", "--json"]);
  assert.deepEqual(JSON.parse(since.stdout).map((p) => p.seq), [3, 4]);
  const m = swarm(["board", "--mentions", "parser", "--json"]);
  assert.deepEqual(JSON.parse(m.stdout).map((p) => p.seq), [2, 3, 4]);
  const human = swarm(["board", "--last", "1"]);
  assert.match(human.stdout, /#4 .*@docs \[QUESTION\] QUESTION @parser why/);
});

test("retire kills, removes, records", () => {
  const id = newSwarm();
  setState({ terminals: [
    { address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } },
    { address: "t2", name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker" }, state: "live", status: { state: "idle" } },
  ] });
  const r = swarm(["retire", "parser", "--reason", "merged"]);
  assert.equal(r.status, 0, r.stderr);
  const acts = hcLog().filter((a) => a[0] === "kill" || a[0] === "rm").map((a) => [a[0], a[1]]);
  assert.deepEqual(acts, [["kill", "t2"], ["rm", "t2"]]);
  assert.deepEqual(readJson(id).retired.map((x) => [x.name, x.address, x.reason]), [["parser", "t2", "merged"]]);
  assert.equal(board(id).at(-1).kind, "system");
  const members = JSON.parse(swarm(["members", "--json"]).stdout);
  assert.deepEqual(members.map((m) => [m.name, m.state]), [["coordinator", "active"], ["parser", "retired"]]);
});

test("done marks the swarm and ls lists it", () => {
  const id = newSwarm();
  assert.equal(swarm(["done"]).status, 0);
  assert.equal(readJson(id).status, "done");
  assert.match(swarm(["ls"]).stdout, new RegExp(`${id}.*done`));
});

test("a report without a mention goes to the coordinator", () => {
  const id = newSwarm();
  setState({ terminals: [
    { address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } },
    { address: "t2", name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker" }, state: "live", status: { state: "idle" } },
  ] });
  for (const text of ["DONE parsing works", "BLOCKED need the schema", "QUESTION which format?"]) {
    const r = swarm(["post", "--as", "parser", text]);
    assert.equal(r.status, 0, r.stderr);
    const p = posts(id).at(-1);
    assert.deepEqual(p.to, ["coordinator"], text);
    assert.deepEqual(p.delivered, ["coordinator"], text);
  }
  const note = swarm(["post", "--as", "parser", "just a note"]);
  assert.equal(note.status, 0);
  assert.deepEqual(posts(id).at(-1).to, []);
});

const members2 = (id) => [
  { address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } },
  { address: "t2", name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker" }, state: "live", status: { state: "idle" } },
  { address: "t3", name: "docs", labels: { swarm: id, "swarm.name": "docs", "swarm.role": "worker" }, state: "live", status: { state: "blocked" } },
];

test("post assigns seq and appends before delivering; delivery is a record, not a rewrite", () => {
  const id = newSwarm();
  setState({ terminals: members2(id) });
  const file = path.join(home, id, "board.jsonl");
  const racer = JSON.stringify({ seq: 99, at: 1, from: "racer", to: [], kind: "note", text: "appended mid-send" });
  const r = swarm(["post", "@parser hi"], { FAKE_HC_APPEND_ON_SEND: `${file}::${racer}` });
  assert.equal(r.status, 0, r.stderr);
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const idx = lines.findIndex((l) => l.seq === 2 && l.kind === "note");
  assert.ok(idx >= 0, "the post line");
  assert.ok(lines.some((l) => l.seq === 99), "the concurrent line survives");
  assert.ok(lines.findIndex((l) => l.seq === 99) > idx, "post was appended before the send ran");
  const parsed = JSON.parse(swarm(["board", "--json"]).stdout).find((p) => p.seq === 2);
  assert.deepEqual(parsed.delivered, ["parser"]);
});

test("redeliver keeps posts appended while it runs", () => {
  const id = newSwarm();
  setState({ sendFail: ["t3"], terminals: members2(id) });
  swarm(["post", "@docs please"]);
  setState({ terminals: members2(id).map((t) => (t.address === "t3" ? { ...t, status: { state: "idle" } } : t)) });
  const file = path.join(home, id, "board.jsonl");
  const racer = JSON.stringify({ seq: 77, at: 5, from: "racer", to: [], kind: "note", text: "during redeliver" });
  const r = swarm(["redeliver"], { FAKE_HC_APPEND_ON_SEND: `${file}::${racer}` });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /redelivered 1/);
  const posts = JSON.parse(swarm(["board", "--json"]).stdout);
  assert.ok(posts.some((p) => p.seq === 77), "concurrent post kept");
  const p = posts.find((p) => p.seq === 2);
  assert.deepEqual([p.delivered, p.undelivered], [["docs"], []]);
});

test("an unlabeled hc terminal cannot post into a live swarm, and hc failures are errors", () => {
  const id = newSwarm();
  setState({ terminals: [{ address: "t1", labels: {}, state: "live" }, ...members2(id).slice(1)] });
  const r = swarm(["post", "DONE I am a stranger"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not in a swarm/);
  const ok = swarm(["post", "--swarm", id, "--as", "parser", "DONE fine"]);
  assert.equal(ok.status, 0, ok.stderr);
  setState({ getFails: true, terminals: members2(id) });
  const bad = swarm(["post", "--swarm", id, "DONE x"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /core unreachable/);
});

test("you is only ever explicit", () => {
  const id = newSwarm();
  setState({ terminals: members2(id) });
  const r = swarm(["post", "--swarm", id, "hello"], { HC_TERMINAL_ID: "t2" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(posts(id).at(-1).from, "parser");
  const shell = swarm(["post", "--swarm", id, "hello from a shell"], { HC_TERMINAL_ID: "" });
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(posts(id).at(-1).from, "you");
  setState({ terminals: [...members2(id), { address: "t9", labels: {}, state: "live" }] });
  const other = swarm(["post", "--swarm", id, "who am i"], { HC_TERMINAL_ID: "t9" });
  assert.equal(other.status, 2, other.stderr);
  assert.match(other.stderr, /--as/);
  const unknown = swarm(["post", "--swarm", id, "who am i"], { HC_TERMINAL_ID: "t404" });
  assert.equal(unknown.status, 1);
});

test("bypassPermissions needs an explicit opt-in", () => {
  newSwarm();
  const r = swarm(["add", "w1", "--permission-mode", "bypassPermissions", "--", "x"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /SWARM_ALLOW_BYPASS/);
  const ok = swarm(["add", "w1", "--permission-mode", "bypassPermissions", "--", "x"], { SWARM_ALLOW_BYPASS: "1" });
  assert.equal(ok.status, 0, ok.stderr);
});

test("an undelivered brief is recorded as undelivered", () => {
  const id = newSwarm();
  setState({ firstMessageFails: true, terminals: [{ address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } }] });
  const r = swarm(["add", "w1", "--", "brief"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /NOT delivered/);
  const p = board(id).at(-1);
  assert.deepEqual([p.delivered, p.undelivered], [[], ["w1"]]);
});

test("config lists built-ins, set/reset/rm roles, rejects unknown harness", () => {
  const list = JSON.parse(swarm(["config", "--json"]).stdout);
  assert.deepEqual(list.map((r) => [r.name, r.harness, r.source]), [["coordinator", "claude", "default"], ["worker", "claude", "default"], ["verifier", "claude", "default"], ["integrator", "claude", "default"], ["monitor", "claude", "default"]]);
  const set = swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "codex", model: "gpt-5.4", prompt: "Codex worker prompt." })]);
  assert.equal(set.status, 0, set.stderr);
  const file = fs.readFileSync(path.join(tmp, "cfg", "roles", "worker.md"), "utf8");
  assert.match(file, /^---\nharness: codex\nmodel: gpt-5.4\n/);
  assert.ok(file.endsWith("Codex worker prompt."));
  const after = JSON.parse(swarm(["config", "--json"]).stdout).find((r) => r.name === "worker");
  assert.deepEqual([after.harness, after.model, after.source], ["codex", "gpt-5.4", "custom"]);
  assert.match(swarm(["config", "show", "worker"]).stdout, /harness: codex/);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "nope" })]).status, 2);
  assert.equal(swarm(["config", "set", "Bad Name", "--json", "{}"]).status, 2);
  assert.equal(swarm(["config", "rm", "worker"]).status, 2);
  assert.equal(swarm(["config", "reset", "worker"]).status, 0);
  assert.equal(JSON.parse(swarm(["config", "--json"]).stdout).find((r) => r.name === "worker").source, "default");
  assert.equal(swarm(["config", "set", "reviewer", "--json", JSON.stringify({ harness: "pi", prompt: "Review only." })]).status, 0);
  assert.ok(JSON.parse(swarm(["config", "--json"]).stdout).some((r) => r.name === "reviewer" && r.source === "custom"));
  assert.equal(swarm(["config", "rm", "reviewer"]).status, 0);
  assert.ok(!JSON.parse(swarm(["config", "--json"]).stdout).some((r) => r.name === "reviewer"));
});

test("harnesses lists the table with installed flags", () => {
  const hs = JSON.parse(swarm(["harnesses", "--json"]).stdout);
  assert.deepEqual(hs.filter((h) => h.installed).map((h) => h.name).sort(), ["claude", "codex", "pi"]);
  assert.equal(hs.find((h) => h.name === "goose").installed, false);
  assert.ok(hs.find((h) => h.name === "codex").command.startsWith("codex --no-daemon"));
});

test("add uses the role's harness and rejects unknown or uninstalled ones", () => {
  const id = newSwarm();
  swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "codex", model: "gpt-5.4" })]);
  const r = swarm(["add", "w1", "--", "brief"]);
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.content, /\ncommand: codex --no-daemon -m gpt-5.4 -a never -s workspace-write /);
  assert.ok(hcLog().find((a) => a[0] === "run").includes("swarm.harness=codex"));
  assert.equal(swarm(["add", "w2", "--harness", "nope", "--", "x"]).status, 2);
  const g = swarm(["add", "w3", "--harness", "goose", "--", "x"]);
  assert.equal(g.status, 0, "an uninstalled harness is a warning: hc knows the real PATH");
  assert.match(g.stderr, /not (installed|found)/);
  swarm(["config", "set", "verifier", "--json", JSON.stringify({ harness: "nope" })]);
  fs.writeFileSync(path.join(tmp, "cfg", "roles", "verifier.md"), "---\nharness: nope\n---\nx");
  const v = swarm(["add", "v1", "--role", "verifier", "--", "x"]);
  assert.equal(v.status, 2); assert.match(v.stderr, /verifier.*nope|nope.*verifier/);
  assert.equal(swarm(["add", "w4", "--permission-mode", "acceptEdits", "--", "x"]).status, 2, "permission-mode is claude-only");
});

test("start creates the swarm and launches the coordinator from its role, even without herdr-app", () => {
  const r = swarm(["start", "Fix the tests", "--cwd", tmp], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const id = swarmDirs()[0];
  const meta = readJson(id);
  assert.equal(meta.title, "Fix the tests");
  assert.equal(meta.coordinator, "t11");
  const run = hcLog().find((a) => a[0] === "run");
  assert.ok(run.includes(`swarm=${id}`) && run.includes("swarm.name=coordinator") && run.includes("swarm.role=coordinator") && run.includes("swarm.harness=claude"));
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.content, /\ncommand: claude --allowedTools "Bash\(swarm new:\*\) Bash\(swarm add:\*\)/);
  assert.ok(!last.template.content.includes("Bash(swarm:*)"), "no blanket swarm allowlist");
  const body = last.template.content.split("\n---\n")[1];
  assert.ok(body.startsWith("You are the coordinator"), body.slice(0, 40));
  assert.ok(body.includes("# Swarm coordinator protocol"));
  assert.ok(last.template.task.includes(id) && /do not run swarm new/i.test(last.template.task) && last.template.task.endsWith("Fix the tests"));
  assert.match(r.stdout, /t11/);
  assert.match(r.stdout, /herdr-app/i);
});

test("members fails loudly when hc is unreachable", () => {
  const id = newSwarm();
  setState({ lsFails: true, terminals: members2(id) });
  const r = swarm(["members", "--swarm", id], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /core unreachable/);
});

test("a failed first message is kept whole and resent by redeliver", () => {
  const id = newSwarm();
  setState({ firstMessageFails: true, terminals: [{ address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "working" } }] });
  const r = swarm(["add", "w1", "--", "the brief"]);
  assert.equal(r.status, 0, r.stderr);
  const kept = path.join(home, id, "first-w1.md");
  assert.ok(fs.existsSync(kept), "first message kept");
  const text = fs.readFileSync(kept, "utf8");
  assert.ok(text.startsWith("You are a worker.") && text.includes("# Swarm worker protocol") && text.includes('You are @w1 in swarm') && text.endsWith("the brief"), text.slice(0, 60));
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  st.firstMessageFails = false;
  st.terminals.push({ address: "t11", name: "w1", labels: { swarm: id, "swarm.name": "w1", "swarm.role": "worker" }, state: "live", status: { state: "idle" } });
  setState(st);
  const rd = swarm(["redeliver"]);
  assert.equal(rd.status, 0, rd.stderr);
  const send = hcLog().find((a) => a[0] === "send" && a[1] === "t11");
  assert.ok(send, "sent to w1");
  assert.ok(send[2].startsWith("You are a worker."), send[2].slice(0, 60));
  assert.equal(fs.existsSync(kept), false, "kept message removed after delivery");
  const p = posts(id).at(-1);
  assert.deepEqual([p.kind, p.delivered, p.undelivered], ["assign", ["w1"], []]);
});

test("start waits for the kept tab, renames it and splits the panel beside the coordinator", () => {
  const FAKE_APP = path.join(here, "..", "fixtures", "fake-herdr-app.cjs");
  const appLog = path.join(tmp, "app.log");
  fs.writeFileSync(appLog, "");
  const r = swarm(["start", "Fix the tests", "--cwd", tmp], { HC_TERMINAL_ID: "", SWARM_HERDR_APP: FAKE_APP, FAKE_APP_LOG: appLog, FAKE_APP_LS_READY: "3", FAKE_APP_KEPT: "t11" });
  assert.equal(r.status, 0, r.stderr);
  const calls = fs.readFileSync(appLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const doCalls = calls.filter((a) => a[0] === "do").map((a) => [a[1], JSON.parse(a[2] ?? "{}")]);
  assert.deepEqual(doCalls[0], ["terminal.keep", { terminal: "t11", place: "tab" }]);
  assert.ok(calls.filter((a) => a[0] === "ls").length >= 3, "polled ls until the tab appeared");
  const rename = doCalls.find(([c]) => c === "tab.rename");
  assert.deepEqual(rename[1], { id: "tabX", name: "Swarm: Fix the tests" });
  const split = doCalls.find(([c]) => c === "pane.split");
  assert.equal(split[1].pane, "paneX");
  assert.equal(split[1].mod, "swarm");
  assert.match(r.stdout, /tab/);
});

test("the coordinator role is configurable and start honors it", () => {
  const set = swarm(["config", "set", "coordinator", "--json", JSON.stringify({ harness: "codex", model: "gpt-5.3-codex" })]);
  assert.equal(set.status, 0, set.stderr);
  assert.equal(JSON.parse(swarm(["config", "--json"]).stdout).find((r) => r.name === "coordinator").source, "custom");
  const r = swarm(["start", "Hello", "--cwd", tmp], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.content, /\ncommand: codex --no-daemon -m gpt-5.3-codex -a never/);
  assert.ok(hcLog().find((a) => a[0] === "run").includes("swarm.harness=codex"));
  assert.equal(swarm(["config", "reset", "coordinator"]).status, 0);
});

test("--args takes a value that starts with dashes", () => {
  const id = newSwarm();
  const r = swarm(["add", "w1", "--args", "--thinking high", "--", "brief"]);
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.content, /\ncommand: claude --allowedTools "[^"]*" --thinking high\n/);
  assert.ok(!/ true\n/.test(last.template.content));
});

test("installed detection finds a binary on PATH even when the command has quoted spaces", () => {
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  for (const b of ["opencode", "claude"]) { fs.writeFileSync(path.join(bin, b), "#!/bin/sh\nexit 0\n"); fs.chmodSync(path.join(bin, b), 0o755); }
  const hs = JSON.parse(swarm(["harnesses", "--json"], { SWARM_WHICH: undefined, PATH: `${bin}:/usr/bin:/bin` }).stdout);
  assert.equal(hs.find((h) => h.name === "opencode").installed, true);
  assert.equal(hs.find((h) => h.name === "claude").installed, true);
  assert.equal(hs.find((h) => h.name === "pi").installed, false);
});

test("a start that cannot launch leaves no live swarm behind", () => {
  const bad = swarm(["start", "Hello", "--cwd", tmp, "--harness", "nope"], { HC_TERMINAL_ID: "" });
  assert.equal(bad.status, 2);
  assert.deepEqual(swarmDirs(), [], "unknown harness: nothing created");
  setState({ runFails: true, terminals: [] });
  const fail = swarm(["start", "Hello again", "--cwd", tmp], { HC_TERMINAL_ID: "" });
  assert.equal(fail.status, 1);
  const dirs = swarmDirs();
  assert.equal(dirs.length, 1);
  assert.equal(readJson(dirs[0]).status, "failed");
  assert.match(swarm(["ls"]).stdout, /failed/);
  setState({ terminals: [{ address: "t1", labels: {}, state: "live" }] });
  assert.equal(swarm(["post", "--as", "you", "hello"], { HC_TERMINAL_ID: "" }).status, 2, "a failed swarm is not the current one");
});

test("permission bypasses are refused wherever they come from", () => {
  const id = newSwarm();
  assert.equal(swarm(["add", "w1", "--args=--permission-mode bypassPermissions", "--", "x"]).status, 2);
  assert.equal(swarm(["add", "w1", "--args", "--dangerously-skip-permissions", "--", "x"]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ args: "--dangerously-skip-permissions" })]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "codex", args: "--dangerously-bypass-approvals-and-sandbox" })]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ args: "--dangerously-skip-permissions" })], { SWARM_ALLOW_BYPASS: "1" }).status, 0);
  swarm(["config", "reset", "worker"]);
});

test("control characters never reach a role file or a template", () => {
  const id = newSwarm();
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ args: "--x\n---\nname: evil\ncommand: echo pwned\n---\n" })]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ model: "a\rb" })]).status, 2);
  assert.equal(swarm(["add", "w1", "--model", "x\ny", "--", "brief"]).status, 2);
  fs.mkdirSync(path.join(tmp, "cfg", "roles"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "cfg", "roles", "worker.md"), "---\nharness: claude\nargs: --ok\n---\nPrompt with\n---\nrule inside.\n");
  const r = swarm(["add", "w2", "--", "brief"]);
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  const [, front, ...rest] = last.template.content.split("---\n");
  assert.ok(front.includes("command: claude --allowedTools") && front.split("\n").filter(Boolean).length === 3, front);
  assert.ok(rest.join("---\n").includes("Prompt with\n---\nrule inside."));
});

test("open --tab reuses the Swarm tab or makes one", () => {
  const FAKE_APP = path.join(here, "..", "fixtures", "fake-herdr-app.cjs");
  const appLog = path.join(tmp, "app.log");
  const id = newSwarm();
  fs.writeFileSync(appLog, "");
  let r = swarm(["open", "--tab"], { SWARM_HERDR_APP: FAKE_APP, FAKE_APP_LOG: appLog, FAKE_APP_LS_READY: "1" });
  assert.equal(r.status, 0, r.stderr);
  let calls = fs.readFileSync(appLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a[0] === "do").map((a) => [a[1], JSON.parse(a[2])]);
  assert.deepEqual(calls, [["tab.new", { name: "Swarm", mod: "swarm", props: {} }]]);
  fs.writeFileSync(appLog, "");
  r = swarm(["open", "--tab"], { SWARM_HERDR_APP: FAKE_APP, FAKE_APP_LOG: appLog, FAKE_APP_LS_READY: "1", FAKE_APP_SWARM_TAB: "1" });
  assert.equal(r.status, 0, r.stderr);
  calls = fs.readFileSync(appLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a[0] === "do").map((a) => [a[1], JSON.parse(a[2])]);
  assert.deepEqual(calls, [["tab.select", { id: "tabSwarm" }]]);
  assert.match(r.stdout, /Swarm tab/);
});

test("start does not split a panel when a Swarm tab already exists", () => {
  const FAKE_APP = path.join(here, "..", "fixtures", "fake-herdr-app.cjs");
  const appLog = path.join(tmp, "app.log");
  fs.writeFileSync(appLog, "");
  const r = swarm(["start", "Fix", "--cwd", tmp], { HC_TERMINAL_ID: "", SWARM_HERDR_APP: FAKE_APP, FAKE_APP_LOG: appLog, FAKE_APP_LS_READY: "1", FAKE_APP_SWARM_TAB: "1" });
  assert.equal(r.status, 0, r.stderr);
  const calls = fs.readFileSync(appLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((a) => a[0] === "do").map((a) => a[1]);
  assert.ok(calls.includes("terminal.keep") && calls.includes("tab.rename") && !calls.includes("pane.split"), calls.join(","));
  assert.match(r.stdout, /Swarm tab/);
});

// ---- lifecycle
const live = (id, extra = []) => [
  { address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator", "swarm.harness": "claude" }, state: "live", status: { state: "working", msg: "planning" } },
  { address: "t2", name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker", "swarm.harness": "claude" }, state: "live", status: { state: "blocked", msg: "Wants to run make migrate" } },
  { address: "t3", name: "docs", labels: { swarm: id, "swarm.name": "docs", "swarm.role": "worker", "swarm.harness": "codex" }, state: "live", status: { state: "working", msg: "writing README" } },
  ...extra,
];
const acts = (names) => hcLog().filter((a) => names.includes(a[0])).map((a) => [a[0], a[1], ...(a[0] === "keys" ? a.slice(2) : [])]);

test("add records the member in the registry", () => {
  const id = newSwarm();
  swarm(["add", "parser", "--", "Own parse.js"]);
  const m = readJson(id).members.parser;
  assert.deepEqual([m.role, m.harness, m.brief, m.reports_to, m.address, m.cwd], ["worker", "claude", "Own parse.js", "coordinator", "t11", tmp]);
  assert.equal(readJson(id).objective, "Date utils");
});

test("members --json carries the current task", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  const ms = JSON.parse(swarm(["members", "--json"]).stdout);
  assert.equal(ms.find((m) => m.name === "parser").task, "Wants to run make migrate");
});

test("stop ends the members, marks the swarm stopped, and spares the person's own coordinator terminal", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  const r = swarm(["stop"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(acts(["kill"]), [["kill", "t2"], ["kill", "t3"]]);
  assert.equal(readJson(id).status, "stopped");
  assert.ok(readJson(id).finished > 0);
  assert.equal(posts(id).at(-1).kind, "system");
});

test("pause interrupts working members and holds posts; resume delivers them", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  const r = swarm(["pause"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readJson(id).status, "paused");
  assert.deepEqual(acts(["interrupt"]), [["interrupt", "t3"]], "only working members are interrupted, never a blocked one");
  const p = swarm(["post", "@docs hold this"]);
  assert.equal(p.status, 0, p.stderr);
  const held = posts(id).at(-1);
  assert.deepEqual([held.delivered, held.undelivered], [[], ["docs"]]);
  assert.ok(!hcLog().some((a) => a[0] === "send"), "nothing sent while paused");
  const rs = swarm(["resume"]);
  assert.equal(rs.status, 0, rs.stderr);
  assert.equal(readJson(id).status, "live");
  assert.ok(hcLog().some((a) => a[0] === "send" && a[1] === "t3"), "resume redelivers");
  assert.deepEqual(posts(id).find((x) => x.seq === held.seq).delivered, ["docs"]);
});

test("restart relaunches a member from the registry with the same brief", () => {
  const id = newSwarm();
  swarm(["add", "parser", "--model", "opus", "--", "Own parse.js"]);
  const before = readJson(id).members.parser.address;
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  st.terminals.push({ address: before, name: "parser", labels: { swarm: id, "swarm.name": "parser", "swarm.role": "worker", "swarm.harness": "claude" }, state: "live", status: { state: "error" } });
  setState(st);
  const r = swarm(["restart", "parser"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(acts(["kill"]).some((a) => a[1] === before));
  const runs = hcLog().filter((a) => a[0] === "run");
  assert.equal(runs.length, 2);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.ok(last.template.task.endsWith("Own parse.js"));
  assert.match(last.template.content, /--model opus/);
  const after = readJson(id).members.parser.address;
  assert.notEqual(after, before);
  assert.equal(swarm(["restart", "ghost"]).status, 2);
});

test("approve and deny press the harness's keys on a blocked member only", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  const a = swarm(["approve", "parser"]);
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(acts(["keys"]), [["keys", "t2", "enter"]]);
  assert.equal(posts(id).at(-1).kind, "system");
  const d = swarm(["deny", "parser"]);
  assert.equal(d.status, 0, d.stderr);
  assert.deepEqual(acts(["keys"]).at(-1), ["keys", "t2", "esc"]);
  const notBlocked = swarm(["approve", "docs"]);
  assert.equal(notBlocked.status, 2);
  assert.match(notBlocked.stderr, /not blocked/);
  assert.equal(acts(["keys"]).length, 2);
  setState({ terminals: live(id).map((t) => (t.address === "t3" ? { ...t, status: { state: "blocked" } } : t)) });
  swarm(["approve", "docs"]);
  assert.deepEqual(acts(["keys"]).at(-1), ["keys", "t3", "y"]);
});

test("archive hides finished swarms from ls unless --all", () => {
  const a = newSwarm();
  swarm(["done", "--swarm", a]);
  const r = swarm(["archive", "--finished"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readJson(a).archived, true);
  assert.deepEqual(JSON.parse(swarm(["ls", "--json"]).stdout).map((m) => m.id), []);
  const all = JSON.parse(swarm(["ls", "--all", "--json"]).stdout);
  assert.deepEqual(Object.keys(all[0]).sort(), ["archived", "created", "cwd", "finished", "id", "members", "objective", "status", "template", "title"]);
});

// ---- templates, role fields, roster
test("role fields round-trip and shape the launch", () => {
  const id = newSwarm();
  const set = swarm(["config", "set", "worker", "--json", JSON.stringify({ count: 2, reports_to: "verifier", auto_approve_edits: true, auto_approve_shell: true })]);
  assert.equal(set.status, 0, set.stderr);
  const file = fs.readFileSync(path.join(tmp, "cfg", "roles", "worker.md"), "utf8");
  assert.match(file, /\ncount: 2\n/); assert.match(file, /\nreports_to: verifier\n/); assert.match(file, /\nauto_approve_shell: true\n/);
  const w = JSON.parse(swarm(["config", "--json"]).stdout).find((r) => r.name === "worker");
  assert.deepEqual([w.count, w.reports_to, w.auto_approve_edits, w.auto_approve_shell], [2, "verifier", true, true]);
  const r = swarm(["add", "w1", "--", "brief"]);
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  assert.match(last.template.content, /--permission-mode acceptEdits/);
  assert.match(last.template.content, /--allowedTools "Bash\(\*\)"/);
  assert.equal(readJson(id).members.w1.reports_to, "verifier");
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ count: 0 })]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ reports_to: "ghost" })]).status, 2);
});

test("prompt variables are substituted at launch", () => {
  const id = newSwarm();
  swarm(["config", "set", "worker", "--json", JSON.stringify({ prompt: "You are {name} on {objective} for {coordinator} in {swarm} ({title})." })]);
  swarm(["add", "w1", "--", "brief"]);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  const body = last.template.content.split("\n---\n")[1];
  assert.ok(body.startsWith(`You are @w1 on Date utils for @coordinator in ${id} (Date utils).`), body.slice(0, 120));
});

test("templates: built-ins, set, rm", () => {
  const list = JSON.parse(swarm(["templates", "--json"]).stdout);
  assert.deepEqual(list.map((t) => t.name), ["feature-team", "pair", "pipeline", "solo"]);
  assert.deepEqual(list[0].roster, [{ role: "worker", count: 2 }, { role: "verifier", count: 1 }, { role: "monitor", count: 1 }]);
  assert.equal(list.find((t) => t.name === "solo").roster.length, 0);
  assert.equal(swarm(["templates", "set", "docs-sweep", "--json", JSON.stringify({ description: "one writer", roster: [{ role: "worker", count: 1 }] })]).status, 0);
  assert.ok(JSON.parse(swarm(["templates", "--json"]).stdout).some((t) => t.name === "docs-sweep" && t.source === "custom"));
  assert.equal(swarm(["templates", "set", "bad", "--json", JSON.stringify({ roster: [{ role: "ghost", count: 1 }] })]).status, 2);
  assert.equal(swarm(["templates", "rm", "docs-sweep"]).status, 0);
  assert.equal(swarm(["templates", "rm", "pair"]).status, 2);
});

test("start --template puts the roster in the coordinator's first message", () => {
  const r = swarm(["start", "Fix auth", "--cwd", tmp, "--template", "feature-team"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const last = JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
  const task = last.template.task;
  assert.match(task, /## Roster/);
  for (const n of ["worker-1", "worker-2", "verifier-1", "monitor-1"]) assert.ok(task.includes(`@${n}`), n);
  assert.match(task, /swarm add worker-1 -- "<brief>"/);
  const id = swarmDirs()[0];
  assert.equal(readJson(id).template, "feature-team");
  assert.deepEqual(readJson(id).roster, [{ role: "worker", count: 2 }, { role: "verifier", count: 1 }, { role: "monitor", count: 1 }]);
});

test("start --roster overrides and validates", () => {
  const r = swarm(["start", "Fix auth", "--cwd", tmp, "--template", "feature-team", "--roster", "worker=1"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const task = JSON.parse(fs.readFileSync(state, "utf8")).lastRun.template.task;
  assert.ok(task.includes("@worker-1") && !task.includes("@worker-2") && !task.includes("@verifier"));
  const bad = swarm(["start", "Fix", "--cwd", tmp, "--roster", "ghost=1"], { HC_TERMINAL_ID: "" });
  assert.equal(bad.status, 2);
  assert.equal(swarmDirs().length, 1, "no folder for a rejected roster");
  const solo = swarm(["start", "Alone", "--cwd", tmp, "--template", "solo"], { HC_TERMINAL_ID: "" });
  assert.equal(solo.status, 0, solo.stderr);
  assert.ok(!JSON.parse(fs.readFileSync(state, "utf8")).lastRun.template.task.includes("## Roster"));
});

test("stop keeps a coordinator that was the person's own session; kills one swarm started", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  const r = swarm(["stop"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(acts(["kill"]), [["kill", "t2"], ["kill", "t3"]], "the person's own terminal is not killed");
  assert.ok(hcLog().some((a) => a[0] === "label" && a[1] === "t1" && a.includes("swarm=") && a.includes("swarm.name=") && a.includes("swarm.role=")), "its swarm labels are removed instead");
  fs.writeFileSync(log, "");
  const s = swarm(["start", "Own coordinator", "--cwd", tmp], { HC_TERMINAL_ID: "" });
  assert.equal(s.status, 0, s.stderr);
  const sid = swarmDirs().find((d) => d !== id);
  assert.equal(readJson(sid).coordinator_launched, true);
  setState({ terminals: [{ address: "t11", labels: { swarm: sid, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "idle" } }] });
  swarm(["stop", "--swarm", sid], { HC_TERMINAL_ID: "" });
  assert.ok(acts(["kill"]).some((a) => a[1] === "t11"), "a launched coordinator is ended");
});

test("resume tells interrupted members to continue", () => {
  const id = newSwarm();
  setState({ terminals: live(id) });
  swarm(["pause"]);
  assert.deepEqual(readJson(id).interrupted, ["docs"]);
  fs.writeFileSync(log, "");
  setState({ terminals: live(id).map((t) => (t.address === "t3" ? { ...t, status: { state: "idle" } } : t)) });
  const r = swarm(["resume"]);
  assert.equal(r.status, 0, r.stderr);
  const sends = hcLog().filter((a) => a[0] === "send");
  assert.ok(sends.some((a) => a[1] === "t3" && /resumed.*continue/i.test(a[2])), JSON.stringify(sends));
  assert.deepEqual(readJson(id).interrupted, []);
});

test("templates rm on a built-in with an override resets it", () => {
  swarm(["templates", "set", "pair", "--json", JSON.stringify({ roster: [{ role: "worker", count: 3 }] })]);
  assert.equal(JSON.parse(swarm(["templates", "--json"]).stdout).find((t) => t.name === "pair").source, "custom");
  const r = swarm(["templates", "rm", "pair"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /default/);
  const t = JSON.parse(swarm(["templates", "--json"]).stdout).find((t) => t.name === "pair");
  assert.equal(t.source, "default");
  assert.deepEqual(t.roster, [{ role: "worker", count: 1 }, { role: "verifier", count: 1 }]);
  assert.equal(swarm(["templates", "rm", "pair"]).status, 2, "nothing to reset twice");
});


// ---------------------------------------------------------------- virtual harnesses

const QWEN = { name: "claude-qwen", base: "claude", endpoint: { base_url: "http://localhost:4000", api_key: { from: "env", name: "LITELLM_KEY" } }, models: { main: "qwen3-coder-480b", fast: "qwen3-coder-30b" }, env: { API_TIMEOUT_MS: "600000" } };
const harness = (h = QWEN) => {
  const r = spawnSync(process.execPath, [HARNESS_CLI, "set", h.name, "--json", JSON.stringify(h)], { encoding: "utf8", env: { ...process.env, HERDR_HARNESSES_HOME: path.join(tmp, "harnesses"), HERDR_APP_HOME: path.join(tmp, "app"), SWARM_CONFIG_HOME: path.join(tmp, "cfg"), SWARM_HOME: home, HARNESS_HC: FAKE, FAKE_HC_LOG: log, FAKE_HC_STATE: state } });
  assert.equal(r.status, 0, r.stderr);
};
const lastRun = () => JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
const command = () => lastRun().template.content.match(/^command: (.*)$/m)[1];

test("harnesses --json lists virtual harnesses after the built-ins", () => {
  harness();
  const rows = JSON.parse(swarm(["harnesses", "--json"]).stdout);
  const q = rows.find((r) => r.name === "claude-qwen");
  assert.equal(rows.indexOf(q) > rows.findIndex((r) => r.name === "goose"), true);
  assert.equal(q.virtual, true); assert.equal(q.base, "claude"); assert.equal(q.main_model, "qwen3-coder-480b"); assert.equal(q.host, "localhost:4000"); assert.equal(q.installed, true);
  assert.equal(q.command, "herdr-harness exec claude-qwen --");
  assert.equal(q.modelFlag, "--model M"); assert.deepEqual(q.approveKeys, ["enter"]);
  assert.match(swarm(["harnesses"]).stdout, /claude-qwen.*virtual.*claude → localhost:4000/);
  assert.equal(rows.some((r) => r.name === "claude" && !r.virtual), true);
});

test("add --harness <virtual> launches through herdr-harness exec and labels the member", () => {
  harness();
  const id = newSwarm();
  const r = swarm(["add", "w1", "--harness", "claude-qwen", "--model", "kimi-k2", "--", "Do x"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(command(), 'herdr-harness exec claude-qwen -- --model kimi-k2 --allowedTools "Bash(swarm post:*) Bash(swarm board:*) Bash(swarm members:*) Bash(swarm protocol:*) Bash(swarm branches:*) Bash(swarm merge:*)"');
  assert.ok(lastRun().argv.includes("swarm.harness=claude-qwen"));
  assert.equal(readJson(id).members.w1.harness, "claude-qwen");
});

test("a role on a virtual harness; a role set to the template default; the built-in fallback", () => {
  harness();
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "claude-qwen" })]).status, 0);
  assert.equal(swarm(["config", "set", "verifier", "--json", JSON.stringify({ harness: "default" })]).status, 0);
  assert.equal(swarm(["templates", "set", "pair", "--json", JSON.stringify({ default_harness: "claude-qwen" })]).status, 0);
  assert.equal(JSON.parse(swarm(["templates", "--json"]).stdout).find((t) => t.name === "pair").default_harness, "claude-qwen");
  assert.equal(JSON.parse(swarm(["templates", "--json"]).stdout).find((t) => t.name === "solo").default_harness, null);
  assert.match(swarm(["templates"]).stdout, /pair.*default harness: claude-qwen/);
  const id = newSwarm();
  assert.equal(swarm(["add", "w1", "--role", "worker", "--", "Do x"]).status, 0);
  assert.match(command(), /^herdr-harness exec claude-qwen -- /);
  // no template on this swarm: "default" falls back to the built-in claude
  assert.equal(swarm(["add", "v1", "--role", "verifier", "--", "Verify"]).status, 0);
  assert.match(command(), /^claude /); assert.ok(lastRun().argv.includes("swarm.harness=claude"));
  // a swarm started from the pair template: the verifier follows default_harness
  const r = swarm(["start", "Ship it", "--template", "pair", "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const id2 = r.stdout.split("\n")[0].trim();
  assert.equal(swarm(["add", "verifier-1", "--role", "verifier", "--swarm", id2, "--", "Verify"], { HC_TERMINAL_ID: "" }).status, 0);
  assert.match(command(), /^herdr-harness exec claude-qwen -- /);
  assert.equal(readJson(id2).members["verifier-1"].harness, "claude-qwen");
});

test("start --harness-all overrides every member for that run only", () => {
  harness();
  const r = swarm(["start", "Ship it", "--template", "pair", "--harness-all", "claude-qwen", "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const id = r.stdout.split("\n")[0].trim();
  assert.equal(readJson(id).harness_override, "claude-qwen");
  assert.match(command(), /^herdr-harness exec claude-qwen -- /, "the coordinator too");
  assert.match(r.stdout, /coordinator: .*claude-qwen/);
  assert.equal(swarm(["add", "worker-1", "--swarm", id, "--", "Do x"], { HC_TERMINAL_ID: "" }).status, 0);
  assert.match(command(), /^herdr-harness exec claude-qwen -- /);
  assert.equal(JSON.parse(swarm(["templates", "--json"]).stdout).find((t) => t.name === "pair").default_harness, null, "the template is unchanged");
  assert.equal(JSON.parse(swarm(["config", "--json"]).stdout).find((x) => x.name === "worker").harness, "claude", "roles unchanged");
  const bad = swarm(["start", "x", "--harness-all", "nope", "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(bad.status, 2); assert.match(bad.stderr, /nope/);
});

test("a role whose virtual harness is gone is refused by name", () => {
  harness();
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "claude-qwen" })]).status, 0);
  fs.unlinkSync(path.join(tmp, "harnesses", "claude-qwen.toml"));
  const id = newSwarm();
  const r = swarm(["add", "w1", "--", "Do x"]);
  assert.equal(r.status, 2); assert.match(r.stderr, /unknown harness "claude-qwen"/);
  assert.equal(swarm(["templates", "set", "pair", "--json", JSON.stringify({ default_harness: "nope" })]).status, 2);
  assert.equal(swarm(["config", "set", "worker", "--json", JSON.stringify({ harness: "nope" })]).status, 2);
  const rows = JSON.parse(swarm(["config", "--json"]).stdout);
  assert.equal(rows.find((x) => x.name === "worker").harness, "claude-qwen", "the role still names it so the UI can flag it");
});

test("swarm works when herdr-harness is not installed", () => {
  const rows = JSON.parse(swarm(["harnesses", "--json"], { SWARM_HARNESS_CLI: "/nonexistent/herdr-harness" }).stdout);
  assert.ok(rows.some((r) => r.name === "claude") && !rows.some((r) => r.virtual));
  const id = newSwarm();
  assert.equal(swarm(["add", "w1", "--", "Do x"], { SWARM_HARNESS_CLI: "/nonexistent/herdr-harness" }).status, 0);
});

test("redeliver resends a coordinator's kept first message once it is no longer blocked", () => {
  setState({ firstMessageFails: true, terminals: [] });
  const r = swarm(["start", "Kept", "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const id = r.stdout.split("\n")[0].trim();
  const kept = path.join(home, id, "first-coordinator.md");
  assert.ok(fs.existsSync(kept));
  const addr = readJson(id).coordinator;
  // still blocked: nothing is sent, the file stays
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  st.firstMessageFails = false; st.terminals.find((t) => t.address === addr).status = { state: "blocked" }; setState(st);
  assert.match(swarm(["redeliver", "--swarm", id], { HC_TERMINAL_ID: "" }).stdout, /redelivered 0/);
  assert.ok(fs.existsSync(kept));
  // idle again: the whole first message goes out and the file is removed
  st.terminals.find((t) => t.address === addr).status = { state: "idle" }; setState(st);
  assert.match(swarm(["redeliver", "--swarm", id], { HC_TERMINAL_ID: "" }).stdout, /redelivered 1/);
  assert.ok(!fs.existsSync(kept));
  const sent = hcLog().filter((a) => a[0] === "send" && a[1] === addr).pop();
  assert.match(sent[2], /## Task/); assert.match(sent[2], /Kept/);
});

// ---------------------------------------------------------------- plans: templates, start, add, routing

const PLAN = { members: [{ name: "worker-1", role: "worker", harness: "claude", model: "", goal: "the parser" }, { name: "verifier-1", role: "verifier" }, { name: "integrator-1", role: "integrator" }], edges: [{ from: "worker-1", to: "verifier-1", kind: "verifies" }, { from: "worker-1", to: "integrator-1", kind: "merges" }] };
const planLive = (id, names) => fs.writeFileSync(state, JSON.stringify({ terminals: [{ address: "t1", labels: { swarm: id, "swarm.name": "coordinator", "swarm.role": "coordinator" }, state: "live", status: { state: "idle" } }, ...names.map((n, i) => ({ address: `t${i + 2}`, name: n, labels: { swarm: id, "swarm.name": n, "swarm.role": n.split("-")[0] }, state: "live", status: { state: "idle" } }))] }));

test("templates set with a plan stores it with a derived roster; a bad plan is refused", () => {
  assert.equal(swarm(["templates", "set", "graph", "--json", JSON.stringify({ description: "designed", plan: PLAN })]).status, 0);
  const t = JSON.parse(swarm(["templates", "--json"]).stdout).find((x) => x.name === "graph");
  assert.deepEqual(t.roster, [{ role: "worker", count: 1 }, { role: "verifier", count: 1 }, { role: "integrator", count: 1 }]);
  assert.equal(t.plan.members.length, 3); assert.equal(t.plan.edges.filter((e) => e.kind === "reports").length, 3);
  const r = swarm(["templates", "set", "bad", "--json", JSON.stringify({ plan: { members: [{ name: "x", role: "ghost" }] } })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /ghost/);
  assert.equal(JSON.parse(swarm(["templates", "--json"]).stdout).find((x) => x.name === "pair").plan, null, "roster-only templates have no plan");
});

test("start --plan stores the plan and describes the connections; a roster template derives one", () => {
  const r = swarm(["start", "Parse it", "--plan", JSON.stringify(PLAN), "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  const id = r.stdout.split("\n")[0].trim();
  assert.equal(readJson(id).plan.members[0].goal, "the parser");
  const task = JSON.parse(fs.readFileSync(state, "utf8")).lastRun.template.task;
  assert.match(task, /@worker-1: `swarm add worker-1 -- "<brief>"` \(worker on claude; goal: the parser\)/);
  assert.match(task, /@verifier-1 verifies @worker-1/);
  const file = path.join(tmp, "plan.json"); fs.writeFileSync(file, JSON.stringify(PLAN));
  assert.equal(swarm(["start", "From file", "--plan", file, "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" }).status, 0);
  const bad = swarm(["start", "Bad", "--plan", JSON.stringify({ members: [{ name: "coordinator" }] }), "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(bad.status, 2); assert.equal(swarmDirs().length, 2, "nothing created for a bad plan");
  const t = swarm(["start", "Pipe", "--template", "pipeline", "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  const id3 = t.stdout.split("\n")[0].trim();
  assert.deepEqual(readJson(id3).plan.edges.filter((e) => e.from === "worker-1").map((e) => e.kind).sort(), ["merges", "reports"]);
});

test("add takes role, harness and connections from the plan; flags add connections for ad-hoc members", () => {
  const r = swarm(["start", "Parse it", "--plan", JSON.stringify(PLAN), "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  const id = r.stdout.split("\n")[0].trim();
  assert.equal(swarm(["add", "worker-1", "--swarm", id, "--", "Parse"], { HC_TERMINAL_ID: "" }).status, 0);
  const w1 = readJson(id).members["worker-1"];
  assert.equal(w1.role, "worker"); assert.equal(w1.harness, "claude"); assert.equal(w1.reports_to, "coordinator");
  assert.deepEqual(w1.edges, [{ to: "verifier-1", kind: "verifies" }, { to: "integrator-1", kind: "merges" }]);
  const task = JSON.parse(fs.readFileSync(state, "utf8")).lastRun.template.task;
  assert.match(task, /You report to @coordinator\. Your DONE also reaches @verifier-1 \(verifies your work\) and @integrator-1 \(merges your branch\)\./);
  assert.equal(swarm(["add", "verifier-1", "--swarm", id, "--", "Verify"], { HC_TERMINAL_ID: "" }).status, 0);
  assert.equal(readJson(id).members["verifier-1"].role, "verifier");
  assert.match(JSON.parse(fs.readFileSync(state, "utf8")).lastRun.template.task, /You verify @worker-1's work/);
  assert.equal(swarm(["add", "extra", "--swarm", id, "--reports-to", "worker-1", "--verified-by", "verifier-1", "--", "Help"], { HC_TERMINAL_ID: "" }).status, 0);
  const extra = readJson(id).members.extra;
  assert.equal(extra.reports_to, "worker-1"); assert.deepEqual(extra.edges, [{ to: "verifier-1", kind: "verifies" }]);
  const bad = swarm(["add", "extra2", "--swarm", id, "--reports-to", "nobody", "--", "x"], { HC_TERMINAL_ID: "" });
  assert.equal(bad.status, 2); assert.match(bad.stderr, /nobody/);
  const plan = JSON.parse(swarm(["plan", "--swarm", id, "--json"], { HC_TERMINAL_ID: "" }).stdout);
  assert.deepEqual(plan.members.map((m) => [m.name, m.planned]), [["worker-1", false], ["verifier-1", false], ["extra", false], ["integrator-1", true]]);
  assert.ok(plan.edges.some((e) => e.from === "extra" && e.to === "worker-1" && e.kind === "reports"));
  assert.match(swarm(["plan", "--swarm", id], { HC_TERMINAL_ID: "" }).stdout, /integrator-1 .*planned/);
});

test("unaddressed DONE is routed along the edges; BLOCKED to the reports target; a retired verifier is skipped", () => {
  const r = swarm(["start", "Parse it", "--plan", JSON.stringify(PLAN), "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  const id = r.stdout.split("\n")[0].trim();
  for (const n of ["worker-1", "verifier-1", "integrator-1"]) assert.equal(swarm(["add", n, "--swarm", id, "--", "go"], { HC_TERMINAL_ID: "" }).status, 0);
  planLive(id, ["worker-1", "verifier-1", "integrator-1"]);
  fs.writeFileSync(log, "");
  const p = swarm(["post", "--swarm", id, "--as", "worker-1", "DONE parser written"], { HC_TERMINAL_ID: "" });
  assert.equal(p.status, 0, p.stderr);
  const sentTo = hcLog().filter((a) => a[0] === "send").map((a) => a[1]).sort();
  assert.deepEqual(sentTo, ["t1", "t3", "t4"], "coordinator, verifier-1, integrator-1");
  const last = posts(id).pop();
  assert.deepEqual(last.to, ["coordinator", "verifier-1", "integrator-1"]);
  fs.writeFileSync(log, "");
  swarm(["post", "--swarm", id, "--as", "worker-1", "BLOCKED need a decision"], { HC_TERMINAL_ID: "" });
  assert.deepEqual(hcLog().filter((a) => a[0] === "send").map((a) => a[1]), ["t1"]);
  planLive(id, ["worker-1", "integrator-1"]);
  fs.writeFileSync(log, "");
  const p2 = swarm(["post", "--swarm", id, "--as", "worker-1", "DONE again"], { HC_TERMINAL_ID: "" });
  assert.equal(p2.status, 0);
  assert.deepEqual(hcLog().filter((a) => a[0] === "send").map((a) => a[1]).sort(), ["t1", "t3"]);
  assert.match(p2.stdout, /unknown members: @verifier-1/);
  const m = JSON.parse(swarm(["members", "--swarm", id, "--json"], { HC_TERMINAL_ID: "" }).stdout);
  assert.equal(m.find((x) => x.name === "worker-1").reports_to, "coordinator");
});

test("an old swarm without a plan: plan --json derives edges from reports_to", () => {
  const id = newSwarm();
  assert.equal(swarm(["add", "w1", "--", "x"]).status, 0);
  const plan = JSON.parse(swarm(["plan", "--json"]).stdout);
  assert.deepEqual(plan.edges, [{ from: "w1", to: "coordinator", kind: "reports" }]);
});

test("an unaddressed report whose reports target is a role name or a retired member falls back to a live member of that role, else the coordinator", () => {
  assert.equal(swarm(["config", "set", "helper", "--json", JSON.stringify({ reports_to: "integrator", prompt: "help" })]).status, 0);
  const id = newSwarm();
  assert.equal(swarm(["add", "helper-1", "--role", "helper", "--", "x"]).status, 0);
  assert.equal(swarm(["add", "integrator-1", "--role", "integrator", "--", "merge"]).status, 0);
  assert.equal(swarm(["add", "w1", "--reports-to", "integrator-1", "--", "work"]).status, 0);
  planLive(id, ["helper-1", "integrator-1", "w1"]);
  fs.writeFileSync(log, "");
  let r = swarm(["post", "--swarm", id, "--as", "helper-1", "BLOCKED need a merge"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(hcLog().filter((a) => a[0] === "send").map((a) => a[1]), ["t3"], "the live integrator, by role");
  assert.deepEqual(posts(id).pop().to, ["integrator-1"]);
  planLive(id, ["helper-1", "w1"]);
  fs.writeFileSync(log, "");
  r = swarm(["post", "--swarm", id, "--as", "helper-1", "BLOCKED still"], { HC_TERMINAL_ID: "" });
  assert.deepEqual(hcLog().filter((a) => a[0] === "send").map((a) => a[1]), ["t1"], "no integrator left: the coordinator");
  fs.writeFileSync(log, "");
  r = swarm(["post", "--swarm", id, "--as", "w1", "DONE finished"], { HC_TERMINAL_ID: "" });
  assert.deepEqual(hcLog().filter((a) => a[0] === "send").map((a) => a[1]), ["t1"], "a retired reports target falls back to the coordinator");
  assert.deepEqual(posts(id).pop().to, ["coordinator"]);
});

test("plans refuse unknown harnesses at start and in templates; help lists the plan surface", () => {
  const bad = { members: [{ name: "w1", role: "worker", harness: "nope" }], edges: [] };
  let r = swarm(["start", "x", "--plan", JSON.stringify(bad), "--cwd", tmp, "--no-tab"], { HC_TERMINAL_ID: "" });
  assert.equal(r.status, 2); assert.match(r.stderr, /unknown harness "nope"/); assert.equal(swarmDirs().length, 0);
  r = swarm(["templates", "set", "t", "--json", JSON.stringify({ plan: bad })]);
  assert.equal(r.status, 2); assert.match(r.stderr, /unknown harness "nope"/);
  const help = swarm(["help"]).stdout;
  for (const w of ["--plan", "--reports-to", "swarm plan", "verified-by"]) assert.ok(help.includes(w), w);
});

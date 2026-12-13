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
  spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, SWARM_HOME: home, SWARM_HC: FAKE, FAKE_HC_LOG: log, FAKE_HC_STATE: state, HC_TERMINAL_ID: "t1", ...env } });
const swarmDirs = () => fs.readdirSync(home);
const readJson = (id) => JSON.parse(fs.readFileSync(path.join(home, id, "swarm.json"), "utf8"));
const board = (id) => fs.readFileSync(path.join(home, id, "board.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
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
  const p = board(id)[1];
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

test("add runs hc run with labels and posts assign", () => {
  const id = newSwarm();
  const r = swarm(["add", "parser", "--role", "worker", "--model", "opus", "--permission-mode", "acceptEdits", "--", "Own src/parse.js. Run npm test."]);
  assert.equal(r.status, 0, r.stderr);
  const run = hcLog().find((a) => a[0] === "run");
  assert.ok(run.includes("--bg") && run.includes("--outlive-parent"));
  assert.equal(run[run.indexOf("--name") + 1], "parser");
  assert.ok(run.includes(`swarm=${id}`) && run.includes("swarm.name=parser") && run.includes("swarm.role=worker") && run.includes("swarm.model=opus"));
  const dash = run.indexOf("--");
  assert.deepEqual(run.slice(dash + 1, dash + 7), ["claude", "--model", "opus", "--permission-mode", "acceptEdits", "--allowedTools"]);
  assert.deepEqual(run.slice(dash + 7, dash + 9), ["Bash(swarm:*)", "--"]);
  const first = run[run.length - 1];
  assert.ok(first.startsWith("# Swarm worker protocol"), first.slice(0, 40));
  assert.ok(first.endsWith("Own src/parse.js. Run npm test."));
  const p = board(id)[1];
  assert.equal(p.kind, "assign"); assert.deepEqual(p.to, ["parser"]); assert.deepEqual(p.delivered, ["parser"]);
  assert.match(r.stdout, /parser/);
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
    const p = board(id).at(-1);
    assert.deepEqual(p.to, ["coordinator"], text);
    assert.deepEqual(p.delivered, ["coordinator"], text);
  }
  const note = swarm(["post", "--as", "parser", "just a note"]);
  assert.equal(note.status, 0);
  assert.deepEqual(board(id).at(-1).to, []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBoard, groupMembers, filterPosts, colorFor, duration, splitMentions, firstNew } from "../mods/swarm/logic.js";

test("parseBoard folds delivery records into their post", () => {
  const r = parseBoard('{"seq":1,"at":1,"from":"a","to":["b","c"],"kind":"note","text":"x","undelivered":["b","c"]}\n{"kind":"delivery","for":1,"delivered":["b"]}\n');
  assert.equal(r.posts.length, 1);
  assert.deepEqual([r.posts[0].delivered, r.posts[0].undelivered], [["b"], ["c"]]);
});

test("parseBoard skips bad lines and sorts by time", () => {
  const r = parseBoard('{"seq":2,"at":20,"from":"b","to":[],"kind":"note","text":"y"}\n{"seq":1,"at":10,"from":"a","to":[],"kind":"note","text":"x"}\nnope\n');
  assert.deepEqual(r.posts.map((p) => p.seq), [1, 2]);
  assert.equal(r.bad, 1);
  assert.deepEqual(r.posts[0].undelivered, []);
});

test("groupMembers reads labels, status and retired, ignoring other swarms", () => {
  const ts = [
    { address: "t1", labels: { swarm: "s1", "swarm.name": "coordinator", "swarm.role": "coordinator" }, status: "working", status_ms: 5 },
    { address: "t2", labels: { swarm: "s1", "swarm.name": "parser", "swarm.role": "worker", "swarm.model": "opus" }, status: { state: "idle" } },
    { address: "t3", labels: { swarm: "s1", "swarm.name": "docs", "swarm.role": "worker" }, status: "blocked" },
    { address: "t4", labels: { swarm: "s1", "swarm.name": "mon", "swarm.role": "monitor" }, status: "error" },
    { address: "t9", labels: { swarm: "other", "swarm.name": "x", "swarm.role": "worker" }, status: "blocked" },
    { address: "t5", labels: { "swarm.name": "nolabel" }, status: "working" },
  ];
  const g = groupMembers(ts, [{ name: "old", address: "t0", role: "worker", at: 1 }], "s1");
  assert.deepEqual(g.active.map((m) => m.name), ["coordinator"]);
  assert.deepEqual(g.needs_you.map((m) => m.name), ["docs", "mon"]);
  assert.deepEqual(g.standing_by.map((m) => [m.name, m.model, m.status]), [["parser", "opus", "idle"]]);
  assert.deepEqual(g.retired.map((m) => [m.name, m.live]), [["old", false]]);
  assert.equal(g.active[0].since, 5);
});

test("filterPosts by member", () => {
  const posts = [{ from: "a", to: ["b"] }, { from: "c", to: ["all"] }, { from: "b", to: [] }, { from: "d", to: ["e"] }];
  assert.deepEqual(filterPosts(posts, "b").map((p) => p.from), ["a", "c", "b"]);
  assert.equal(filterPosts(posts, null).length, 4);
});

test("colorFor is stable and in range", () => {
  const pal = ["r", "g", "b"];
  assert.equal(colorFor("parser", pal), colorFor("parser", pal));
  assert.ok(pal.includes(colorFor("anything", pal)));
  assert.equal(colorFor("", pal), pal[0]);
});

test("duration", () => {
  assert.equal(duration(30_000), "<1m");
  assert.equal(duration(5 * 60_000), "5m");
  assert.equal(duration(2 * 3_600_000 + 60_000), "2h");
  assert.equal(duration(3 * 86_400_000), "3d");
});

test("splitMentions marks @names", () => {
  assert.deepEqual(splitMentions("hi @parser, see a@b.com and @all"), [
    { text: "hi ", mention: false }, { text: "@parser", mention: true }, { text: ", see a@b.com and ", mention: false }, { text: "@all", mention: true },
  ]);
  assert.deepEqual(splitMentions("plain"), [{ text: "plain", mention: false }]);
});

test("firstNew", () => {
  const posts = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
  assert.equal(firstNew(posts, 1), 1);
  assert.equal(firstNew(posts, 3), -1);
  assert.equal(firstNew(posts, 0), 0);
  assert.equal(firstNew([], 0), -1);
});

test("roleRows joins roles with harness install state", async () => {
  const { roleRows } = await import("../mods/swarm/logic.js");
  const rows = roleRows(
    [{ name: "coordinator", harness: "claude", model: "", source: "default" }, { name: "worker", harness: "codex", model: "gpt-5.4", source: "custom" }, { name: "x", harness: "ghost", model: "", source: "custom" }],
    [{ name: "claude", installed: true }, { name: "codex", installed: false }],
  );
  assert.deepEqual(rows.map((r) => [r.name, r.installed, r.known]), [["coordinator", true, true], ["worker", false, true], ["x", false, false]]);
});

test("groupMembers carries the harness label", async () => {
  const { groupMembers } = await import("../mods/swarm/logic.js");
  const g = groupMembers([{ address: "t2", labels: { swarm: "s", "swarm.name": "p", "swarm.role": "worker", "swarm.harness": "codex" }, status: "idle" }], [], "s");
  assert.equal(g.standing_by[0].harness, "codex");
  const h = groupMembers([{ address: "t3", labels: { swarm: "s", "swarm.name": "q", "swarm.role": "worker" }, status: "idle" }], [], "s");
  assert.equal(h.standing_by[0].harness, null);
});

test("swarmStatus: pill word, color key and the clock it counts from", async () => {
  const { swarmStatus } = await import("../mods/swarm/logic.js");
  const now = 1_000_000;
  assert.deepEqual(swarmStatus({ status: "live", created: now - 60_000 }, now), { word: "running", color: "working", since: 60_000 });
  assert.deepEqual(swarmStatus({ status: "paused", created: now - 5000 }, now), { word: "paused", color: "blocked", since: 5000 });
  assert.deepEqual(swarmStatus({ status: "stopped", created: 1, finished: now - 10 }, now), { word: "stopped", color: "blocked", since: 10 });
  assert.deepEqual(swarmStatus({ status: "done", created: 1, finished: now - 10 }, now).word, "done");
  assert.equal(swarmStatus({ status: "done", created: 1, finished: now - 10 }, now).color, "done");
  assert.equal(swarmStatus({ status: "failed", created: 1 }, now).color, "blocked");
});

test("approvalCards lists blocked members with their task", async () => {
  const { approvalCards } = await import("../mods/swarm/logic.js");
  const groups = { needs_you: [{ name: "w2", status: "blocked", task: "Wants to run make migrate" }, { name: "w3", status: "error", task: null }], active: [], standing_by: [], retired: [] };
  assert.deepEqual(approvalCards(groups), [{ name: "w2", text: "Wants to run make migrate", kind: "blocked" }, { name: "w3", text: "hit an error; open its pane", kind: "error" }]);
});

test("blockedTransitions reports members that just turned blocked", async () => {
  const { blockedTransitions } = await import("../mods/swarm/logic.js");
  assert.deepEqual(blockedTransitions({ w1: "working", w2: "working" }, { w1: "blocked", w2: "working", w3: "blocked" }), ["w1", "w3"]);
  assert.deepEqual(blockedTransitions({ w1: "blocked" }, { w1: "blocked" }), []);
  assert.deepEqual(blockedTransitions(null, { w1: "blocked" }), [], "first observation never toasts");
});

test("roster helpers", async () => {
  const { rosterFromTemplate, rosterArg } = await import("../mods/swarm/logic.js");
  const roles = [{ name: "worker", harness: "codex", model: "gpt" }, { name: "verifier", harness: "claude", model: "" }];
  const rows = rosterFromTemplate({ roster: [{ role: "worker", count: 2 }, { role: "verifier", count: 1 }] }, roles);
  assert.deepEqual(rows, [{ role: "worker", count: 2, harness: "codex", model: "gpt" }, { role: "verifier", count: 1, harness: "claude", model: "" }]);
  assert.equal(rosterArg(rows), "worker=2,verifier=1");
  assert.equal(rosterArg([{ role: "worker", count: 0 }]), "");
});

test("groupMembers reads the member's current task from the report or status message", async () => {
  const { groupMembers } = await import("../mods/swarm/logic.js");
  const ts = [
    { address: "t2", labels: { swarm: "s", "swarm.name": "a", "swarm.role": "worker" }, status: "blocked", report: { msg: "Wants to run make migrate" } },
    { address: "t3", labels: { swarm: "s", "swarm.name": "b", "swarm.role": "worker" }, status: { state: "working", msg: "writing README" } },
    { address: "t4", labels: { swarm: "s", "swarm.name": "c", "swarm.role": "worker" }, status: "idle" },
  ];
  const g = groupMembers(ts, [], "s");
  assert.equal(g.needs_you[0].task, "Wants to run make migrate");
  assert.equal(g.active[0].task, "writing README");
  assert.equal(g.standing_by[0].task, null);
});

test("nextCurrent follows a new swarm only when the shown one just finished", async () => {
  const { nextCurrent } = await import("../mods/swarm/logic.js");
  const swarms = [{ id: "n", status: "live", created: 3 }, { id: "f", status: "done", created: 2 }, { id: "o", status: "stopped", created: 1 }];
  assert.equal(nextCurrent({ current: "f", lastStatus: "live", pinned: null, swarms }), "n", "shown swarm went live→done: follow the newest active");
  assert.equal(nextCurrent({ current: "f", lastStatus: "done", pinned: null, swarms }), "f", "the person picked a finished swarm: stay");
  assert.equal(nextCurrent({ current: "f", lastStatus: "live", pinned: "f", swarms }), "f", "a pinned copy never moves");
  assert.equal(nextCurrent({ current: null, lastStatus: null, pinned: null, swarms }), "n", "nothing shown: newest active");
  assert.equal(nextCurrent({ current: "gone", lastStatus: "live", pinned: null, swarms }), "n", "a vanished swarm: newest active");
  assert.equal(nextCurrent({ current: null, lastStatus: null, pinned: null, swarms: [{ id: "o", status: "stopped", created: 1 }] }), "o", "no active: the newest of all");
});

import { roleRows, harnessChips } from "../mods/swarm/logic.js";

test("harnessChips: built-ins, then virtual ones, then the template default", () => {
  const chips = harnessChips([
    { name: "claude", installed: true, command: "claude" }, { name: "codex", installed: false, command: "codex" },
    { name: "claude-qwen", installed: true, virtual: true, base: "claude", host: "localhost:4000", main_model: "qwen3-coder-480b" },
  ]);
  assert.deepEqual(chips.map((c) => [c.name, c.label, c.virtual]), [
    ["claude", "claude", false], ["codex", "codex (not installed)", false],
    ["claude-qwen", "claude-qwen", true],
    ["default", "template default", false],
  ]);
  assert.match(chips[2].tooltip, /claude → localhost:4000 · qwen3-coder-480b/);
  assert.match(chips[3].tooltip, /default_harness/);
});

test("roleRows: a role on the template default is known; a role on a missing virtual harness is not", () => {
  const rows = roleRows([{ name: "worker", harness: "default" }, { name: "verifier", harness: "claude-kimi" }, { name: "monitor", harness: "claude-qwen" }], [{ name: "claude", installed: true }, { name: "claude-qwen", installed: true, virtual: true }]);
  assert.deepEqual(rows.map((r) => [r.name, r.known, r.installed]), [["worker", true, true], ["verifier", false, false], ["monitor", true, true]]);
});

import { branchLine, mergeable, branchColor } from "../mods/swarm/logic.js";

test("branchLine and mergeable summarise a member's branch state", () => {
  assert.equal(branchLine({ branch: "swarm/x/w1", ahead: 2, behind: 1, merged: false, dirty: false }), "w1 ↑2 ↓1 · not merged");
  assert.equal(branchLine({ branch: "swarm/x/w1", ahead: 0, behind: 0, merged: true, dirty: true }), "w1 ↑0 ↓0 · merged · uncommitted changes");
  assert.equal(branchLine({ branch: "swarm/x/w1", ahead: 0, behind: 0, merged: true, dirty: false, missing: true }), "w1 · branch missing");
  assert.equal(branchLine(null), null);
  assert.equal(mergeable({ ahead: 2, merged: false, missing: false }), true);
  assert.equal(mergeable({ ahead: 0, merged: true, missing: false }), false);
  assert.equal(mergeable({ ahead: 1, merged: false, missing: true }), false);
  assert.equal(mergeable(undefined), false);
  assert.deepEqual([branchColor({ merged: true, dirty: false }), branchColor({ merged: false, ahead: 1 }), branchColor({ merged: true, dirty: true })], ["done", "working", "blocked"]);
});

import { graphLayout, elbow, NODE_H } from "../mods/swarm/logic.js";

test("graphLayout hangs members under their reports_to parent, indented per depth; saved positions win", () => {
  const nodes = [{ name: "coordinator" }, { name: "w1", reports_to: "coordinator" }, { name: "v1", reports_to: "w1" }, { name: "w2", reports_to: "ghost" }];
  const { pos, edges } = graphLayout(nodes, { w2: { x: 500, y: 500 } });
  assert.deepEqual(pos.coordinator, { x: 32, y: 28 });
  assert.deepEqual(pos.w1, { x: 88, y: 28 + NODE_H + 18 });
  assert.deepEqual(pos.v1, { x: 144, y: 28 + 2 * (NODE_H + 18) });
  assert.deepEqual(pos.w2, { x: 500, y: 500 });
  assert.deepEqual(edges, [{ from: "coordinator", to: "w1" }, { from: "coordinator", to: "w2" }, { from: "w1", to: "v1" }]);
  const e = elbow(pos.coordinator, pos.w1);
  assert.deepEqual([e.left, e.top, e.width], [54, 28 + NODE_H, 88 - 54]);
  assert.equal(e.height, pos.w1.y + NODE_H / 2 - (28 + NODE_H));
  assert.equal(graphLayout([]).edges.length, 0);
});

import { nextName, withNode, withoutNode, setReports, toggleEdge, setMember, planFromRosterLite, planToGraph, edgeStyle, connector } from "../mods/swarm/logic.js";

test("plan edits: add, rename, connect, remove", () => {
  let p = { members: [], edges: [] };
  p = withNode(p, "worker"); p = withNode(p, "worker"); p = withNode(p, "verifier");
  assert.deepEqual(p.members.map((m) => m.name), ["worker-1", "worker-2", "verifier-1"]);
  assert.deepEqual(p.edges, [{ from: "worker-1", to: "coordinator", kind: "reports" }, { from: "worker-2", to: "coordinator", kind: "reports" }, { from: "verifier-1", to: "coordinator", kind: "reports" }]);
  assert.equal(nextName(p, "worker"), "worker-3");
  p = toggleEdge(p, "worker-1", "verifier-1", "verifies");
  assert.ok(p.edges.some((e) => e.from === "worker-1" && e.to === "verifier-1" && e.kind === "verifies"));
  p = toggleEdge(p, "worker-1", "verifier-1", "verifies");
  assert.ok(!p.edges.some((e) => e.kind === "verifies"));
  p = toggleEdge(p, "worker-1", "verifier-1", "verifies");
  p = setReports(p, "verifier-1", "worker-1");
  assert.deepEqual(p.edges.filter((e) => e.from === "verifier-1"), [{ from: "verifier-1", to: "worker-1", kind: "reports" }]);
  p = setMember(p, "worker-1", { name: "parser", harness: "claude-qwen", goal: "the parser" });
  assert.equal(p.members[0].name, "parser"); assert.equal(p.members[0].harness, "claude-qwen");
  assert.ok(p.edges.some((e) => e.from === "parser" && e.to === "verifier-1")); assert.ok(p.edges.some((e) => e.from === "verifier-1" && e.to === "parser" && e.kind === "reports"));
  p = withoutNode(p, "parser");
  assert.deepEqual(p.members.map((m) => m.name), ["worker-2", "verifier-1"]);
  assert.deepEqual(p.edges.filter((e) => e.from === "verifier-1"), [{ from: "verifier-1", to: "coordinator", kind: "reports" }], "a reports edge to a removed node falls back to the coordinator");
  assert.ok(!p.edges.some((e) => e.from === "parser" || e.to === "parser"));
  assert.equal(setMember(p, "worker-2", { name: "verifier-1" }).members[0].name, "worker-2", "a rename onto a taken name is ignored");
});

test("planFromRosterLite matches the CLI's wiring; planToGraph gives layout nodes and typed edges", () => {
  const p = planFromRosterLite([{ role: "worker", count: 2 }, { role: "verifier", count: 1 }, { role: "integrator", count: 1 }]);
  assert.equal(p.members.length, 4);
  assert.deepEqual(p.edges.filter((e) => e.from === "worker-1").map((e) => e.kind + ":" + e.to).sort(), ["merges:integrator-1", "reports:coordinator", "verifies:verifier-1"]);
  const g = planToGraph(p, [{ name: "worker-1", live: true, status: "working" }]);
  assert.deepEqual(g.nodes.map((n) => [n.name, n.reports_to, n.planned, n.status ?? null]), [["coordinator", null, false, null], ["worker-1", "coordinator", false, "working"], ["worker-2", "coordinator", true, null], ["verifier-1", "coordinator", true, null], ["integrator-1", "coordinator", true, null]]);
  assert.deepEqual(g.links.filter((e) => e.from === "worker-2").map((e) => e.kind), ["verifies", "merges"]);
  assert.deepEqual(edgeStyle("reports"), { color: "accent", label: "reports to" });
  assert.deepEqual(edgeStyle("verifies"), { color: "done", label: "verifies" });
  assert.deepEqual(edgeStyle("merges"), { color: "working", label: "merges" });
});

test("connector: an L from the source's right edge to the target's left edge", () => {
  const c = connector({ x: 0, y: 0 }, { x: 300, y: 200 }, 236, 92);
  assert.deepEqual(c, { left: 236, top: 46, width: 300 - 16 - 236, height: 200 + 46 - 46, down: true, side: "right", stubLeft: 284, stubTop: 246, stubWidth: 16 });
  const up = connector({ x: 300, y: 200 }, { x: 0, y: 0 }, 236, 92);
  assert.equal(up.down, false); assert.equal(up.top, 46); assert.equal(up.height, 200); assert.equal(up.side, "left");
  const same = connector({ x: 40, y: 0 }, { x: 60, y: 300 }, 236, 92);
  assert.deepEqual(same, { left: 276, top: 46, width: 60 + 236 + 26 - 276, height: 300, down: true, side: "right", stubLeft: 296, stubTop: 346, stubWidth: 26 });
});

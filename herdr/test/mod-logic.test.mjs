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

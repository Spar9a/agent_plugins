import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { mentions, kindOf, validName, slug, swarmId, parseBoard, recipients, memberState } = require("../bin/swarm.cjs");

test("mentions at word starts only", () => {
  assert.deepEqual(mentions('@parser and (@api-tests) "@docs" mail a@b.com /x@y'), ["parser", "api-tests", "docs"]);
  assert.deepEqual(mentions("@All @all"), ["all"]);
  assert.deepEqual(mentions("no mentions here"), []);
});

test("kindOf from first word", () => {
  assert.equal(kindOf("DONE auth module"), "done");
  assert.equal(kindOf("Blocked: need key"), "blocked");
  assert.equal(kindOf("hello DONE"), "note");
  assert.equal(kindOf("QUESTION @coordinator x"), "question");
  assert.equal(kindOf("CONTRACT login() changed"), "contract");
  assert.equal(kindOf("NEED @api the schema"), "need");
});

test("validName", () => {
  for (const n of ["parser", "api-tests", "fix_1", "a"]) assert.equal(validName(n), true, n);
  for (const n of ["All", "you", "coordinator", "1x", "", "a".repeat(33), "with space"]) assert.equal(validName(n), false, n);
});

test("slug and id", () => {
  assert.equal(slug("Add unit tests for date utils!!"), "add-unit-tests-for-date");
  assert.equal(swarmId("Date utils", new Date(2026, 11, 13, 9, 5, 7)), "20261213-090507-date-utils");
});

test("parseBoard skips bad lines", () => {
  const r = parseBoard('{"seq":1,"at":1,"from":"a","to":[],"kind":"note","text":"x"}\n{oops\n\n');
  assert.equal(r.posts.length, 1);
  assert.equal(r.bad, 1);
  assert.deepEqual(r.posts[0].delivered, []);
  assert.deepEqual(r.posts[0].undelivered, []);
});

test("recipients", () => {
  const m = [{ name: "coordinator", address: "t1", status: "idle" }, { name: "parser", address: "t2", status: "working" }];
  assert.deepEqual(recipients({ from: "parser", to: ["all"] }, m).deliver.map((x) => x.address), ["t1"]);
  const r = recipients({ from: "coordinator", to: ["parser", "ghost", "coordinator"] }, m);
  assert.deepEqual(r.deliver.map((x) => x.name), ["parser"]);
  assert.deepEqual(r.skip, ["ghost"]);
});

test("memberState", () => {
  assert.equal(memberState("working", true), "active");
  assert.equal(memberState("blocked", true), "needs_you");
  assert.equal(memberState("error", true), "needs_you");
  assert.equal(memberState("idle", true), "standing_by");
  assert.equal(memberState(undefined, true), "standing_by");
  assert.equal(memberState("done", false), "retired");
});

test("worker protocol names the worker and its tools", () => {
  const { protocolText } = require("../bin/swarm.cjs");
  const t = protocolText("worker", { name: "parser", title: "Date utils", id: "x" });
  assert.ok(t.startsWith("# Swarm worker protocol"));
  for (const must of ["@parser", "swarm post", "swarm board --mentions parser", "never acknowledge", "DONE", "BLOCKED", "QUESTION @coordinator", "CONTRACT", "NEED", "<hc from=", "do not start agents", "stop at the prompt"])
    assert.ok(t.toLowerCase().includes(must.toLowerCase()), `missing: ${must}`);
});

test("coordinator protocol covers the seven steps", () => {
  const { protocolText } = require("../bin/swarm.cjs");
  const t = protocolText("coordinator", { title: "Date utils", id: "x" });
  for (const must of ["swarm new", "swarm open", "swarm add", "verifier", "hc wait --children any", "never hc send --force", "swarm done", "swarm retire", "does no technical work"])
    assert.ok(t.toLowerCase().includes(must.toLowerCase()), `missing: ${must}`);
});

test("protocols are harness-neutral and know about swarm start", () => {
  const { protocolText } = require("../bin/swarm.cjs");
  const c = protocolText("coordinator", { title: "T", id: "x" });
  assert.ok(!/claude/i.test(c), "coordinator mentions Claude");
  assert.ok(/already exists|do not run swarm new/i.test(c), "coordinator must skip swarm new when the swarm exists");
  assert.ok(/swarm config/i.test(c), "coordinator should know roles come from swarm config");
  const w = protocolText("worker", { name: "p", title: "T", id: "x" });
  assert.ok(!/claude/i.test(w), "worker mentions Claude");
});

test("coordinator protocol explains rosters", () => {
  const { protocolText } = require("../bin/swarm.cjs");
  const c = protocolText("coordinator", { title: "T", id: "x" });
  assert.ok(/Roster/.test(c) && /exactly those members/i.test(c), "coordinator must follow a given roster");
});

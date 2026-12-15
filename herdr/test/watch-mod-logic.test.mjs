import { test } from "node:test";
import assert from "node:assert/strict";
import { runBadge, sortRuns, runActions, newlyNeeding, ruleSub } from "../mods/watch/logic.js";

const result = { summary: "s", comments: [], questions: [] };
const item = { url: "u", reviewable: true };

test("runs are ordered by what the person has to do", () => {
  const runs = [{ id: "a", status: "posted", started_at: 9 }, { id: "b", status: "working", started_at: 1 }, { id: "c", status: "needs-you", started_at: 1 }, { id: "d", status: "pending", started_at: 2 }];
  assert.deepEqual(sortRuns(runs).map((r) => r.id), ["c", "d", "b", "a"]);
});

test("an agent stuck on a permission prompt shows as needs approval", () => {
  assert.equal(runBadge({ status: "working", agent: "blocked" }).text, "needs approval");
  assert.equal(runBadge({ status: "working", agent: "working" }).text, "working");
});

test("a pending review can be submitted; a kept result can be posted; questions cannot", () => {
  const ids = (r) => runActions(r).map((a) => a[0]);
  assert.deepEqual(ids({ status: "pending", outcome: result, item, posted: { id: 1 } }), ["post", "link", "dismiss"]);
  assert.deepEqual(ids({ status: "ready", outcome: result, item, agent: "idle" }), ["open", "post", "pending", "link", "dismiss"]);
  assert.deepEqual(ids({ status: "needs-you", outcome: { ...result, questions: ["q"] }, item, agent: "idle" }), ["open", "link", "dismiss"]);
  assert.deepEqual(ids({ status: "posted", outcome: result, item }), ["link"]);
});

test("a toast only for a run that just began to need the person", () => {
  const prev = [{ id: "a", status: "working" }, { id: "b", status: "needs-you" }];
  assert.deepEqual(newlyNeeding(prev, [{ id: "a", status: "needs-you" }, { id: "b", status: "needs-you" }, { id: "c", status: "needs-you" }]).map((r) => r.id), ["a"]);
});

test("a rule's line shows its error before its schedule", () => {
  assert.match(ruleSub({ connection: "github", every: "5m", post: "pending", matches: 2, last_poll: 0 }, 0), /not polled yet/);
  assert.equal(ruleSub({ last_error: "gh: HTTP 401" }, 0), "last poll failed: gh: HTTP 401");
});

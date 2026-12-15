import { test } from "node:test";
import assert from "node:assert/strict";
import { formatUsd, formatTokens, formatPercent, plural, periodLabel, view, rankProviders, rankModels, niceMax, chartBars, costTypeSegments, fade, inkColor, remainingPercent, elapsedShare, paceOf, formatDuration, resetsIn, ago, mergeSummaries, modelView, priceRows, priceChange, PROVIDER_ORDER } from "../mods/usage/logic.js";

test("formatUsd groups thousands and never shows a small cost as zero", () => {
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(1234.5), "$1,234.50");
  assert.equal(formatUsd(3878.956), "$3,878.96");
});

test("formatTokens picks the unit after rounding and keeps whole hundreds", () => {
  assert.equal(formatTokens(999), "999");
  assert.equal(formatTokens(1234), "1.23K");
  assert.equal(formatTokens(23400), "23.4K");
  assert.equal(formatTokens(999999), "1M");
  assert.equal(formatTokens(500e6), "500M");
  assert.equal(formatTokens(250e6), "250M");
  assert.equal(formatTokens(4.11e6), "4.11M");
  assert.equal(formatTokens(2e9), "2B");
});

test("formatPercent keeps tiny and near-whole shares honest", () => {
  assert.equal(formatPercent(0), "0.0%");
  assert.equal(formatPercent(0.0004), "<0.1%");
  assert.equal(formatPercent(0.9995), ">99.9%");
  assert.equal(formatPercent(0.578), "57.8%");
  assert.equal(formatPercent(1), "100.0%");
});

test("plural and periodLabel", () => {
  assert.equal(plural(1, "session"), "1 session");
  assert.equal(plural(1200, "session"), "1,200 sessions");
  assert.equal(periodLabel("2026-12-03"), "Dec 3");
  const hour = new Date(2026, 11, 13, 14).toISOString();
  assert.equal(periodLabel(hour), "14:00");
});

const stats = (o) => ({ costUsd: 0, totalTokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, records: 0, unpricedRecords: 0, cacheSavingsUsd: 0, categoryCost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 }, speedCost: { standard: 0, fast: 0, ultrafast: 0, premium: 0 }, ...o });
const summary = {
  providers: [
    { provider: "claude", sessions: 3, ...stats({ costUsd: 30, totalTokens: 300, records: 6, categoryCost: { input: 10, cacheRead: 5, cacheWrite: 5, output: 10, unsplit: 0 } }) },
    { provider: "codex", sessions: 1, ...stats({ costUsd: 10, totalTokens: 700, records: 4, unpricedRecords: 2 }) },
  ],
  models: [
    { provider: "claude", model: "a", ...stats({ costUsd: 30, totalTokens: 300, records: 6 }) },
    { provider: "codex", model: "b", ...stats({ costUsd: 10, totalTokens: 600, records: 2 }) },
    { provider: "codex", model: "c", ...stats({ costUsd: 0, totalTokens: 100, records: 2, unpricedRecords: 2 }) },
  ],
  periods: [
    { key: "2026-12-01", byProvider: { claude: { costUsd: 30, totalTokens: 300 } } },
    { key: "2026-12-02", byProvider: { codex: { costUsd: 10, totalTokens: 700 } } },
  ],
};

test("view totals providers and computes shares", () => {
  const v = view(summary);
  assert.equal(v.costUsd, 40);
  assert.equal(v.totalTokens, 1000);
  assert.equal(v.sessions, 4);
  assert.equal(v.unpricedShare, 0.2);
  assert.equal(v.categoryCost.input, 10);
  assert.deepEqual(v.providers.map((p) => [p.provider, p.costShare, p.tokenShare]), [["claude", 0.75, 0.3], ["codex", 0.25, 0.7]]);
  assert.equal(v.models[2].costUnknown, true);
  assert.equal(v.models[0].costUnknown, false);
  assert.deepEqual(v.periods.map((p) => p.costUsd), [30, 10]);
});

test("view drops hidden providers everywhere", () => {
  const v = view(summary, ["codex"]);
  assert.equal(v.costUsd, 30);
  assert.equal(v.sessions, 3);
  assert.deepEqual(v.models.map((m) => m.model), ["a"]);
  assert.deepEqual(v.periods.map((p) => p.key), ["2026-12-01"]);
  assert.equal(v.providers[0].costShare, 1);
  assert.equal(view(null).costUsd, 0);
});

test("ranking follows the metric", () => {
  const v = view(summary);
  assert.deepEqual(rankProviders(v.providers, "cost").map((p) => p.provider), ["claude", "codex"]);
  assert.deepEqual(rankProviders(v.providers, "tokens").map((p) => p.provider), ["codex", "claude"]);
  assert.deepEqual(rankModels(v.models, "tokens").map((m) => m.model), ["b", "a", "c"]);
  assert.deepEqual(rankModels(v.models, "cost").map((m) => m.model), ["a", "b", "c"]);
});

test("niceMax and chartBars", () => {
  assert.equal(niceMax(0), 1);
  assert.equal(niceMax(149), 200);
  assert.equal(niceMax(210), 250);
  assert.equal(niceMax(450e6), 500e6);
  assert.equal(niceMax(100), 100);
  const { max, bars } = chartBars(view(summary).periods, ["2026-11-30", "2026-12-01", "2026-12-02"], "cost", ["claude", "codex"]);
  assert.equal(max, 50);
  assert.deepEqual(bars.map((b) => b.total), [0, 30, 10]);
  assert.deepEqual(bars[1].parts, [{ provider: "claude", value: 30 }]);
});

test("cost segments hide a rounding-size remainder", () => {
  assert.equal(costTypeSegments({ input: 1, cacheRead: 1, cacheWrite: 1, output: 1, unsplit: 0.001 })[4].value, 0);
  assert.equal(costTypeSegments({ input: 1, cacheRead: 1, cacheWrite: 1, output: 1, unsplit: 2 })[4].value, 2);
});

test("fade multiplies a color's own alpha", () => {
  assert.equal(fade("#ffffff", 0.5), "#ffffff80");
  assert.equal(fade("#ffffff18", 0.5), "#ffffff0c");
  assert.equal(fade("#fff", 0), "#ffffff00");
  assert.equal(inkColor("#102030", 100), "#102030ff");
});

test("limit windows: remaining, pace and reset text", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const week = { usedPercent: 60, windowDurationMins: 10080, resetsAt: "2026-12-16T12:00:00Z" };
  assert.equal(remainingPercent(week), 40);
  assert.equal(elapsedShare(week, now), 0.5);
  assert.equal(paceOf(week, now), "ahead");
  assert.equal(paceOf({ ...week, usedPercent: 52 }, now), "on");
  assert.equal(paceOf({ ...week, usedPercent: 3 }, now), "under");
  assert.equal(paceOf({ usedPercent: 3 }, now), null);
  assert.equal(resetsIn(week, now), "resets in 3d 12h");
  assert.equal(resetsIn({ usedPercent: 1 }, now), null);
  assert.equal(resetsIn({ ...week, resetsAt: "2026-12-12T00:00:00Z" }, now), "resets now");
  assert.equal(formatDuration(45 * 60000), "45m");
  assert.equal(formatDuration(200 * 60000), "3h 20m");
  assert.equal(formatDuration(6 * 86400000), "6d");
  assert.equal(ago("2026-12-12T23:59:30Z", now), "just now");
  assert.equal(ago("2026-12-12T22:00:00Z", now), "2h ago");
  assert.equal(ago(null, now), null);
});

test("mergeSummaries adds machines together and labels their notes", () => {
  const other = { ...summary, sources: [{ provider: "claude", message: "Could not read 1 transcript." }], accessRequests: [{ provider: "cursor", label: "Cursor" }],
    periods: [{ key: "2026-12-02", byProvider: { claude: { costUsd: 5, totalTokens: 50 } }, byModel: { "claude:a": { costUsd: 5, totalTokens: 50 } } }] };
  assert.equal(mergeSummaries([{ summary: null }]), null);
  assert.equal(mergeSummaries([{ summary }]), summary);
  const m = mergeSummaries([{ summary, label: "This computer", env: null }, { summary: other, label: "vps", env: "vps" }, { summary: undefined, label: "down", env: "down" }]);
  const v = view(m);
  assert.equal(v.costUsd, 80);
  assert.equal(v.sessions, 8);
  assert.equal(v.categoryCost.input, 20);
  assert.deepEqual(m.providers.map((p) => p.provider), PROVIDER_ORDER.filter((p) => p === "codex" || p === "claude"));
  assert.equal(m.models.find((x) => x.model === "a").costUsd, 60);
  assert.deepEqual(m.periods.map((p) => p.key), ["2026-12-01", "2026-12-02"]);
  assert.equal(m.periods[1].byProvider.claude.costUsd, 5);
  assert.equal(m.periods[1].byProvider.codex.costUsd, 10);
  assert.equal(m.sources[0].message, "vps: Could not read 1 transcript.");
  assert.deepEqual(m.accessRequests, [{ provider: "cursor", label: "Cursor", env: "vps", envLabel: "vps" }]);
});

test("modelView gives one model's figures and its own periods", () => {
  const s = { ...summary, models: [{ provider: "claude", model: "a", ...stats({ costUsd: 30, totalTokens: 300, records: 6, uncachedInputTokens: 50, cachedInputTokens: 150, outputTokens: 100, unpricedTokens: 100 }) }, summary.models[2]],
    periods: [{ key: "2026-12-01", byProvider: { claude: { costUsd: 30, totalTokens: 300 } }, byModel: { "claude:a": { costUsd: 30, totalTokens: 300 } } }, { key: "2026-12-02", byProvider: {}, byModel: { "codex:c": { costUsd: 0, totalTokens: 100 } } }] };
  const m = modelView(s, "claude:a");
  assert.equal(m.cacheHit, 0.75);
  assert.equal(m.perMillion, (30 / 200) * 1e6);
  assert.equal(m.costShare, 0.75);
  assert.deepEqual(m.periods.map((p) => [p.key, p.byProvider.claude.costUsd]), [["2026-12-01", 30]]);
  const c = modelView(s, "codex:c");
  assert.deepEqual([c.costUnknown, c.perMillion, c.cacheHit], [true, null, null]);
  assert.equal(modelView(s, "nope:x"), null);
});

test("priceRows lists custom prices first, then usage with unpriced models on top", () => {
  const rows = priceRows({ mine: { input: 1, output: 2 }, alias: { mapTo: "mine" } }, [{ model: "big", totalTokens: 9, unpricedTokens: 0 }, { model: "odd", totalTokens: 1, unpricedTokens: 1 }, { model: "Mine", totalTokens: 5 }]);
  assert.deepEqual(rows.map((r) => [r.model, r.custom, Boolean(r.unpriced)]), [["mine", true, false], ["alias", true, false], ["odd", false, true], ["big", false, false]]);
  assert.deepEqual([rows[0].input, rows[0].cacheRead, rows[1].mapTo], [1, "", "mine"]);
});

test("priceChange turns an edited row into a CLI call, or says why not", () => {
  const blank = { model: "m", mapTo: "", input: "", output: "", cacheRead: "", cacheWrite: "", custom: false };
  const own = { ...blank, input: 3, output: 15, custom: true };
  assert.equal(priceChange(blank, blank), null);
  assert.equal(priceChange(own, { ...own, input: "3", output: "15" }), null);
  assert.deepEqual(priceChange(blank, { ...blank, input: " 3 ", output: "15", cacheRead: "0,3" }), { set: "m", flags: ["--input", "3", "--output", "15", "--cache-read", "0,3"] });
  assert.deepEqual(priceChange(blank, { ...blank, mapTo: "other" }), { set: "m", flags: ["--map-to", "other"] });
  assert.deepEqual(priceChange(own, { ...blank }), { rm: "m" });
  assert.match(priceChange(blank, { ...blank, input: "3" }).error, /both an input and an output/);
  assert.match(priceChange(blank, { ...blank, input: "x", output: "1" }).error, /numbers/);
  assert.match(priceChange(blank, { ...blank, cacheRead: "1" }).error, /cache prices need/);
  assert.match(priceChange(blank, { ...blank, mapTo: "M" }).error, /cannot map to itself/);
  assert.match(priceChange(null, { ...blank, model: "", input: "1", output: "1" }).error, /Enter a model ID/);
  assert.equal(priceChange(null, { ...blank, model: "" }), null);
  assert.deepEqual(priceChange(null, { ...blank, model: "new", input: "1", output: "2" }), { set: "new", flags: ["--input", "1", "--output", "2"] });
});

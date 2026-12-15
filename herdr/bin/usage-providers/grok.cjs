"use strict";
// Grok CLI usage, after t3code's grokTranscriptUsage.ts: `turn_completed` updates in
// $GROK_HOME/sessions/**/updates.jsonl (default ~/.grok), one record per model of a turn.

const fs = require("fs");
const path = require("path");

const provider = "grok";
const label = "Grok Build (legacy ACP)";
const TICKS_PER_USD = 1e10;

const obj = (v) => (typeof v === "object" && v !== null ? v : null);
const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const fin = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const usd = (ticks) => (ticks === null || ticks < 0 ? null : ticks / TICKS_PER_USD);

function totals(raw) {
  const u = obj(raw);
  if (!u) return null;
  const cacheRead = tok(u.cachedReadTokens), cacheWrite = tok(u.cacheCreationTokens), output = tok(u.outputTokens);
  // Grok's inputTokens includes the cached part; reasoningTokens is already inside outputTokens.
  const input = Math.max(0, tok(u.inputTokens) - cacheRead - cacheWrite);
  return { input, cacheRead, cacheWrite, output, sum: input + cacheRead + cacheWrite + output, ticks: fin(u.costUsdTicks) };
}

/** One updates.jsonl line -> its usage records (empty unless it is a turn_completed with usage). */
function parseGrokLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { return []; }
  const params = obj(obj(o) && o.params);
  const update = obj(params && params.update);
  if (!update || update.sessionUpdate !== "turn_completed") return [];
  const top = totals(update.usage);
  if (!top) return [];

  let ts = fin(obj(params._meta) && params._meta.agentTimestampMs);
  if (ts === null) {
    const t = fin(o.timestamp);
    if (t !== null) ts = t > 1e12 ? t : t * 1000; // seconds in older logs
  }
  if (ts === null) return [];

  const session = typeof params.sessionId === "string" ? params.sessionId : "";
  // Prompt ids restart with each Grok process, so the timestamp is part of the key.
  const promptId = typeof update.prompt_id === "string" ? update.prompt_id : null;
  const record = (model, t, reportedCostUsd) => ({
    provider, ts, model, session, speed: "standard",
    key: promptId === null ? null : `${session}:${promptId}:${ts}:${model}`,
    input: t.input, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, output: t.output, cacheWrite1h: 0,
    reportedCostUsd,
  });

  const listed = Object.entries(obj(update.usage.modelUsage) ?? {}).map(([model, raw]) => [model, model ? totals(raw) : null]).filter(([, t]) => t);
  if (listed.length === 0) return top.sum === 0 ? [] : [record("grok", top, usd(top.ticks))];
  const models = listed.filter(([, t]) => t.sum > 0);

  // The turn's cost not claimed by a model with its own ticks is shared out by tokens.
  const topCost = usd(top.ticks);
  let claimed = 0, unpricedTokens = 0;
  for (const [, t] of models) {
    if (t.ticks !== null) claimed += usd(t.ticks) ?? 0;
    else unpricedTokens += t.sum;
  }
  const remaining = topCost === null ? null : Math.max(0, topCost - claimed);
  return models.map(([model, t]) => {
    let cost = usd(t.ticks);
    if (cost === null && remaining !== null && unpricedTokens > 0) cost = remaining * (t.sum / unpricedTokens);
    return record(model, t, cost);
  });
}

const expandHome = (p, home) => (p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p);

function sessionsDir({ home, env = {} }) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "GROK_HOME");
  const custom = key && typeof env[key] === "string" ? env[key].trim() : "";
  return path.resolve(expandHome(custom || path.join(home, ".grok"), home), "sessions");
}

function listFiles(root, name, sinceMs) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === name) {
        try { if (fs.statSync(p).mtimeMs >= sinceMs) files.push(p); } catch { /* gone between readdir and stat */ }
      }
    }
  };
  walk(root);
  return files;
}

function scan({ sinceMs = 0, home, env = process.env } = {}) {
  const dir = sessionsDir({ home, env });
  const source = { provider, dir, status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  if (!fs.existsSync(dir)) return { records: [], source: { ...source, status: "missing" } };
  const seen = new Set();
  const records = [];
  for (const file of listFiles(dir, "updates.jsonl", sinceMs)) {
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) {
      source.failedFiles++;
      source.status = "partial";
      source.message = `Could not read ${source.failedFiles} transcript${source.failedFiles === 1 ? "" : "s"} (${e.code ?? e.message}).`;
      continue;
    }
    source.scannedFiles++;
    for (const line of text.split("\n")) {
      if (!line.includes('"turn_completed"')) continue;
      for (const r of parseGrokLine(line)) {
        if (r.ts < sinceMs || (r.key !== null && seen.has(r.key))) continue;
        if (r.key !== null) seen.add(r.key);
        records.push(r);
      }
    }
  }
  return { records, source };
}

module.exports = { provider, label, scan, parseGrokLine, sessionsDir, TICKS_PER_USD };

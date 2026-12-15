#!/usr/bin/env node
// herdr-usage: what your coding agents cost. Reads Claude Code and Codex transcripts, prices
// them with LiteLLM's public table, and asks each CLI for its subscription limits.
// One file, CommonJS, no dependencies. Installed as ~/.local/bin/herdr-usage.
// The method follows t3code's Usage page (github.com/pingdotgg/t3code, apps/server/src/usage).
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");
const { spawn } = require("child_process");
const crypto = require("crypto");

const HOUR = 3600000;
const DAY = 24 * HOUR;
const WINDOW_DAYS = [1, 7, 30, 90];
// t3code's order. claude and codex are read here; the rest live in usage-providers/.
const PROVIDERS = ["codex", "claude", "grok", "cursor", "opencode", "antigravity", "pi", "muse"];
const LABELS = { codex: "Codex", claude: "Claude Code" };
const PRICES_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const PRICES_MAX_AGE = DAY;
const CACHE_VERSION = 1;

// ------------------------------------------------------------------ pricing

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Input/output/cache rates of one LiteLLM entry for a key suffix, or null without both base rates. */
function readTokenRates(entry, suffix, standard, outputFallback) {
  const input = num(entry[`input_cost_per_token${suffix}`]);
  const output = num(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const cache = (name, field, fallback = input) =>
    num(entry[`${name}${suffix}`]) ?? (standard && standard.input > 0 ? (standard[field] / standard.input) * input : fallback);
  const cacheWrite = cache("cache_creation_input_token_cost", "cacheWrite");
  return {
    input,
    output,
    cacheRead: cache("cache_read_input_token_cost", "cacheRead"),
    cacheWrite,
    cacheWrite1h: cache("cache_creation_input_token_cost_above_1hr", "cacheWrite1h", cacheWrite),
  };
}

const scaleRates = (r, k) => ({ input: r.input * k, output: r.output * k, cacheRead: r.cacheRead * k, cacheWrite: r.cacheWrite * k, cacheWrite1h: r.cacheWrite1h * k });

function readSpeedRates(entry, standard, suffix = "") {
  const k = num(entry.provider_specific_entry && entry.provider_specific_entry.fast);
  return {
    ...standard,
    fast: k !== null && k > 0 ? scaleRates(standard, k) : readTokenRates(entry, `${suffix}_priority`, standard),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

function readContextTiers(entry, base) {
  const thresholds = new Set();
  for (const key of Object.keys(entry)) {
    const m = /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/.exec(key);
    if (m) thresholds.add(m[1]);
  }
  return [...thresholds]
    .map((t) => {
      const suffix = `_above_${t}k_tokens`;
      const standard = readTokenRates(entry, suffix, base, base.output) ?? base;
      return { thresholdTokens: Number(t) * 1000, rate: readSpeedRates(entry, standard, suffix) };
    })
    .sort((a, b) => b.thresholdTokens - a.thresholdTokens);
}

const FIRST_PARTY = new Set(["anthropic", "deepseek", "gemini", "meta", "mistral", "openai", "xai"]);
const UNPRICEABLE = new Set(["<synthetic>", "synthetic", "opus", "sonnet", "haiku", "fable"]);
const sameBase = (a, b) => a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;

/** LiteLLM's price document -> Map(model -> rate). Bare names alias their first-party entry. */
function parseRateTable(doc) {
  const table = new Map();
  if (typeof doc !== "object" || doc === null) return table;
  for (const [name, entry] of Object.entries(doc)) {
    if (typeof entry !== "object" || entry === null) continue;
    const standard = readTokenRates(entry, "");
    const key = name.trim().toLowerCase();
    if (standard === null || !key) continue;
    table.set(key, { ...readSpeedRates(entry, standard), tiers: readContextTiers(entry, standard) });
  }
  const aliases = new Map();
  for (const [key, rate] of table) {
    const slash = key.lastIndexOf("/");
    const alias = slash === -1 ? (key.startsWith("anthropic.") ? key.slice(10) : key) : key.slice(slash + 1);
    if (!alias || alias === key || table.has(alias)) continue;
    const firstParty = slash !== -1 && FIRST_PARTY.has(key.slice(0, key.indexOf("/")));
    const held = aliases.get(alias);
    if (!held || (firstParty && !held.firstParty)) aliases.set(alias, { rate, firstParty });
    else if (held.rate && firstParty === held.firstParty && !sameBase(held.rate, rate)) aliases.set(alias, { rate: null, firstParty });
  }
  for (const [alias, { rate }] of aliases) if (rate) table.set(alias, rate);
  return table;
}

/** { model: { mapTo } } entries: usage of a model counts as the model it maps to. */
function aliasMap(overrides) {
  const map = new Map();
  for (const [model, p] of Object.entries(overrides ?? {})) {
    if (typeof p?.mapTo === "string" && p.mapTo.trim() && p.mapTo.trim() !== model.trim()) map.set(model.trim().toLowerCase(), p.mapTo.trim());
  }
  return map;
}

/** { model: { input, output, cacheRead?, cacheWrite? } } in USD per million tokens -> rate table. */
function overrideTable(overrides) {
  const table = new Map();
  for (const [model, p] of Object.entries(overrides ?? {})) {
    if (num(p?.input) === null || num(p?.output) === null || p.input < 0 || p.output < 0) continue;
    const cacheWrite = (num(p.cacheWrite) ?? p.input) / 1e6;
    table.set(model.trim().toLowerCase(), { input: p.input / 1e6, output: p.output / 1e6, cacheRead: (num(p.cacheRead) ?? p.input) / 1e6, cacheWrite, cacheWrite1h: cacheWrite, fast: null, ultrafast: null, tiers: [] });
  }
  return table;
}

function lookupRate(table, model) {
  let key = String(model ?? "").trim().toLowerCase();
  const bracket = key.indexOf("[");
  if (bracket !== -1) key = key.slice(0, bracket);
  const bare = key.slice(key.lastIndexOf("/") + 1);
  if (!bare || UNPRICEABLE.has(bare)) return null;
  return table.get(key) ?? table.get(bare) ?? null;
}

function ratesAt(rate, speed, rec) {
  const prompt = rec.input + rec.cacheRead + rec.cacheWrite;
  const tier = rate.tiers.find((t) => prompt > t.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

function categories(rec, r) {
  const oneHour = Math.min(rec.cacheWrite1h ?? 0, rec.cacheWrite);
  return {
    input: rec.input * r.input,
    cacheRead: rec.cacheRead * r.cacheRead,
    cacheWrite: (rec.cacheWrite - oneHour) * r.cacheWrite + oneHour * r.cacheWrite1h,
    output: rec.output * r.output,
  };
}
const sumCat = (c) => c.input + c.cacheRead + c.cacheWrite + c.output;

/** One record's cost: a provider-reported figure wins, else list price; no rate means unpriced. */
function priceRecord(table, rec, overrides) {
  const override = overrides ? lookupRate(overrides, rec.model) : null;
  const reported = !override && num(rec.reportedCostUsd) !== null ? rec.reportedCostUsd : null;
  const rate = override ?? (rec.rateModel ? lookupRate(table, rec.rateModel) : null) ?? lookupRate(table, rec.model);
  const flat = (costUsd, source, savings) => ({ costUsd, source, category: null, premiumUsd: 0, savingsUsd: savings });
  if (!rate) return reported === null ? flat(0, "unpriced", 0) : flat(reported, "providerReported", 0);
  const r = ratesAt(rate, rec.speed, rec);
  const savings = rec.cacheRead * (r.input - r.cacheRead);
  const list = categories(rec, r);
  const listUsd = sumCat(list);
  if (reported !== null && listUsd <= 0) return flat(reported, "providerReported", savings);
  const premium = rec.speed === "standard" ? 0 : listUsd - sumCat(categories(rec, ratesAt(rate, "standard", rec)));
  const k = reported === null ? 1 : reported / listUsd;
  return {
    costUsd: reported ?? listUsd,
    source: reported === null ? "modelPriced" : "providerReported",
    category: { input: list.input * k, cacheRead: list.cacheRead * k, cacheWrite: list.cacheWrite * k, output: list.output * k },
    premiumUsd: premium * k,
    savingsUsd: savings,
  };
}

// ------------------------------------------------------------------ transcripts

const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const stamp = (v) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? null : t; };

/** Claude Code: one assistant line -> its usage records (the executor, plus advisor calls). */
function parseClaudeLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { return []; }
  if (!o || o.type !== "assistant" || !o.message || typeof o.message.usage !== "object" || o.message.usage === null) return [];
  const u = o.message.usage;
  const ts = stamp(o.timestamp);
  const model = typeof o.message.model === "string" ? o.message.model : "";
  if (ts === null || !model || model === "<synthetic>") return [];
  const id = typeof o.message.id === "string" ? o.message.id : null;
  const req = typeof o.requestId === "string" ? o.requestId : null;
  const key = id === null && req === null ? null : `${id ?? ""}:${req ?? ""}`;
  const speed = u.speed === "fast" ? "fast" : "standard";
  const session = typeof o.sessionId === "string" ? o.sessionId : "";
  const one = (src, m, k, cost) => ({
    provider: "claude", ts, model: m, session, speed, key: k,
    input: tok(src.input_tokens), cacheRead: tok(src.cache_read_input_tokens), cacheWrite: tok(src.cache_creation_input_tokens), output: tok(src.output_tokens),
    cacheWrite1h: tok(src.cache_creation && src.cache_creation.ephemeral_1h_input_tokens),
    reportedCostUsd: cost,
  });
  const out = [one(u, model, key, num(o.costUSD))];
  (Array.isArray(u.iterations) ? u.iterations : []).forEach((it, i) => {
    if (!it || it.type !== "advisor_message" || typeof it.model !== "string" || !it.model || it.model === "<synthetic>") return;
    out.push(one(it, it.model, key === null ? null : `${key}:advisor:${i}`, null));
  });
  return out;
}

const CODEX_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"];

function codexUsage(v) {
  if (typeof v !== "object" || v === null || typeof v.input_tokens !== "number" || typeof v.output_tokens !== "number") return null;
  const u = {
    input_tokens: v.input_tokens, cached_input_tokens: v.cached_input_tokens ?? 0, cache_write_input_tokens: v.cache_write_input_tokens ?? 0,
    output_tokens: v.output_tokens, reasoning_output_tokens: v.reasoning_output_tokens ?? 0, total_tokens: v.total_tokens ?? v.input_tokens + v.output_tokens,
  };
  for (const f of CODEX_FIELDS) if (!Number.isInteger(u[f]) || u[f] < 0) return null;
  if (u.cached_input_tokens + u.cache_write_input_tokens > u.input_tokens) return null;
  return u;
}

const codexState = () => ({ model: "", speed: "standard", session: "", sawMeta: false, ledger: false, lastSig: null, lastTotal: null, forkCopy: false, forkAt: 0 });
const codexSpeed = (tier) => (tier === "priority" || tier === "fast" ? "fast" : tier === "ultrafast" ? "ultrafast" : "standard");

/** A fork restamps its parent's history in a burst; that usage was billed in the parent. */
function codexForkCopy(state, ts) {
  if (!state.forkCopy) return false;
  if (ts - state.forkAt < 1000) { state.forkAt = ts; return true; }
  state.forkCopy = false;
  state.lastSig = null;
  return false;
}

/** Codex: token counts carry no model, so it is carried from the last turn_context. A reduced port:
 *  identified request records win; else each new last_token_usage is one request. */
function parseCodexLine(line, state) {
  let o;
  try { o = JSON.parse(line); } catch { return []; }
  const p = o && o.payload;
  if (typeof p !== "object" || p === null) return [];
  if (o.type === "session_meta") {
    if (state.sawMeta) return [];
    state.sawMeta = true;
    const id = p.id ?? p.session_id;
    if (typeof id === "string") state.session = id;
    const ts = stamp(o.timestamp);
    const forked = typeof p.forked_from_id === "string" || typeof p.source?.subagent?.thread_spawn?.parent_thread_id === "string";
    if (ts !== null && forked) { state.forkCopy = true; state.forkAt = ts; }
    return [];
  }
  if (o.type === "turn_context") {
    state.ledger = false;
    if (typeof p.model === "string") state.model = p.model;
    return [];
  }
  const record = (u, ts, key) => ({
    provider: "codex", ts, model: state.model, session: state.session, speed: state.speed, key,
    input: u.input_tokens - u.cached_input_tokens - u.cache_write_input_tokens, cacheRead: u.cached_input_tokens, cacheWrite: u.cache_write_input_tokens,
    output: u.output_tokens, cacheWrite1h: 0, reportedCostUsd: null,
  });
  if (o.type === "token_usage_record") {
    const ts = stamp(o.timestamp);
    const u = codexUsage(p.usage);
    if (ts === null || !u || !state.model || codexForkCopy(state, ts)) return [];
    if (typeof p.response_id !== "string" || !p.response_id) return [];
    state.ledger = true;
    return [record(u, ts, JSON.stringify(["codex", state.session, p.response_id]))];
  }
  if (p.type === "thread_settings_applied") {
    state.speed = codexSpeed(p.thread_settings && p.thread_settings.service_tier);
    return [];
  }
  if (p.type !== "token_count" || typeof p.info !== "object" || p.info === null) return [];
  const ts = stamp(o.timestamp);
  if (ts === null || !state.model) return [];
  const last = codexUsage(p.info.last_token_usage);
  const total = p.info.total_token_usage == null ? null : JSON.stringify(codexUsage(p.info.total_token_usage));
  const sig = last === null ? null : JSON.stringify(last);
  if (codexForkCopy(state, ts)) { state.lastSig = sig; state.lastTotal = total; return []; }
  if (state.ledger) { state.lastTotal = total; return []; }
  if (last === null) return [];
  if (last.input_tokens + last.output_tokens === 0) { state.lastSig = null; return []; }
  const repeat = total !== null ? total === state.lastTotal : sig === state.lastSig;
  state.lastSig = sig;
  if (total !== null) state.lastTotal = total;
  return repeat ? [] : [record(last, ts, null)];
}

const CHANNELS = ["input", "cacheRead", "cacheWrite", "output", "cacheWrite1h"];

/** Counts each dedupe key once, keeping the largest figure per channel (stream-start vs final usage). */
function dedupe(records, seen = new Map()) {
  const out = [];
  for (const r of records) {
    if (r.key === null || r.key === undefined) { out.push(r); continue; }
    const held = seen.get(r.key);
    if (!held) { seen.set(r.key, r); out.push(r); continue; }
    for (const c of CHANNELS) if (r[c] > held[c]) held[c] = r[c];
    if (held.reportedCostUsd === null && r.reportedCostUsd !== null) held.reportedCostUsd = r.reportedCostUsd;
  }
  return out;
}

function parseTranscript(provider, text) {
  const records = [];
  const state = provider === "codex" ? codexState() : null;
  for (const line of text.split("\n")) {
    if (provider === "claude") {
      if (line.includes('"usage"')) records.push(...parseClaudeLine(line));
    } else if (line.includes("token_") || line.includes('"session_meta"') || line.includes('"turn_context"') || line.includes("thread_settings_applied")) {
      records.push(...parseCodexLine(line, state));
    }
  }
  return dedupe(records);
}

function readTranscript(file) {
  const buf = fs.readFileSync(file);
  return (file.endsWith(".zst") ? zlib.zstdDecompressSync(buf) : buf).toString("utf8");
}

function listTranscripts(root, sinceMs) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl") || e.name.endsWith(".jsonl.zst")) {
        try {
          const st = fs.statSync(p);
          if (st.isFile() && st.mtimeMs >= sinceMs) files.push({ path: p, size: st.size, mtimeMs: st.mtimeMs });
        } catch { /* gone between readdir and stat */ }
      }
    }
  };
  walk(root);
  return files;
}

const PACK = ["ts", "model", "session", "speed", "key", "input", "cacheRead", "cacheWrite", "output", "cacheWrite1h", "reportedCostUsd"];
const pack = (r) => PACK.map((k) => r[k]);
const unpack = (provider, a) => { const r = { provider }; PACK.forEach((k, i) => { r[k] = a[i]; }); return r; };

/** Every record of a provider since sinceMs. Unchanged files (size and mtime) come from the cache. */
function scanProvider(provider, root, sinceMs, cache) {
  const source = { provider, dir: root, status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  if (!fs.existsSync(root)) return { records: [], source: { ...source, status: "missing" } };
  const seen = new Map();
  const records = [];
  for (const f of listTranscripts(root, sinceMs)) {
    let entry = cache.files[f.path];
    if (!entry || entry.size !== f.size || entry.mtimeMs !== f.mtimeMs) {
      try {
        entry = { provider, size: f.size, mtimeMs: f.mtimeMs, records: parseTranscript(provider, readTranscript(f.path)).map(pack) };
        cache.files[f.path] = entry;
        cache.dirty = true;
        source.scannedFiles++;
      } catch (e) {
        source.failedFiles++;
        source.status = "partial";
        source.message = `Could not read ${source.failedFiles} transcript${source.failedFiles === 1 ? "" : "s"} (${e.code ?? e.message}).`;
        continue;
      }
    } else source.cachedFiles++;
    entry.seen = true;
    records.push(...dedupe(entry.records.map((a) => unpack(provider, a)), seen));
  }
  return { records: records.filter((r) => r.ts >= sinceMs), source };
}

// ------------------------------------------------------------------ windows and totals

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hourKey = (ms) => new Date(Math.floor(ms / HOUR) * HOUR).toISOString();

/** Past 24h is hourly up to this minute; longer windows are whole local days ending today. */
function makeWindow(days, now = Date.now()) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  if (days === 1) {
    const untilMs = Math.floor(now / 60000) * 60000;
    const sinceMs = untilMs - DAY;
    const keys = [];
    for (let t = Math.floor(sinceMs / HOUR) * HOUR; t <= untilMs; t += HOUR) keys.push(new Date(t).toISOString());
    return { days, resolution: "hour", sinceMs, untilMs, timeZone, keys };
  }
  const d = new Date(now);
  const keys = [];
  for (let i = days - 1; i >= 0; i--) keys.push(dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).getTime()));
  return { days, resolution: "day", sinceMs: new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime(), untilMs: now, timeZone, keys };
}

const emptyStats = () => ({
  costUsd: 0, totalTokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0,
  records: 0, unpricedRecords: 0, unpricedTokens: 0, cacheSavingsUsd: 0,
  categoryCost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 },
  speedCost: { standard: 0, fast: 0, ultrafast: 0, premium: 0 },
});

function addRecord(s, r, priced) {
  const tokens = r.input + r.cacheRead + r.cacheWrite + r.output;
  s.costUsd += priced.costUsd;
  s.totalTokens += tokens;
  s.uncachedInputTokens += r.input;
  s.cachedInputTokens += r.cacheRead;
  s.cacheCreationTokens += r.cacheWrite;
  s.outputTokens += r.output;
  s.records++;
  s.cacheSavingsUsd += priced.savingsUsd;
  if (priced.source === "unpriced") { s.unpricedRecords++; s.unpricedTokens += tokens; }
  if (priced.category) for (const k of ["input", "cacheRead", "cacheWrite", "output"]) s.categoryCost[k] += priced.category[k];
  else s.categoryCost.unsplit += priced.costUsd;
  s.speedCost[r.speed] += priced.costUsd;
  s.speedCost.premium += priced.premiumUsd;
}

/** Records -> what the panel draws: per provider, per model and per period (hour or day). */
function summarize(records, window, table, overrides, aliases) {
  const providers = new Map();
  const models = new Map();
  const periods = new Map();
  const sessions = new Map();
  for (const raw of records) {
    if (raw.ts < window.sinceMs || raw.ts > window.untilMs + 60000) continue;
    const mapped = aliases && aliases.get(String(raw.model).trim().toLowerCase());
    const r = mapped ? { ...raw, model: mapped, rateModel: undefined } : raw;
    const priced = priceRecord(table, r, overrides);
    if (!providers.has(r.provider)) { providers.set(r.provider, emptyStats()); sessions.set(r.provider, new Set()); }
    addRecord(providers.get(r.provider), r, priced);
    if (r.session) sessions.get(r.provider).add(r.session);
    const mk = `${r.provider}:${r.model}`;
    if (!models.has(mk)) models.set(mk, { provider: r.provider, model: r.model, ...emptyStats() });
    addRecord(models.get(mk), r, priced);
    const pk = window.resolution === "hour" ? hourKey(r.ts) : dayKey(r.ts);
    if (!periods.has(pk)) periods.set(pk, { key: pk, byProvider: {}, byModel: {} });
    const period = periods.get(pk);
    for (const [by, name] of [[period.byProvider, r.provider], [period.byModel, mk]]) {
      by[name] ??= { costUsd: 0, totalTokens: 0 };
      by[name].costUsd += priced.costUsd;
      by[name].totalTokens += r.input + r.cacheRead + r.cacheWrite + r.output;
    }
  }
  return {
    providers: PROVIDERS.filter((p) => providers.has(p)).map((p) => ({ provider: p, sessions: sessions.get(p).size, ...providers.get(p) })),
    models: [...models.values()].sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens),
    periods: [...periods.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
  };
}

// ------------------------------------------------------------------ state on disk

const stateDir = () => process.env.HERDR_USAGE_HOME || path.join(os.homedir(), ".herdr", "usage");
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/** HERDR_USAGE_USER_HOME points every reader at another home folder (tests). */
const userHome = () => process.env.HERDR_USAGE_USER_HOME || os.homedir();

function roots() {
  const home = userHome();
  return {
    claude: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects"),
    codex: path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "sessions"),
  };
}

/** LiteLLM's table: the copy on disk while it is under a day old, else fetched, else the stale copy. */
async function loadPrices({ file, refresh = false, now = Date.now() } = {}) {
  if (file) {
    const doc = readJson(file);
    return { doc, status: doc ? "cached" : "unavailable", fetchedAt: null };
  }
  const cached = path.join(stateDir(), "prices.json");
  let age = Infinity;
  try { age = now - fs.statSync(cached).mtimeMs; } catch { /* no copy yet */ }
  if (!refresh && age < PRICES_MAX_AGE) {
    const doc = readJson(cached);
    if (doc) return { doc, status: "cached", fetchedAt: new Date(now - age).toISOString() };
  }
  try {
    const res = await fetch(PRICES_URL, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const doc = await res.json();
    writeJson(cached, doc);
    return { doc, status: "fresh", fetchedAt: new Date(now).toISOString() };
  } catch {
    const doc = readJson(cached);
    return { doc, status: doc ? "cached" : "unavailable", fetchedAt: doc ? new Date(now - age).toISOString() : null };
  }
}

/** Readers for the other agents, one module each beside this file (bin/usage-providers/*.cjs). */
function extraProviders() {
  const dir = path.join(path.dirname(fs.realpathSync(__filename)), "usage-providers");
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".cjs")).sort(); } catch { return []; }
  const out = [];
  for (const name of names) {
    try {
      const mod = require(path.join(dir, name));
      if (mod && typeof mod.provider === "string" && PROVIDERS.includes(mod.provider) && !LABELS[mod.provider]) out.push(mod);
    } catch { /* a broken reader must not take the others down */ }
  }
  return out;
}

/** Providers the person let us read a sign-in for (Cursor's and Antigravity's account figures). */
const accessFile = () => path.join(stateDir(), "access.json");
function readAccess() {
  const held = readJson(accessFile());
  return new Set(Array.isArray(held?.allowed) ? held.allowed.filter((p) => PROVIDERS.includes(p)) : []);
}
function setAccess(provider, allowed) {
  if (!PROVIDERS.includes(provider)) throw Object.assign(new Error(`unknown provider "${provider}" (one of ${PROVIDERS.join(", ")})`), { exit: 2 });
  const set = readAccess();
  if (allowed) set.add(provider); else set.delete(provider);
  writeJson(accessFile(), { allowed: [...set].sort() });
  return [...set].sort();
}
// A reader that can only use a key from the environment has nothing to ask for without one.
const CAN_ASK = { cursor: (env) => Boolean(env.CURSOR_API_KEY || env.CURSOR_AUTH_TOKEN) };
const canAsk = (provider) => !CAN_ASK[provider] || CAN_ASK[provider](process.env);
const needsAccess = (message) => typeof message === "string" && /herdr-usage access allow|Allow herdr-usage/.test(message);

async function scanExtras(sinceMs, sources, accessRequests) {
  const access = readAccess();
  const records = [];
  for (const mod of extraProviders()) {
    if (typeof mod.scan !== "function") continue;
    let result;
    try {
      result = await mod.scan({ sinceMs, home: userHome(), env: process.env, allowCredentials: access.has(mod.provider) });
    } catch (e) {
      result = { records: [], source: { provider: mod.provider, dir: "", status: "failed", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: `Could not read ${mod.label ?? mod.provider} usage (${e.message}).` } };
    }
    const source = { provider: mod.provider, dir: "", status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null, ...result.source };
    if (needsAccess(source.message) && !access.has(mod.provider)) {
      if (canAsk(mod.provider)) accessRequests.push({ provider: mod.provider, label: mod.label ?? mod.provider, message: source.message });
      source.message = null;
    }
    sources.push(source);
    records.push(...dedupe((result.records ?? []).filter((r) => r && r.ts >= sinceMs && r.model).map((r) => ({ speed: "standard", key: null, session: "", cacheWrite1h: 0, reportedCostUsd: null, ...r, provider: mod.provider }))));
  }
  return records;
}

async function buildSummary({ days = 30, pricesFile, refreshPrices = false, now = Date.now() } = {}) {
  const started = Date.now();
  const window = makeWindow(days, now);
  const cacheFile = path.join(stateDir(), "scan.json");
  const held = readJson(cacheFile);
  const cache = { files: held && held.version === CACHE_VERSION ? held.files : {}, dirty: false };
  const all = [];
  const sources = [];
  for (const [provider, root] of Object.entries(roots())) {
    const { records, source } = scanProvider(provider, root, window.sinceMs, cache);
    all.push(...records);
    sources.push(source);
  }
  // Files outside this window stay cached while a 90-day window could still ask for them.
  const keepAfter = now - 95 * DAY;
  for (const [file, entry] of Object.entries(cache.files)) {
    if (entry.seen) delete entry.seen;
    else if (entry.mtimeMs < keepAfter || !fs.existsSync(file)) { delete cache.files[file]; cache.dirty = true; }
  }
  if (cache.dirty) { try { writeJson(cacheFile, { version: CACHE_VERSION, files: cache.files }); } catch { /* the cache only saves time */ } }
  const accessRequests = [];
  all.push(...(await scanExtras(window.sinceMs, sources, accessRequests)));
  const prices = await loadPrices({ file: pricesFile, refresh: refreshPrices, now });
  const table = parseRateTable(prices.doc);
  const overridesDoc = readJson(path.join(stateDir(), "price-overrides.json"));
  return {
    version: 1,
    readAt: new Date(now).toISOString(),
    window,
    ...summarize(all, window, table, overridesDoc ? overrideTable(overridesDoc) : null, aliasMap(overridesDoc)),
    pricing: { status: prices.status, source: "LiteLLM", fetchedAt: prices.fetchedAt, knownModels: table.size, overrides: Object.keys(overridesDoc ?? {}).length },
    sources,
    accessRequests,
    scanDurationMs: Date.now() - started,
  };
}

const overridesFile = () => path.join(stateDir(), "price-overrides.json");

/** Text a person typed -> a price in USD per million tokens, or null. Blank is undefined. */
function parsePrice(raw) {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (text === "") return undefined;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Sets, maps or removes one model's own price. Blank cache rates use the input price. */
function editPrice(action, model, flags = {}) {
  const doc = readJson(overridesFile()) ?? {};
  const name = String(model ?? "").trim();
  if (action === "ls") return doc;
  if (!name) throw Object.assign(new Error("a model ID is needed"), { exit: 2 });
  if (action === "rm") delete doc[name];
  else {
    const entry = {};
    for (const [flag, key, required] of [["input", "input", true], ["output", "output", true], ["cache-read", "cacheRead", false], ["cache-write", "cacheWrite", false]]) {
      const value = parsePrice(flags[flag]);
      if (value === null) throw Object.assign(new Error(`--${flag} must be a price in USD per million tokens, 0 or more`), { exit: 2 });
      if (value !== undefined) entry[key] = value;
      else if (required && !flags["map-to"]) throw Object.assign(new Error(`--${flag} is needed (USD per million tokens), or --map-to <model>`), { exit: 2 });
    }
    if (flags["map-to"]) {
      if (String(flags["map-to"]).trim() === name) throw Object.assign(new Error("a model cannot map to itself"), { exit: 2 });
      entry.mapTo = String(flags["map-to"]).trim();
    }
    if (entry.input === undefined || entry.output === undefined) { delete entry.input; delete entry.output; delete entry.cacheRead; delete entry.cacheWrite; }
    doc[name] = entry;
  }
  writeJson(overridesFile(), doc);
  return doc;
}

// ------------------------------------------------------------------ limits

const clamp = (p) => Math.max(0, Math.min(100, p));
const iso = (v) => { const t = typeof v === "number" ? v * 1000 : typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : undefined; };
const SESSION_MINS = 300, WEEK_MINS = 10080, MONTH_MINS = 43200;

/** Claude Code's get_usage answer -> { plan, windows } or { unavailable }. Percentages are 0-100. */
function claudeLimits(response) {
  const plan = typeof response.subscription_type === "string" ? response.subscription_type : undefined;
  const rl = response.rate_limits;
  if (!response.rate_limits_available || !rl) {
    return { plan, windows: [], unavailable: { reason: response.rate_limits_available ? "probeFailed" : "unsupported", message: response.rate_limits_available ? "Claude Code did not report limits." : "This sign-in has no subscription limits (API key or console billing)." } };
  }
  const windows = [];
  const base = { five_hour: ["session", "Session", SESSION_MINS], seven_day: ["weekly", "Weekly", WEEK_MINS] };
  for (const [id, [kind, label, mins]] of Object.entries(base)) {
    const w = rl[id];
    if (w && typeof w.utilization === "number") windows.push({ id, kind, label, windowDurationMins: mins, usedPercent: clamp(w.utilization), resetsAt: iso(w.resets_at) });
  }
  for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
    if (!m || typeof m.display_name !== "string" || typeof m.utilization !== "number") continue;
    windows.push({ id: `seven_day_${m.display_name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, kind: "weekly", label: `Weekly · ${m.display_name}`, windowDurationMins: WEEK_MINS, usedPercent: clamp(m.utilization), resetsAt: iso(m.resets_at) });
  }
  const spend = rl.spend;
  if (spend && spend.enabled && spend.limit && spend.used && spend.limit.amount_minor > 0 && spend.used.currency === spend.limit.currency && spend.used.exponent === spend.limit.exponent) {
    windows.push({ id: "monthly_spend", kind: "monthly", label: "Monthly spend", usedPercent: clamp((spend.used.amount_minor / spend.limit.amount_minor) * 100) });
  }
  const resetCredits = claudeResetCredits(rl.cedar_ember, Date.now());
  return { plan, windows, ...(resetCredits ? { resetCredits } : {}) };
}

const RESET_KINDS = {
  session: ["5-hour reset", "Refills your 5-hour limit."],
  weekly: ["Weekly reset", "Refills your weekly limit."],
  fable: ["Fable reset", "Refills your Fable allowance and gives back what Fable used on your weekly limit."],
  full: ["Full reset", "Refills your 5-hour and weekly limits."],
};

/** Claude's banked resets, grouped as Claude Code groups them. Shown only: redeeming one needs
 *  Claude's own sign-in, so that stays in Claude Code (/usage). */
function claudeResetCredits(block, now) {
  if (!block || block.eligible !== true || !Array.isArray(block.grants)) return undefined;
  const live = block.grants.filter((g) => g && typeof g.id === "string" && Number.isInteger(g.resets_left) && g.resets_left > 0 && !g.paused && g.usable_now && (g.ends_at == null || Date.parse(g.ends_at) > now));
  const kind = (g) => {
    if (g.gives_back_weekly) return "fable";
    if (RESET_KINDS[g.type] && g.type !== "fable") return g.type;
    const clears = Array.isArray(g.clears) ? g.clears : [];
    const session = clears.includes("five_hour");
    const other = clears.some((c) => c !== "five_hour");
    return session && !other ? "session" : other && !session ? "weekly" : "full";
  };
  const options = Object.keys(RESET_KINDS).flatMap((k) => {
    const grants = live.filter((g) => kind(g) === k);
    if (!grants.length) return [];
    return [{ creditId: grants[0].id, label: RESET_KINDS[k][0], description: RESET_KINDS[k][1], availableCount: grants.reduce((n, g) => n + g.resets_left, 0), expiresAt: iso(grants[0].ends_at) }];
  });
  return { availableCount: live.reduce((n, g) => n + g.resets_left, 0), options, redeem: "In Claude Code, run /usage to use a reset." };
}

/** Codex's account/rateLimits/read answer -> { plan, windows }. primary/secondary are positions. */
function codexLimits(result) {
  const snap = (result.rateLimitsByLimitId && result.rateLimitsByLimitId.codex) || result.rateLimits || {};
  const plan = typeof snap.planType === "string" ? snap.planType : undefined;
  if (snap.limitId && snap.limitId !== "codex") return { plan, windows: [] };
  const monthly = plan === "free" || plan === "go";
  const windows = [];
  for (const [id, w, fallback] of [["primary", snap.primary, monthly ? MONTH_MINS : SESSION_MINS], ["secondary", snap.secondary, WEEK_MINS]]) {
    if (!w || !Number.isFinite(w.usedPercent)) continue;
    const mins = typeof w.windowDurationMins === "number" ? w.windowDurationMins : fallback;
    const kind = mins >= MONTH_MINS ? "monthly" : mins >= WEEK_MINS ? "weekly" : "session";
    windows.push({ id, kind, label: kind === "session" ? "Session" : kind === "weekly" ? "Weekly" : "Monthly", windowDurationMins: mins, usedPercent: clamp(w.usedPercent), resetsAt: iso(w.resetsAt) });
  }
  const own = snap.individualLimit;
  if (own && Number.isFinite(own.remainingPercent)) windows.push({ id: "individual", kind: "monthly", label: "Monthly credit limit", usedPercent: clamp(100 - own.remainingPercent), resetsAt: iso(own.resetsAt) });
  const credits = result.rateLimitResetCredits;
  if (!credits || !(credits.availableCount > 0)) return { plan, windows };
  const expiries = (credits.credits ?? []).filter((c) => c && c.status === "available" && typeof c.expiresAt === "number").map((c) => c.expiresAt);
  return { plan, windows, resetCredits: { availableCount: Math.max(0, credits.availableCount), nextExpiresAt: expiries.length ? iso(Math.min(...expiries)) : undefined, redeemable: true } };
}

/** Runs a CLI that speaks JSON lines on stdio. `drive` gets each parsed line and a send function,
 *  and returns a value to finish. Resolves null when the program is missing or stays silent. */
function converse(command, args, { timeoutMs, start, drive, env }) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...env } }); } catch { resolve({ missing: true }); return; }
    let done = false;
    let buffer = "";
    const timers = [];
    const finish = (value) => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      try { child.stdin.end(); } catch { /* already closed */ }
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      resolve(value);
    };
    const send = (message) => { if (!done) { try { child.stdin.write(JSON.stringify(message) + "\n"); } catch { /* closed */ } } };
    const later = (ms, fn) => timers.push(setTimeout(() => { if (!done) fn(); }, ms));
    child.on("error", (e) => finish(e.code === "ENOENT" ? { missing: true } : { error: e.message }));
    child.on("exit", () => finish({ error: "exited before answering" }));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        const value = drive(message, send, later);
        if (value !== undefined) { finish({ value }); return; }
      }
    });
    timers.push(setTimeout(() => finish({ error: "timed out" }), timeoutMs));
    start(send, later);
  });
}

/** Asks Claude Code itself (its SDK control channel), so no credential is read here and no prompt is sent. */
async function probeClaude() {
  const ask = (send, n) => send({ type: "control_request", request_id: `usage-${n}`, request: { subtype: "get_usage" } });
  let asked = 0;
  const r = await converse(process.env.HERDR_USAGE_CLAUDE || "claude", ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--setting-sources", ""], {
    timeoutMs: 25000,
    start: (send, later) => later(1500, () => ask(send, ++asked)),
    drive: (m, send, later) => {
      if (m.type !== "control_response" || !m.response) return undefined;
      if (m.response.subtype !== "success") return { error: m.response.error ?? "refused" };
      const body = m.response.response ?? {};
      // The first answer can come before Claude Code has fetched its limits.
      if (body.rate_limits_available && !body.rate_limits && asked < 6) { later(2500, () => ask(send, ++asked)); return undefined; }
      return { body };
    },
  });
  const account = { provider: "claude", label: "Claude Code" };
  if (r.missing) return null;
  if (!r.value || r.value.error) return { ...account, windows: [], unavailable: { reason: "probeFailed", message: `Claude Code did not answer the usage request (${r.error ?? r.value?.error}).` } };
  return { ...account, ...claudeLimits(r.value.body) };
}

async function probeCodex() {
  const r = await converse(process.env.HERDR_USAGE_CODEX || "codex", ["app-server"], {
    timeoutMs: 20000,
    start: (send) => send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "herdr-usage", title: "Herdr Usage", version: "0.1.0" } } }),
    drive: (m, send) => {
      if (m.id === 1) { send({ jsonrpc: "2.0", method: "initialized" }); send({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read" }); return undefined; }
      if (m.id !== 2) return undefined;
      return m.result ? { result: m.result } : { error: m.error?.message ?? "refused" };
    },
  });
  const account = { provider: "codex", label: "Codex" };
  if (r.missing) return null;
  if (!r.value || r.value.error) return { ...account, windows: [], unavailable: { reason: "probeFailed", message: `Codex could not read usage (${r.error ?? r.value?.error}).` } };
  return { ...account, ...codexLimits(r.value.result) };
}

const RESET_OUTCOMES = { reset: "Reset applied. Your windows have cleared.", nothingToReset: "Nothing to reset right now.", noCredit: "No reset credit left.", alreadyRedeemed: "That credit was already redeemed." };

/** Spends one of Codex's banked resets, through Codex itself. The caller has asked the person. */
async function consumeCodexResetCredit() {
  const r = await converse(process.env.HERDR_USAGE_CODEX || "codex", ["app-server"], {
    timeoutMs: 20000,
    start: (send) => send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "herdr-usage", title: "Herdr Usage", version: "0.1.0" } } }),
    drive: (m, send) => {
      if (m.id === 1) { send({ jsonrpc: "2.0", method: "initialized" }); send({ jsonrpc: "2.0", id: 2, method: "account/rateLimitResetCredit/consume", params: { idempotencyKey: crypto.randomUUID() } }); return undefined; }
      if (m.id !== 2) return undefined;
      return m.result ? { outcome: m.result.outcome } : { error: m.error?.message ?? "refused" };
    },
  });
  if (r.missing) throw new Error("codex is not installed");
  if (!r.value || r.value.error) throw new Error(`Codex could not redeem the reset credit (${r.error ?? r.value?.error}).`);
  return { outcome: r.value.outcome, message: RESET_OUTCOMES[r.value.outcome] ?? `Codex answered: ${r.value.outcome}` };
}

async function probeExtras() {
  const access = readAccess();
  return Promise.all(extraProviders().filter((mod) => typeof mod.limits === "function").map(async (mod) => {
    try {
      const account = await mod.limits({ home: userHome(), env: process.env, allowCredentials: access.has(mod.provider) });
      if (!account) return null;
      const out = { windows: [], ...account, provider: mod.provider, label: account.label ?? mod.label ?? mod.provider };
      if (out.unavailable && needsAccess(out.unavailable.message) && !access.has(mod.provider)) {
        if (!canAsk(mod.provider)) return null;
        out.needsAccess = true;
      }
      return out;
    } catch (e) {
      return { provider: mod.provider, label: mod.label ?? mod.provider, windows: [], unavailable: { reason: "probeFailed", message: `${mod.label ?? mod.provider} could not report limits (${e.message}).` } };
    }
  }));
}

async function buildLimits({ cached = false } = {}) {
  const file = path.join(stateDir(), "limits.json");
  if (cached) return readJson(file) ?? { version: 1, checkedAt: null, accounts: [] };
  const [claude, codex, extras] = await Promise.all([probeClaude(), probeCodex(), probeExtras()]);
  const accounts = [codex, claude, ...extras].filter(Boolean).sort((a, b) => PROVIDERS.indexOf(a.provider) - PROVIDERS.indexOf(b.provider));
  const previous = readJson(file);
  // A failed probe keeps the last good bars, as t3code does.
  for (const a of accounts) {
    const old = previous?.accounts?.find((p) => p.provider === a.provider);
    if (a.unavailable?.reason === "probeFailed" && old?.windows?.length) { a.windows = old.windows; a.plan ??= old.plan; a.staleSince = old.staleSince ?? previous.checkedAt; }
  }
  const report = { version: 1, checkedAt: new Date().toISOString(), accounts };
  try { writeJson(file, report); } catch { /* shown anyway */ }
  return report;
}

// ------------------------------------------------------------------ text output

function usd(v) { return v > 0 && v < 0.01 ? "<$0.01" : `$${v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`; }
function tokens(v) {
  if (v < 1000) return String(Math.round(v));
  const units = ["K", "M", "B", "T"];
  let n = v / 1000, i = 0;
  while (n >= 999.5 && i < units.length - 1) { n /= 1000; i++; }
  return `${n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)}${units[i]}`;
}

function summaryText(s) {
  const total = s.providers.reduce((a, p) => ({ cost: a.cost + p.costUsd, tok: a.tok + p.totalTokens, ses: a.ses + p.sessions }), { cost: 0, tok: 0, ses: 0 });
  const label = s.window.days === 1 ? "Past 24h" : `${s.window.days} days`;
  const lines = [`${label}: ${usd(total.cost)} · ${tokens(total.tok)} tokens · ${total.ses} sessions (API estimate, ${s.pricing.source} prices ${s.pricing.status})`];
  for (const m of s.models) lines.push(`  ${m.provider.padEnd(7)} ${m.model.padEnd(34)} ${(m.unpricedRecords === m.records ? "unpriced" : usd(m.costUsd)).padStart(10)} ${tokens(m.totalTokens).padStart(8)}`);
  for (const src of s.sources) if (src.message) lines.push(`  ! ${src.provider}: ${src.message}`);
  return lines.join("\n");
}

function limitsText(l) {
  const lines = [];
  for (const a of l.accounts) {
    lines.push(`${a.label}${a.plan ? ` (${a.plan})` : ""}${a.unavailable ? `: ${a.unavailable.message}` : ""}`);
    for (const w of a.windows) lines.push(`  ${w.label.padEnd(22)} ${String(Math.round(100 - w.usedPercent)).padStart(3)}% left${w.resetsAt ? `   resets ${w.resetsAt}` : ""}`);
  }
  return lines.length ? lines.join("\n") : "No agent CLI found (claude, codex).";
}

const HELP = `herdr-usage: what your coding agents cost (Claude Code, Codex)

  herdr-usage summary [--days 1|7|30|90] [--json] [--refresh-prices] [--prices <file>]
      Tokens and API-price cost from local transcripts, by provider, model and day (hour for --days 1).
  herdr-usage limits [--json] [--cached]
      Subscription windows (session, weekly, monthly) as each CLI reports them.

  herdr-usage price ls | set <model> --input N --output N [--cache-read N] [--cache-write N] [--map-to <model>] | rm <model>
      Your own prices in USD per million tokens. Blank cache rates use the input price; --map-to
      counts a model's usage as another model.
  herdr-usage access ls | allow <provider> | deny <provider>
      Lets a reader use that agent's sign-in to ask its service for account usage (Cursor, Antigravity).
  herdr-usage reset-credit codex --yes
      Spends one of Codex's banked limit resets.

Providers: ${PROVIDERS.join(", ")}. State lives in ~/.herdr/usage (scan cache, price table, last
limits, price-overrides.json, access.json).`;

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) { (flags._ ??= []).push(a); continue; }
    const name = a.slice(2);
    if (["days", "prices", "input", "output", "cache-read", "cache-write", "map-to"].includes(name)) { flags[name] = argv[++i]; if (flags[name] === undefined) throw Object.assign(new Error(`--${name} needs a value`), { exit: 2 }); }
    else if (["json", "cached", "refresh-prices", "yes"].includes(name)) flags[name] = true;
    else throw Object.assign(new Error(`unknown flag --${name}`), { exit: 2 });
  }
  return flags;
}

async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { process.stdout.write(HELP + "\n"); return 0; }
  try {
    const flags = parseFlags(rest);
    const pos = flags._ ?? [];
    const noArgs = () => { if (pos.length) throw Object.assign(new Error(`unexpected argument "${pos[0]}"`), { exit: 2 }); };
    if (cmd === "price") {
      const [action = "ls", model] = pos;
      if (!["ls", "set", "rm"].includes(action)) throw Object.assign(new Error("price takes ls, set or rm"), { exit: 2 });
      const doc = editPrice(action, model, flags);
      process.stdout.write((flags.json ? JSON.stringify(doc) : Object.entries(doc).map(([m, p]) => `${m}  ${p.mapTo ? `-> ${p.mapTo}  ` : ""}${p.input !== undefined ? `in ${p.input} out ${p.output}${p.cacheRead !== undefined ? ` cache read ${p.cacheRead}` : ""}${p.cacheWrite !== undefined ? ` cache write ${p.cacheWrite}` : ""}` : ""}`).join("\n") || "No custom prices.") + "\n");
      return 0;
    }
    if (cmd === "access") {
      const [action = "ls", provider] = pos;
      if (!["ls", "allow", "deny"].includes(action)) throw Object.assign(new Error("access takes ls, allow or deny"), { exit: 2 });
      const allowed = action === "ls" ? [...readAccess()].sort() : setAccess(provider, action === "allow");
      process.stdout.write((flags.json ? JSON.stringify({ allowed }) : allowed.length ? `Allowed: ${allowed.join(", ")}` : "No provider sign-in is allowed.") + "\n");
      return 0;
    }
    if (cmd === "reset-credit") {
      if (pos[0] !== "codex") throw Object.assign(new Error("only Codex resets can be used here; for Claude, run /usage in Claude Code"), { exit: 2 });
      if (!flags.yes) throw Object.assign(new Error("this spends a reset credit; pass --yes to go ahead"), { exit: 2 });
      const r = await consumeCodexResetCredit();
      process.stdout.write((flags.json ? JSON.stringify(r) : r.message) + "\n");
      return 0;
    }
    noArgs();
    if (cmd === "summary") {
      const days = flags.days === undefined ? 30 : Number(flags.days);
      if (!WINDOW_DAYS.includes(days)) throw Object.assign(new Error(`--days must be one of ${WINDOW_DAYS.join(", ")}`), { exit: 2 });
      const s = await buildSummary({ days, pricesFile: flags.prices, refreshPrices: flags["refresh-prices"] });
      process.stdout.write((flags.json ? JSON.stringify(s) : summaryText(s)) + "\n");
      return 0;
    }
    if (cmd === "limits") {
      const l = await buildLimits({ cached: flags.cached });
      process.stdout.write((flags.json ? JSON.stringify(l) : limitsText(l)) + "\n");
      return 0;
    }
    process.stderr.write(`herdr-usage: unknown command "${cmd}"\n\n${HELP}\n`);
    return 2;
  } catch (e) {
    process.stderr.write(`herdr-usage: ${e.message}\n`);
    return e.exit ?? 1;
  }
}

module.exports = { aliasMap, parsePrice, editPrice, claudeResetCredits, readAccess, setAccess, extraProviders, PROVIDERS, parseRateTable, overrideTable, lookupRate, priceRecord, parseClaudeLine, parseCodexLine, codexState, dedupe, parseTranscript, makeWindow, summarize, claudeLimits, codexLimits, buildSummary, parseFlags, main };
if (require.main === module) main().then((code) => { process.exitCode = code; });

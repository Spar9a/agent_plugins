// Pure decisions for the Usage panel: no `herdr` imports, unit-tested with node.
// Input is what `herdr-usage summary --json` and `herdr-usage limits --json` print.

export const METRICS = [["cost", "Cost"], ["tokens", "Tokens"], ["limits", "Limits"]];
export const WINDOWS = [[1, "Past 24h"], [7, "7 days"], [30, "30 days"], [90, "90 days"]];
/** t3code's order, names and colors (it calls its `cursor` provider Grok Build). color null: the theme's foreground; ink: the foreground at that strength. */
export const PROVIDERS = {
  codex: { label: "Codex", color: null, icon: "icons/codex.svg" },
  claude: { label: "Claude Code", color: "#d97757", icon: "icons/claude.svg" },
  grok: { label: "Grok Build (legacy ACP)", color: null, ink: 72, icon: "icons/grok.svg", tint: true },
  cursor: { label: "Grok Build", color: "#8b8b8b", icon: "icons/cursor.svg", tint: true },
  opencode: { label: "OpenCode", color: "#5b9bbd", icon: "icons/opencode.svg", tint: true },
  antigravity: { label: "Antigravity", color: "#8c7bd1", icon: "icons/antigravity.svg" },
  pi: { label: "Pi", color: "#4d9f8a", icon: "icons/pi.svg", tint: true },
  muse: { label: "Muse Code", color: "#0866ff", icon: "icons/muse.svg", tint: true },
};
export const PROVIDER_ORDER = Object.keys(PROVIDERS);
export const providerLabel = (p) => PROVIDERS[p]?.label ?? p;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const group = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const trim = (n) => (n >= 100 ? n.toFixed(0) : (n >= 10 ? n.toFixed(1) : n.toFixed(2)).replace(/\.?0+$/, ""));

export function formatUsd(v) {
  if (v > 0 && v < 0.01) return "<$0.01";
  const [whole, cents] = Math.abs(v).toFixed(2).split(".");
  return `${v < 0 ? "-" : ""}$${group(whole)}.${cents}`;
}

export function formatCount(v) { return group(String(Math.round(v))); }

/** 999 -> "999", 1234 -> "1.23K", 999,999 -> "1M" (the unit is chosen after rounding). */
export function formatTokens(v) {
  if (Math.abs(Math.round(v)) < 1000) return String(Math.round(v));
  const units = ["K", "M", "B", "T"];
  let n = v / 1000;
  let i = 0;
  while (Number(trim(n)) >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${trim(n)}${units[i]}`;
}

/** A share 0..1 with one decimal; never rounds a nonzero share to 0% or a partial one to 100%. */
export function formatPercent(share) {
  const p = share * 100;
  if (p > 0 && p < 0.1) return "<0.1%";
  if (p < 100 && p > 99.9) return ">99.9%";
  return `${p.toFixed(1)}%`;
}

export const plural = (n, one, other = `${one}s`) => `${formatCount(n)} ${Math.round(n) === 1 ? one : other}`;

/** "2026-12-13" -> "Dec 13"; an ISO hour start -> "14:00" in local time. */
export function periodLabel(key) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${Number(key.slice(8, 10))}`;
  const d = new Date(key);
  return Number.isNaN(d.getTime()) ? key : `${String(d.getHours()).padStart(2, "0")}:00`;
}

const share = (part, whole) => (whole > 0 ? part / whole : 0);

/** The summary with hidden providers taken out: totals, shares, models and periods as drawn. */
export function view(summary, hidden = []) {
  const off = new Set(hidden);
  const providers = (summary?.providers ?? []).filter((p) => !off.has(p.provider));
  const total = {
    costUsd: 0, totalTokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0,
    sessions: 0, records: 0, unpricedRecords: 0, cacheSavingsUsd: 0,
    categoryCost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 },
    speedCost: { standard: 0, fast: 0, ultrafast: 0, premium: 0 },
  };
  for (const p of providers) {
    for (const k of ["costUsd", "totalTokens", "uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "sessions", "records", "unpricedRecords", "cacheSavingsUsd"]) total[k] += p[k] ?? 0;
    for (const k of Object.keys(total.categoryCost)) total.categoryCost[k] += p.categoryCost?.[k] ?? 0;
    for (const k of Object.keys(total.speedCost)) total.speedCost[k] += p.speedCost?.[k] ?? 0;
  }
  const models = (summary?.models ?? []).filter((m) => !off.has(m.provider)).map((m) => ({
    ...m,
    costShare: share(m.costUsd, total.costUsd),
    tokenShare: share(m.totalTokens, total.totalTokens),
    costUnknown: m.records > 0 && m.unpricedRecords === m.records,
  }));
  const periods = (summary?.periods ?? []).map((p) => {
    const by = Object.fromEntries(Object.entries(p.byProvider).filter(([name]) => !off.has(name)));
    const sum = (f) => Object.values(by).reduce((n, v) => n + v[f], 0);
    return { key: p.key, byProvider: by, costUsd: sum("costUsd"), totalTokens: sum("totalTokens") };
  }).filter((p) => p.totalTokens > 0 || p.costUsd > 0);
  return {
    ...total,
    unpricedShare: share(total.unpricedRecords, total.records),
    providers: providers.map((p) => ({ provider: p.provider, costUsd: p.costUsd, totalTokens: p.totalTokens, sessions: p.sessions, costShare: share(p.costUsd, total.costUsd), tokenShare: share(p.totalTokens, total.totalTokens) })),
    models,
    periods,
  };
}

const field = (metric) => (metric === "tokens" ? "totalTokens" : "costUsd");

/** Providers with any usage, largest first for the shown metric. */
export function rankProviders(providers, metric) {
  const f = field(metric);
  return providers.filter((p) => p.totalTokens > 0 || p.costUsd > 0).slice().sort((a, b) => b[f] - a[f]);
}

/** Models for the breakdown table: by cost, or by tokens on the Tokens tab. */
export function rankModels(models, metric) {
  return metric === "tokens" ? models.slice().sort((a, b) => b.totalTokens - a.totalTokens || b.costUsd - a.costUsd) : models;
}

/** A round axis top at or above value: 1, 2, 2.5 or 5 times a power of ten. */
export function niceMax(value) {
  if (!(value > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const k of [1, 2, 2.5, 5, 10]) if (value <= k * pow * (1 + 1e-9)) return k * pow;
  return 10 * pow;
}

/** One bar per window key (empty ones too), stacked by provider in the given order. */
export function chartBars(periods, keys, metric, order) {
  const f = field(metric);
  const byKey = new Map(periods.map((p) => [p.key, p]));
  const bars = keys.map((key) => {
    const p = byKey.get(key);
    const parts = order.map((provider) => ({ provider, value: p?.byProvider[provider]?.[f] ?? 0 })).filter((x) => x.value > 0);
    return { key, total: parts.reduce((n, x) => n + x.value, 0), parts };
  });
  return { max: niceMax(Math.max(0, ...bars.map((b) => b.total))), bars };
}

/** Segments carry `ink`: how strong the foreground is, 0..100, so the bar reads in any theme. */
export function costTypeSegments(c) {
  return [
    { label: "Input", value: c.input, ink: 60 },
    { label: "Cache read", value: c.cacheRead, ink: 30 },
    { label: "Cache write", value: c.cacheWrite, ink: 72 },
    { label: "Output", value: c.output, ink: 100 },
    { label: "Other", value: c.unsplit >= 0.005 ? c.unsplit : 0, ink: 44 },
  ];
}

export function tokenTypeSegments(t) {
  return [
    { label: "Input", value: t.uncachedInputTokens, ink: 60 },
    { label: "Cache read", value: t.cachedInputTokens, ink: 30 },
    { label: "Cache write", value: t.cacheCreationTokens, ink: 72 },
    { label: "Output", value: t.outputTokens, ink: 100 },
  ];
}

export function speedSegments(s) {
  return [
    { label: "Standard", value: s.standard, ink: 34 },
    { label: "Fast", value: s.fast, ink: 66 },
    { label: "Ultrafast", value: s.ultrafast, ink: 100 },
  ];
}

/** A theme color at a share (0..1) of its own opacity: "#rgb", "#rrggbb" or "#rrggbbaa" -> "#rrggbbaa". */
export function fade(hex, share) {
  let h = String(hex).replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const own = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const a = Math.round(Math.max(0, Math.min(1, share)) * own * 255);
  return `#${h.slice(0, 6)}${a.toString(16).padStart(2, "0")}`;
}

/** The foreground at ink 0..100. */
export const inkColor = (hex, ink) => fade(hex, ink / 100);

// ------------------------------------------------------------------ limits

export const remainingPercent = (w) => Math.round(100 - Math.max(0, Math.min(100, w.usedPercent)));

/** How much of the window's time has passed, 0..1, or null when it has no reset or length. */
export function elapsedShare(w, now) {
  const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (!Number.isFinite(at) || !(w.windowDurationMins > 0)) return null;
  const length = w.windowDurationMins * 60000;
  return Math.max(0, Math.min(1, (length - (at - now)) / length));
}

/** Spending against even use of the window: more than 5 points ahead, under, or on pace. */
export function paceOf(w, now) {
  const elapsed = elapsedShare(w, now);
  if (elapsed === null) return null;
  const gap = w.usedPercent - elapsed * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}

export function formatDuration(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours}h ${mins % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function resetsIn(w, now) {
  const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (!Number.isFinite(at)) return null;
  return at <= now ? "resets now" : `resets in ${formatDuration(at - now)}`;
}

export function ago(iso, now) {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return null;
  return now - at < 60000 ? "just now" : `${formatDuration(now - at)} ago`;
}

// ------------------------------------------------------------------ one model, several machines

const addInto = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) {
    if (typeof v === "number") into[k] = (into[k] ?? 0) + v;
    else if (v && typeof v === "object" && !Array.isArray(v)) into[k] = addInto(into[k] ?? {}, v);
    else if (!(k in into)) into[k] = v;
  }
  return into;
};

/** Summaries of the same window from several machines, as one. `env` labels where a note came from. */
export function mergeSummaries(list) {
  const loaded = list.filter((x) => x && x.summary);
  if (loaded.length === 0) return null;
  if (loaded.length === 1 && !loaded[0].label) return loaded[0].summary;
  const first = loaded[0].summary;
  const providers = new Map();
  const models = new Map();
  const periods = new Map();
  const sources = [];
  const accessRequests = [];
  for (const { summary, label, env } of loaded) {
    for (const p of summary.providers ?? []) providers.set(p.provider, addInto(providers.get(p.provider) ?? {}, p));
    for (const m of summary.models ?? []) { const k = `${m.provider}:${m.model}`; models.set(k, addInto(models.get(k) ?? {}, m)); }
    for (const p of summary.periods ?? []) periods.set(p.key, addInto(periods.get(p.key) ?? {}, p));
    for (const s of summary.sources ?? []) sources.push(label && s.message ? { ...s, message: `${label}: ${s.message}` } : s);
    for (const a of summary.accessRequests ?? []) accessRequests.push({ ...a, env: env ?? null, envLabel: label ?? null });
  }
  return {
    ...first,
    providers: PROVIDER_ORDER.filter((p) => providers.has(p)).map((p) => providers.get(p)),
    models: [...models.values()].sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens),
    periods: [...periods.values()].sort((a, b) => (a.key < b.key ? -1 : 1)),
    sources,
    accessRequests,
  };
}

/** One model for its dialog: its figures, its own periods, cache hit rate and price per million. */
export function modelView(summary, key) {
  const m = (summary?.models ?? []).find((x) => `${x.provider}:${x.model}` === key);
  if (!m) return null;
  const total = view(summary);
  const input = m.uncachedInputTokens + m.cachedInputTokens + m.cacheCreationTokens;
  const priced = m.totalTokens - (m.unpricedTokens ?? 0);
  const costUnknown = m.records > 0 && m.unpricedRecords === m.records;
  return {
    ...m,
    costUnknown,
    costShare: share(m.costUsd, total.costUsd),
    cacheHit: input === 0 ? null : m.cachedInputTokens / input,
    perMillion: priced <= 0 || costUnknown ? null : (m.costUsd / priced) * 1e6,
    periods: (summary.periods ?? []).filter((p) => p.byModel?.[key]).map((p) => ({ key: p.key, byProvider: { [m.provider]: p.byModel[key] }, costUsd: p.byModel[key].costUsd, totalTokens: p.byModel[key].totalTokens })),
  };
}

/** The price editor's rows: every model with its own price or mapping, then the rest of the usage. */
export function priceRows(overrides, models) {
  const rows = Object.entries(overrides ?? {}).map(([model, p]) => ({ model, mapTo: p.mapTo ?? "", input: p.input ?? "", output: p.output ?? "", cacheRead: p.cacheRead ?? "", cacheWrite: p.cacheWrite ?? "", custom: true }));
  const have = new Set(rows.map((r) => r.model.toLowerCase()));
  const rest = [...new Map((models ?? []).map((m) => [m.model.toLowerCase(), m])).values()].filter((m) => !have.has(m.model.toLowerCase()))
    .sort((a, b) => (b.unpricedTokens ?? 0) - (a.unpricedTokens ?? 0) || b.totalTokens - a.totalTokens);
  return [...rows, ...rest.map((m) => ({ model: m.model, mapTo: "", input: "", output: "", cacheRead: "", cacheWrite: "", custom: false, unpriced: (m.unpricedTokens ?? 0) > 0 }))];
}

const isPrice = (text) => /^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(text);

/** What saving one edited row means: null (nothing to do), { rm }, { set, flags } or { error }. */
export function priceChange(before, after) {
  const clean = Object.fromEntries(["model", "mapTo", "input", "output", "cacheRead", "cacheWrite"].map((k) => [k, String(after[k] ?? "").trim()]));
  const same = ["mapTo", "input", "output", "cacheRead", "cacheWrite"].every((k) => clean[k] === String(before?.[k] ?? "").trim());
  const blank = ["mapTo", "input", "output", "cacheRead", "cacheWrite"].every((k) => clean[k] === "");
  if (!clean.model) return blank ? null : { error: "Enter a model ID." };
  if (same && before) return null;
  if (blank) return before?.custom ? { rm: clean.model } : null;
  for (const k of ["input", "output", "cacheRead", "cacheWrite"]) if (clean[k] !== "" && !isPrice(clean[k])) return { error: `${clean.model}: prices are numbers, 0 or more.` };
  if ((clean.input === "") !== (clean.output === "")) return { error: `${clean.model}: give both an input and an output price.` };
  if (clean.input === "" && (clean.cacheRead !== "" || clean.cacheWrite !== "")) return { error: `${clean.model}: cache prices need input and output prices.` };
  if (clean.input === "" && clean.mapTo === "") return { error: `${clean.model}: give prices or a model to map to.` };
  if (clean.mapTo.toLowerCase() === clean.model.toLowerCase()) return { error: `${clean.model}: a model cannot map to itself.` };
  const flags = [];
  for (const [k, flag] of [["input", "--input"], ["output", "--output"], ["cacheRead", "--cache-read"], ["cacheWrite", "--cache-write"], ["mapTo", "--map-to"]]) if (clean[k] !== "") flags.push(flag, clean[k]);
  return { set: clean.model, flags };
}

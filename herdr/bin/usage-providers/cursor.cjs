"use strict";
// Cursor usage, after t3code's provider-cursor accountUsage.ts, CursorUsageAccounts.ts and
// usageLimits.ts. Cursor keeps no local token log: history and limits come from the account's
// dashboard API, so every read here sends a credential and runs only with allowCredentials.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const provider = "cursor";
const label = "Grok Build";
const API = "https://api2.cursor.sh";
const DASHBOARD = "/aiserver.v1.DashboardService/";
const PAGE_SIZE = 1000;
const NEEDS_ACCESS = "Cursor usage needs your Cursor sign-in: run `herdr-usage access allow cursor`.";
const NO_KEY = "Cursor usage needs a Cursor user API key in CURSOR_API_KEY.";
const READ_ERROR = "Cursor account usage could not be read.";
const SIGN_IN_ERROR = "Sign in to Cursor again to read account usage.";

const obj = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const trimmed = (v) => (typeof v === "string" ? v.trim() : "");

// Grok's xAI first-party rate entry has no bare alias.
function cursorRateModel(model) {
  const base = model.replace(/^cursor-/, "").replace(/(?:-thinking)?(?:-(?:none|minimal|low|medium|high|xhigh|max))?(?:-fast)?$/, "");
  return base.startsWith("grok-") ? `xai/${base}` : base;
}

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    return `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, e]) => `${JSON.stringify(k)}:${canonicalJson(e)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** How many events at the end of the previous page are repeated at the start of this one (KMP). */
function boundaryOverlap(previous, current) {
  const seq = [...current, "", ...previous];
  const len = seq.map(() => 0);
  for (let i = 1; i < seq.length; i++) {
    let n = len[i - 1];
    while (n > 0 && seq[i] !== seq[n]) n = len[n - 1];
    if (seq[i] === seq[n]) n++;
    len[i] = n;
  }
  return len.at(-1) ?? 0;
}

// redirect "error": the token is never forwarded through a redirect.
function post(fetchFn, url, token, body, signal, headers = {}) {
  return fetchFn(url, {
    method: "POST", redirect: "error", body,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  });
}

/** Trades a user API key for the access token Cursor's RPCs accept, as `@cursor/sdk` does. */
async function exchangeApiKey(fetchFn, apiKey, signal) {
  const res = await post(fetchFn, `${API}/auth/exchange_user_api_key`, apiKey, "{}", signal);
  if (!res.ok) throw new Error("API key exchange failed");
  const { accessToken } = obj(await res.json());
  if (typeof accessToken !== "string" || !accessToken) throw new Error("API key exchange failed");
  return accessToken;
}

async function readSession(fetchFn, apiKey, signal) {
  const accessToken = await exchangeApiKey(fetchFn, apiKey, signal);
  let claims;
  try { claims = obj(JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"))); } catch { claims = {}; }
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("Invalid authentication");
  const membership = async (method) => {
    const res = await post(fetchFn, `${API}${DASHBOARD}${method}`, accessToken, "{}", signal, { "connect-protocol-version": "1" });
    if (!res.ok) throw new Error("Account membership request failed");
    const body = obj(await res.json());
    if ("error" in body || "message" in body || "code" in body) throw new Error("Account membership error response");
    return body;
  };
  const [teams, me] = await Promise.all([membership("GetTeams"), membership("GetMe")]);
  const validId = (id) => Number.isSafeInteger(id) && id > 0;
  const teamIds = [...new Set((Array.isArray(teams.teams) ? teams.teams : []).map((t) => obj(t).id))];
  if (!teamIds.every(validId)) throw new Error("Invalid account teams");
  if (!validId(me.userId)) throw new Error("Invalid account user");
  // The account is identified by a hash, so the sign-in subject never reaches a record or a cache.
  return { accessToken, accountKey: sha256(claims.sub), teamIds, userId: me.userId };
}

/** One scope's billed events in [sinceMs, untilMs]: personal history, or the user's own in a team. */
async function readScope(fetchFn, session, teamId, sinceMs, untilMs, signal) {
  const { accessToken, accountKey, userId } = session;
  let total;
  const readPage = async (page) => {
    // A count can include overlapping page boundaries, so leave room to reconcile them.
    if (page > (total === undefined ? 1000 : Math.ceil(total / PAGE_SIZE) * 2 + 1)) throw new Error("Account usage page limit exceeded");
    const body = JSON.stringify({
      page, pageSize: PAGE_SIZE,
      // Cursor decodes both dates as BigInt and rejects fractional milliseconds.
      startDate: String(Math.floor(sinceMs)), endDate: String(Math.ceil(untilMs)),
      ...(teamId === undefined ? {} : { teamId, userId }),
    });
    const res = await post(fetchFn, `${API}${DASHBOARD}GetFilteredUsageEvents`, accessToken, body, signal, { "connect-protocol-version": "1" });
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error(SIGN_IN_ERROR), { signIn: true });
    if (!res.ok) throw new Error("Account usage request failed");
    const parsed = await res.json();
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid account usage page");
    const keys = Object.keys(parsed);
    if ("error" in parsed || "message" in parsed || "code" in parsed) throw new Error("Account usage error response");
    // An empty answer, or a bare count, is Cursor's way of saying "no events".
    const count = keys.length === 0 ? 0 : parsed.totalUsageEventsCount;
    const events = keys.length === 0 || (keys.length === 1 && keys[0] === "totalUsageEventsCount") ? [] : parsed.usageEventsDisplay;
    if ((count !== undefined && (!Number.isSafeInteger(count) || count < 0 || (total !== undefined && count !== total))) || !Array.isArray(events) || events.length > PAGE_SIZE) {
      throw new Error("Inconsistent account usage page");
    }
    if (count !== undefined) total = count;
    return events;
  };

  const rows = []; // one slot per raw event: a record, or null for an event that carries no usage
  const pages = [];
  const ahead = [];
  let previous = [];
  for (let page = 1; ; page++) {
    // A page takes about a second, so those the first one's count implies are requested six ahead.
    while (ahead.length < Math.min(6, Math.ceil((total ?? 0) / PAGE_SIZE) - page + 1)) {
      const next = readPage(page + ahead.length);
      next.catch(() => {}); // surfaces when consumed; an abandoned one must not crash the process
      ahead.push(next);
    }
    const events = await (ahead.shift() ?? readPage(page));
    const start = rows.length;
    const first = obj(events[0]).timestamp;
    // Equal raw events have equal timestamps, so disjoint pages skip the canonical comparison.
    const mayOverlap = (typeof first !== "string" && typeof first !== "number") || previous.some((e) => obj(e).timestamp === first);
    const overlap = mayOverlap ? boundaryOverlap(previous.map(canonicalJson), events.map(canonicalJson)) : 0;
    previous = events;
    for (const raw of events) {
      const event = obj(raw);
      if (event.tokenUsage === undefined || event.tokenUsage === null) { rows.push(null); continue; }
      const usage = obj(event.tokenUsage);
      for (const k of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalCents"]) {
        const v = usage[k];
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new Error("Invalid account usage totals");
      }
      const ts = typeof event.timestamp === "string" && event.timestamp.trim() !== "" ? Number(event.timestamp) : event.timestamp;
      if (typeof ts !== "number" || !Number.isFinite(ts) || typeof event.model !== "string" || !event.model) throw new Error("Invalid account usage event");
      if (ts < sinceMs || ts > untilMs) { rows.push(null); continue; }
      const record = {
        provider, ts, model: event.model, rateModel: cursorRateModel(event.model),
        session: typeof event.conversationId === "string" ? event.conversationId : "", speed: "standard", key: null,
        input: tok(usage.inputTokens), cacheRead: tok(usage.cacheReadTokens), cacheWrite: tok(usage.cacheWriteTokens), output: tok(usage.outputTokens), cacheWrite1h: 0,
        reportedCostUsd: typeof usage.totalCents === "number" ? usage.totalCents / 100 : null,
      };
      // Cursor gives no event id. Hashed as t3code hashes it, so both tools derive the same key.
      const identity = { uncachedInputTokens: record.input, cachedInputTokens: record.cacheRead, cacheCreationTokens: record.cacheWrite, outputTokens: record.output, reasoningTokens: 0 };
      record.key = sha256(JSON.stringify([...(teamId === undefined ? [] : [teamId]), ts, record.model, record.session, identity, record.reportedCostUsd]));
      rows.push(record);
    }
    pages.push({ start, end: rows.length, overlap });
    if (events.length < PAGE_SIZE) break;
  }

  if (total !== undefined && rows.length < total) throw new Error("Incomplete account usage pages");
  // The final count proves which boundary copies to drop, including events without usage.
  let surplus = total === undefined ? 0 : rows.length - total;
  const records = [];
  const occurrences = new Map();
  for (const page of pages) {
    const drop = Math.min(surplus, page.overlap);
    surplus -= drop;
    for (let i = page.start + drop; i < page.end; i++) {
      const record = rows[i];
      if (record === null) continue;
      // Identical billed rows are real: an occurrence index keeps each of them.
      const n = occurrences.get(record.key) ?? 0;
      occurrences.set(record.key, n + 1);
      record.key = `cursor-account:${accountKey}:${record.key}:${n}`;
      records.push(record);
    }
  }
  if (surplus !== 0) throw new Error("Inconsistent account usage boundaries");
  return records;
}

/** A Cursor account's usage in [sinceMs, untilMs] -> { accountKey, records, error }. Never throws. */
async function readAccountUsage({ apiKey, sinceMs, untilMs, fetch: fetchFn = globalThis.fetch }) {
  let accountKey = null;
  try {
    if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs < 0 || sinceMs > untilMs) throw new Error("Invalid date window");
    const signal = AbortSignal.timeout(60000);
    const session = await readSession(fetchFn, apiKey, signal);
    accountKey = session.accountKey;
    const records = [];
    // Omitting teamId returns personal history; team history is filtered to the current user.
    for (const teamId of [undefined, ...session.teamIds]) records.push(...(await readScope(fetchFn, session, teamId, sinceMs, untilMs, signal)));
    return { accountKey, records, error: null };
  } catch (e) {
    // Only the two fixed messages leave here: a transport error can quote the request.
    return { accountKey, records: [], error: e && e.signIn ? SIGN_IN_ERROR : READ_ERROR };
  }
}

async function scan({ sinceMs = 0, env = process.env, allowCredentials, fetch: fetchFn, now = Date.now() } = {}) {
  const source = { provider, dir: "cursor-account", status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  if (allowCredentials !== true) return { records: [], source: { ...source, status: "missing", message: NEEDS_ACCESS } };
  const apiKey = trimmed(env.CURSOR_API_KEY);
  if (!apiKey) return { records: [], source: { ...source, status: "missing", message: NO_KEY } };
  const read = await readAccountUsage({ apiKey, sinceMs: Math.max(0, sinceMs), untilMs: now, fetch: fetchFn });
  if (read.error !== null) return { records: [], source: { ...source, status: "failed", failedFiles: 1, message: read.error } };
  return { records: read.records, source: { ...source, dir: `cursor-account:${read.accountKey}`, scannedFiles: 1 } };
}

const WINDOWS = [["totalPercentUsed", "Overall"], ["autoPercentUsed", "Cursor Models"], ["apiPercentUsed", "Other Models"]];

/** GetCurrentPeriodUsage answer -> { windows } or { windows: [], unavailable }. The dashboard percentages include bonus usage. */
function cursorLimits(response) {
  const r = obj(response), plan = obj(r.planUsage);
  const end = Number(r.billingCycleEnd), start = Number(r.billingCycleStart);
  const resetsAt = end > 0 && !Number.isNaN(new Date(end).getTime()) ? new Date(end).toISOString() : undefined;
  const mins = resetsAt && start > 0 ? Math.round((end - start) / 60000) : 0;
  const windows = [];
  for (const [id, name] of WINDOWS) {
    if (typeof plan[id] !== "number" || !Number.isFinite(plan[id])) continue;
    windows.push({ id, kind: "monthly", label: name, usedPercent: Math.max(0, Math.min(100, plan[id])), ...(resetsAt ? { resetsAt } : {}), ...(mins > 0 ? { windowDurationMins: mins } : {}) });
  }
  return windows.length > 0 ? { windows } : { windows: [], unavailable: { reason: "unsupported", message: "Cursor reported no plan usage for this account." } };
}

async function limits({ home, env = process.env, allowCredentials, fetch: fetchFn = globalThis.fetch } = {}) {
  const unavailable = (reason, message) => ({ provider, label, windows: [], unavailable: { reason, message } });
  if (allowCredentials !== true) return unavailable("unsupported", NEEDS_ACCESS);
  const endpoint = (trimmed(env.CURSOR_API_ENDPOINT) || API).replace(/\/$/, "");
  let token = trimmed(env.CURSOR_AUTH_TOKEN);
  const apiKey = trimmed(env.CURSOR_API_KEY);
  if (!token && !apiKey) return home && fs.existsSync(path.join(home, ".cursor")) ? unavailable("unsupported", NO_KEY) : null;
  try {
    if (!token) {
      // The key is only ever exchanged with Cursor itself, never sent to a proxy.
      if (endpoint !== API) return unavailable("unsupported", "Grok Build usage for an API key requires the default Cursor endpoint.");
      token = await exchangeApiKey(fetchFn, apiKey);
    }
    const res = await post(fetchFn, `${endpoint}${DASHBOARD}GetCurrentPeriodUsage`, token, "{}", undefined, { "connect-protocol-version": "1", "x-cursor-client-type": "cli" });
    if (!res.ok) throw new Error("Usage limits request failed");
    return { provider, label, ...cursorLimits(await res.json()) };
  } catch {
    return unavailable("probeFailed", "Grok Build could not read usage limits.");
  }
}

module.exports = { provider, label, scan, limits, cursorRateModel, cursorLimits, readAccountUsage, boundaryOverlap, NEEDS_ACCESS };

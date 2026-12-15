// OpenCode usage for herdr-usage: assistant messages in opencode*.db (SQLite, both the `message`
// and OpenCode 2 `session_message` tables) and the older storage/message/**/*.json files.
// The method follows t3code (packages/provider-opencode/src/server/usage.ts and usageLimits.ts).
"use strict";

const fs = require("fs");
const path = require("path");

const PROVIDER = "opencode";
const LABEL = "OpenCode";
const DB_NAME = /^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/;
const PARTIAL = "Some OpenCode history could not be read.";
const GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
// OpenCode provider IDs whose bare model IDs LiteLLM prices under its own prefix.
const LITELLM_PREFIXES = new Map([["opencode-go", "opencode_go"]]);
const OPENCODE_GATEWAYS = new Set(["opencode", "opencode-go"]);

const obj = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const str = (v) => (typeof v === "string" ? v : "");
const expandHome = (v, home) => (v === "~" ? home : v.startsWith("~/") || v.startsWith("~\\") ? path.join(home, v.slice(2)) : v);

/** One stored message (JSON text) -> its usage record, or null when it is not a billed assistant reply.
 *  The row's own id, session and creation time win over what the body says. */
function parseMessage(source, fallback = {}) {
  let message;
  try { message = obj(JSON.parse(source)); } catch { return null; }
  if (message.role !== undefined && message.role !== "assistant") return null;
  const usage = obj(message.tokens);
  const cache = obj(usage.cache);
  const ref = obj(message.model);
  const model = str(ref.id) || str(ref.modelID) || str(message.modelID);
  const providerId = str(ref.providerID) || str(message.providerID);
  const ts = obj(message.time).created ?? fallback.ts;
  if (!model || typeof ts !== "number" || !Number.isFinite(ts)) return null;
  const record = {
    provider: PROVIDER, ts, model, session: fallback.session || str(message.sessionID), speed: "standard", key: null,
    input: tok(usage.input), cacheRead: tok(cache.read), cacheWrite: tok(cache.write),
    output: tok(usage.output) + tok(usage.reasoning), cacheWrite1h: 0, reportedCostUsd: null,
  };
  if (record.input + record.cacheRead + record.cacheWrite + record.output === 0) return null;
  const id = fallback.id || str(message.id);
  if (id) record.key = `opencode:${id}`;
  const prefix = LITELLM_PREFIXES.get(providerId);
  if (prefix !== undefined && !model.includes("/")) record.rateModel = `${prefix}/${model}`;
  // OpenCode records zero for unknown rates and paid subscriptions alike, so only its own
  // gateways' free models report zero; list prices estimate every other zero.
  const cost = message.cost;
  const free = OPENCODE_GATEWAYS.has(providerId) && model.endsWith("-free");
  if (typeof cost === "number" && Number.isFinite(cost) && (cost > 0 || (free && cost === 0))) record.reportedCostUsd = cost;
  return record;
}

/** OPENCODE_DATA_DIR (comma separated), else $XDG_DATA_HOME/opencode, else ~/.local/share/opencode. */
function dataDirs({ home, env = {} }) {
  const listed = str(env.OPENCODE_DATA_DIR).split(",").map((v) => v.trim()).filter(Boolean);
  const dataHome = str(env.XDG_DATA_HOME).trim();
  const roots = listed.length ? listed : [path.join(dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home, ".local", "share"), "opencode")];
  return [...new Set(roots.map((root) => {
    const resolved = path.resolve(expandHome(root, home));
    try { return fs.realpathSync(resolved); } catch { return resolved; }
  }))];
}

/** Every billed row of one database since sinceMs, oldest rowid first. False when it has no message table. */
function readDatabase(file, sinceMs, add) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // Fail promptly on a live writer's lock; one read transaction sees one snapshot.
    db.exec("PRAGMA busy_timeout = 100");
    db.exec("BEGIN");
    const names = (sql) => new Set(db.prepare(sql).all().map((row) => row.name));
    const tables = names("SELECT name FROM sqlite_master WHERE type = 'table'");
    const columnsOf = (table) => names(`PRAGMA table_info(${table})`);
    // A fork copies its parent's messages through the boundary under new ids, keeping seq, creation
    // time and data. Resolve each fork to its last copied seq so a copy names its original as
    // (session, seq). A fork whose boundary is gone keeps its usage.
    const forks = new Map();
    if (tables.has("session_v2") && tables.has("session_message") && columnsOf("session_message").has("seq") && columnsOf("session_v2").has("fork_boundary")) {
      const resolved = db.prepare(
        `SELECT fork.id, fork.fork_session_id AS parent, fork.time_created AS created,
           (SELECT MAX(copied.seq) FROM session_message AS copied
            WHERE copied.session_id = fork.fork_session_id
              AND CASE json_extract(fork.fork_boundary, '$.type')
                WHEN 'through' THEN copied.seq <= boundary.seq
                WHEN 'before' THEN copied.seq < boundary.seq
              END) AS last_copied_seq
         FROM session_v2 AS fork
         JOIN session_message AS boundary
           ON boundary.session_id = fork.fork_session_id
          AND boundary.id = json_extract(fork.fork_boundary, '$.messageID')
         WHERE fork.fork_session_id IS NOT NULL AND json_valid(fork.fork_boundary)`,
      ).all();
      for (const row of resolved) {
        if (typeof row.last_copied_seq !== "number" || typeof row.created !== "number") continue;
        forks.set(str(row.id), { parent: str(row.parent), lastCopiedSeq: row.last_copied_seq, created: row.created });
      }
    }
    const original = (session, seq, created) => {
      const visited = new Set();
      for (let fork = forks.get(session); fork && seq <= fork.lastCopiedSeq && created < fork.created && !visited.has(session); fork = forks.get(session)) {
        visited.add(session);
        session = fork.parent;
      }
      return `${session}:${seq}`;
    };
    const originals = new Set();
    for (const table of ["message", "session_message"]) {
      if (!tables.has(table)) continue;
      const columns = columnsOf(table);
      const timed = columns.has("time_created");
      const lineage = table === "session_message" && forks.size > 0 && columns.has("seq") ? "seq" : "NULL";
      // OpenCode 2 records a compaction request's spend on its compaction message.
      const where = table === "session_message" ? ["type IN ('assistant', 'compaction')"] : [];
      if (timed) where.push("time_created >= ?");
      // Filter and project in SQLite: user diffs and assistant bodies can be hundreds of MB.
      where.push(`CASE WHEN typeof(data) = 'text' AND json_valid(data)
        THEN json_type(data, '$.role') IS NULL OR data ->> '$.role' = 'assistant' END`);
      const rows = db.prepare(
        `SELECT id, session_id, ${timed ? "time_created" : "NULL"} AS created, ${lineage} AS seq, json_object(
           'tokens', data -> '$.tokens', 'cost', data -> '$.cost',
           'model', data -> '$.model', 'modelID', data -> '$.modelID', 'providerID', data -> '$.providerID',
           'time', data -> '$.time', 'id', data -> '$.id', 'sessionID', data -> '$.sessionID'
         ) AS data
         FROM ${table} WHERE ${where.join(" AND ")} ORDER BY rowid`,
      ).iterate(...(timed ? [sinceMs] : []));
      for (const row of rows) {
        const record = parseMessage(str(row.data), { id: str(row.id), session: str(row.session_id), ...(typeof row.created === "number" ? { ts: row.created } : {}) });
        if (record === null) continue;
        if (typeof row.seq === "number") {
          const copyOf = original(record.session, row.seq, record.ts);
          if (originals.has(copyOf)) continue;
          originals.add(copyOf);
        }
        add(record);
      }
    }
    return tables.has("message") || tables.has("session_message");
  } finally {
    db.close();
  }
}

/** Every usage record with ts >= sinceMs. Never throws: an unreadable source is a status. */
function scan({ sinceMs = 0, home, env = {} }) {
  const source = { provider: PROVIDER, dir: "", status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  const records = [];
  try {
    const roots = dataDirs({ home, env });
    source.dir = roots.join(",");
    const seen = new Set();
    let found = false;
    const add = (record) => {
      if (record === null || record.ts < sinceMs) return;
      if (record.key !== null) {
        if (seen.has(record.key)) return;
        seen.add(record.key);
      }
      records.push(record);
    };
    const fail = (counted = 1) => { source.failedFiles += counted; source.status = "partial"; source.message = PARTIAL; };
    const gone = (e) => e && e.code === "ENOENT";
    for (const root of roots) {
      let databases = [];
      try {
        // lstat: a symlinked database is someone else's file.
        databases = fs.readdirSync(root)
          .filter((name) => DB_NAME.test(name) && fs.lstatSync(path.join(root, name), { throwIfNoEntry: false })?.isFile())
          .sort((a, b) => (a === "opencode.db" ? -1 : b === "opencode.db" ? 1 : a.localeCompare(b)));
      } catch (e) { if (!gone(e)) fail(0); }
      for (const name of databases) {
        found = true;
        source.scannedFiles++;
        try { if (!readDatabase(path.join(root, name), sinceMs, add)) fail(); } catch { fail(); }
      }
      // Messages a database already holds were migrated from these files; they count once.
      const directories = [path.join(root, "storage", "message")];
      while (directories.length > 0) {
        const directory = directories.pop();
        let entries;
        try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (e) { if (!gone(e)) fail(0); continue; }
        for (const entry of entries) {
          const file = path.join(directory, entry.name);
          if (entry.isDirectory()) directories.push(file);
          else if (entry.isFile() && entry.name.endsWith(".json")) {
            found = true;
            const id = entry.name.slice(0, -5);
            try {
              // Messages cannot postdate file mtime; older files hold no in-window usage.
              if (seen.has(`opencode:${id}`) || fs.statSync(file).mtimeMs < sinceMs) continue;
              source.scannedFiles++;
              add(parseMessage(fs.readFileSync(file, "utf8"), { id }));
            } catch (e) { if (!gone(e)) fail(); }
          }
        }
      }
    }
    if (!found && source.status === "ok") source.status = "missing";
  } catch (e) {
    source.status = "failed";
    source.message = `OpenCode history could not be read (${(e && (e.code || e.message)) || "error"}).`;
  }
  return { records, source };
}

// ------------------------------------------------------------------ OpenCode Go limits

const clamp = (p) => (Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0);
const GO_WINDOWS = [["rolling", "session", "Session", 300], ["weekly", "weekly", "Weekly", 10080], ["monthly", "monthly", "Monthly", undefined]];

/** The Go usage answer -> windows, or null when it is not the expected shape. */
function goLimits(body) {
  const usage = obj(obj(body).usage);
  const windows = [];
  for (const [key, kind, label, mins] of GO_WINDOWS) {
    const w = obj(usage[key]);
    const resets = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : NaN;
    if (typeof w.percent !== "number" || !Number.isFinite(w.percent) || Number.isNaN(resets)) return null;
    windows.push({ id: `go_${key}`, kind, label: `Go · ${label}`, usedPercent: clamp(w.percent), resetsAt: new Date(resets).toISOString(), ...(mins === undefined ? {} : { windowDurationMins: mins }) });
  }
  return windows;
}

/** OpenCode 2 keeps connected accounts in its database. Only a key for OpenCode's own console counts. */
function storedKey(databasePath, integrationId) {
  try {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 100");
      // Select before decoding so an OAuth or self-hosted connection cannot fall through to
      // another stored account. NULL-active rows predate the selection flag.
      const row = db.prepare("SELECT value FROM credential WHERE integration_id = ? AND active IS NOT 0 ORDER BY active DESC, time_created DESC, id DESC LIMIT 1").get(integrationId);
      const stored = JSON.parse(row.value);
      if (stored.type !== "key" || typeof stored.key !== "string") return undefined;
      const server = stored.metadata?.server;
      if (typeof server === "string") {
        const url = new URL(server);
        if (`${url.origin}${url.pathname.replace(/\/+$/, "")}` !== "https://opencode.ai/console") return undefined;
      }
      return stored.key.trim();
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

/** Candidate Go API keys, most authoritative first. Throws on an unreadable auth.json. */
function goKeys(dataDir, env) {
  let contents = env.OPENCODE_AUTH_CONTENT;
  if (!contents) {
    try { contents = fs.readFileSync(path.join(dataDir, "auth.json"), "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; contents = "{}"; }
  }
  const api = obj(obj(JSON.parse(contents))["opencode-go"]);
  // OpenCode overlays stored API credentials after environment credentials.
  const goKey = api.type === "api" && typeof api.key === "string" ? api.key : env.OPENCODE_API_KEY;
  // Inline auth explicitly overrides local credentials, including the Console connection.
  const databaseFile = env.OPENCODE_DB ?? "opencode.db";
  const stored = env.OPENCODE_AUTH_CONTENT || databaseFile === ":memory:" ? [] : ["opencode", "opencode-go"].map((id) => storedKey(path.resolve(dataDir, databaseFile), id));
  return [...new Set([...stored, str(goKey).trim()].filter(Boolean))];
}

/** OpenCode Go's session/weekly/monthly windows. The only way to read them is to send the Go API key
 *  to opencode.ai, so nothing is read or sent unless allowCredentials is true. */
async function limits({ home, env = {}, allowCredentials = false, fetch: request = globalThis.fetch }) {
  const account = { provider: PROVIDER, label: LABEL };
  const unavailable = (reason, message) => ({ ...account, windows: [], unavailable: { reason, message } });
  const dataDir = path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "opencode");
  if (!fs.existsSync(dataDir) && !env.OPENCODE_AUTH_CONTENT && !env.OPENCODE_API_KEY) return null;
  if (allowCredentials !== true) return unavailable("unsupported", "Allow herdr-usage to read your OpenCode Go API key and send it to opencode.ai to show Go limits.");
  try {
    const keys = goKeys(dataDir, env);
    if (keys.length === 0) return unavailable("unsupported", "No OpenCode Go API key is stored.");
    const signal = AbortSignal.timeout(5000);
    let response;
    for (const key of keys) {
      response = await request(GO_USAGE_URL, { headers: { authorization: `Bearer ${key}` }, signal });
      if (response.status !== 401 && response.status !== 403) break;
    }
    // A valid Zen key can exist without a Go subscription.
    if (response.status === 403) return unavailable("unsupported", "This OpenCode account has no Go subscription.");
    const windows = response.ok ? goLimits(await response.json()) : null;
    if (windows) return { ...account, windows };
  } catch { /* reported below, without the cause: it may quote a credential */ }
  return unavailable("probeFailed", "OpenCode Go could not read usage.");
}

module.exports = { provider: PROVIDER, label: LABEL, scan, limits, parseMessage, dataDirs, goLimits };

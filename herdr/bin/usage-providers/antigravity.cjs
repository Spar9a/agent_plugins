"use strict";
// Antigravity usage, ported from t3code: token counts from the SQLite conversation stores agy keeps
// on disk (protobuf metadata blobs), and subscription limits from `agy usage --json`.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const PROVIDER = "antigravity", LABEL = "Antigravity";

// ------------------------------------------------------------------ protobuf

const utf8 = new TextDecoder("utf-8", { fatal: true });
const set = (...n) => new Set(n);
const ROOT = set(1), GEN = set(3, 4, 9, 17, 19, 21), STEP = set(1, 8, 9, 24, 28), STEP_MODEL = set(1, 8, 12);
const USAGE = set(1, 2, 3, 4, 5, 7, 9, 10, 11, 12), RETRY = set(2), TIME_WRAPPER = set(4), TIMESTAMP = set(1, 2), TRAJECTORY = set(2);
const bad = () => { throw new Error("Invalid Antigravity protobuf"); };

/** One message level -> Map<field number, values>: varints as numbers, length-delimited as bytes. */
function fields(bytes, wanted) {
  let offset = 0;
  const result = new Map();
  const varint = () => {
    const first = bytes[offset++];
    if (first === undefined) bad();
    if (first < 128) return first;
    let value = BigInt(first & 127);
    for (let shift = 7n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === undefined || (shift === 63n && byte > 1)) bad();
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
    }
    return bad();
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (typeof tag !== "number" || tag < 8) bad();
    const number = Math.floor(tag / 8), wire = tag % 8;
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1 || wire === 5 || wire === 2) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (typeof length !== "number" || length > bytes.length - offset) bad();
      offset += length;
      if (wire !== 2) continue;
      value = bytes.subarray(offset - length, offset);
    } else bad();
    if (wanted && !wanted.has(number)) continue;
    const entries = result.get(number);
    if (entries) entries.push(value); else result.set(number, [value]);
  }
  return result;
}

const first = (msg, key) => { const v = msg.get(key); return v ? v[0] : undefined; };
const numberAt = (msg, key) => { const v = first(msg, key); return typeof v === "number" ? v : 0; };
const bytesAt = (msg, key) => { const v = first(msg, key); return v instanceof Uint8Array ? v : undefined; };
const nested = (msg, key, wanted) => { const b = bytesAt(msg, key); return b ? fields(b, wanted) : new Map(); };
const textAt = (msg, key) => { const b = bytesAt(msg, key); return b ? utf8.decode(b).trim() : ""; };
const timestamp = (msg) => { const s = numberAt(msg, 1); return s > 0 ? s * 1000 + Math.floor(numberAt(msg, 2) / 1e6) : null; };

// ------------------------------------------------------------------ models

// Offline fallback for records without names; new names are learned from the scanned metadata.
const MODEL_IDS = {
  246: "gemini-2.5-pro", 312: "gemini-2.5-flash", 313: "gemini-2.5-flash-thinking", 329: "gemini-2.5-flash-thinking", 330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4", 282: "claude-sonnet-4", 290: "claude-opus-4", 291: "claude-opus-4", 333: "claude-sonnet-4-5", 334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5", 341: "claude-haiku-4-5", 342: "gpt-oss-120b-medium", 1026: "claude-opus-4-6", 1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro", 1036: "gemini-3.1-pro", 1037: "gemini-3.1-pro", 1018: "gemini-3-flash-preview", 1084: "gemini-3-flash-preview", 1047: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium", 1021: "gemini-3.1-flash-image", 1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high", 1072: "gemini-3.6-flash-medium", 1073: "gemini-3.6-flash-low", 1132: "gemini-3.5-flash-high", 1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low", 1196: "gemini-3.6-flash", 1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high", 1299: "gemini-3.7-flash-medium", 1300: "gemini-3.7-flash-low", 1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high", 1319: "gemini-3.8-flash-medium", 1320: "gemini-3.8-flash-low", 1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5", 1417: "gemini-4-argon", 1418: "gemini-4-argon", 1419: "gemini-4-argon", 1427: "gemini-4-carbon", 1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen", 1526: "gemini-4-hydrogen", 1527: "gemini-4-hydrogen", 1532: "gemini-4-neon", 1533: "gemini-4-neon",
  1537: "gemini-pro-orchestrator-neon", 1667: "gemini-pro-orchestrator", 1669: "gemini-4-hydrogen-orchestrator", 1681: "gemini-pro-orchestrator-argon",
};

const ROUTED_FLASH = /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/;

/** Effort and routing variants share the base model's price. */
function rateModel(model) {
  const base = model.replace(/-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/, "");
  if (ROUTED_FLASH.test(model)) return "gemini-3.5-flash";
  if (model === "gemini-3.7-flash-safety-le") return "gemini-3.7-flash";
  if (model === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (model === "gemini-pro-orchestrator-argon" || model === "gemini-pro-orchestrator-g1-pro") return "gemini-4-argon";
  if (model === "gemini-pro-orchestrator") return "gemini-4-carbon";
  return base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
}

/** "Claude Opus 4.6 (Thinking)" -> "claude-opus-4-6-thinking". */
function modelName(name) {
  if (!name) return "";
  const n = name.toLowerCase().replace(/\s*\(([^)]*)\)\s*$/, "-$1").replace(/\s+/g, "-");
  return n.startsWith("claude-") ? n.replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, "claude-$2-$1").replaceAll(".", "-") : n;
}

const isConcrete = (model) => /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) && !ROUTED_FLASH.test(model);

// An id seen with two differently priced names is ambiguous (null) and never used as a fallback.
function rememberModel(models, id, model) {
  const previous = models.get(id);
  if (previous === undefined) models.set(id, model);
  else if (previous !== model && (previous === null || model === null || rateModel(previous) !== rateModel(model))) models.set(id, null);
}

// ------------------------------------------------------------------ conversation stores

/** A gen_metadata.data or steps.metadata blob -> { model, modelId, ts, usages } (usages: the call plus its retries). */
function metadata(bytes, step) {
  const root = fields(bytes, step ? STEP : ROOT);
  if (!step && !bytesAt(root, 1)) throw new Error("Missing Antigravity generation metadata");
  const data = step ? root : nested(root, 1, GEN);
  const model = step ? nested(data, 24, STEP_MODEL) : data;
  const usage = bytesAt(data, step ? 9 : 4);
  const primary = usage && fields(usage, USAGE);
  const usages = primary ? [primary] : [];
  for (const retry of data.get(step ? 28 : 17) || []) {
    if (!(retry instanceof Uint8Array)) throw new Error("Invalid retry metadata");
    const retryUsage = bytesAt(fields(retry, RETRY), 2);
    if (retryUsage) usages.push(fields(retryUsage, USAGE));
  }
  const names = [textAt(model, step ? 12 : 19), textAt(model, step ? 8 : 21)].map(modelName);
  return {
    model: names.find(isConcrete) ?? names.find((n) => n && !/^model[_-]/.test(n)) ?? "",
    modelId: numberAt(model, step ? 1 : 3) || (primary ? numberAt(primary, 1) : 0),
    ts: step ? (timestamp(nested(data, 8, TIMESTAMP)) ?? timestamp(nested(data, 1, TIMESTAMP))) : timestamp(nested(nested(data, 9, TIME_WRAPPER), 4, TIMESTAMP)),
    usages,
  };
}

/** Steps and generations describe the same calls; every usage becomes a candidate, merged later by its response ids. */
function usageCandidates(session, generations, steps, trajectoryTs, fallbackTs) {
  const out = [];
  const byIdx = new Map(generations.map(({ idx, entry }) => [idx, entry]));
  for (const [source, entries] of [["step", steps], ["generation", generations]]) {
    entries.forEach(({ idx, entry }, index) => entry.usages.forEach((usage, usageIndex) => {
      const modelId = numberAt(usage, 1) || entry.modelId;
      const generation = source === "step" ? byIdx.get(idx) : undefined;
      // A retry can use a different model than its enclosing generation or step.
      const matches = (m) => modelId === 0 || m.modelId === modelId;
      const model = matches(entry) && entry.model ? entry.model : generation && matches(generation) ? generation.model : "";
      const record = {
        provider: PROVIDER, ts: entry.ts ?? trajectoryTs ?? fallbackTs, model, session, speed: "standard", key: null,
        input: numberAt(usage, 2), cacheRead: numberAt(usage, 5), cacheWrite: numberAt(usage, 4),
        output: Math.max(numberAt(usage, 3), numberAt(usage, 9) + numberAt(usage, 10)), cacheWrite1h: 0, reportedCostUsd: null,
      };
      if (record.input + record.cacheRead + record.cacheWrite + record.output === 0) return;
      const keys = [11, 12, 7].flatMap((k) => { const id = textAt(usage, k); return id ? [`antigravity:${k}:${id}`] : []; });
      record.key = keys[0] ?? `antigravity:${session}:${source}:${index}:${usageIndex}`;
      out.push({ record, modelId, modelQuality: isConcrete(model) ? 4 : model ? 1 : 0, keys, timestampQuality: entry.ts !== null ? 2 : trajectoryTs !== null ? 1 : 0 });
    }));
  }
  return out;
}

/** One .db -> { candidates, models }, or null when it is not a conversation store. Throws when unreadable. */
function readDatabase(file, session, fallbackTs) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    db.exec("BEGIN");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    // Not a conversation store, e.g. agy's conversation_summaries.db index.
    if (!tables.has("gen_metadata") && !tables.has("steps")) return null;
    const read = (query, step) => {
      const entries = [];
      for (const row of db.prepare(query).iterate()) {
        if (step && row.data === null) continue;
        if (typeof row.idx !== "number" || !(row.data instanceof Uint8Array)) throw new Error("Invalid Antigravity metadata row");
        entries.push({ idx: row.idx, entry: metadata(row.data, step) });
      }
      return entries.sort((a, b) => a.idx - b.idx);
    };
    const generations = tables.has("gen_metadata") ? read("SELECT idx, data FROM gen_metadata ORDER BY rowid", false) : [];
    let trajectoryTs = null;
    if (tables.has("trajectory_metadata_blob")) {
      for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob").all()) {
        if (!(row.data instanceof Uint8Array)) throw new Error("Invalid Antigravity metadata row");
        trajectoryTs ??= timestamp(nested(fields(row.data, TRAJECTORY), 2, TIMESTAMP));
      }
    }
    const steps = tables.has("steps") ? read("SELECT idx, metadata AS data FROM steps ORDER BY rowid", true) : [];
    const models = new Map();
    for (const { entry } of [...generations, ...steps]) if (entry.modelId > 0 && isConcrete(entry.model)) rememberModel(models, entry.modelId, entry.model);
    return { candidates: usageCandidates(session, generations, steps, trajectoryTs, fallbackTs), models };
  } finally {
    try { db.exec("ROLLBACK"); } catch {}
    try { db.close(); } catch {}
  }
}

const CHANNELS = ["input", "cacheRead", "cacheWrite", "output"];

/** Names every candidate, then merges the ones sharing a response id (union-find) across all stores:
 *  best-known model, most exact timestamp, max of each token channel, owned by the first store seen. */
function resolveCandidates(stores) {
  const models = new Map();
  for (const { models: learned } of stores) for (const [id, model] of learned) rememberModel(models, id, model);
  const identities = new Map();
  const groups = [];
  const find = (i) => {
    let root = i;
    while (groups[root].parent !== root) root = groups[root].parent;
    while (i !== root) { const parent = groups[i].parent; groups[i].parent = root; i = parent; }
    return root;
  };
  const merge = (left, right) => {
    let a = find(left), b = find(right);
    if (a === b) return;
    if (groups[a].size < groups[b].size) [a, b] = [b, a];
    const target = groups[a], source = groups[b];
    const owner = target.owner < source.owner ? target : source;
    const bestModel = source.modelQuality === target.modelQuality ? owner : source.modelQuality > target.modelQuality ? source : target;
    const bestTime = source.timestampQuality > target.timestampQuality || (source.timestampQuality === target.timestampQuality && source.record.ts < target.record.ts) ? source : target;
    const record = { ...owner.record, model: bestModel.record.model, ts: bestTime.record.ts };
    for (const c of CHANNELS) record[c] = Math.max(target.record[c], source.record[c]);
    Object.assign(target, { record, timestampQuality: bestTime.timestampQuality, modelQuality: bestModel.modelQuality, owner: owner.owner, store: owner.store, size: target.size + source.size });
    source.parent = a;
  };
  stores.forEach(({ candidates }, store) => {
    for (const candidate of candidates) {
      const learned = models.get(candidate.modelId);
      const fallback = learned === null ? undefined : MODEL_IDS[candidate.modelId];
      const concrete = candidate.modelQuality === 4;
      const model = (concrete ? candidate.record.model : "") || learned || fallback || candidate.record.model || (candidate.modelId > 0 ? `antigravity-model-${candidate.modelId}` : "antigravity-unknown");
      const index = groups.length;
      groups.push({ ...candidate, record: { ...candidate.record, model }, modelQuality: concrete ? 4 : learned ? 3 : fallback ? 2 : candidate.modelQuality, parent: index, size: 1, owner: index, store });
      for (const key of candidate.keys) {
        const existing = identities.get(key);
        if (existing !== undefined) merge(index, existing);
        identities.set(key, index);
      }
    }
  });
  const perStore = stores.map(() => []);
  groups.forEach((group, index) => {
    if (group.parent !== index) return;
    const rate = rateModel(group.record.model);
    perStore[group.store].push(rate === group.record.model ? group.record : { ...group.record, rateModel: rate });
  });
  return perStore.flat();
}

// ------------------------------------------------------------------ scan

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
const expandHome = (p, home) => (p === "~" ? home : p.startsWith("~/") || p.startsWith("~\\") ? path.join(home, p.slice(2)) : p);

/** Where conversation stores may live: ANTIGRAVITY_DATA_DIR (comma separated) or the known homes of the app, CLI and IDE. */
function dataDirs(home, env = {}) {
  const configured = (env.ANTIGRAVITY_DATA_DIR || "").split(",").map((v) => v.trim()).filter(Boolean);
  const roots = configured.length ? configured : [...["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"].map((n) => path.join(home, ".gemini", n)), path.join(home, ".config", "antigravity")];
  const dirs = new Set();
  for (const root of roots) {
    const resolved = real(path.resolve(expandHome(root, home)));
    const conversations = path.join(resolved, "conversations");
    dirs.add(real(fs.existsSync(conversations) ? conversations : resolved));
  }
  return [...dirs];
}

/** Every *.db under dir, depth first by entry name: the order decides who owns a merged record. */
function walk(dir, found, errors, seen) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
    if (!e || e.code !== "ENOENT") errors.push(dir);
    return false;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file, found, errors, seen);
    else if (entry.isFile() && entry.name.endsWith(".db") && !seen.has(file)) { seen.add(file); found.push(file); }
  }
  return true;
}

function scan({ sinceMs = 0, home, env = process.env } = {}) {
  const source = { provider: PROVIDER, dir: path.join(String(home), ".gemini", "antigravity"), status: "missing", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  try {
    const dirs = dataDirs(home, env);
    const found = [], errors = [], seen = new Set();
    const existing = dirs.filter((dir) => walk(dir, found, errors, seen));
    source.dir = (existing.length ? existing : dirs.slice(0, 1)).join(", ");
    const stores = [];
    for (const file of found) {
      try {
        const data = readDatabase(file, path.basename(file, ".db"), Math.floor(fs.statSync(file).mtimeMs));
        source.scannedFiles += 1;
        if (data) stores.push(data);
      } catch { errors.push(file); }
    }
    source.failedFiles = errors.length;
    source.status = errors.length ? (source.scannedFiles ? "partial" : "failed") : existing.length ? "ok" : "missing";
    if (errors.length) source.message = source.scannedFiles ? "Some Antigravity history could not be read." : "Antigravity history could not be read.";
    return { records: resolveCandidates(stores).filter((r) => r.ts >= sinceMs), source };
  } catch (e) {
    return { records: [], source: { ...source, status: "failed", message: `Antigravity history could not be read: ${(e && e.message) || e}` } };
  }
}

// ------------------------------------------------------------------ limits

const NEEDS_ACCESS = "Antigravity limits need your Antigravity sign-in: run `herdr-usage access allow antigravity`.";
const UPDATE = "Update Antigravity to 1.5.22 or newer to see limits."; // the first release with `agy usage`
const SIGN_IN = "Sign in with Google to see Antigravity limits.";
const FAILED = "Could not read Antigravity limits.";
const unavailable = (reason, message) => ({ provider: PROVIDER, label: LABEL, windows: [], unavailable: { reason, message } });

const WINDOWS = { "5h": ["session", "5-hour", 300], weekly: ["weekly", "Weekly", 10080] };
const KIND_ORDER = { session: 0, weekly: 1, monthly: 2, other: 3 };

// Gemini quota first, then Claude/GPT, then anything else; within a group, shortest window first.
function windowGroup(w) {
  const cut = w.label.indexOf(" · ");
  const group = cut > 0 ? w.label.slice(0, cut).trim().toLowerCase() : null;
  const prefix = (w.id.match(/^(.+)-[^-]+$/) || [])[1]?.toLowerCase() ?? null;
  const key = (group !== "antigravity" ? group : null) ?? prefix ?? w.id.toLowerCase();
  if (prefix === "gemini" || prefix?.startsWith("gemini-") || group?.startsWith("gemini")) return [0, key];
  if (prefix === "3p" || prefix?.startsWith("3p-") || group?.includes("claude") || group?.includes("gpt")) return [1, key];
  return [2, key];
}

/** `agy usage --json` stdout -> limits. Groups such as Gemini and Claude/GPT are metered apart. */
function parseLimits(stdout) {
  const windows = [];
  try {
    const doc = JSON.parse(String(stdout).trim());
    if (doc.status !== "SUCCESS" || doc.command.name !== "usage" || !Array.isArray(doc.command.data.groups)) throw new Error("shape");
    for (const group of doc.command.data.groups) {
      for (const bucket of group.buckets ?? []) {
        if (typeof bucket.id !== "string") throw new Error("shape");
        const fraction = bucket.remaining_fraction;
        if (typeof fraction !== "number" || !Number.isFinite(fraction)) continue;
        const [kind, label, mins] = WINDOWS[bucket.window] || [];
        const name = (v) => (typeof v === "string" && v.trim()) || "";
        // An untouched bucket reports the Unix epoch: its window has not started.
        const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
        windows.push({
          id: bucket.id, kind: kind ?? "other", label: `${name(group.name) || LABEL} · ${label ?? (name(bucket.name) || "Quota")}`,
          usedPercent: Math.max(0, Math.min(100, (1 - fraction) * 100)),
          ...(reset > 0 ? { resetsAt: new Date(reset).toISOString() } : {}),
          ...(mins ? { windowDurationMins: mins } : {}),
        });
      }
    }
  } catch { return unavailable("probeFailed", FAILED); }
  if (!windows.length) return unavailable("probeFailed", "Antigravity did not return usable quota information.");
  const ranked = windows.map((w) => [windowGroup(w), w]);
  ranked.sort(([[ra, ka], a], [[rb, kb], b]) => ra - rb || ka.localeCompare(kb) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id));
  return { provider: PROVIDER, label: LABEL, windows: ranked.map(([, w]) => w) };
}

const isAgy = (p) => /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/i.test(path.basename(p));

/** The agy CLI on PATH, or null. */
function findAgy(env = {}) {
  const win = process.platform === "win32";
  const dirs = String((win ? env[Object.keys(env).findLast((k) => k.toUpperCase() === "PATH")] : env.PATH) || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of win ? ["agy.exe", "agy.cmd"] : ["agy"]) {
      const file = path.join(dir, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile() && (isAgy(file) || isAgy(fs.realpathSync(file)))) return file;
      } catch {}
    }
  }
  return null;
}

// Other Google credentials and overrides would make the CLI report a different account than its own sign-in.
const DROPPED_ENV = new Set(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI", "GCLOUD_PROJECT", "CLOUDSDK_CORE_PROJECT", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH", "GEMINI_HOME", "AGY_ACP_FORCE_FILE_STORAGE", "AGY_CLI_DISABLE_AUTO_UPDATE", "BROWSER", "PYTHONUNBUFFERED", "ELECTRON_RUN_AS_NODE", "CHROME_CRASHPAD_PIPE_NAME"]);

function usageEnv(env, home) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!DROPPED_ENV.has(k.toUpperCase())) out[k] = v;
  if (process.platform === "linux" && out.SSL_CERT_FILE === undefined && out.SSL_CERT_DIR === undefined) {
    const ca = [env.NIX_SSL_CERT_FILE, "/etc/ssl/certs/ca-bundle.crt", "/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"].find((c) => c && path.isAbsolute(c) && fs.existsSync(c));
    if (ca) out.SSL_CERT_FILE = ca;
  }
  // `agy usage` reads its sign-in under $HOME/.gemini; the SSH hint keeps it on the store its sessions use.
  return { ...out, HOME: home, USERPROFILE: home, SSH_CONNECTION: env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
}

/** Runs the CLI -> { code, stdout, stderr }; rejects when it cannot start, times out or floods. */
const runAgy = (command, args, { cwd, env, timeoutMs }) => new Promise((resolve, reject) => {
  const child = execFile(command, args, { cwd, env, timeout: timeoutMs, maxBuffer: 256 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") reject(error);
    else resolve({ code: error ? error.code : 0, stdout, stderr });
  });
  if (child.stdin) child.stdin.end();
});

/** `run` and `executable` are injectable for tests. The real run starts `agy usage --json`, which reads the
 *  user's Antigravity sign-in and asks Google for the account's quota: only with allowCredentials. */
async function limits({ home, env = process.env, allowCredentials, executable, run = runAgy } = {}) {
  const agy = executable || findAgy(env);
  if (!agy) return null;
  if (allowCredentials !== true) return unavailable("unsupported", NEEDS_ACCESS);
  let result;
  try { result = await run(agy, ["usage", "--json"], { cwd: home, env: usageEnv(env, home), timeoutMs: 30000 }); } catch { return unavailable("probeFailed", FAILED); }
  if (result.code === 0) return parseLimits(result.stdout);
  if (/please sign in/i.test(result.stderr)) return unavailable("unsupported", SIGN_IN);
  // A CLI older than 1.5.22 only reveals itself by rejecting the subcommand.
  if (/unexpected argument "usage"/.test(result.stderr)) return unavailable("unsupported", UPDATE);
  return unavailable("probeFailed", FAILED);
}

module.exports = { provider: PROVIDER, label: LABEL, scan, limits, fields, rateModel, modelName, dataDirs, readDatabase, resolveCandidates, parseLimits, findAgy, usageEnv };

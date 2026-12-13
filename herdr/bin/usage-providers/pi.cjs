// Pi usage for herdr-usage: the session JSONL transcripts Pi writes under ~/.pi/agent/sessions.
// The method follows t3code (packages/provider-pi/src/server/usage.ts). t3code has no Pi limits.
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const PROVIDER = "pi";
const LABEL = "Pi";

const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const name = (v) => typeof v === "string" && v.length > 0;
const expandHome = (v, home) => (v === "~" ? home : v.startsWith("~/") || v.startsWith("~\\") ? path.join(home, v.slice(2)) : v);

const piState = () => ({ session: "" });

/** One transcript line -> its usage records. A session header only sets state.session. */
function parsePiLine(line, state) {
  let o;
  try { o = JSON.parse(line); } catch { return []; }
  if (!isObj(o)) return [];
  if (o.type === "session") {
    if (name(o.id)) state.session = o.id;
    return [];
  }
  if (!name(o.id) || typeof o.timestamp !== "string") return [];
  // Assistant replies and standalone usage entries name their model; tool results, compactions and
  // branch summaries do not.
  let src, attributed;
  if (o.type === "message" && isObj(o.message) && (o.message.role === "assistant" || o.message.role === "toolResult")) {
    src = o.message;
    attributed = src.role === "assistant";
  } else if (o.type === "usage") {
    src = o;
    attributed = true;
  } else if (o.type === "compaction" || o.type === "branch_summary") {
    src = o;
    attributed = false;
  } else return [];
  const u = src.usage;
  if (!isObj(u) || (u.cost !== undefined && !(isObj(u.cost) && "total" in u.cost))) return [];
  if (attributed && (!name(src.provider) || !name(src.model))) return [];
  const responseModel = src === o ? undefined : src.responseModel;
  if (attributed && responseModel !== undefined && !name(responseModel)) return [];
  const ts = Date.parse(o.timestamp);
  if (Number.isNaN(ts)) return [];
  const rateModel = attributed ? responseModel ?? src.model : undefined;
  // Auxiliary tool/summary records lack model attribution; match Pi's breakdown.
  const model = attributed ? `${src.provider}/${rateModel}` : "Tools/summaries";
  // Omitted Pi rates default to zero, so only a positive transcript cost is a reported one.
  const cost = u.cost?.total;
  const record = {
    provider: PROVIDER, ts, model, session: state.session, speed: "standard",
    // Forks preserve IDs/timestamps; short random IDs need timestamp/model to avoid cross-session collisions.
    key: JSON.stringify(["pi", o.id, o.timestamp, model]),
    // Pi's input/cache counters are already disjoint, and its output includes reasoning.
    input: tok(u.input), cacheRead: tok(u.cacheRead), cacheWrite: tok(u.cacheWrite), output: tok(u.output), cacheWrite1h: 0,
    reportedCostUsd: typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : null,
  };
  if (rateModel !== undefined) record.rateModel = rateModel;
  if (record.input + record.cacheRead + record.cacheWrite + record.output === 0 && record.reportedCostUsd === null) return [];
  return [record];
}

function parsePiTranscript(text) {
  const state = piState();
  const records = [];
  for (const line of text.split("\n")) {
    if (line.includes('"usage"') || line.includes('"session"')) records.push(...parsePiLine(line, state));
  }
  return records;
}

/** Where Pi stores session files, matching Pi's own lookup: PI_CODING_AGENT_SESSION_DIR, else an
 *  absolute sessionDir in <agent dir>/settings.json, else <agent dir>/sessions. */
function sessionsDir({ home, env = {} }) {
  if (env.PI_CODING_AGENT_SESSION_DIR) return path.resolve(expandHome(env.PI_CODING_AGENT_SESSION_DIR, home));
  const agentDir = path.resolve(env.PI_CODING_AGENT_DIR ? expandHome(env.PI_CODING_AGENT_DIR, home) : path.join(home, ".pi", "agent"));
  let configured;
  try { configured = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8")).sessionDir; } catch { /* no settings */ }
  // A relative global sessionDir follows each launch's cwd, so only an absolute one names one folder.
  const settingsDir = typeof configured === "string" && configured ? expandHome(configured, home) : undefined;
  return settingsDir !== undefined && path.isAbsolute(settingsDir) ? path.resolve(settingsDir) : path.join(agentDir, "sessions");
}

const CHANNELS = ["input", "cacheRead", "cacheWrite", "output"];

/** Every usage record with ts >= sinceMs. Never throws: an unreadable source is a status. */
function scan({ sinceMs = 0, home, env = {} }) {
  const source = { provider: PROVIDER, dir: "", status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  const records = [];
  try {
    const root = sessionsDir({ home, env });
    source.dir = root;
    if (!fs.existsSync(root)) return { records, source: { ...source, status: "missing" } };
    const fail = (e) => {
      source.failedFiles++;
      source.status = "partial";
      source.message = `Could not read ${source.failedFiles} transcript${source.failedFiles === 1 ? "" : "s"} (${e.code ?? e.message}).`;
    };
    const seen = new Map();
    const directories = [root];
    while (directories.length > 0) {
      const directory = directories.pop();
      let entries;
      try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch (e) { if (e.code !== "ENOENT") fail(e); continue; }
      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) { directories.push(file); continue; }
        if (!entry.name.endsWith(".jsonl") && !entry.name.endsWith(".jsonl.zst")) continue;
        try {
          const stat = fs.statSync(file);
          // Entries cannot postdate file mtime; older files hold no in-window usage.
          if (!stat.isFile() || stat.mtimeMs < sinceMs) continue;
          const buffer = fs.readFileSync(file);
          const text = (file.endsWith(".zst") ? zlib.zstdDecompressSync(buffer) : buffer).toString("utf8");
          source.scannedFiles++;
          for (const record of parsePiTranscript(text)) {
            // A fork's file repeats its parent's entries; each counts once, at its largest figures.
            const held = seen.get(record.key);
            if (!held) { seen.set(record.key, record); records.push(record); continue; }
            for (const c of CHANNELS) if (record[c] > held[c]) held[c] = record[c];
            if (held.reportedCostUsd === null) held.reportedCostUsd = record.reportedCostUsd;
          }
        } catch (e) { if (e.code !== "ENOENT") fail(e); }
      }
    }
  } catch (e) {
    source.status = "failed";
    source.message = `Pi history could not be read (${(e && (e.code || e.message)) || "error"}).`;
  }
  return { records: records.filter((r) => r.ts >= sinceMs), source };
}

module.exports = { provider: PROVIDER, label: LABEL, scan, parsePiLine, parsePiTranscript, piState, sessionsDir };

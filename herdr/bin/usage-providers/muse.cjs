"use strict";
// Muse Code usage, after t3code's provider-muse usage.ts and MuseUsageHome.ts: model completions in
// <museHome>/sessions/**/session.jsonl. Only the CLI knows its home, so `muse serve` is asked for it.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const provider = "muse";
const label = "Muse Code";
const MARKERS = ['"model_completed"', '"automated_review_completed"'];

const obj = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : null);
const tok = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const text = (v) => typeof v === "string" && v.length > 0;

/** One session.jsonl line -> its usage record, or none. */
function parseMuseLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { return []; }
  const stream = obj(obj(o) && o.stream), payload = obj(obj(o) && o.payload);
  const event = obj(payload && payload.event), usage = obj(event && event.usage);
  if (!stream || !usage) return [];
  // Native automated review completions use session payload version 3.
  if (o.schema_version !== 1 || o.record_type !== "event" || o.payload_type !== "runtime.session" || (o.payload_schema_version !== 1 && o.payload_schema_version !== 3)) return [];
  if (!text(o.id) || stream.kind !== "session" || !text(stream.id)) return [];
  if (event.kind !== "model_completed" && event.kind !== "automated_review_completed") return [];
  const source = payload.source_run_record_id;
  if (source !== undefined && !text(source)) return [];
  const model = text(event.model) ? event.model : obj(event.model) && text(event.model.model_id) ? event.model.model_id : null;
  if (model === null || !Number.isSafeInteger(o.recorded_at) || o.recorded_at < 0) return [];

  // Muse's cache counters are subsets of input; reasoning is a subset of output.
  const all = tok(usage.input_tokens);
  const cacheRead = Math.min(all, tok(usage.cache_read_tokens ?? usage.cached_input_tokens ?? usage.cached_tokens));
  const cacheWrite = Math.min(all - cacheRead, tok(usage.cache_write_tokens));
  const output = tok(usage.output_tokens);
  if (all + output === 0) return [];
  return [{
    provider, ts: Math.trunc(o.recorded_at / 1000), model, session: stream.id, speed: "standard",
    // An envelope copied into another session keeps its source record, which identifies the inference.
    key: JSON.stringify(["muse", source ?? o.id]),
    input: all - cacheRead - cacheWrite, cacheRead, cacheWrite, output, cacheWrite1h: 0,
    reportedCostUsd: null,
  }];
}

function findOnPath(name, env) {
  if (name.includes(path.sep)) return fs.existsSync(name) ? name : null;
  for (const dir of String(env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, name);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
  }
  return null;
}

function museEnvironment(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && k.toUpperCase() !== "META_API_KEY") out[k] = v;
  return { ...out, MUSE_NO_AUTO_UPDATE: "1", MISE_OFFLINE: "1" };
}

/** Runs a read-only `muse serve`, reads `museHome` from its initialize answer, and stops it. */
function discoverHome(bin, env, { timeoutMs = 5000, args = [] } = {}) {
  return new Promise((resolve) => {
    let child, buf = "", done = false;
    const finish = (home) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child) {
        try { child.stdin.end(); } catch { /* already closed */ }
        child.stdout.destroy();
        child.kill();
        child.unref();
      }
      resolve(home);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      child = spawn(bin, [...args, "serve", "--disable-shell", "--disable-write", "--no-session-log"], { env, stdio: ["pipe", "pipe", "ignore"] });
    } catch { return finish(null); }
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      buf += chunk;
      for (let nl; (nl = buf.indexOf("\n")) >= 0; buf = buf.slice(nl + 1)) {
        let frame;
        try { frame = JSON.parse(buf.slice(0, nl)); } catch { continue; }
        if (!obj(frame) || frame.id !== 1) continue;
        const result = obj(frame.result);
        if (!result || !obj(result.schema) || result.schema.version !== 1 || !text(result.museHome)) return finish(null);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`);
        return finish(result.museHome);
      }
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "herdr_usage", title: "herdr-usage", version: "1" }, capabilities: { requestedCapabilities: [] } } })}\n`);
  });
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

/** `museHome` skips discovery (tests); `binary` overrides the `muse` looked up on PATH. */
async function scan({ sinceMs = 0, env = process.env, museHome, binary = "muse" } = {}) {
  const source = { provider, dir: binary, status: "ok", scannedFiles: 0, cachedFiles: 0, failedFiles: 0, message: null };
  if (museHome === undefined) {
    const bin = findOnPath(binary, env);
    if (bin === null) return { records: [], source: { ...source, status: "missing" } };
    museHome = await discoverHome(bin, museEnvironment(env));
    if (museHome === null) return { records: [], source: { ...source, dir: bin, status: "failed", message: "Muse did not report its data directory." } };
  }
  source.dir = path.join(museHome, "sessions");
  if (!fs.existsSync(source.dir)) return { records: [], source: { ...source, status: "missing" } };
  const seen = new Set();
  const records = [];
  for (const file of listFiles(source.dir, "session.jsonl", sinceMs)) {
    let content;
    try { content = fs.readFileSync(file, "utf8"); } catch (e) {
      source.failedFiles++;
      source.status = "partial";
      source.message = `Could not read ${source.failedFiles} transcript${source.failedFiles === 1 ? "" : "s"} (${e.code ?? e.message}).`;
      continue;
    }
    source.scannedFiles++;
    for (const line of content.split("\n")) {
      if (!MARKERS.some((m) => line.includes(m))) continue;
      for (const r of parseMuseLine(line)) {
        if (r.ts < sinceMs || seen.has(r.key)) continue;
        seen.add(r.key);
        records.push(r);
      }
    }
  }
  return { records, source };
}

module.exports = { provider, label, scan, parseMuseLine, discoverHome, museEnvironment, findOnPath };

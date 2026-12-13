#!/usr/bin/env node
// herdr-harness: virtual harnesses for Herdr. A virtual harness is a saved launch profile — a base
// harness (Claude Code, Codex) pointed at a custom API endpoint and models — kept as one TOML file
// in ~/.herdr/harnesses/<name>.toml. This CLI owns those files, validates them, builds the launch
// command, resolves the API key at launch (env variable or keychain) and execs the base binary.
// Secrets never reach disk, the command preview, labels or logs. CommonJS, no dependencies.

"use strict";

// ---------------------------------------------------------------- TOML subset

class TomlError extends Error { constructor(msg, line) { super(`line ${line}: ${msg}`); this.line = line; } }

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/** Reads the TOML subset harness files use: bare keys, basic strings, integers, booleans,
 *  inline tables and [tables]. Throws TomlError with .line on anything else. */
function parseToml(text) {
  const out = {};
  let table = out;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    const raw = stripComment(lines[i], line).trim();
    if (!raw) continue;
    const head = raw.match(/^\[([^\]]+)\]$/);
    if (head) {
      const name = head[1].trim();
      if (!BARE_KEY.test(name)) throw new TomlError(`bad table name [${name}]`, line);
      if (out[name] != null && typeof out[name] !== "object") throw new TomlError(`${name} is already a value`, line);
      if (name === "__proto__") throw new TomlError("bad table name [__proto__]", line);
      table = out[name] = out[name] ?? {};
      continue;
    }
    const eq = raw.indexOf("=");
    if (eq < 0) throw new TomlError(`expected key = value`, line);
    const key = raw.slice(0, eq).trim();
    if (!BARE_KEY.test(key) || key === "__proto__") throw new TomlError(`bad key "${key}"`, line);
    const { value, rest } = parseValue(raw.slice(eq + 1).trim(), line);
    if (rest.trim()) throw new TomlError(`unexpected text after value: ${rest.trim()}`, line);
    if (key in table) throw new TomlError(`duplicate key ${key}`, line);
    table[key] = value;
  }
  return out;
}

/** Removes a trailing # comment, honoring quotes. */
function stripComment(s, line) {
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === "\\") i++; else if (c === '"') q = false; }
    else if (c === '"') q = true;
    else if (c === "#") return s.slice(0, i);
  }
  if (q) throw new TomlError("unterminated string", line);
  return s;
}

function parseValue(s, line) {
  if (s.startsWith('"')) {
    let i = 1, v = "";
    for (; i < s.length && s[i] !== '"'; i++) {
      if (s[i] === "\\") {
        i++;
        const e = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" }[s[i]];
        if (e == null) throw new TomlError(`bad escape \\${s[i] ?? ""}`, line);
        v += e;
      } else v += s[i];
    }
    if (i >= s.length) throw new TomlError("unterminated string", line);
    return { value: v, rest: s.slice(i + 1) };
  }
  if (s.startsWith("{")) {
    const obj = {};
    let rest = s.slice(1).trim();
    if (rest.startsWith("}")) return { value: obj, rest: rest.slice(1) };
    for (;;) {
      const eq = rest.indexOf("=");
      if (eq < 0) throw new TomlError("expected key = value in inline table", line);
      const key = rest.slice(0, eq).trim();
      if (!BARE_KEY.test(key) || key === "__proto__") throw new TomlError(`bad key "${key}" in inline table`, line);
      const r = parseValue(rest.slice(eq + 1).trim(), line);
      obj[key] = r.value;
      rest = r.rest.trim();
      if (rest.startsWith(",")) { rest = rest.slice(1).trim(); continue; }
      if (rest.startsWith("}")) return { value: obj, rest: rest.slice(1) };
      throw new TomlError("expected , or } in inline table", line);
    }
  }
  const m = s.match(/^(true|false|-?\d+)(?=$|[\s,}])/);
  if (!m) throw new TomlError(`bad value: ${s}`, line);
  const value = m[1] === "true" ? true : m[1] === "false" ? false : Number(m[1]);
  return { value, rest: s.slice(m[1].length) };
}

const tomlString = (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
const checkKey = (k) => { if (!BARE_KEY.test(k)) throw new Error(`cannot write key "${k}" (TOML bare keys are [A-Za-z0-9_-])`); return k; };
function tomlValue(v) {
  if (typeof v === "boolean" || (typeof v === "number" && Number.isInteger(v))) return String(v);
  if (v && typeof v === "object") return `{ ${Object.entries(v).map(([k, x]) => `${checkKey(k)} = ${tomlValue(x)}`).join(", ")} }`;
  return tomlString(v ?? "");
}

const TABLE_ORDER = ["endpoint", "models", "env", "meta"];

/** Writes a harness: top-level scalars first, then the tables in the task's order. */
function serializeToml(obj) {
  const lines = [];
  for (const [k, v] of Object.entries(obj)) if (!(v && typeof v === "object")) lines.push(`${checkKey(k)} = ${tomlValue(v)}`);
  const tables = [...TABLE_ORDER.filter((t) => obj[t] && typeof obj[t] === "object"), ...Object.keys(obj).filter((k) => obj[k] && typeof obj[k] === "object" && !TABLE_ORDER.includes(k))];
  for (const t of tables) {
    lines.push("", `[${t}]`);
    for (const [k, v] of Object.entries(obj[t])) lines.push(`${checkKey(k)} = ${tomlValue(v)}`);
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- harness model

const BUILTIN_NAMES = ["claude", "codex", "pi", "opencode", "cursor-agent", "goose"];
const RESERVED_NAMES = new Set([...BUILTIN_NAMES, "default", "none"]);
const BASES = ["claude", "codex", "opencode", "pi"];
const KEY_SOURCES = ["env", "keychain", "none"];
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** Variables agents read secrets from: never written to a harness file. */
const KEY_VARS = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "LITELLM_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "AZURE_OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);
const ONE_LINE = (v) => typeof v === "string" && !/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);

const validHarnessName = (s) => typeof s === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(s) && !RESERVED_NAMES.has(s);

/** Fills the schema's defaults; never validates. */
function normalizeHarness(o) {
  const h = o && typeof o === "object" ? o : {};
  const endpoint = h.endpoint && typeof h.endpoint === "object" ? h.endpoint : {};
  const models = h.models && typeof h.models === "object" ? h.models : {};
  return {
    name: h.name ?? "",
    base: h.base ?? "claude",
    version: h.version ?? 1,
    endpoint: { base_url: endpoint.base_url ?? "", api_key: endpoint.api_key && typeof endpoint.api_key === "object" ? { ...endpoint.api_key } : { from: "none" } },
    models: { main: models.main ?? "", fast: models.fast ?? "" },
    env: h.env && typeof h.env === "object" ? { ...h.env } : {},
    meta: h.meta && typeof h.meta === "object" ? { ...h.meta } : {},
  };
}

/** Every problem with a normalized harness, as one-line messages; [] when it is usable. */
function harnessErrors(h) {
  const errs = [];
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(h.name ?? "")) errs.push(`name "${h.name}" must be a-z, 0-9 and -, starting with a letter, max 32`);
  else if (RESERVED_NAMES.has(h.name)) errs.push(`name "${h.name}" is reserved (a built-in harness or a keyword)`);
  if (!BASES.includes(h.base)) errs.push(`base must be one of ${BASES.join(", ")} (got "${h.base}")`);
  else if (!ADAPTERS[h.base]) errs.push(`no adapter for ${h.base} yet (claude and codex work; ${h.base} comes once its endpoint settings are confirmed)`);
  if (h.version !== 1) errs.push(`version must be 1 (got ${h.version})`);
  const url = h.endpoint?.base_url ?? "";
  if (!/^https?:\/\/\S+$/.test(url)) errs.push(`endpoint.base_url must start with http:// or https:// (got "${url}")`);
  const key = h.endpoint?.api_key ?? {};
  const allowedKeyFields = key.from === "env" ? ["from", "name"] : key.from === "keychain" ? ["from", "item"] : ["from"];
  for (const k of Object.keys(key)) if (!allowedKeyFields.includes(k)) errs.push(`endpoint.api_key: unexpected field "${k}" (only ${allowedKeyFields.join(" and ")}; a key value is never stored)`);
  for (const k of Object.keys(h.meta ?? {})) if (!BARE_KEY.test(k)) errs.push(`meta: "${k}" is not a valid key`);
  if (!KEY_SOURCES.includes(key.from)) errs.push(`endpoint.api_key.from must be env, keychain or none (got "${key.from}")`);
  else if (key.from === "env" && !ENV_NAME.test(key.name ?? "")) errs.push(`endpoint.api_key.name must be an environment variable name like LITELLM_KEY`);
  else if (key.from === "keychain" && !(typeof key.item === "string" && key.item.trim() && ONE_LINE(key.item))) errs.push(`endpoint.api_key.item must name the keychain item`);
  if (!(typeof h.models?.main === "string" && h.models.main.trim())) errs.push("models.main: a main model is required");
  for (const m of ["main", "fast"]) if (h.models?.[m] != null && !ONE_LINE(String(h.models[m]))) errs.push(`models.${m} must be a single line`);
  const owned = new Set(ADAPTERS[h.base] ? adapterOwnedVars(h.base) : []);
  for (const [k, v] of Object.entries(h.env ?? {})) {
    if (!ENV_NAME.test(k)) errs.push(`env: "${k}" is not a variable name ([A-Z_][A-Z0-9_]*)`);
    else if (owned.has(k)) errs.push(`env: ${k} is set by the ${h.base} adapter; use the endpoint and models fields`);
    else if (KEY_VARS.has(k)) errs.push(`env: ${k} would store a key value in the file; use endpoint.api_key = { from = "env" | "keychain" } instead`);
    if (!ONE_LINE(String(v))) errs.push(`env: ${k} must be a single line`);
  }
  return errs;
}

// ---------------------------------------------------------------- adapters

const keyVarFor = (name) => `HERDR_HARNESS_KEY_${String(name).toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/** How each base harness takes an endpoint: variables it reads, flags it needs, how to test it. */
const ADAPTERS = {
  claude: {
    binary: "claude",
    vars: { base_url: "ANTHROPIC_BASE_URL", api_key: "ANTHROPIC_AUTH_TOKEN", main: "ANTHROPIC_MODEL", fast: "ANTHROPIC_DEFAULT_HAIKU_MODEL" },
    args: () => [],
    modelFlag: "--model M",
    test: "anthropic",
    icon: "claude",
  },
  codex: {
    binary: "codex",
    vars: { api_key: null },
    keyVar: keyVarFor,
    args: (h) => {
      const p = `model_providers.${h.name}`;
      const args = ["--no-daemon", "-c", `${p}.name=${h.name}`, "-c", `${p}.base_url=${h.endpoint.base_url}`];
      if (h.endpoint.api_key.from !== "none") args.push("-c", `${p}.env_key=${keyVarFor(h.name)}`);
      args.push("-c", `model_provider=${h.name}`, "-m", h.models.main);
      return args;
    },
    modelFlag: "-m M",
    test: "openai",
    icon: "codex",
  },
};

/** The environment variables an adapter sets itself (so [env] may not). */
function adapterOwnedVars(base) {
  const a = ADAPTERS[base];
  if (!a) return [];
  const out = Object.values(a.vars).filter(Boolean);
  return out;
}

/** Marker for a secret the launch resolves later: { secret: "env", name } or { secret: "keychain", item }. */
function secretRef(key) {
  if (key.from === "env") return { secret: "env", name: key.name };
  if (key.from === "keychain") return { secret: "keychain", item: key.item };
  return null;
}

/** What to run: binary, args, and env values (strings, or secret markers). */
function launchPlan(h, callerFlags = []) {
  const a = ADAPTERS[h.base];
  if (!a) throw new Error(`no adapter for ${h.base}`);
  const env = {};
  const key = secretRef(h.endpoint.api_key ?? { from: "none" });
  if (a.vars.base_url) env[a.vars.base_url] = h.endpoint.base_url;
  if (key) {
    const v = a.vars.api_key ?? a.keyVar(h.name);
    env[v] = key;
  }
  if (a.vars.main && h.models.main) env[a.vars.main] = h.models.main;
  if (a.vars.fast && h.models.fast) env[a.vars.fast] = h.models.fast;
  for (const [k, v] of Object.entries(h.env ?? {})) env[k] = String(v);
  return { binary: a.binary, args: [...a.args(h), ...callerFlags], env };
}

function shellQuote(s) {
  s = String(s);
  if (s === "") return "''";
  if (/^[A-Za-z0-9_\-.,:/=+@%]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/** The dry-run command: VAR=value pairs (secrets as $NAME / $(keychain:item)), the binary, its args. */
function commandPreview(h, callerFlags = []) {
  const p = launchPlan(h, callerFlags);
  const pairs = Object.entries(p.env).map(([k, v]) => {
    if (v && typeof v === "object") return `${k}="${v.secret === "env" ? `$${v.name}` : `$(keychain:${v.item})`}"`;
    return `${k}=${shellQuote(v)}`;
  });
  return [...pairs, p.binary, ...p.args.map(shellQuote)].join(" ");
}

/** base_url + an API path without doubled slashes. */
const endpointUrl = (base, p) => `${String(base).replace(/\/+$/, "")}/${String(p).replace(/^\/+/, "")}`;

const PURE_EXPORTS = { parseToml, serializeToml, TomlError, validHarnessName, RESERVED_NAMES, BUILTIN_NAMES, BASES, normalizeHarness, harnessErrors, ADAPTERS, adapterOwnedVars, launchPlan, commandPreview, shellQuote, endpointUrl, keyVarFor };

// ---------------------------------------------------------------- I/O

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

class Usage extends Error { constructor(msg) { super(msg); this.exit = 2; } }
class Failure extends Error { constructor(msg) { super(msg); this.exit = 1; } }

const harnessesHome = () => process.env.HERDR_HARNESSES_HOME || path.join(os.homedir(), ".herdr", "harnesses");
const harnessFile = (name) => path.join(harnessesHome(), `${name}.toml`);
const appHome = () => process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const swarmConfigHome = () => process.env.SWARM_CONFIG_HOME || path.join(os.homedir(), ".herdr", "swarm");
const swarmHome = () => process.env.SWARM_HOME || path.join(os.homedir(), ".herdr", "swarms");
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** Reads and normalizes one harness file; Usage names the file and the TOML line when it is broken. */
function readHarnessFile(name) {
  const f = harnessFile(name);
  if (!fs.existsSync(f)) throw new Usage(`no harness "${name}" (${f})`);
  let raw;
  try { raw = parseToml(fs.readFileSync(f, "utf8")); } catch (e) { const err = new Usage(`${f}: ${e.message}`); err.line = e.line ?? null; throw err; }
  const h = normalizeHarness(raw);
  if (!h.name) h.name = name;
  return h;
}

/** A usable harness, or Usage listing what is wrong with it. */
function loadHarness(name) {
  const h = readHarnessFile(name);
  if (h.name !== name) throw new Usage(`${harnessFile(name)}: name = "${h.name}" does not match the file name`);
  const errs = harnessErrors(h);
  if (errs.length) throw new Usage(`harness "${name}" is not usable:\n  ${errs.join("\n  ")}`);
  return h;
}

/** Every file in the folder: usable harnesses, and the broken ones with their error. */
function loadAll() {
  const out = [];
  if (!fs.existsSync(harnessesHome())) return out;
  for (const f of fs.readdirSync(harnessesHome()).filter((f) => f.endsWith(".toml")).sort()) {
    const name = f.slice(0, -5);
    try { out.push({ harness: loadHarness(name), name, error: null, line: null }); }
    catch (e) { out.push({ harness: null, name, error: e.message, line: e.line ?? null }); }
  }
  return out;
}

function saveHarness(h, { keepUpdated = false } = {}) {
  h.meta = { ...h.meta, created: h.meta.created ?? now(), updated: keepUpdated && h.meta.updated ? h.meta.updated : now() };
  fs.mkdirSync(harnessesHome(), { recursive: true });
  const f = harnessFile(h.name);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, serializeToml(h));
  fs.renameSync(tmp, f);
  return h;
}

/** Herdr's programs.json: only the programs.<name> key is touched; invalid JSON is left alone. */
function updatePrograms(fn) {
  const f = path.join(appHome(), "programs.json");
  let data = { programs: {} };
  if (fs.existsSync(f)) {
    try { data = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { process.stderr.write(`herdr-harness: ${f} is not valid JSON (${e.message}); not updating Herdr's agent menu\n`); return; }
  }
  if (!data || typeof data !== "object") data = { programs: {} };
  data.programs = data.programs && typeof data.programs === "object" ? data.programs : {};
  fn(data.programs);
  fs.mkdirSync(appHome(), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(data, null, 2) + "\n");
}
const writeProgramsEntry = (name, base) => updatePrograms((p) => { p[name] = { name, icon: `icons/${ADAPTERS[base]?.icon ?? base}.svg`, run: ["herdr-harness", "exec", name] }; });
const removeProgramsEntry = (name) => updatePrograms((p) => { delete p[name]; });

function which(bin) {
  if (process.env.HARNESS_WHICH != null) return process.env.HARNESS_WHICH.split(":").includes(bin);
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  return r.status === 0;
}
const builtinRows = () => BUILTIN_NAMES.map((name) => ({ name, builtin: true, installed: which(name) }));

const hostOf = (url) => { try { return new URL(url).host; } catch { return String(url).replace(/^https?:\/\//, "").split("/")[0]; } };

/** Runs hc (herdr-core) with --json; { ok, data, err }. Never throws. */
function hc(args) {
  const argv = [args[0], "--json", ...args.slice(1)];
  const r = spawnSync(process.env.HARNESS_HC || "hc", argv, { encoding: "utf8" });
  if (r.error) return { ok: false, data: null, err: r.error.message };
  let data = null;
  try { data = JSON.parse(r.stdout); } catch { data = null; }
  return { ok: r.status === 0, data, err: r.stderr, out: r.stdout };
}

// ---------------------------------------------------------------- commands

function parseJsonFlag(flags, what) {
  if (typeof flags.json !== "string") throw new Usage(`${what} needs --json '{...}'`);
  try { const v = JSON.parse(flags.json); if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object"); return v; }
  catch (e) { throw new Usage(`--json is not a JSON object: ${e.message}`); }
}

function virtualRow(entry) {
  const h = entry.harness;
  if (!h) return { name: entry.name, builtin: false, error: entry.error, line: entry.line };
  return { ...h, builtin: false, host: hostOf(h.endpoint.base_url), main_model: h.models.main, tested: h.meta.tested ?? null, test_ok: h.meta.test_ok ?? null, links: findLinks(h.name).count, error: null, line: null };
}

function cmdList(_pos, flags) {
  const rows = [...builtinRows(), ...loadAll().map(virtualRow)];
  if (flags.json) return JSON.stringify(rows);
  const lines = rows.map((r) => {
    if (r.builtin) return `${r.name.padEnd(14)} built-in   ${r.installed ? "installed" : "not found"}`;
    if (r.error) return `${r.name.padEnd(14)} ERROR      ${r.error}`;
    return `${r.name.padEnd(14)} ${r.base} → ${r.host}  ${r.main_model}${r.tested ? (r.test_ok ? "  tested ok" : "  test failing") : "  never tested"}`;
  });
  return lines.join("\n") + `\n\nFiles: ${harnessesHome()}/<name>.toml`;
}

function cmdShow(pos, flags) {
  const name = pos[0];
  if (!name) throw new Usage("usage: herdr-harness show <name> [--command|--json]");
  const h = loadHarness(name);
  if (flags.command) return commandPreview(h, flags.rest ?? []);
  if (flags.json) return JSON.stringify({ ...h, command: commandPreview(h, flags.rest ?? []) });
  return [`${h.name}  (${h.base} → ${hostOf(h.endpoint.base_url)})`, `  file:    ${harnessFile(name)}`, `  key:     ${h.endpoint.api_key.from}${h.endpoint.api_key.name ? ` $${h.endpoint.api_key.name}` : h.endpoint.api_key.item ? ` keychain ${h.endpoint.api_key.item}` : ""}`, `  models:  ${h.models.main}${h.models.fast ? ` / ${h.models.fast}` : ""}`, `  tested:  ${h.meta.tested ? `${h.meta.tested} ${h.meta.test_ok ? "ok" : "FAILED"}` : "never"}`, `  command: ${commandPreview(h, flags.rest ?? [])}`].join("\n");
}

function draftFrom(flags) {
  const h = normalizeHarness(parseJsonFlag(flags, "preview"));
  const errs = harnessErrors(h);
  if (errs.length) throw new Usage(`draft is not usable:\n  ${errs.join("\n  ")}`);
  return h;
}
const cmdPreview = (_pos, flags) => commandPreview(draftFrom(flags), flags.rest ?? []);

function cmdSet(pos, flags) {
  const name = pos[0];
  if (!name) throw new Usage("usage: herdr-harness set <name> --json '{\"base\":\"claude\",\"endpoint\":{...},\"models\":{...},\"env\":{...}}'");
  const patch = parseJsonFlag(flags, "set");
  if (patch.name != null && patch.name !== name) throw new Usage(`--json names "${patch.name}" but the argument is "${name}"`);
  let base = null;
  if (fs.existsSync(harnessFile(name))) { try { base = readHarnessFile(name); } catch { base = null; } }
  const merged = normalizeHarness({
    ...(base ?? {}), ...patch, name,
    endpoint: { ...(base?.endpoint ?? {}), ...(patch.endpoint ?? {}) },
    models: { ...(base?.models ?? {}), ...(patch.models ?? {}) },
    env: patch.env ?? base?.env ?? {},
    meta: { ...(base?.meta ?? {}), ...(patch.meta ?? {}) },
  });
  const errs = harnessErrors(merged);
  if (errs.length) throw new Usage(`cannot save "${name}":\n  ${errs.join("\n  ")}`);
  saveHarness(merged);
  writeProgramsEntry(name, merged.base);
  return `${base ? "updated" : "created"} ${harnessFile(name)}`;
}

function cmdDuplicate(pos) {
  const [from, to] = pos;
  if (!from || !to) throw new Usage("usage: herdr-harness duplicate <name> <new-name>");
  const h = loadHarness(from);
  if (!validHarnessName(to)) throw new Usage(`"${to}" is not a valid harness name (a-z, 0-9, -, max 32, not a built-in)`);
  if (fs.existsSync(harnessFile(to))) throw new Usage(`harness "${to}" already exists`);
  const copy = { ...h, name: to, meta: {} };
  saveHarness(copy);
  writeProgramsEntry(to, copy.base);
  return `created ${harnessFile(to)} from ${from}`;
}

function cmdRm(pos, flags) {
  const name = pos[0];
  if (!name) throw new Usage("usage: herdr-harness rm <name> [--force]");
  if (!fs.existsSync(harnessFile(name))) throw new Usage(`no harness "${name}"`);
  let running = 0;
  if (!flags.force) {
    // Roles, templates and swarms point at the file and must be switched first; a running agent already has its environment.
    const links = findLinks(name);
    const blocking = linkLines({ ...links, terminals: [] });
    if (blocking.length) throw new Usage(`"${name}" is linked by:\n  ${blocking.join("\n  ")}\nSwitch them with herdr-harness relink ${name} <other>, or pass --force.`);
    running = links.terminals.length;
  }
  fs.unlinkSync(harnessFile(name));
  removeProgramsEntry(name);
  return `removed ${harnessFile(name)}${running ? `; ${running} running agent${running === 1 ? " keeps" : "s keep"} the old settings until restarted` : ""}`;
}

// ---------------------------------------------------------------- links

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const LIVE_SWARM = new Set(["live", "paused"]);

/** Role files whose front matter names a harness: [{role, file, harness}]. */
function roleLinks() {
  const dir = path.join(swarmConfigHome(), "roles");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const m = text.match(FRONT);
    const line = m ? m[1].split(/\r?\n/).find((l) => /^harness:/.test(l)) : null;
    if (line) out.push({ role: f.slice(0, -3), file: path.join(dir, f), harness: line.replace(/^harness:\s*/, "").trim() });
  }
  return out;
}

function templateLinks() {
  const dir = path.join(swarmConfigHome(), "templates");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    try { const t = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); if (t.default_harness) out.push({ template: f.slice(0, -5), file: path.join(dir, f), harness: t.default_harness }); } catch { /* unreadable */ }
  }
  return out;
}

/** Live and paused swarms: an override for every member, or members whose record names the harness. */
function swarmLinks() {
  if (!fs.existsSync(swarmHome())) return [];
  const out = [];
  for (const d of fs.readdirSync(swarmHome()).sort()) {
    const f = path.join(swarmHome(), d, "swarm.json");
    if (!fs.existsSync(f)) continue;
    let m; try { m = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
    if (!LIVE_SWARM.has(m.status)) continue;
    if (m.harness_override) out.push({ id: m.id ?? d, title: m.title ?? "", status: m.status, kind: "override", harness: m.harness_override, file: f });
    for (const [name, rec] of Object.entries(m.members ?? {})) if (rec?.harness) out.push({ id: m.id ?? d, title: m.title ?? "", status: m.status, kind: "member", member: name, harness: rec.harness, file: f });
  }
  return out;
}

/** Terminals that `exec` labelled with this harness; outdated when their rev is not the file's updated stamp. */
function terminalLinks(name, updated) {
  const ls = hc(["ls", "--label", `harness=${name}`]);
  if (!ls.ok) return [];
  const out = [];
  for (const t of ls.data?.terminals ?? []) {
    if (t.state && t.state !== "live") continue;
    const got = hc(["get", t.address]).data ?? {};
    const rev = got.labels?.["harness.rev"] ?? null;
    out.push({ address: t.address, name: t.name ?? got.name ?? null, status: typeof got.status === "object" ? got.status?.state ?? null : got.status ?? null, rev, outdated: updated ? rev !== updated : false });
  }
  return out;
}

function findLinks(name) {
  let updated = null;
  try { updated = readHarnessFile(name).meta.updated ?? null; } catch { /* broken or missing file: still list links */ }
  const links = {
    roles: roleLinks().filter((r) => r.harness === name).map(({ role, file }) => ({ role, file })),
    templates: templateLinks().filter((t) => t.harness === name).map(({ template, file }) => ({ template, file })),
    swarms: swarmLinks().filter((s) => s.harness === name).map(({ id, title, status, kind, member }) => ({ id, title, status, kind, ...(member ? { member } : {}) })),
    terminals: terminalLinks(name, updated),
  };
  links.count = links.roles.length + links.templates.length + links.swarms.length + links.terminals.length;
  return links;
}

/** Points every file link (roles, templates, live swarms) from one harness to another; returns how many changed. */
function rewriteLinks(from, to) {
  let n = 0;
  for (const r of roleLinks().filter((r) => r.harness === from)) {
    const text = fs.readFileSync(r.file, "utf8");
    const next = text.replace(FRONT, (all, body) => all.replace(body, () => body.split("\n").map((l) => (/^harness:/.test(l) ? `harness: ${to}${l.endsWith("\r") ? "\r" : ""}` : l)).join("\n")));
    fs.writeFileSync(r.file, next);
    n++;
  }
  for (const t of templateLinks().filter((t) => t.harness === from)) {
    const data = JSON.parse(fs.readFileSync(t.file, "utf8"));
    data.default_harness = to;
    fs.writeFileSync(t.file, JSON.stringify(data, null, 2) + "\n");
    n++;
  }
  const files = new Set(swarmLinks().filter((s) => s.harness === from).map((s) => s.file));
  for (const f of files) {
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    if (m.harness_override === from) { m.harness_override = to; n++; }
    for (const rec of Object.values(m.members ?? {})) if (rec?.harness === from) { rec.harness = to; n++; }
    fs.writeFileSync(f, JSON.stringify(m, null, 2) + "\n");
  }
  return n;
}

const linkLine = {
  role: (r) => `role ${r.role} (${r.file})`,
  template: (t) => `template ${t.template} (${t.file})`,
  swarm: (s) => `swarm ${s.id} "${s.title}" ${s.kind === "override" ? "(all members)" : `member @${s.member}`}`,
  terminal: (t) => `terminal ${t.address}${t.name ? ` ${t.name}` : ""}${t.outdated ? " (outdated)" : ""}`,
};
function linkLines(links) {
  return [...links.roles.map(linkLine.role), ...links.templates.map(linkLine.template), ...links.swarms.map(linkLine.swarm), ...links.terminals.map(linkLine.terminal)];
}

function cmdLinks(pos, flags) {
  const name = pos[0];
  if (!name) throw new Usage("usage: herdr-harness links <name> [--json]");
  const links = findLinks(name);
  if (flags.json) return JSON.stringify(links);
  const lines = linkLines(links);
  return lines.length ? lines.join("\n") : `"${name}" is not linked anywhere`;
}

/** The target of a relink/rename must be usable: a virtual harness that loads, or a built-in. */
function assertTarget(to) {
  if (BUILTIN_NAMES.includes(to)) return;
  loadHarness(to);
}

function cmdRelink(pos) {
  const [from, to] = pos;
  if (!from || !to) throw new Usage("usage: herdr-harness relink <from> <to>");
  if (from === to) throw new Usage("from and to are the same harness");
  assertTarget(to);
  const n = rewriteLinks(from, to);
  return `${n} link${n === 1 ? "" : "s"} now point at ${to}`;
}

function cmdRename(pos) {
  const [from, to] = pos;
  if (!from || !to) throw new Usage("usage: herdr-harness rename <old> <new>");
  const h = loadHarness(from);
  if (!validHarnessName(to)) throw new Usage(`"${to}" is not a valid harness name (a-z, 0-9, -, max 32, not a built-in)`);
  if (fs.existsSync(harnessFile(to))) throw new Usage(`harness "${to}" already exists`);
  h.name = to;
  saveHarness(h);
  fs.unlinkSync(harnessFile(from));
  removeProgramsEntry(from);
  writeProgramsEntry(to, h.base);
  const n = rewriteLinks(from, to);
  return `renamed ${from} → ${to}; ${n} link${n === 1 ? "" : "s"} rewritten`;
}

// ---------------------------------------------------------------- exec

/** Finds an executable on PATH (execve does not search it). */
function findOnPath(bin) {
  if (path.isAbsolute(bin)) return fs.existsSync(bin) ? bin : null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}

/** The key's value: from the environment, or the keychain. Never logged. */
function resolveSecret(ref) {
  if (ref.secret === "env") {
    const v = process.env[ref.name];
    if (v == null || v === "") throw new Failure(`${ref.name} is not set in this environment; export it (Herdr's agents inherit herdr-core's environment) or switch the key source to keychain`);
    return v;
  }
  const r = macLike() ? keychain(["find-generic-password", "-s", ref.item, "-w"]) : keychain(["lookup", "service", ref.item]);
  if (r.error || r.status !== 0 || !r.stdout.trim()) throw new Failure(`keychain item ${ref.item} not found or access denied (${r.error ? r.error.message : `exit ${r.status}`}); store it with: herdr-harness key set ${shellQuote(ref.item)}; or switch the key source to { from = "env", name = "VAR" }`);
  return r.stdout.replace(/\r?\n$/, "");
}

/** Resolves the key, exports the environment, labels the terminal and replaces this process with the base binary. */
function cmdExec(pos, flags) {
  const name = pos[0];
  if (!name) throw new Usage("usage: herdr-harness exec <name> [-- flags for the base harness]");
  const h = loadHarness(name);
  const plan = launchPlan(h, flags.rest ?? []);
  const bin = findOnPath(plan.binary);
  if (!bin) throw new Failure(`base harness ${plan.binary} is not installed (not on PATH); harness "${name}" cannot start`);
  const env = { ...process.env };
  // The harness's key is the only credential that should reach its endpoint: an inherited ANTHROPIC_API_KEY would be sent too.
  if (h.base === "claude" && h.endpoint.api_key.from !== "none" && !(h.env && "ANTHROPIC_API_KEY" in h.env)) delete env.ANTHROPIC_API_KEY;
  for (const [k, v] of Object.entries(plan.env)) env[k] = v && typeof v === "object" ? resolveSecret(v) : v;
  if (process.env.HC_TERMINAL_ID) hc(["label", process.env.HC_TERMINAL_ID, `harness=${name}`, `harness.rev=${h.meta.updated ?? ""}`]);
  if (typeof process.execve === "function") { process.execve(bin, [bin, ...plan.args], env); return null; }
  const r = spawnSync(bin, plan.args, { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}

// ---------------------------------------------------------------- key: the keychain item behind { from = "keychain" }

const keychainTool = () => (process.env.HARNESS_KEYCHAIN_CMD ? process.env.HARNESS_KEYCHAIN_CMD.split(" ") : process.platform === "darwin" ? ["security"] : ["secret-tool"]);
const macLike = () => process.platform === "darwin" || Boolean(process.env.HARNESS_KEYCHAIN_CMD);
const keyHowTo = (item) => macLike()
  ? `security add-generic-password -a "$USER" -s ${shellQuote(item)} -w    # prompts for the key, nothing lands in your history`
  : `secret-tool store --label=${shellQuote(item)} service ${shellQuote(item)}    # prompts for the key`;

/** Runs the platform keychain tool; stdout/stderr captured, never echoed unless asked. */
function keychain(args, input) {
  const [bin, ...pre] = keychainTool();
  return spawnSync(bin, [...pre, ...args], { encoding: "utf8", input });
}

function cmdKey(pos, flags) {
  const [sub, item] = pos;
  if (!sub || !item || !["status", "set", "rm"].includes(sub)) throw new Usage(`usage: herdr-harness key status|set|rm <item> [--json] [--stdin]\n  the keychain item a harness names in api_key = { from = "keychain", item = "<item>" }\n  by hand: ${keyHowTo(item ?? "<item>")}`);
  if (!ONE_LINE(item) || !item.trim()) throw new Usage("the keychain item must be a single non-empty line");
  if (sub === "status") {
    const r = macLike() ? keychain(["find-generic-password", "-s", item]) : keychain(["lookup", "service", item]);
    const found = !r.error && r.status === 0;
    const out = { item, found, tool: keychainTool()[0], howto: keyHowTo(item) };
    if (flags.json) return JSON.stringify(out);
    return found ? `${item}: found in the keychain` : `${item}: not in the keychain. Store it with: herdr-harness key set ${shellQuote(item)}\n  or by hand: ${keyHowTo(item)}`;
  }
  if (sub === "rm") {
    const r = macLike() ? keychain(["delete-generic-password", "-s", item]) : keychain(["clear", "service", item]);
    if (r.error || r.status !== 0) throw new Failure(`could not remove ${item} from the keychain (${r.error ? r.error.message : `exit ${r.status}`})`);
    return `${item}: removed from the keychain`;
  }
  // set: the value comes from stdin (--stdin, or a pipe) or a no-echo prompt on a terminal; never from argv.
  let secret;
  if (flags.stdin || !process.stdin.isTTY) secret = fs.readFileSync(0, "utf8");
  else secret = promptHidden(`Key for ${item}: `);
  secret = String(secret).replace(/\r?\n$/, "");
  if (!secret.trim()) throw new Usage("empty key; nothing stored");
  if (/[\r\n]/.test(secret)) throw new Usage("the key must be a single line");
  const r = macLike() ? keychain(["add-generic-password", "-a", "herdr", "-s", item, "-w", secret, "-U"]) : keychain(["store", `--label=${item}`, "service", item], secret + "\n");
  if (r.error || r.status !== 0) throw new Failure(`could not store ${item} in the keychain (${r.error ? r.error.message : `exit ${r.status}: ${r.stderr.trim()}`})`);
  return `${item}: stored in the keychain (${keychainTool()[0]}); harnesses with api_key = { from = "keychain", item = "${item}" } read it at launch`;
}

/** Reads one line from the terminal without echo (stty -echo), like `read -s`. */
function promptHidden(label) {
  process.stderr.write(label);
  try { spawnSync("stty", ["-echo"], { stdio: "inherit" }); } catch { /* no stty */ }
  let line = "";
  const buf = Buffer.alloc(1);
  try {
    for (;;) { const n = fs.readSync(0, buf, 0, 1, null); if (!n || buf[0] === 10 || buf[0] === 13) break; line += buf.toString("utf8", 0, 1); }
  } finally { try { spawnSync("stty", ["echo"], { stdio: "inherit" }); } catch { /* no stty */ } process.stderr.write("\n"); }
  return line;
}

// ---------------------------------------------------------------- test and models

/** The harness named by the argument, or the draft in --json (tested without saving). */
function targetHarness(pos, flags, what) {
  if (typeof flags.json === "string") return { h: draftFrom({ json: flags.json }), saved: false };
  if (!pos[0]) throw new Usage(`usage: herdr-harness ${what} <name> [--json]  |  ${what} --json '<draft>'`);
  return { h: loadHarness(pos[0]), saved: true };
}

function authHeaders(h) {
  const ref = secretRef(h.endpoint.api_key ?? { from: "none" });
  const headers = { "content-type": "application/json", "anthropic-version": "2023-06-01" };
  if (ref) { const key = resolveSecret(ref); headers["x-api-key"] = key; headers.authorization = `Bearer ${key}`; }
  return headers;
}

/** One HTTP call; { status, ms, body (parsed or text) , error } — never throws. */
async function call(url, init, timeoutMs) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { body = null; }
    return { status: res.status, ms: Date.now() - t0, body, text, error: null };
  } catch (e) {
    const code = e.cause?.code || e.cause?.message || "";
    const cause = e.name === "TimeoutError" || e.name === "AbortError" ? "timed out" : code;
    return { status: 0, ms: Date.now() - t0, body: null, text: "", error: `${e.message}${cause && !e.message.includes(cause) ? ` (${cause})` : ""}` };
  }
}

/** A response's error text: the API's message when it has one, else status + the first 300 characters. */
function describeFailure(r) {
  if (r.error) return r.error;
  const msg = r.body?.error?.message ?? r.body?.error ?? r.body?.message;
  return `HTTP ${r.status}: ${typeof msg === "string" ? msg : r.text.slice(0, 300)}`;
}

/** Gateways whose Anthropic-compatible API lives on another prefix than their OpenAI one. */
const ANTHROPIC_PREFIXES = { "api.z.ai": "https://api.z.ai/api/anthropic", "openrouter.ai": "https://openrouter.ai/api", "api.moonshot.ai": "https://api.moonshot.ai/anthropic", "api.moonshot.cn": "https://api.moonshot.cn/anthropic", "api.minimax.io": "https://api.minimax.io/anthropic", "api.minimaxi.com": "https://api.minimaxi.com/anthropic", "api.deepseek.com": "https://api.deepseek.com/anthropic", "open.bigmodel.cn": "https://open.bigmodel.cn/api/anthropic" };
/** The known Anthropic-compatible base URL for a host, or null. */
function anthropicBaseHint(baseUrl) {
  const host = hostOf(baseUrl);
  const hint = ANTHROPIC_PREFIXES[host] ?? null;
  return hint && hint !== String(baseUrl).replace(/\/+$/, "") ? hint : null;
}

async function cmdModels(pos, flags) {
  const { h } = targetHarness(pos, flags, "models");
  const headers = authHeaders(h);
  // /v1/models first; a base that already ends in a version segment (…/api/paas/v4) lists at <base>/models.
  let r = await call(endpointUrl(h.endpoint.base_url, "/v1/models"), { method: "GET", headers }, 5000);
  if (!r.error && r.status === 404) r = await call(endpointUrl(h.endpoint.base_url, "/models"), { method: "GET", headers }, 5000);
  if (r.error || r.status < 200 || r.status >= 300) throw new Failure(`could not fetch models from ${h.endpoint.base_url}: ${describeFailure(r)}`);
  const ids = (Array.isArray(r.body?.data) ? r.body.data : Array.isArray(r.body?.models) ? r.body.models : []).map((m) => (typeof m === "string" ? m : m?.id)).filter(Boolean);
  return flags.json ? JSON.stringify(ids) : ids.join("\n");
}

async function cmdTest(pos, flags) {
  const { h, saved } = targetHarness(pos, flags, "test");
  const kind = ADAPTERS[h.base].test;
  const url = endpointUrl(h.endpoint.base_url, kind === "openai" ? "/v1/chat/completions" : "/v1/messages");
  const body = { model: h.models.main, max_tokens: 1, messages: [{ role: "user", content: "ping" }] };
  const r = await call(url, { method: "POST", headers: authHeaders(h), body: JSON.stringify(body) }, 10000);
  const model = r.body?.model ?? null;
  const shaped = kind === "openai" ? Array.isArray(r.body?.choices) : r.body?.type === "message" || Array.isArray(r.body?.content);
  const ok = !r.error && r.status >= 200 && r.status < 300 && shaped;
  let error = ok ? null : !r.error && r.status >= 200 && r.status < 300 ? `HTTP ${r.status} but not a ${kind} response: ${r.text.slice(0, 300)}` : describeFailure(r);
  if (!ok && r.status === 404 && kind === "anthropic") {
    const hint = anthropicBaseHint(h.endpoint.base_url);
    error += `. Claude Code calls ${url}; this base has no Anthropic-compatible route there. ${hint ? `For ${hostOf(h.endpoint.base_url)} use ${hint}` : "Gateways usually serve it on another prefix (z.ai: /api/anthropic, OpenRouter: /api, LiteLLM: the proxy root)"}`;
  }
  const result = { ok, status: r.status, ms: r.ms, model, url, error };
  if (saved) { h.meta.tested = now(); h.meta.test_ok = ok; saveHarness({ ...h, meta: { ...h.meta, updated: h.meta.updated } }, { keepUpdated: true }); }
  const text = flags.json ? JSON.stringify(result) : ok ? `✓ ${result.status} OK · ${result.ms} ms · ${model ?? "model not reported"}` : `✗ ${result.error} (${result.ms} ms)`;
  if (!ok) { process.stdout.write(text + "\n"); throw new Failure(`connection test failed for ${h.name}`); }
  return text;
}

// ---------------------------------------------------------------- layout: a footer button

const FOOTER_BUTTON = { id: "harnesses-button", type: "block", size: { px: 34 }, content: { mod: "harnesses", props: { view: "button" } } };

function findNode(node, id, parent = null) {
  if (node?.id === id) return { node, parent };
  for (const c of node?.children ?? []) { const f = findNode(c, id, node); if (f) return f; }
  return null;
}

/** add-button | rm-button --layout <file>: a Harnesses button in the sidebar footer row of a personal layout. */
function cmdLayout(pos, flags) {
  const [sub] = pos;
  const file = flags.layout ? String(flags.layout) : null;
  if (!file || (sub !== "add-button" && sub !== "rm-button")) throw new Usage("usage: herdr-harness layout add-button|rm-button --layout <layouts/<name>.json>");
  if (!fs.existsSync(file)) throw new Usage(`no layout file ${file}`);
  let layout;
  try { layout = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Usage(`${file} is not valid JSON: ${e.message}`); }
  if (!layout.cloned_from) throw new Usage(`${path.basename(file)} is a shipped layout; Herdr replaces it on start. Clone it first: herdr-app do layout.clone '{"name":"main","as":"main-swarm"}'`);
  const save = () => fs.writeFileSync(file, JSON.stringify(layout, null, 2) + "\n");
  const have = findNode(layout, "harnesses-button");
  if (sub === "rm-button") {
    if (!have) return `${path.basename(file)}: no Harnesses button to remove`;
    have.parent.children.splice(have.parent.children.indexOf(have.node), 1);
    save();
    return `${path.basename(file)}: Harnesses button removed`;
  }
  if (have) return `${path.basename(file)}: the Harnesses button is already there`;
  let row = findNode(layout, "sidebar-footer-row")?.node;
  if (!row) {
    // A plain footer block becomes a row holding it and the button, the way the Usage button is added.
    const foot = findNode(layout, "sidebar-footer");
    if (!foot?.parent) throw new Usage(`${path.basename(file)} has no sidebar footer to put the button in`);
    row = { id: "sidebar-footer-row", type: "row", size: foot.node.size ?? { px: 32 }, resizable: false, children: [{ ...foot.node, size: { weight: 1 } }] };
    foot.parent.children[foot.parent.children.indexOf(foot.node)] = row;
  }
  row.children = row.children ?? [];
  row.children.push(JSON.parse(JSON.stringify(FOOTER_BUTTON)));
  save();
  return `${path.basename(file)}: Harnesses button added to the sidebar footer`;
}

// ---------------------------------------------------------------- argv and main

const VALUE_FLAGS = new Set(["to", "as", "layout"]);
/** --flag value for VALUE_FLAGS; --json takes a value only when the next argument is JSON; everything after -- is `rest`. */
function parseArgv(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { flags.rest = argv.slice(i + 1); break; }
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      if (inline != null) flags[k] = inline;
      else if (VALUE_FLAGS.has(k) || (k === "json" && /^\s*[{[]/.test(argv[i + 1] ?? ""))) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const HELP = `herdr-harness — virtual harnesses: a base harness (claude, codex) on a custom endpoint and models.

  list [--json]                      built-in and virtual harnesses with status
  show <name> [--command|--json]     a harness, or its launch command (secrets as $NAME)
  preview --json '<draft>' [-- f]    the launch command of an unsaved draft
  set <name> --json '{...}'          create or update (fields merge over the saved file)
  duplicate <name> <new>             copy under a new name
  rename <old> <new>                 rename and rewrite every link to it
  relink <from> <to>                 point every link at another harness
  rm <name> [--force]                delete; refused while linked unless --force
  links <name> [--json]              roles, templates, swarms and terminals using it
  exec <name> [-- flags]             resolve the key, export the env, run the base binary
  test <name|--json draft> [--json]  one minimal request to the main model
  models <name|--json draft> [--json]  the endpoint's model list
  layout add-button|rm-button --layout <file>  a Harnesses button in a personal layout's sidebar footer
  key status|set|rm <item> [--json] [--stdin]  the keychain item behind api_key = { from = "keychain" } (set prompts, or reads stdin)

Files: ${harnessesHome()}/<name>.toml (HERDR_HARNESSES_HOME overrides). Keys are never stored:
api_key = { from = "env", name = "VAR" } | { from = "keychain", item = "service" } | { from = "none" }.`;

const COMMANDS = { list: cmdList, ls: cmdList, show: cmdShow, preview: cmdPreview, set: cmdSet, duplicate: cmdDuplicate, rm: cmdRm, remove: cmdRm, links: cmdLinks, relink: cmdRelink, rename: cmdRename, exec: cmdExec, test: cmdTest, models: cmdModels, layout: cmdLayout, key: cmdKey, help: () => HELP };

function main(argv = process.argv.slice(2)) {
  const { pos, flags } = parseArgv(argv);
  const cmd = pos.shift() ?? "help";
  const fn = COMMANDS[cmd];
  try {
    if (!fn) throw new Usage(`unknown command "${cmd}"; run herdr-harness help`);
    const out = fn(pos, flags);
    if (out && typeof out.then === "function") return out.then((text) => { if (text != null) process.stdout.write(String(text) + "\n"); return 0; }, (e) => fail(e));
    if (out != null) process.stdout.write(String(out) + "\n");
    return 0;
  } catch (e) { return fail(e); }
}
function fail(e) {
  process.stderr.write(`herdr-harness: ${e.message}\n`);
  return e.exit ?? 1;
}

module.exports = { ...PURE_EXPORTS, parseArgv, main, Usage, Failure, hostOf, linkLines, anthropicBaseHint };
if (require.main === module) Promise.resolve(main()).then((code) => { process.exitCode = code; });

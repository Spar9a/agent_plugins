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
      table = out[name] = out[name] ?? {};
      continue;
    }
    const eq = raw.indexOf("=");
    if (eq < 0) throw new TomlError(`expected key = value`, line);
    const key = raw.slice(0, eq).trim();
    if (!BARE_KEY.test(key)) throw new TomlError(`bad key "${key}"`, line);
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
      if (!BARE_KEY.test(key)) throw new TomlError(`bad key "${key}" in inline table`, line);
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
function tomlValue(v) {
  if (typeof v === "boolean" || (typeof v === "number" && Number.isInteger(v))) return String(v);
  if (v && typeof v === "object") return `{ ${Object.entries(v).map(([k, x]) => `${k} = ${tomlValue(x)}`).join(", ")} }`;
  return tomlString(v ?? "");
}

const TABLE_ORDER = ["endpoint", "models", "env", "meta"];

/** Writes a harness: top-level scalars first, then the tables in the task's order. */
function serializeToml(obj) {
  const lines = [];
  for (const [k, v] of Object.entries(obj)) if (!(v && typeof v === "object")) lines.push(`${k} = ${tomlValue(v)}`);
  const tables = [...TABLE_ORDER.filter((t) => obj[t] && typeof obj[t] === "object"), ...Object.keys(obj).filter((k) => obj[k] && typeof obj[k] === "object" && !TABLE_ORDER.includes(k))];
  for (const t of tables) {
    lines.push("", `[${t}]`);
    for (const [k, v] of Object.entries(obj[t])) lines.push(`${k} = ${tomlValue(v)}`);
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- harness model

const BUILTIN_NAMES = ["claude", "codex", "pi", "opencode", "cursor-agent", "goose"];
const RESERVED_NAMES = new Set([...BUILTIN_NAMES, "default", "none"]);
const BASES = ["claude", "codex", "opencode", "pi"];
const KEY_SOURCES = ["env", "keychain", "none"];
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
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
  if (!KEY_SOURCES.includes(key.from)) errs.push(`endpoint.api_key.from must be env, keychain or none (got "${key.from}")`);
  else if (key.from === "env" && !ENV_NAME.test(key.name ?? "")) errs.push(`endpoint.api_key.name must be an environment variable name like LITELLM_KEY`);
  else if (key.from === "keychain" && !(typeof key.item === "string" && key.item.trim() && ONE_LINE(key.item))) errs.push(`endpoint.api_key.item must name the keychain item`);
  if (!(typeof h.models?.main === "string" && h.models.main.trim())) errs.push("models.main: a main model is required");
  for (const m of ["main", "fast"]) if (h.models?.[m] != null && !ONE_LINE(String(h.models[m]))) errs.push(`models.${m} must be a single line`);
  const owned = new Set(ADAPTERS[h.base] ? adapterOwnedVars(h.base) : []);
  for (const [k, v] of Object.entries(h.env ?? {})) {
    if (!ENV_NAME.test(k)) errs.push(`env: "${k}" is not a variable name ([A-Z_][A-Z0-9_]*)`);
    else if (owned.has(k)) errs.push(`env: ${k} is set by the ${h.base} adapter; use the endpoint and models fields`);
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

module.exports = { parseToml, serializeToml, TomlError, validHarnessName, RESERVED_NAMES, BUILTIN_NAMES, BASES, normalizeHarness, harnessErrors, ADAPTERS, adapterOwnedVars, launchPlan, commandPreview, shellQuote, endpointUrl, keyVarFor };

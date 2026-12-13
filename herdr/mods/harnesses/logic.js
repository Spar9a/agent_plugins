// Pure helpers for the Harnesses mod: list rows, link rows, draft <-> harness JSON. Tested in
// test/harness-mod-logic.test.mjs; nothing here touches Herdr or the file system.

export const BASES = [
  { name: "claude", ready: true, label: "claude" },
  { name: "codex", ready: true, label: "codex" },
  { name: "opencode", ready: false, label: "opencode · soon" },
  { name: "pi", ready: false, label: "pi · soon" },
];

const VARS = {
  claude: { base_url: "sets ANTHROPIC_BASE_URL", api_key: "sets ANTHROPIC_AUTH_TOKEN · never written to config", main: "sets ANTHROPIC_MODEL", fast: "sets ANTHROPIC_DEFAULT_HAIKU_MODEL" },
  codex: { base_url: "sets -c model_providers.<name>.base_url", api_key: "sets the provider's env_key · never written to config", main: "sets -m and -c model_provider", fast: "not used by codex" },
};
export const varsFor = (base) => VARS[base] ?? { base_url: "", api_key: "never written to config", main: "", fast: "" };

export function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url ?? "").replace(/^https?:\/\//, "").split("/")[0]; }
}

/** `herdr-harness list --json` rows split for the left column, each virtual row with its warning. */
export function listRows(rows) {
  const builtin = [], virtual = [];
  for (const r of rows ?? []) {
    if (r.builtin) { builtin.push({ name: r.name, installed: Boolean(r.installed) }); continue; }
    if (r.error) { virtual.push({ ...r, sub: r.error, linksText: "", warn: "error" }); continue; }
    const links = r.links ?? 0;
    virtual.push({ ...r, sub: `${r.base} → ${r.host ?? hostOf(r.endpoint?.base_url)}`, linksText: links ? `${links} link${links === 1 ? "" : "s"}` : "unused", warn: !r.tested ? "never tested" : r.test_ok ? null : "failing" });
  }
  return { builtin, virtual };
}

const STATUS_WORD = { live: "running", paused: "paused", stopped: "stopped", done: "done", failed: "failed" };

/** The Linked-to box: one row per link, with the app command that opens it. */
export function linkLines(links) {
  const out = [];
  for (const r of links?.roles ?? []) out.push({ kind: "role", label: `Swarm role ${r.role}`, open: { command: "tab.new", args: { name: "Swarm", mod: "swarm", props: { tab: "config" } } }, outdated: false });
  for (const t of links?.templates ?? []) out.push({ kind: "template", label: `Swarm template ${t.template}`, open: { command: "tab.new", args: { name: "Swarm", mod: "swarm", props: { tab: "config" } } }, outdated: false });
  for (const s of links?.swarms ?? []) {
    const what = s.kind === "override" ? "default for all members" : `member @${s.member}`;
    out.push({ kind: "swarm", label: `Swarm ${s.title || s.id} (${STATUS_WORD[s.status] ?? s.status}) · ${what}`, open: { command: "tab.new", args: { name: "Swarm", mod: "swarm", props: { swarm: s.id } } }, outdated: false, ...(s.kind === "member" ? { restart: { swarm: s.id, member: s.member } } : {}) });
  }
  for (const t of links?.terminals ?? []) out.push({ kind: "terminal", label: `Agent ${t.name || t.address}${t.status ? ` · ${t.status}` : ""}`, open: { command: "pane.focus", args: { terminal: t.address } }, outdated: Boolean(t.outdated) });
  return out;
}

export const emptyDraft = () => ({ name: "", base: "claude", base_url: "", keyFrom: "env", keyName: "", keyItem: "", main: "", fast: "", env: [] });

/** Editor state (plain values) from a saved harness. */
export function draftFromHarness(h) {
  const key = h?.endpoint?.api_key ?? { from: "none" };
  return { name: h?.name ?? "", base: h?.base ?? "claude", base_url: h?.endpoint?.base_url ?? "", keyFrom: key.from ?? "none", keyName: key.name ?? "", keyItem: key.item ?? "", main: h?.models?.main ?? "", fast: h?.models?.fast ?? "", env: Object.entries(h?.env ?? {}).map(([key, value]) => ({ key, value: String(value) })) };
}

/** The JSON `herdr-harness set/preview/test --json` take, from editor values. */
export function draftToJson(d) {
  const api_key = d.keyFrom === "env" ? { from: "env", name: d.keyName.trim() } : d.keyFrom === "keychain" ? { from: "keychain", item: d.keyItem.trim() } : { from: "none" };
  const env = {};
  for (const { key, value } of d.env ?? []) if (key.trim()) env[key.trim()] = String(value ?? "").trim();
  return { name: d.name.trim(), base: d.base, endpoint: { base_url: d.base_url.trim(), api_key }, models: { main: d.main.trim(), fast: d.fast.trim() }, env };
}

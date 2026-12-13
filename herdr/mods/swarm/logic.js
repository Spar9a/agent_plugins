// Pure decisions for the Swarm panel: no `herdr` imports, unit-tested with node.

/** board.jsonl text -> { posts, bad }. Bad lines are counted, never fatal.
 *  `{kind: "delivery", for: seq, delivered, undelivered}` lines update the post they name. */
export function parseBoard(text) {
  const posts = [];
  const deliveries = [];
  let bad = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const p = JSON.parse(line);
      if (typeof p !== "object" || p === null) throw new Error("shape");
      if (p.kind === "delivery") { if (typeof p.for !== "number") throw new Error("shape"); deliveries.push(p); continue; }
      if (typeof p.seq !== "number") throw new Error("shape");
      posts.push({ seq: p.seq, at: p.at ?? 0, from: p.from ?? "?", to: p.to ?? [], kind: p.kind ?? "note", text: p.text ?? "", delivered: [...(p.delivered ?? [])], undelivered: [...(p.undelivered ?? [])] });
    } catch {
      bad++;
    }
  }
  for (const d of deliveries) {
    const p = posts.find((x) => x.seq === d.for);
    if (!p) continue;
    for (const n of d.delivered ?? []) { p.undelivered = p.undelivered.filter((x) => x !== n); if (!p.delivered.includes(n)) p.delivered.push(n); }
    for (const n of d.undelivered ?? []) if (!p.delivered.includes(n) && !p.undelivered.includes(n)) p.undelivered.push(n);
  }
  posts.sort((a, b) => a.at - b.at || a.seq - b.seq);
  return { posts, bad };
}

const statusWord = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) ?? null;

export function memberState(status, live) {
  if (!live) return "retired";
  if (status === "working") return "active";
  if (status === "blocked" || status === "error") return "needs_you";
  return "standing_by";
}

/** Live terminals carrying swarm labels for `id`, plus swarm.json's retired, in groups. */
export function groupMembers(terminals, retired, id) {
  const groups = { active: [], needs_you: [], standing_by: [], retired: [] };
  for (const t of terminals ?? []) {
    const l = t.labels ?? {};
    if (l.swarm !== id || !l["swarm.name"]) continue;
    const status = statusWord(t);
    // The agent's own status line: Herdr hands it to mods as `report`, hc as `status.msg`.
    const task = t.report?.msg ?? (typeof t.status === "object" ? t.status?.msg : null) ?? null;
    const m = { name: l["swarm.name"], role: l["swarm.role"] ?? "worker", model: l["swarm.model"] ?? null, harness: l["swarm.harness"] ?? null, address: t.address, status, task, since: t.status_ms ?? null, live: true };
    groups[memberState(status, true)].push(m);
  }
  const liveNames = new Set([...groups.active, ...groups.needs_you, ...groups.standing_by].map((m) => m.name));
  for (const r of retired ?? []) {
    if (liveNames.has(r.name)) continue;
    groups.retired.push({ name: r.name, role: r.role ?? "worker", model: r.model ?? null, harness: r.harness ?? null, address: r.address ?? null, status: null, since: r.at ?? null, live: false });
  }
  return groups;
}

/** Posts from, to, or broadcast to `name`; all posts when name is null. */
export function filterPosts(posts, name) {
  if (!name) return posts;
  return posts.filter((p) => p.from === name || (p.to ?? []).includes(name) || (p.to ?? []).includes("all"));
}

export function colorFor(name, palette) {
  let sum = 0;
  for (const ch of name ?? "") sum += ch.charCodeAt(0);
  return palette[sum % palette.length];
}

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** Text split into plain and @mention segments (mentions at word starts only). */
export function splitMentions(text) {
  const out = [];
  const re = /(^|[\s(\["'])(@[a-z][a-z0-9_-]*)/gi;
  let last = 0;
  let m;
  while ((m = re.exec(text ?? ""))) {
    const start = m.index + m[1].length;
    if (start > last) out.push({ text: text.slice(last, start), mention: false });
    out.push({ text: m[2], mention: true });
    last = start + m[2].length;
  }
  if (last < (text ?? "").length) out.push({ text: text.slice(last), mention: false });
  return out;
}

/** Index of the first post newer than seenSeq, or -1. */
export function firstNew(posts, seenSeq) {
  return (posts ?? []).findIndex((p) => p.seq > seenSeq);
}

/** Config rows: each role with whether its harness is known and installed. */
export function roleRows(roles, harnesses) {
  const byName = new Map((harnesses ?? []).map((h) => [h.name, h]));
  return (roles ?? []).map((r) => {
    if (r.harness === "default") return { ...r, known: true, installed: true };
    const h = byName.get(r.harness);
    return { ...r, known: Boolean(h), installed: Boolean(h?.installed) };
  });
}

/** The Harness chips of the role editor: built-ins, virtual harnesses, then "template default". */
export function harnessChips(harnesses) {
  const list = harnesses ?? [];
  const builtin = list.filter((h) => !h.virtual).map((h) => ({ name: h.name, label: h.installed ? h.name : `${h.name} (not installed)`, virtual: false, tooltip: h.command ?? "" }));
  const virtual = list.filter((h) => h.virtual).map((h) => ({ name: h.name, label: h.name, virtual: true, tooltip: `virtual: ${h.base} → ${h.host ?? "?"} · ${h.main_model ?? ""}` }));
  return [...builtin, ...virtual, { name: "default", label: "template default", virtual: false, tooltip: "the template's default_harness, else claude" }];
}

const STATUS_WORD = { live: "running", paused: "paused", stopped: "stopped", done: "done", failed: "failed" };
const STATUS_COLOR = { live: "working", paused: "blocked", stopped: "blocked", done: "done", failed: "blocked" };

/** The header pill: word, theme color key, and how long since it started (or finished). */
export function swarmStatus(meta, now = Date.now()) {
  const status = meta?.status ?? "live";
  const finished = status === "live" || status === "paused" ? null : meta?.finished ?? null;
  return { word: STATUS_WORD[status] ?? status, color: STATUS_COLOR[status] ?? "dim", since: Math.max(0, now - (finished ?? meta?.created ?? now)) };
}

/** One card per member that needs the person: blocked (approval) or error. */
export function approvalCards(groups) {
  return (groups?.needs_you ?? []).map((m) => ({
    name: m.name,
    text: m.status === "error" ? "hit an error; open its pane" : m.task || "waiting for your answer in its terminal",
    kind: m.status === "error" ? "error" : "blocked",
  }));
}

/** Names that turned blocked since the previous observation (none on the first). */
export function blockedTransitions(prev, next) {
  if (!prev) return [];
  return Object.entries(next ?? {}).filter(([name, s]) => s === "blocked" && prev[name] !== "blocked").map(([name]) => name);
}

/** Roster rows for the New swarm form: the template's counts with each role's harness and model. */
export function rosterFromTemplate(template, roles) {
  const byName = new Map((roles ?? []).map((r) => [r.name, r]));
  return (template?.roster ?? []).map((r) => ({ role: r.role, count: r.count, harness: byName.get(r.role)?.harness ?? "?", model: byName.get(r.role)?.model ?? "" }));
}

/** `worker=2,verifier=1` for `swarm start --roster`; roles with zero members drop out. */
export function rosterArg(rows) {
  return (rows ?? []).filter((r) => r.count > 0).map((r) => `${r.role}=${r.count}`).join(",");
}

const ACTIVE_STATUS = new Set(["live", "paused"]);

/** Which swarm a console shows next. A pinned copy never moves; a management copy follows the
 *  newest active swarm when nothing is shown, when the shown one vanished, or when the shown one
 *  just went from active to finished (lastStatus is what it was at the previous reload). */
export function nextCurrent({ current, lastStatus, pinned, swarms }) {
  const list = swarms ?? [];
  const newestActive = list.find((m) => ACTIVE_STATUS.has(m.status)) ?? null;
  if (pinned) return list.some((m) => m.id === pinned) ? pinned : current;
  const cur = list.find((m) => m.id === current) ?? null;
  if (!cur) return newestActive?.id ?? list[0]?.id ?? null;
  if (ACTIVE_STATUS.has(lastStatus) && !ACTIVE_STATUS.has(cur.status) && newestActive && newestActive.id !== cur.id) return newestActive.id;
  return cur.id;
}

/** One line for a member card: "<leaf> ↑a ↓b · merged|not merged[ · uncommitted changes]"; null without a branch. */
export function branchLine(b) {
  if (!b || !b.branch) return null;
  const leaf = b.branch.split("/").pop();
  if (b.missing) return `${leaf} · branch missing`;
  return `${leaf} ↑${b.ahead ?? 0} ↓${b.behind ?? 0} · ${b.merged ? "merged" : "not merged"}${b.dirty ? " · uncommitted changes" : ""}`;
}

/** A Merge action makes sense when the branch has commits the integration branch lacks. */
export const mergeable = (b) => Boolean(b && !b.missing && (b.ahead ?? 0) > 0 && !b.merged);

/** Theme color key for the branch line. */
export const branchColor = (b) => (!b ? "dim" : b.dirty ? "blocked" : b.merged ? "done" : "working");

// ---------------------------------------------------------------- graph view (spike)

export const NODE_W = 236;
export const NODE_H = 92;

/** Tree positions for the graph: the coordinator top-left, members hanging below their reports_to
 *  parent, each depth indented. `saved` positions (dragged by hand) win. */
export function graphLayout(nodes, saved = {}, { x0 = 32, y0 = 28, indent = 56, gapY = 18 } = {}) {
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const children = new Map();
  for (const n of nodes) {
    const parent = n.name === "coordinator" ? null : byName.has(n.reports_to) && n.reports_to !== n.name ? n.reports_to : "coordinator";
    if (parent) children.set(parent, [...(children.get(parent) ?? []), n.name]);
  }
  const pos = {};
  let y = y0;
  const place = (name, depth) => {
    pos[name] = saved[name] ?? { x: x0 + depth * indent, y };
    y += NODE_H + gapY;
    for (const c of children.get(name) ?? []) place(c, depth + 1);
  };
  if (byName.has("coordinator")) place("coordinator", 0);
  for (const n of nodes) if (!pos[n.name]) place(n.name, 1);
  const edges = [];
  for (const [parent, kids] of children) for (const k of kids) if (pos[parent] && pos[k]) edges.push({ from: parent, to: k });
  return { pos, edges };
}

/** The elbow connector from a parent's bottom-left to a child's left edge: an L with a rounded corner. */
export function elbow(from, to, w = NODE_W, h = NODE_H) {
  const x = from.x + 22;
  const top = from.y + h;
  const yMid = to.y + h / 2;
  const left = Math.min(x, to.x);
  const width = Math.max(8, to.x - x);
  return { left, top, width, height: Math.max(8, yMid - top), flipped: yMid < top };
}

// ---------------------------------------------------------------- plan editing (the New swarm canvas)

const SUPPORT = new Set(["verifier", "integrator", "monitor"]);

/** The CLI's planFromRoster: <role>-n names, everyone reports to the coordinator, workers verified/merged by every verifier/integrator. */
export function planFromRosterLite(roster) {
  const members = [];
  for (const r of roster ?? []) for (let i = 1; i <= (r.count ?? 1); i++) members.push({ name: `${r.role}-${i}`, role: r.role, harness: "", model: "", goal: "" });
  const edges = [];
  const vs = members.filter((m) => m.role === "verifier").map((m) => m.name);
  const is = members.filter((m) => m.role === "integrator").map((m) => m.name);
  for (const m of members) {
    edges.push({ from: m.name, to: "coordinator", kind: "reports" });
    if (SUPPORT.has(m.role)) continue;
    for (const v of vs) edges.push({ from: m.name, to: v, kind: "verifies" });
    for (const i of is) edges.push({ from: m.name, to: i, kind: "merges" });
  }
  return { members, edges };
}

export function nextName(plan, role) {
  const taken = new Set((plan?.members ?? []).map((m) => m.name));
  for (let i = 1; ; i++) if (!taken.has(`${role}-${i}`)) return `${role}-${i}`;
}

export function withNode(plan, role, opts = {}) {
  const name = opts.name ?? nextName(plan, role);
  return { members: [...plan.members, { name, role, harness: opts.harness ?? "", model: opts.model ?? "", goal: opts.goal ?? "" }], edges: [...plan.edges, { from: name, to: opts.reports_to ?? "coordinator", kind: "reports" }] };
}

export function withoutNode(plan, name) {
  const members = plan.members.filter((m) => m.name !== name);
  const edges = plan.edges.filter((e) => e.from !== name).map((e) => (e.to === name ? (e.kind === "reports" ? { ...e, to: "coordinator" } : null) : e)).filter(Boolean);
  return { members, edges };
}

export function setReports(plan, name, to) {
  return { ...plan, edges: [...plan.edges.filter((e) => !(e.from === name && e.kind === "reports")), { from: name, to, kind: "reports" }] };
}

export function toggleEdge(plan, from, to, kind) {
  const has = plan.edges.some((e) => e.from === from && e.to === to && e.kind === kind);
  return { ...plan, edges: has ? plan.edges.filter((e) => !(e.from === from && e.to === to && e.kind === kind)) : [...plan.edges, { from, to, kind }] };
}

/** Patches a member; a rename rewrites its edges (ignored when the new name is taken or empty). */
export function setMember(plan, name, patch) {
  const next = patch.name !== undefined ? String(patch.name).trim() : name;
  const rename = next !== name && next && !plan.members.some((m) => m.name === next) && next !== "coordinator";
  const finalName = rename ? next : name;
  const members = plan.members.map((m) => (m.name === name ? { ...m, ...patch, name: finalName } : m));
  const edges = rename ? plan.edges.map((e) => ({ ...e, from: e.from === name ? next : e.from, to: e.to === name ? next : e.to })) : plan.edges;
  return { members, edges };
}

/** Graph nodes (coordinator first, then plan members merged with live info, then live members outside the plan) and the typed links. */
export function planToGraph(plan, liveNodes = []) {
  const live = new Map((liveNodes ?? []).map((n) => [n.name, n]));
  const reportsOf = (name) => plan.edges.find((e) => e.from === name && e.kind === "reports")?.to ?? "coordinator";
  const nodes = [{ name: "coordinator", role: "coordinator", reports_to: null, planned: false, ...(live.get("coordinator") ?? {}), name: "coordinator", reports_to: null, planned: false }];
  for (const m of plan.members) nodes.push({ ...m, ...(live.get(m.name) ?? {}), name: m.name, role: m.role, reports_to: reportsOf(m.name), planned: !live.has(m.name) });
  for (const n of liveNodes ?? []) if (!nodes.some((x) => x.name === n.name)) nodes.push({ ...n, reports_to: n.reports_to ?? "coordinator", planned: false });
  return { nodes, links: plan.edges.filter((e) => e.kind !== "reports") };
}

const EDGE_STYLE = { reports: { color: "accent", label: "reports to" }, verifies: { color: "done", label: "verifies" }, merges: { color: "working", label: "merges" } };
export const edgeStyle = (kind) => EDGE_STYLE[kind] ?? { color: "dim", label: kind };

/** An L from the source's near edge (middle) to the target's near edge, plus a short stub into the target. */
export function connector(a, b, w = NODE_W, h = NODE_H) {
  const ca = a.y + h / 2, cb = b.y + h / 2;
  const down = cb >= ca;
  // Cards in the same column: loop out on the right and come back into the target's right edge.
  if (Math.abs(b.x - a.x) < w) {
    const x1 = a.x + w;
    const x2 = Math.max(a.x, b.x) + w + 26;
    return { left: x1, top: Math.min(ca, cb), width: x2 - x1, height: Math.max(1, Math.abs(cb - ca)), down, side: "right", stubLeft: b.x + w, stubTop: cb, stubWidth: x2 - (b.x + w) };
  }
  const right = b.x >= a.x;
  const x1 = right ? a.x + w : a.x;
  const x2 = right ? b.x - 16 : b.x + w + 16;
  return { left: Math.min(x1, x2), top: Math.min(ca, cb), width: Math.max(8, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(cb - ca)), down, side: right ? "right" : "left", stubLeft: right ? x2 : x2 - 16, stubTop: cb, stubWidth: 16 };
}

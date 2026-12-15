// Pure decisions for the Watch tab: no `herdr` imports, unit-tested with node.

export const POST_MODES = [
  ["pending", "pending", "a pending review on GitHub, draft notes on GitLab: only you see it until you press Submit"],
  ["never", "never", "kept here; nothing is written to the pull or merge request"],
];
export const PROMPT_VARS = "{url} {repo} {number} {author} are filled in. The agent gets the diff and the changed files as files, and nothing else: no shell, no network.";
const ORDER = ["needs-you", "failed", "pending", "ready", "working", "posted", "dismissed"];
const LABEL = { "needs-you": "needs you", failed: "failed", pending: "pending review", ready: "ready", working: "working", posted: "posted", dismissed: "dismissed" };

/** What a run's pill says and in which theme color: an agent stuck on a permission prompt outranks "working". */
export function runBadge(run) {
  if (run.status === "working" && run.agent === "blocked") return { text: "needs approval", color: "blocked" };
  return { text: LABEL[run.status] ?? run.status, color: { "needs-you": "blocked", failed: "blocked", pending: "working", ready: "working", working: "accent", posted: "done" }[run.status] ?? "dim" };
}

/** Runs in the order a person has to act on them, newest first inside a status. */
export function sortRuns(runs) {
  return [...(runs ?? [])].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || (b.started_at ?? 0) - (a.started_at ?? 0));
}

/** The buttons a run offers, as [id, label, kind]. */
export function runActions(run) {
  const out = [];
  const result = Boolean(run.outcome) && !run.outcome.questions?.length;
  if (run.agent) out.push(["open", "Open pane", "plain"]);
  if (run.status === "pending") out.push(["post", "Submit review", "primary"]);
  if ((run.status === "ready" || run.status === "failed") && result && run.item?.reviewable && !run.posted) out.push(["post", "Post now", "primary"], ["pending", "Save as pending", "plain"]);
  out.push(["link", "Open in browser", "plain"]);
  if (run.status !== "dismissed" && run.status !== "posted") out.push(["dismiss", "Dismiss", "danger"]);
  return out;
}

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function ruleSub(rule, now) {
  if (rule.error) return rule.error;
  if (rule.last_error) return `last poll failed: ${rule.last_error}`;
  const polled = rule.last_poll ? `${rule.matches ?? 0} open · polled ${duration(now - rule.last_poll)} ago` : "not polled yet";
  return `${rule.connection} · every ${rule.every} · post ${rule.post} · ${polled}`;
}

export function rulePill(rule) {
  return rule.error || rule.last_error ? ["error", "blocked"] : rule.enabled ? ["on", "done"] : ["off", "dim"];
}

/** Runs that began to need the person since the last look: one toast each. */
export function newlyNeeding(prev, next) {
  const before = new Map((prev ?? []).map((r) => [r.id, r.status]));
  return (next ?? []).filter((r) => r.status === "needs-you" && before.has(r.id) && before.get(r.id) !== "needs-you");
}

export const emptyDraft = (connection) => ({ name: "", connection: connection ?? "", query: "", every: "5m", harness: "claude", model: "", args: "", post: "pending", max_parallel: 2, enabled: true, prompt: "" });

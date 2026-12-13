#!/usr/bin/env node
// swarm: a coordinator, named workers and a live @mention board on herdr-core terminals.
// One file, CommonJS, no dependencies. Installed as ~/.local/bin/swarm.
"use strict";

const RESERVED = new Set(["all", "you", "coordinator"]);
const KINDS = new Set(["done", "blocked", "question", "contract", "need"]);

/** Names mentioned as @name at a word start, lowercased, deduped, in order. */
function mentions(text) {
  const out = [];
  const re = /(^|[\s(\["'])@([a-z][a-z0-9_-]*)/gi;
  let m;
  while ((m = re.exec(text ?? ""))) {
    const name = m[2].toLowerCase();
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** The post kind from its first word: DONE, BLOCKED, QUESTION, CONTRACT, NEED; else note. */
function kindOf(text) {
  const first = (text ?? "").trim().split(/\s+/)[0]?.replace(/:$/, "").toLowerCase() ?? "";
  return KINDS.has(first) ? first : "note";
}

function validName(name) {
  return typeof name === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(name) && !RESERVED.has(name);
}

function slug(title) {
  return (title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/g, "");
}

function swarmId(title, date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  const s = slug(title);
  return s ? `${stamp}-${s}` : stamp;
}

/** board.jsonl text -> { posts, bad }. Bad lines are counted, never fatal. */
function parseBoard(text) {
  const posts = [];
  let bad = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const p = JSON.parse(line);
      if (typeof p !== "object" || p === null || typeof p.seq !== "number") throw new Error("shape");
      posts.push({ seq: p.seq, at: p.at ?? 0, from: p.from ?? "?", to: p.to ?? [], kind: p.kind ?? "note", text: p.text ?? "", delivered: p.delivered ?? [], undelivered: p.undelivered ?? [] });
    } catch {
      bad++;
    }
  }
  posts.sort((a, b) => a.at - b.at || a.seq - b.seq);
  return { posts, bad };
}

/** Who a post reaches: `all` is every live member but the sender; unknown names are skipped. */
function recipients(post, members) {
  const live = members.filter((m) => m.live !== false);
  const deliver = [];
  const skip = [];
  const add = (m) => { if (m.name !== post.from && !deliver.includes(m)) deliver.push(m); };
  for (const name of post.to ?? []) {
    if (name === "all") live.forEach(add);
    else if (name === post.from) continue;
    else {
      const m = live.find((x) => x.name === name);
      if (m) add(m); else skip.push(name);
    }
  }
  return { deliver, skip };
}

/** hc status word + liveness -> the Members group. */
function memberState(status, live) {
  if (!live) return "retired";
  if (status === "working") return "active";
  if (status === "blocked" || status === "error") return "needs_you";
  return "standing_by";
}

function main() {
  process.stderr.write("swarm: not implemented yet\n");
  process.exit(2);
}

module.exports = { mentions, kindOf, validName, slug, swarmId, parseBoard, recipients, memberState };
if (require.main === module) main();

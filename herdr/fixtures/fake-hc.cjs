#!/usr/bin/env node
// A stand-in for hc: logs argv to $FAKE_HC_LOG, answers from $FAKE_HC_STATE.
"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_HC_LOG, JSON.stringify(args) + "\n");
const state = JSON.parse(fs.readFileSync(process.env.FAKE_HC_STATE, "utf8"));
const save = () => fs.writeFileSync(process.env.FAKE_HC_STATE, JSON.stringify(state));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const find = (t) => state.terminals.find((x) => x.address === t || x.name === t);
const [cmd, ...rest] = args;
const plain = rest.filter((a) => a !== "--json");
switch (cmd) {
  case "get": { if (state.getFails) { process.stderr.write("core unreachable\n"); process.exit(1); } const t = find(plain[0]); if (!t) { process.stderr.write("no such terminal\n"); process.exit(1); } out(t); break; }
  case "ls": {
    if (state.lsFails) { process.stderr.write("core unreachable\n"); process.exit(1); }
    const want = [];
    for (let i = 0; i < plain.length; i++) if (plain[i] === "--label") want.push(plain[++i]);
    const ts = state.terminals.filter((t) => want.every((kv) => { const [k, v] = kv.split("="); return t.labels?.[k] === v; }));
    // Like the real hc: ls is a summary without labels or status objects; `get` has them.
    out({ terminals: ts.map(({ labels, status, ...rest }) => ({ ...rest, status: typeof status === "string" ? status : status?.state })) }); break;
  }
  case "send": {
    const t = find(plain[0]);
    // A concurrent worker appending to the board while a send is waiting on a draft.
    if (process.env.FAKE_HC_APPEND_ON_SEND) { const [file, line] = process.env.FAKE_HC_APPEND_ON_SEND.split("::"); fs.appendFileSync(file, line + "\n"); }
    if (!t || (state.sendFail ?? []).includes(t.address)) { process.stderr.write("blocked\n"); process.exit(1); }
    out({ sent: true }); break;
  }
  case "run": {
    if (state.runFails) { process.stderr.write("spawn failed\n"); process.exit(1); }
    const labels = {}; let name = null, cwd = null;
    for (let i = 0; i < plain.length; i++) {
      if (plain[i] === "--label") { const [k, v] = plain[++i].split(/=(.*)/s); labels[k] = v; }
      else if (plain[i] === "--name") name = plain[++i];
      else if (plain[i] === "--cwd") cwd = plain[++i];
    }
    const address = `t${state.terminals.length + 10}`;
    // A template launch: `hc run [opts] <template> "<task>"` (no `--`). Snapshot the template while it exists.
    const dash = plain.indexOf("--");
    let positionals = [];
    for (let i = 0; i < plain.length && (dash < 0 || i < dash); i++) {
      if (["--label", "--name", "--cwd", "--parent", "--timeout", "--on"].includes(plain[i])) { i++; continue; }
      if (plain[i].startsWith("--")) continue;
      positionals.push(plain[i]);
    }
    let template = null;
    if (dash < 0 && positionals.length && process.env.SWARM_TEMPLATES) {
      const file = require("path").join(process.env.SWARM_TEMPLATES, positionals[0] + ".md");
      if (fs.existsSync(file)) template = { name: positionals[0], content: fs.readFileSync(file, "utf8"), task: positionals.slice(1).join(" ") };
    }
    state.lastRun = { argv: plain, template };
    state.terminals.push({ address, name, cwd, labels, template: template?.name ?? null, state: "live", status: { state: "working" }, first_message: { sent: !state.firstMessageFails } });
    save(); out({ address, name, template: template?.name ?? null, first_message: { sent: !state.firstMessageFails } }); break;
  }
  case "label": { const t = find(plain[0]); if (t) { t.labels ??= {}; for (const kv of plain.slice(1)) { const [k, v] = kv.split(/=(.*)/s); if (v === "") delete t.labels[k]; else t.labels[k] = v; } save(); } out({}); break; }
  case "keys": case "interrupt": { out({ ok: true }); break; }
  case "kill": case "rm": { const t = find(plain[0]); if (t && cmd === "rm") state.terminals = state.terminals.filter((x) => x !== t); if (t && cmd === "kill") t.state = "finished"; save(); out({}); break; }
  default: process.stderr.write(`fake hc: unknown ${cmd}\n`); process.exit(1);
}

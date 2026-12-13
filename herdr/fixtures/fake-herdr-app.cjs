#!/usr/bin/env node
// A stand-in for herdr-app: logs argv to $FAKE_APP_LOG; `ls` shows the kept terminal's tab only
// after $FAKE_APP_LS_READY calls, like the real app that keeps a terminal in the background.
"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_APP_LOG, JSON.stringify(args) + "\n");
const countFile = process.env.FAKE_APP_LOG + ".ls";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
if (args[0] === "ls") {
  const n = (fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0) + 1;
  fs.writeFileSync(countFile, String(n));
  const ready = n >= Number(process.env.FAKE_APP_LS_READY ?? 1);
  const tabs = ready ? [{ id: "tabX", name: "coordinator", active: true, terminals: [{ terminal: process.env.FAKE_APP_KEPT ?? "t11", pane: "paneX" }] }] : [];
  if (process.env.FAKE_APP_SWARM_TAB) tabs.push({ id: "tabSwarm", name: "Swarm", active: false, terminals: [] });
  out({ spaces: [{ id: "sp1", name: "s", active: true, tabs }] });
} else if (args[0] === "do" && args[1] === "terminal.keep") out({ pending: true });
else if (args[0] === "do" && args[1] === "pane.split") out({ pane: "paneY" });
else out({ ok: true });

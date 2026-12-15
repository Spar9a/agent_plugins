#!/usr/bin/env node
// Stands in for `gh api` and `glab api`: logs each call (method, endpoint, fields, body) to FAKE_FORGE_LOG and
// answers from FAKE_FORGE_STATE: { answers: { "<METHOD> <endpoint prefix>": json, or a string sent as it is }, rejectLines: bool, fail: text }.
"use strict";
const fs = require("fs");
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.FAKE_FORGE_STATE, "utf8"));
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const fields = {};
for (let i = 0; i < args.length; i++) if (args[i] === "-f") { const [k, v] = args[++i].split(/=(.*)/s); fields[k] = v; }
const method = flag("-X");
const endpoint = args[args.indexOf("-X") + 2];
const body = args.includes("--input") ? JSON.parse(fs.readFileSync(0, "utf8")) : null;
fs.appendFileSync(process.env.FAKE_FORGE_LOG, JSON.stringify({ host: flag("--hostname"), method, endpoint, fields, body }) + "\n");
const refuse = (text) => { process.stderr.write(text + "\n"); process.exit(1); };
if (state.fail) refuse(state.fail);
if (state.rejectLines && (body?.comments?.length || body?.position)) refuse("HTTP 422: line must be part of the diff");
const call = `${method} ${endpoint}`;
const key = Object.keys(state.answers ?? {}).sort((a, b) => b.length - a.length).find((k) => call.startsWith(k));
if (!key) refuse(`fake forge: no answer for ${call}`);
process.stdout.write(typeof state.answers[key] === "string" ? state.answers[key] : JSON.stringify(state.answers[key]) + "\n");

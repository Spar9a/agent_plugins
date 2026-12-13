#!/usr/bin/env node
// Stands in for `gh`: logs argv (and any --body-file's content) to FAKE_GH_LOG, prints a PR URL for `pr create`.
const fs = require("fs");
const args = process.argv.slice(2);
const i = args.indexOf("--body-file");
const body = i >= 0 ? fs.readFileSync(args[i + 1], "utf8") : null;
if (process.env.FAKE_GH_LOG) fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, body }) + "\n");
if (process.env.FAKE_GH_FAIL) { process.stderr.write("gh: not logged in\n"); process.exit(4); }
if (args[0] === "pr" && args[1] === "create") process.stdout.write("https://github.com/o/r/pull/7\n");

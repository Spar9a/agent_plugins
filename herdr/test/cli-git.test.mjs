import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "..", "bin", "swarm.cjs");
const FAKE = path.join(here, "..", "fixtures", "fake-hc.cjs");
const FAKE_GH = path.join(here, "..", "fixtures", "fake-gh.cjs");

let tmp, home, repo, log, state, ghLog;
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }); if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`); return r.stdout.trim(); };
const commit = (cwd, file, text, msg) => { fs.writeFileSync(path.join(cwd, file), text); git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", msg); return git(cwd, "rev-parse", "HEAD"); };
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-git-"));
  home = path.join(tmp, "swarms"); log = path.join(tmp, "hc.log"); state = path.join(tmp, "state.json"); ghLog = path.join(tmp, "gh.log");
  fs.writeFileSync(log, ""); fs.writeFileSync(ghLog, ""); fs.writeFileSync(state, JSON.stringify({ terminals: [] }));
  repo = path.join(tmp, "repo"); fs.mkdirSync(repo); repo = fs.realpathSync(repo);
  git(repo, "init", "-q", "-b", "main"); commit(repo, "README.md", "hello\n", "init");
});
const swarm = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, SWARM_HOME: home, SWARM_CONFIG_HOME: path.join(tmp, "cfg"), SWARM_TEMPLATES: path.join(tmp, "templates"), SWARM_WHICH: "claude", SWARM_HERDR_APP: "/nonexistent/herdr-app", SWARM_HC: FAKE, SWARM_GH: FAKE_GH, FAKE_GH_LOG: ghLog, FAKE_HC_LOG: log, FAKE_HC_STATE: state, SWARM_HARNESS_CLI: "/nonexistent/herdr-harness", HC_TERMINAL_ID: "", ...env } });
const ok = (args, env) => { const r = swarm(args, env); assert.equal(r.status, 0, r.stderr || r.stdout); return r.stdout; };
const meta = (id) => JSON.parse(fs.readFileSync(path.join(home, id, "swarm.json"), "utf8"));
const lastRun = () => JSON.parse(fs.readFileSync(state, "utf8")).lastRun;
let n = 0;
const start = (extra = [], cwd = repo) => ok(["start", `Ship feature ${++n}`, "--cwd", cwd, "--no-tab", ...extra]).split("\n")[0].trim();
const wt = (id, name) => path.join(home, id, "wt", name);
const worktrees = (cwd) => git(cwd, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));

test("start in a git repo sets up the integration branch and runs the coordinator in its worktree", () => {
  const id = start();
  const g = meta(id).git;
  assert.deepEqual(g, { repo, base: "main", integration: `swarm/${id}/integration`, worktrees: true });
  assert.ok(fs.existsSync(path.join(wt(id, "_integration"), "README.md")));
  assert.equal(git(wt(id, "_integration"), "rev-parse", "--abbrev-ref", "HEAD"), `swarm/${id}/integration`);
  assert.ok(worktrees(repo).includes(fs.realpathSync(wt(id, "_integration"))));
  const argv = lastRun().argv;
  assert.equal(argv[argv.indexOf("--cwd") + 1], wt(id, "_integration"));
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main", "the person's checkout is untouched");
});

test("add gives a member its own worktree and branch from the integration tip; --cwd opts out", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const m = meta(id).members.w1;
  assert.equal(m.branch, `swarm/${id}/w1`); assert.equal(m.worktree, wt(id, "w1")); assert.equal(m.cwd, wt(id, "w1"));
  assert.equal(git(wt(id, "w1"), "rev-parse", "--abbrev-ref", "HEAD"), `swarm/${id}/w1`);
  assert.equal(git(wt(id, "w1"), "rev-parse", "HEAD"), git(wt(id, "_integration"), "rev-parse", "HEAD"));
  const argv = lastRun().argv;
  assert.equal(argv[argv.indexOf("--cwd") + 1], wt(id, "w1"));
  assert.ok(argv.includes(`swarm.branch=swarm/${id}/w1`));
  const other = path.join(tmp, "elsewhere"); fs.mkdirSync(other);
  ok(["add", "w2", "--swarm", id, "--cwd", other, "--", "Do y"]);
  assert.equal(meta(id).members.w2.worktree, undefined); assert.equal(meta(id).members.w2.cwd, other);
  assert.ok(!fs.existsSync(wt(id, "w2")));
});

test("no worktrees outside a git repo or with --no-worktrees", () => {
  const plain = path.join(tmp, "plain"); fs.mkdirSync(plain);
  const id = start([], plain);
  assert.deepEqual(meta(id).git, { repo: null, base: null, integration: null, worktrees: false });
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  assert.equal(meta(id).members.w1.cwd, plain); assert.equal(meta(id).members.w1.branch, undefined);
  const id2 = start(["--no-worktrees"]);
  assert.equal(meta(id2).git.worktrees, false); assert.equal(meta(id2).git.repo, repo);
  ok(["add", "w1", "--swarm", id2, "--", "Do x"]);
  assert.equal(meta(id2).members.w1.cwd, repo);
  assert.ok(!fs.existsSync(path.join(home, id2, "wt")));
});

test("restart reuses the member's worktree; a pre-existing branch is refused by name", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const sha = commit(wt(id, "w1"), "a.txt", "a\n", "w1 work");
  ok(["restart", "w1", "--swarm", id]);
  assert.equal(git(wt(id, "w1"), "rev-parse", "HEAD"), sha);
  assert.equal(meta(id).members.w1.worktree, wt(id, "w1"));
  git(repo, "branch", `swarm/${id}/w3`);
  const r = swarm(["add", "w3", "--swarm", id, "--", "Do z"]);
  assert.equal(r.status, 2); assert.match(r.stderr, new RegExp(`swarm/${id}/w3`));
  assert.equal(meta(id).members.w3, undefined);
});

test("new from inside a repo sets up git too", () => {
  fs.writeFileSync(state, JSON.stringify({ terminals: [{ address: "t1", labels: {}, state: "live" }] }));
  const r = swarm(["new", "Hand made", "--cwd", repo], { HC_TERMINAL_ID: "t1" });
  assert.equal(r.status, 0, r.stderr);
  const id = fs.readdirSync(home)[0];
  assert.equal(meta(id).git.integration, `swarm/${id}/integration`);
  assert.ok(fs.existsSync(wt(id, "_integration")));
});

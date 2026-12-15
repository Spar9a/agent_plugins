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
  assert.deepEqual(g, { repo, base: "main", integration: `swarm/${id}/integration`, worktrees: true, subdir: "" });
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
  assert.deepEqual(meta(id).git, { repo: null, base: null, integration: null, worktrees: false, subdir: "" });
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

// ---------------------------------------------------------------- merge and branches

const board = (id) => fs.readFileSync(path.join(home, id, "board.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((p) => p.seq);
const branches = (id) => JSON.parse(ok(["branches", "--swarm", id, "--json"]));

test("branches reports ahead/behind/merged/dirty per member and the integration branch", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]); ok(["add", "w2", "--swarm", id, "--", "Do y"]);
  commit(wt(id, "w1"), "a.txt", "a\n", "w1: add a");
  fs.writeFileSync(path.join(wt(id, "w2"), "scratch.txt"), "wip");
  const b = branches(id);
  assert.deepEqual(b.integration, { branch: `swarm/${id}/integration`, base: "main", ahead_of_base: 0, dirty: false, worktree: true, pr: null });
  const w1 = b.members.find((m) => m.name === "w1");
  assert.deepEqual([w1.branch, w1.ahead, w1.behind, w1.merged, w1.dirty, w1.subject], [`swarm/${id}/w1`, 1, 0, false, false, "w1: add a"]);
  const w2 = b.members.find((m) => m.name === "w2");
  assert.deepEqual([w2.ahead, w2.merged, w2.dirty, w2.subject], [0, true, true, null]);
  assert.match(ok(["branches", "--swarm", id]), /w1 .*↑1 ↓0/);
});

test("merge brings a member's commits into the integration branch and posts MERGED", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  commit(wt(id, "w1"), "a.txt", "a\n", "w1: add a");
  const out = ok(["merge", "w1", "--swarm", id]);
  assert.match(out, /merged swarm\/.*\/w1 into swarm\/.*\/integration/);
  assert.ok(fs.existsSync(path.join(wt(id, "_integration"), "a.txt")));
  assert.equal(git(wt(id, "_integration"), "log", "--oneline", "-1").includes("Merge"), true, "a --no-ff merge commit");
  const b = branches(id);
  assert.equal(b.members[0].merged, true); assert.equal(b.integration.ahead_of_base, 2);
  assert.ok(board(id).some((p) => p.kind === "system" && /MERGED @w1/.test(p.text)));
  assert.match(ok(["merge", "w1", "--swarm", id]), /nothing to merge/);
});

test("merge on a conflict aborts by default and posts CONFLICT; --keep leaves it for resolution; --to addresses someone else", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]); ok(["add", "w2", "--swarm", id, "--", "Do y"]);
  commit(wt(id, "w1"), "README.md", "from w1\n", "w1: readme");
  commit(wt(id, "w2"), "README.md", "from w2\n", "w2: readme");
  ok(["merge", "w1", "--swarm", id]);
  const r = swarm(["merge", "w2", "--swarm", id]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /conflict/i); assert.match(r.stderr, /README.md/);
  assert.equal(git(wt(id, "_integration"), "status", "--porcelain"), "", "merge aborted, worktree clean");
  const post = board(id).find((p) => /CONFLICT @coordinator/.test(p.text));
  assert.ok(post); assert.match(post.text, /README.md/); assert.match(post.text, /swarm merge w2 --keep/);
  const r2 = swarm(["merge", "w2", "--swarm", id, "--keep", "--to", "integrator-1"]);
  assert.equal(r2.status, 1);
  assert.ok(fs.existsSync(path.join(wt(id, "_integration"), ".git")) && git(wt(id, "_integration"), "rev-parse", "-q", "--verify", "MERGE_HEAD"));
  assert.match(fs.readFileSync(path.join(wt(id, "_integration"), "README.md"), "utf8"), /<<<<<<<|>>>>>>>/);
  assert.ok(board(id).some((p) => /CONFLICT @integrator-1/.test(p.text) && /left in/.test(p.text)));
  // once resolved and committed by hand, branches shows it merged
  fs.writeFileSync(path.join(wt(id, "_integration"), "README.md"), "both\n");
  git(wt(id, "_integration"), "add", "-A"); git(wt(id, "_integration"), "commit", "-q", "--no-edit");
  assert.equal(branches(id).members.find((m) => m.name === "w2").merged, true);
});

test("merge refuses a swarm without worktrees and an unknown member", () => {
  const id = start(["--no-worktrees"]);
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const r = swarm(["merge", "w1", "--swarm", id]);
  assert.equal(r.status, 2); assert.match(r.stderr, /no worktrees/);
  const id2 = start();
  assert.equal(swarm(["merge", "nobody", "--swarm", id2]).status, 2);
  assert.deepEqual(branches(id2).members, []);
});

// ---------------------------------------------------------------- finish, open-all, archive, roles, protocol

const ghLogRows = () => fs.readFileSync(ghLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const bareOrigin = () => { const bare = path.join(tmp, "origin.git"); git(tmp, "init", "-q", "--bare", bare); git(repo, "remote", "add", "origin", bare); git(repo, "push", "-q", "origin", "main"); return bare; };

test("finish refuses unmerged live workers, then pushes and opens the PR", () => {
  const bare = bareOrigin();
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  commit(wt(id, "w1"), "a.txt", "a\n", "w1: add a");
  setLive(id, ["w1"]);
  ok(["post", "--swarm", id, "--as", "w1", "DONE added a.txt. Verified: ls"]);
  let r = swarm(["finish", "--swarm", id]);
  assert.equal(r.status, 2); assert.match(r.stderr, /w1/); assert.match(r.stderr, /not merged/);
  assert.equal(meta(id).status, "live");
  ok(["merge", "w1", "--swarm", id]);
  const out = ok(["finish", "--swarm", id]);
  assert.match(out, /https:\/\/github.com\/o\/r\/pull\/7/);
  assert.ok(git(tmp, "-C", bare, "branch").includes(`swarm/${id}/integration`), "integration branch pushed");
  const call = ghLogRows().find((c) => c.args[0] === "pr" && c.args[1] === "create");
  assert.ok(call);
  const a = call.args;
  assert.equal(a[a.indexOf("--base") + 1], "main"); assert.equal(a[a.indexOf("--head") + 1], `swarm/${id}/integration`);
  assert.match(a[a.indexOf("--title") + 1], /Ship feature/);
  assert.match(call.body, /Ship feature/); assert.match(call.body, /DONE added a.txt/); assert.match(call.body, /@w1/);
  const m = meta(id);
  assert.equal(m.pr, "https://github.com/o/r/pull/7"); assert.equal(m.status, "done");
  assert.ok(board(id).some((p) => p.kind === "system" && /pull\/7/.test(p.text)));
  assert.equal(branches(id).integration.pr, "https://github.com/o/r/pull/7");
});

test("finish: --no-pr marks done without gh; no origin fails naming the branch; --force skips the merge check; dirty integration refused", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  commit(wt(id, "w1"), "a.txt", "a\n", "w1: add a");
  setLive(id, ["w1"]);
  let r = swarm(["finish", "--swarm", id, "--force"]);
  assert.equal(r.status, 1); assert.match(r.stderr, new RegExp(`swarm/${id}/integration`)); assert.match(r.stderr, /origin/);
  assert.equal(meta(id).status, "live");
  fs.writeFileSync(path.join(wt(id, "_integration"), "junk.txt"), "x");
  r = swarm(["finish", "--swarm", id, "--no-pr", "--force"]);
  assert.equal(r.status, 2); assert.match(r.stderr, /uncommitted/);
  fs.unlinkSync(path.join(wt(id, "_integration"), "junk.txt"));
  const out = ok(["finish", "--swarm", id, "--no-pr", "--force"]);
  assert.match(out, new RegExp(`swarm/${id}/integration`));
  assert.equal(meta(id).status, "done"); assert.equal(meta(id).pr, null);
  assert.equal(ghLogRows().length, 0);
});

test("finish --title and gh failure", () => {
  bareOrigin();
  const id = start();
  const r = swarm(["finish", "--swarm", id, "--title", "Custom title"], { FAKE_GH_FAIL: "1" });
  assert.equal(r.status, 1); assert.match(r.stderr, /gh/); assert.match(r.stderr, /pushed/);
  assert.equal(meta(id).status, "live", "not done until the PR exists");
  const out = ok(["finish", "--swarm", id, "--title", "Custom title"]);
  assert.match(out, /pull\/7/);
  const call = ghLogRows().filter((c) => c.args[1] === "create").pop();
  assert.equal(call.args[call.args.indexOf("--title") + 1], "Custom title");
});

test("open-all gives every live member without a pane a tab", () => {
  const id = start();
  const appLog = path.join(tmp, "app.log"); fs.writeFileSync(appLog, "");
  fs.writeFileSync(state, JSON.stringify({ terminals: [
    { address: "t2", name: "w1", labels: { swarm: id, "swarm.name": "w1", "swarm.role": "worker" }, state: "live", status: { state: "idle" } },
    { address: "t3", name: "w2", labels: { swarm: id, "swarm.name": "w2", "swarm.role": "worker" }, state: "live", status: { state: "working" } },
  ] }));
  const FAKE_APP = path.join(here, "..", "fixtures", "fake-herdr-app.cjs");
  const out = ok(["open-all", "--swarm", id], { SWARM_HERDR_APP: FAKE_APP, FAKE_APP_LOG: appLog, FAKE_APP_LS_READY: "1", FAKE_APP_KEPT: "t3" });
  const calls = fs.readFileSync(appLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const kept = calls.filter((c) => c[0] === "do" && c[1] === "terminal.keep").map((c) => JSON.parse(c[2]).terminal);
  assert.deepEqual(kept, ["t2"]);
  assert.match(out, /1 opened/);
});

test("archive removes the swarm's worktrees and tolerates a deleted folder", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]); ok(["add", "w2", "--swarm", id, "--", "Do y"]);
  fs.rmSync(wt(id, "w2"), { recursive: true, force: true });
  ok(["done", "--swarm", id]);
  ok(["archive", id]);
  const list = worktrees(repo);
  assert.ok(!list.some((w) => w.includes(`/${id}/wt/`)), JSON.stringify(list));
  assert.ok(!fs.existsSync(path.join(home, id, "wt")));
  assert.equal(git(repo, "rev-parse", "--verify", "--quiet", `refs/heads/swarm/${id}/w1`).length, 40, "branches are kept");
  assert.equal(meta(id).archived, true);
});

test("integrator role and pipeline template exist; protocols explain branches and the loop", () => {
  const roles = JSON.parse(ok(["config", "--json"]));
  const integ = roles.find((r) => r.name === "integrator");
  assert.ok(integ); assert.equal(integ.reports_to, "coordinator"); assert.match(integ.prompt, /swarm merge/);
  const tp = JSON.parse(ok(["templates", "--json"])).find((t) => t.name === "pipeline");
  assert.deepEqual(tp.roster, [{ role: "worker", count: 2 }, { role: "integrator", count: 1 }]);
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const tpl = lastRun().template.content;
  assert.match(tpl, new RegExp(`swarm/${id}/w1`)); assert.match(tpl, /git add -A && git commit/); assert.match(tpl, /never merge/i);
  const coord = ok(["protocol", "coordinator"]);
  assert.match(coord, /swarm merge <name>/); assert.match(coord, /swarm finish/); assert.match(coord, /CONFLICT/); assert.match(coord, /not finished until/i);
  const plain = ok(["protocol", "worker"]);
  assert.doesNotMatch(plain, /your own git worktree/);
});

function setLive(id, names) {
  fs.writeFileSync(state, JSON.stringify({ terminals: names.map((n, i) => ({ address: `t${i + 2}`, name: n, labels: { swarm: id, "swarm.name": n, "swarm.role": "worker" }, state: "live", status: { state: "idle" } })) }));
}

// ---------------------------------------------------------------- review fixes

test("an integrator runs in the integration worktree with an integrator protocol, not a worker branch", () => {
  const id = start();
  ok(["add", "integrator-1", "--swarm", id, "--role", "integrator", "--", "Merge and verify"]);
  const rec = meta(id).members["integrator-1"];
  assert.equal(rec.cwd, wt(id, "_integration")); assert.equal(rec.worktree, wt(id, "_integration")); assert.equal(rec.branch, `swarm/${id}/integration`);
  assert.ok(!fs.existsSync(wt(id, "integrator-1")));
  const argv = lastRun().argv;
  assert.equal(argv[argv.indexOf("--cwd") + 1], wt(id, "_integration"));
  const tpl = lastRun().template.content;
  assert.doesNotMatch(tpl, /never merge/i); assert.match(tpl, /integration worktree/); assert.match(tpl, /swarm merge <name>/);
  assert.deepEqual(branches(id).members.map((m) => m.name), [], "the integration branch is not listed as a member branch");
  ok(["restart", "integrator-1", "--swarm", id]);
  const a2 = lastRun().argv; assert.equal(a2[a2.indexOf("--cwd") + 1], wt(id, "_integration"));
});

test("the coordinator's numbered steps end in swarm finish when the swarm has worktrees", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const r = swarm(["start", "Second", "--cwd", repo, "--no-tab"]);
  const coord = lastRun().template.content;
  const steps = coord.slice(coord.indexOf("# Swarm coordinator protocol"), coord.indexOf("## Branches and merging"));
  assert.match(steps, /swarm finish/);
  assert.doesNotMatch(steps, /then `swarm done`/);
  assert.ok(steps.indexOf("swarm finish") < steps.indexOf("swarm retire"), "retire comes after finish");
  assert.equal(r.status, 0);
});

test("branches after archive reports state without recreating the integration worktree; merge/finish prune before re-adding", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  commit(wt(id, "w1"), "a.txt", "a\n", "w1: a");
  ok(["done", "--swarm", id]); ok(["archive", id]);
  const b = branches(id);
  assert.equal(b.integration.worktree, false); assert.equal(b.members[0].merged, false);
  assert.ok(!fs.existsSync(wt(id, "_integration")));
  assert.ok(!worktrees(repo).some((w) => w.includes(`/${id}/wt/`)));
});

test("restart and merge recover a member worktree folder deleted by hand", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const sha = commit(wt(id, "w1"), "a.txt", "a\n", "w1: a");
  fs.rmSync(wt(id, "w1"), { recursive: true, force: true });
  ok(["restart", "w1", "--swarm", id]);
  assert.equal(git(wt(id, "w1"), "rev-parse", "HEAD"), sha);
  fs.rmSync(wt(id, "_integration"), { recursive: true, force: true });
  ok(["merge", "w1", "--swarm", id]);
  assert.ok(fs.existsSync(path.join(wt(id, "_integration"), "a.txt")));
});

test("finish from a detached HEAD needs --base", () => {
  git(repo, "checkout", "-q", "--detach");
  bareOrigin();
  const id = start();
  assert.equal(meta(id).git.base, "HEAD");
  let r = swarm(["finish", "--swarm", id]);
  assert.equal(r.status, 2); assert.match(r.stderr, /--base/);
  r = swarm(["finish", "--swarm", id, "--base", "main"]);
  assert.equal(r.status, 0, r.stderr);
  const call = ghLogRows().find((c) => c.args[1] === "create");
  assert.equal(call.args[call.args.indexOf("--base") + 1], "main");
});

test("a swarm started in a subfolder keeps that subfolder as every member's cwd", () => {
  const sub = path.join(repo, "packages", "foo"); fs.mkdirSync(sub, { recursive: true });
  commit(repo, "packages/foo/x.txt", "x\n", "sub");
  const id = start([], sub);
  assert.equal(meta(id).git.subdir, path.join("packages", "foo"));
  const argv = lastRun().argv;
  assert.equal(argv[argv.indexOf("--cwd") + 1], path.join(wt(id, "_integration"), "packages", "foo"));
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  assert.equal(meta(id).members.w1.cwd, path.join(wt(id, "w1"), "packages", "foo"));
  assert.equal(meta(id).members.w1.worktree, wt(id, "w1"));
  ok(["add", "integrator-1", "--swarm", id, "--role", "integrator", "--", "Merge"]);
  assert.equal(meta(id).members["integrator-1"].cwd, path.join(wt(id, "_integration"), "packages", "foo"));
});

test("archive refuses a live swarm unless --force; help lists the branch commands", () => {
  const id = start();
  ok(["add", "w1", "--swarm", id, "--", "Do x"]);
  const r = swarm(["archive", id]);
  assert.equal(r.status, 2); assert.match(r.stderr, /live/);
  assert.ok(fs.existsSync(wt(id, "w1")));
  ok(["archive", id, "--force"]);
  assert.ok(!fs.existsSync(wt(id, "w1")));
  const help = ok(["help"]);
  for (const w of ["branches", "merge <name>", "finish", "open-all", "--no-worktrees", "--base"]) assert.ok(help.includes(w), w);
});

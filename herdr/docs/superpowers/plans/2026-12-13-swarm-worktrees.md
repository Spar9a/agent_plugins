# Swarm Worktrees Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A worktree and branch per swarm member, an integration branch, `swarm merge/branches/finish/open-all`, an integrator role, protocol text for the self-loop, and the console's branch views.

**Architecture:** Git primitives live in `bin/swarm.cjs` behind a `git()` helper (`SWARM_GIT` override) run in explicit cwds; tests use real git in temp repositories and a fake `gh` (`fixtures/fake-gh.cjs`, `SWARM_GH`). The mod reads `swarm branches --json` and acts through the CLI.

**Tech Stack:** Node 26, git ≥ 2.40, gh, Herdr mod API.

**Spec:** `docs/superpowers/specs/2026-12-13-swarm-worktrees-design.md`.

## Global Constraints

- Worktrees live under `~/.herdr/swarms/<id>/wt/`; the person's repo gets only branches `swarm/<id>` and `swarm/<id>/<name>`.
- `merge` never resolves conflicts; `finish` never merges into the base branch.
- Existing swarms without `git` in their `swarm.json` keep working unchanged (no worktrees, no branch views).
- Bare `node --test`; fixtures in `fixtures/`; the branch stays local until the owner reviews.

## Review Focus

1. A swarm folder that is not a git repo: `start`/`new` work with `git.worktrees = false`, no git command fails loudly. (Task 1)
2. A member name that already has a branch from an earlier swarm attempt in the same repo: `add` refuses with the branch name instead of reusing it. (Task 1)
3. `merge` on a member that never committed: reports "nothing to merge" (exit 0, no post), not a git error. (Task 2)
4. `finish` with an unpushed integration branch and no `origin`: a clear message naming the branch, swarm not marked done. (Task 3)
5. `archive` when a worktree folder was deleted by hand: prunes and continues. (Task 3)

---

### Task 1: git helpers, integration branch, worktree per member

**Files:** `bin/swarm.cjs` (`git()`, `gitTop(cwd)`, `currentBranch`, `setupGit(id, cwd, {worktrees})`, `memberWorktree(id, name)`, `createSwarm`/`cmdStart`/`cmdNew`/`cmdAdd`/`cmdRestart`), `test/cli-git.test.mjs` (helpers: `mkRepo()` makes a temp repo with one commit on `main`).

- [ ] Tests: `start --no-tab` in a repo → `swarm.json.git = {repo, base:"main", integration:"swarm/<id>", worktrees:true}`, `wt/_integration` is a worktree on `swarm/<id>`, the coordinator template's `--cwd` is that worktree; `add w1` → `wt/w1` on `swarm/<id>/w1`, member cwd and `members.w1.worktree/branch` recorded, label `swarm.branch=…`; `add w2 --cwd <dir>` → no worktree; `start --no-worktrees` and a non-git folder → `git.worktrees=false`, `add` uses the swarm cwd; `restart w1` reuses the same worktree; a pre-existing branch `swarm/<id>/w1` → `add` exit 2 naming it; `new` from inside a repo sets up git too.
- [ ] Implement; `git worktree add -b <branch> <path> <from>`; refuse when `git` fails with its stderr. Commit `feat(swarm): worktree and branch per member, integration branch`.

### Task 2: merge and branches

**Files:** `bin/swarm.cjs` (`cmdMerge`, `cmdBranches`, `branchState(id, name)`), tests in `test/cli-git.test.mjs`.

- [ ] Tests: commit in `wt/w1` → `branches --json` shows `w1 {branch, ahead:1, behind:0, merged:false, dirty:false, subject}` and `integration {ahead_of_base:0}`; `merge w1` → exit 0, integration has the commit, system post "MERGED @w1", `branches` shows merged; a conflicting commit in `wt/w2` → `merge w2` exit 1, integration clean (merge aborted), system post "CONFLICT @coordinator … <file>"; `merge w2 --keep` leaves `MERGE_HEAD` and the conflict markers; `merge w2 --to integrator-1` addresses the post; a member with no commits → "nothing to merge" exit 0; uncommitted changes in `wt/w1` → `dirty:true`; `merge` in a swarm without worktrees → exit 2 "this swarm has no worktrees".
- [ ] Implement with `git rev-list --left-right --count A...B`, `git merge-base --is-ancestor`, `git status --porcelain`, `git merge --no-ff --no-edit`, `git merge --abort`. Commit `feat(swarm): merge and branches`.

### Task 3: finish, open-all, archive cleanup, integrator role, protocol

**Files:** `bin/swarm.cjs` (`cmdFinish`, `cmdOpenAll`, `cmdArchive`, `BUILTIN_ROLES.integrator`, `BUILTIN_TEMPLATES.pipeline`, `protocolText`), `fixtures/fake-gh.cjs` (logs argv to `FAKE_GH_LOG`, prints `https://github.com/o/r/pull/7`), tests in `test/cli-git.test.mjs` and `test/cli-commands.test.mjs`.

- [ ] Tests: `finish` with an unmerged live worker → exit 2 listing it; after `merge`, `finish` → pushes (`origin` is a bare temp repo; `git -C bare branch` lists `swarm/<id>`), fake gh got `pr create --base main --head swarm/<id> --title … --body-file …` whose body contains the objective and the DONE lines, `swarm.json.pr` is the URL, status `done`, system post with the URL; `finish --no-pr` → done without gh; no `origin` → exit 1 naming the branch, status still live; `finish --force` skips the unmerged check; `open-all` runs `terminal.keep` per live member without a pane (fake herdr-app ls); `archive` removes `wt/*` worktrees (`git worktree list` no longer has them) and tolerates a deleted folder; `config --json` has `integrator` with `reports_to coordinator`; `templates --json` has `pipeline`; protocol texts mention the branch, `swarm merge`, `swarm finish` and the loop rule (`protocol worker` shows `swarm/<id>/<name>` when vars given).
- [ ] Implement; the PR body: title line, objective, "## What the swarm did" with each DONE post as a bullet, "## Members" list. Commit `feat(swarm): finish → PR, open-all, archive cleanup, integrator role, loop protocol`.

### Task 4: console branch views

**Files:** `mods/swarm/logic.js` (`branchLine(b) -> "↑1 ↓0 · merged"|…`, `mergeable(b)`), `mods/swarm/main.js` (load `branches --json` in `reload()` when `meta.git`, member card line + Merge action, Members footer with integration state and PR link, header "Open all panes" and "Finish → PR" (confirm), New swarm "git worktrees per member" checkbox → `--no-worktrees`), `test/mod-logic.test.mjs`.

- [ ] Logic tests; `herdr-app check`; screenshot. Commit `feat(swarm-mod): branch state, Merge, Finish → PR, Open all panes, worktrees checkbox`.

### Task 5: docs, skill, end to end

**Files:** `README.md` (Worktrees section), `RECIPE.md`, `skills/swarm/SKILL.md` (loop + branches), e2e: a real `pair` swarm on a scratch git repo with a remote-less `finish --no-pr`, or with a temp bare `origin`.

- [ ] Run a real swarm end to end on a throwaway repo: workers commit in their worktrees, coordinator merges, `finish` opens a PR against a bare temp origin (`--no-pr` if gh refuses a non-GitHub remote; then verify the push). Full suite green. Commit `docs: worktrees, self-loop, finish → PR`.

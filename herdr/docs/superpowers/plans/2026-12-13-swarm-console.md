# Swarm Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the panel to the mockup's running-swarm / config / new-swarm pages: lifecycle commands (stop, pause, resume, restart, approve, deny), templates and role fields, a members column with actions, approval cards, a Swarms list, a New swarm form, toasts and a sidebar entry.

**Architecture:** Unchanged split: `bin/swarm.cjs` owns state and every action; `mods/swarm/` draws and execs the CLI. New state lives in `swarm.json` (`members`, `objective`, `template`, `roster`, `status`, `archived`) and `~/.herdr/swarm/templates/`.

**Spec:** `docs/superpowers/specs/2026-12-13-swarm-console-design.md`

## Global Constraints
- Statuses: `live | paused | stopped | done | failed`. `currentSwarm` fallback picks `live` or `paused`.
- Member names from a roster: `<role>-<n>`.
- Approve/Deny only for `blocked` members; keys from the harness table.
- Tests: fake hc gains `keys`, `interrupt` (logged), `kill` marks finished; fake herdr-app unchanged.

## Review Focus
1. `swarm pause` while a post is mid-delivery must not lose the post: posts append first (already), and a paused swarm's posts carry all recipients in `undelivered`.
2. `swarm restart` of a member whose `members[name]` entry is missing (older swarm) → exit 2 with a clear message, not a crash.
3. Approve on a member that is no longer blocked → exit 2 "not blocked", no keys sent.
4. `install.sh` run twice must not add two sidebar blocks.
5. A template roster naming an unknown role → `swarm start` exits 2 before creating the swarm.

---

### Task 1: CLI state and lifecycle
**Files:** `bin/swarm.cjs`, `fixtures/fake-hc.cjs`, `test/cli-commands.test.mjs`, `test/roles-logic.test.mjs`
- `members` registry written by `add`/`start`; `objective`; `stop`, `pause`, `resume`, `restart`, `remove`, `approve`, `deny`; `ls --json` fields; `archive`; `members --json` `task`.
- Harness table: `autoEditsArgs`, `autoShellArgs`, `approveKeys`, `denyKeys`.
- [ ] Tests (RED): stop kills members then coordinator and sets status; pause sets paused, interrupts working, holds posts; resume redelivers; restart relaunches from the registry with the same brief and records the new address; restart of unknown member exits 2; approve sends `enter` to a blocked claude member and `y` to codex, refuses when idle; deny sends `esc`; archive hides from `ls --json` unless `--all`; members json has `task`.
- [ ] Implement → GREEN → commit `feat(cli): swarm lifecycle: stop, pause/resume, restart, approve/deny, archive`.

### Task 2: Templates, role fields, roster start
**Files:** `bin/swarm.cjs`, tests
- Role fields `count`, `reports_to`, `auto_approve_edits`, `auto_approve_shell`; prompt variables; templates (built-ins + files, `templates`, `templates set/rm`); `start --template --roster --no-tab`; roster section in the coordinator's first message; protocol text update.
- [ ] Tests (RED): `config set worker --json {count:2, auto_approve_shell:true}` round-trips and `add` command line contains `Bash(*)`; prompt `{name}` and `{objective}` substituted in the template body; `templates --json` lists 3 built-ins; `start --template feature-team` first message lists worker-1, worker-2, verifier-1, monitor-1; `--roster "worker=1"` overrides; unknown role in roster exits 2 with no folder.
- [ ] Implement → GREEN → commit `feat(cli): templates, role fields, roster start`.

### Task 3: Panel: header, members column, approvals, toasts
**Files:** `mods/swarm/main.js`, `mods/swarm/logic.js`, `test/mod-logic.test.mjs`
- Pure: `swarmStatus(meta, groups)` → pill text/color; `approvalCards(groups)`; `blockedTransitions(prev, next)`.
- Header redesign, Pause/Resume/Stop, switcher popup, member cards with actions, approval cards, toasts, Following chip.
- [ ] Pure tests RED→GREEN; view; `herdr-app check`; screenshot; commit `feat(mod): console header, member cards, approvals, toasts`.

### Task 4: Panel: Swarms tab, New swarm form, Config inline editor, Add member
**Files:** `mods/swarm/main.js`, `mods/swarm/logic.js`, tests for `rosterFromTemplate(template, roles)` and `rosterArg(rows)`.
- [ ] Pure tests RED→GREEN; views; check; screenshots; commit `feat(mod): swarms list, new swarm form, inline role editor, add member`.

### Task 5: Sidebar entry and install
**Files:** `mods/swarm/main.js` (view sidebar), `install.sh`, `uninstall.sh`, `test/install-layout.test.mjs` (a node test that runs the layout-patch step as a function: `bin/swarm.cjs layout add-sidebar --layout <file>` idempotent).
- [ ] `swarm layout add-sidebar|rm-sidebar --layout <file>` in the CLI (pure JSON edit; install.sh calls it with the active layout or a fresh clone). Tests: adds once; second run no-op; removes.
- [ ] install.sh: resolve active layout via `herdr-app status`; clone `main` → `main-swarm` when shipped; patch; `uninstall.sh` removes the block. Commit `feat: sidebar Swarm entry via the personal layout`.

### Task 6: E2E, docs, review
- [ ] Real run per spec "Done when" with Claude (feature-team). Fix findings. README/RECIPE. Fresh review; fix pass; ledger.

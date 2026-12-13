# Swarm Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Declarative, harness-agnostic swarms: role files (harness, model, args, prompt), a harness table, launches through herdr-core templates, `swarm start`, and a Config tab in the panel.

**Architecture:** `bin/swarm.cjs` gains a config layer (`~/.herdr/swarm/roles/*.md`, `harnesses.json`) and launches every member through a generated herdr-core template. The mod gains a Config tab and a role-edit window that read `swarm config --json` / `swarm harnesses --json` and write through `swarm config set`.

**Tech Stack:** as before (Node CJS CLI, Herdr mod on gpui-kit, `node --test`).

**Spec:** `docs/superpowers/specs/2026-12-13-swarm-roles-design.md`

## Global Constraints

- Role names `^[a-z][a-z0-9_-]{0,31}$`; built-ins `coordinator`, `worker`, `verifier`, `monitor`.
- Role file: frontmatter lines `key: value` between `---` lines; keys `harness`, `model`, `args`, `description`; body = prompt. Unknown keys kept.
- Harness table keys: `command`, `modelFlag` (string with `M`, or `env:NAME`), `workerArgs`, `coordinatorArgs`. Built-ins per spec; `harnesses.json` merges over them.
- Templates written to `$HERDR_CORE_HOME|~/.config/herdr-core/templates/swarm-<name>-<pid>.md`, removed after `hc run` returns.
- Env for tests: `SWARM_HOME` (boards), `SWARM_CONFIG_HOME` (roles + harnesses.json), `SWARM_TEMPLATES` (templates dir), `SWARM_WHICH` (colon-separated list of "installed" harness commands for tests; default: real `command -v`).
- `hc ls` failure in `liveMembers` → `HcError`.

## Review Focus

1. A role file whose `harness:` is unknown → `swarm add` exits 2 naming the role and the harness; never launches.
2. Frontmatter with a `model:` containing a colon (`anthropic/claude:high`) must round-trip.
3. A prompt body containing a line `---` must not be cut.
4. `swarm start` when `herdr-app` is absent: the coordinator still runs; the command prints how to open the panel; exit 0.
5. A template file left behind by a crash must not break the next launch: names include the pid; `swarm add` never fails because a template exists.

---

### Task 1: Config layer (pure)

**Files:** Modify `bin/swarm.cjs`; Test `test/roles-logic.test.mjs`

**Interfaces (exports):**
- `parseRoleFile(text) → { meta: {harness?, model?, args?, description?, ...}, prompt }`; `serializeRoleFile(meta, prompt) → text`.
- `BUILTIN_ROLES: { [name]: { harness, model, args, description, prompt } }` (prompts: short role prompts; the protocol is appended at launch, not stored).
- `BUILTIN_HARNESSES` per spec; `mergeHarnesses(builtins, overrides)`.
- `launchCommand(harness: HarnessDef, { model, args, kind: "worker"|"coordinator", home }) → string` (command + model flag + kind args + extra args; `env:NAME` model flag becomes an `env NAME=M` prefix; `<home>` substituted).
- `validRole(name)`.

- [ ] Tests: parse/serialize round trip (incl. `model: anthropic/claude:high`, body with `---`), merge override of one field, `launchCommand` for claude worker, codex worker (contains `--no-daemon`, `-m gpt-5.4`, `writable_roots=["/h/.herdr"]`), goose (`env GOOSE_MODEL=x goose session`), opencode coordinator (env with `hc *`).
- [ ] Run → FAIL. Implement. Run → PASS. Commit `feat(cli): role files and harness table`.

### Task 2: Config commands, template launch, start

**Files:** Modify `bin/swarm.cjs`, `fixtures/fake-hc.cjs` (record `run` template arg), Test `test/cli-commands.test.mjs`

**Interfaces:**
- `loadRoles() → { [name]: role & { source: "default"|"custom", file } }`; `loadHarnesses()`.
- Commands: `config [--json]`, `config show <role>`, `config set <role> --json`, `config reset <role>`, `config rm <role>`, `harnesses [--json]`, `start`.
- `add`: `--harness`, `--args` overrides; template launch; labels `swarm.harness`.

- [ ] Tests: `config --json` lists 4 defaults with `source: "default"`; `config set worker --json {harness:"codex",model:"gpt-5.4"}` writes `roles/worker.md` and `config --json` shows `custom`; `config set` with unknown harness exits 2; `config rm worker` exits 2 (built-in) and `config reset worker` restores default; `add parser -- brief` after the codex override runs `hc run … swarm-parser-<pid> "<identity + brief>"` (argv has the template name, no `claude`), the template file existed during the run (fake hc records its content: starts with the worker prompt, contains "# Swarm worker protocol", command line contains `codex --no-daemon`) and is gone afterwards; labels include `swarm.harness=codex`; `add --harness nope` exits 2; `start "Fix tests" --cwd <tmp>` with `SWARM_HERDR_APP=/nonexistent` creates the swarm, runs `hc run` with a template whose body starts with the coordinator prompt, task contains the swarm id and "do not run swarm new", exit 0, prints a note; `hc ls` failure → members exits 1.
- [ ] Run → FAIL. Implement. Run → PASS. Commit `feat(cli): config commands, template launches, swarm start`.

### Task 3: Protocol texts

**Files:** Modify `bin/swarm.cjs`, Test `test/cli-logic.test.mjs`

- [ ] Test: coordinator protocol no longer says "Claude"; says "if the task names an existing swarm id, do not run swarm new"; worker protocol says nothing harness-specific. Run → FAIL. Fix texts. PASS. Commit.

### Task 4: Panel Config tab and role window

**Files:** Modify `mods/swarm/main.js`, `mods/swarm/logic.js`; Test `test/mod-logic.test.mjs` (pure: `roleRows(config, harnesses)` → rows with `installed` flag; `harnessOf(member)` from labels).

- [ ] Tests for the two pure functions → FAIL → implement → PASS.
- [ ] `main.js`: third tab **Config**; data from `exec(cli, ["config","--json"])` and `["harnesses","--json"]` on show and on `watchFolder(~/.herdr/swarm)`; Start swarm input + button → `exec(cli, ["start", text, "--cwd", cwd])`; role rows → `openOverlay({ mod: "swarm", kind: "window", key: "swarm-role", width: 560, height: 540, props: { view: "role", role, swarm } })`; the role view with chips/inputs/`TextareaState`, Save/Reset/Delete/Cancel via the CLI; Members rows show harness.
- [ ] `sh install.sh`, `herdr-app check`, open the panel on Config, screenshot, fix. Commit `feat(mod): Config tab, role editor, Start swarm`.

### Task 5: End to end

- [ ] From the panel (or CLI): set `worker` to codex; `swarm new`, `swarm add w1 -- "post DONE hello via swarm post, change no files"`; confirm first message, DONE on board from inside the sandbox; retire. `swarm start "say hello and swarm done"` → coordinator tab appears with the panel. Record in ledger. Commit fixes.

### Task 6: Docs

- [ ] README (Config section, harness table, Start swarm), RECIPE (Config tab, role window, templates), `install.sh` unchanged. Commit `docs: roles and harnesses`.

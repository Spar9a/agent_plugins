# Virtual Harnesses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Saved launch profiles (base harness + endpoint + models) in `~/.herdr/harnesses/*.toml`, a `herdr-harness` CLI that lists, edits, tests and execs them, a Harnesses tab mod, and Swarm links (role, template default, run override).

**Architecture:** One dependency-free CommonJS CLI (`bin/herdr-harness.cjs`) owns the TOML files, validation, adapters, secret resolution and `process.execve` launch. The Harnesses mod and the Swarm CLI/mod call it; nothing else reads a key. Pure logic is exported from the CLI for unit tests, the same way `bin/swarm.cjs` does.

**Tech Stack:** Node 26 (`node --test`, global `fetch`, `process.execve`), Herdr mod API (gpui-kit/gpui-base, `herdr` module), herdr-core `hc`.

**Spec:** `docs/superpowers/specs/2026-12-13-virtual-harnesses-design.md` (plus the owner's tech task, quoted there).

## Global Constraints

- No API key value in any file, command preview, pane title, label, log or test fixture output. Env keys print as `$NAME`, keychain keys as `$(keychain:<item>)`.
- Harness name: `/^[a-z][a-z0-9-]{0,31}$/`, not in `claude codex pi opencode cursor-agent goose default none`.
- Files: `$HERDR_HARNESSES_HOME` or `~/.herdr/harnesses/<name>.toml`, schema `version = 1`, exactly the task's TOML shape.
- Base `opencode` and `pi` are refused on `set` ("no adapter for <base> yet"); `claude` and `codex` work.
- Tests: bare `node --test` (Node 26); fixtures live in `fixtures/`, never under `test/`.
- Mods: no `setTimeout`, never keep a `cx`, `herdr-app check` must pass; the branch stays local (no push) until the owner reviews.
- Extra env names must match `/^[A-Z_][A-Z0-9_]*$/`; values single-line; adapter-owned variables cannot be set in `[env]`.

## Review Focus

1. A hand-edited TOML with a syntax error: `list` still lists the others and shows `error: line N`; `exec`/`show` refuse that one. (Task 1 test, Task 3 test.)
2. `base_url` with a trailing slash or a path (`http://host:4000/`): the test/models URLs are `http://host:4000/v1/models` without a double slash. (Task 6 test.)
3. An env key whose variable is unset at launch: `exec` exits 1 before spawning with "LITELLM_KEY is not set", nothing printed about the value. (Task 5 test.)
4. A role whose harness file was deleted: `swarm add` refuses with the harness name; the Swarm config shows the red chip. (Task 7 test, Task 9.)
5. `rm` of a linked harness without `--force`: refused, lists each link; `relink` then `rm` succeeds. (Task 4 test.)

---

### Task 1: TOML subset and harness validation (pure)

**Files:** Create `bin/herdr-harness.cjs` (pure section + `module.exports`), `test/harness-logic.test.mjs`.

**Produces:** `parseToml(text) -> object` (throws `TomlError` with `.line`), `serializeToml(obj) -> string` (tables `[endpoint] [models] [env] [meta]`, inline table for `api_key`), `validHarnessName(s) -> bool`, `RESERVED_NAMES`, `normalizeHarness(obj) -> harness` (fills `version`, `models.fast`, `env`, `meta`), `harnessErrors(h) -> string[]` (name, base in `BASES`, adapter present, `base_url` is http(s), api_key `from` in env|keychain|none with `name`/`item` present, env names, single-line values, no adapter-owned variable in env).

- [ ] Tests: `parseToml` round-trips the task's example (`api_key.from === "env"`, `env.API_TIMEOUT_MS === "600000"`, `version === 1`); a bad line throws with `.line === 3`; `serializeToml(parseToml(x))` parses back equal; `harnessErrors` on a valid harness is `[]`; on `{name:"claude"}` includes "reserved"; on base `pi` includes "no adapter for pi yet"; on `env: {"bad-name": "1"}` and `env: {ANTHROPIC_MODEL: "x"}` reports each.
- [ ] Run `node --test test/harness-logic.test.mjs` → fails (module missing). Implement. Run → passes. Commit `feat(harness): TOML subset and validation`.

### Task 2: Adapters and command preview (pure)

**Files:** Modify `bin/herdr-harness.cjs`; test in `test/harness-logic.test.mjs`.

**Produces:** `ADAPTERS = { claude: {binary:"claude", vars:{base_url:"ANTHROPIC_BASE_URL", api_key:"ANTHROPIC_AUTH_TOKEN", main:"ANTHROPIC_MODEL", fast:"ANTHROPIC_DEFAULT_HAIKU_MODEL"}, modelFlag:"--model M", test:"anthropic"}, codex: {binary:"codex", args(h) -> ["--no-daemon","-c",`model_providers.${name}.name=${name}`,"-c",`model_providers.${name}.base_url=${base_url}`, "-c",`model_providers.${name}.env_key=${keyVar}`, "-c",`model_provider=${name}`,"-m",main], keyVar: `HERDR_HARNESS_KEY_<NAME>` upper snake, test:"openai"} }`, `launchPlan(h, callerFlags) -> { binary, args, env: {VAR: value|{secret:"env",name}|{secret:"keychain",item}} }`, `commandPreview(h, callerFlags) -> string` (`VAR=value` pairs shell-quoted, secrets as `$NAME` / `$(keychain:item)`, then binary and args; `shellQuote(s)`), `adapterOwnedVars(base) -> string[]`.

- [ ] Tests: the task's claude example with `callerFlags: []` gives exactly `ANTHROPIC_BASE_URL=http://localhost:4000 ANTHROPIC_AUTH_TOKEN="$LITELLM_KEY" ANTHROPIC_MODEL=qwen3-coder-480b ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3-coder-30b API_TIMEOUT_MS=600000 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 claude`; keychain → `ANTHROPIC_AUTH_TOKEN="$(keychain:herdr/claude-qwen)"`; `from: none` → no auth var; fast empty → no HAIKU var; a value with a space is single-quoted; codex plan has `-c model_provider=claude-qwen` and `-m`; caller flags appended verbatim.
- [ ] Red → implement → green. Commit `feat(harness): claude and codex adapters, command preview`.

### Task 3: Store and CLI: list, show, preview, set, rm, duplicate

**Files:** Modify `bin/herdr-harness.cjs` (I/O section, `parseArgv` copied from swarm.cjs with `VALUE_FLAGS = ["json","to","as"]`… note: `--json` without a value is boolean for list/show/links/test/models, with a value for `set`/`preview`: treat `--json` as a value flag only when the next arg starts with `{`), create `test/harness-commands.test.mjs` (spawns the CLI with `HERDR_HARNESSES_HOME`, `HERDR_APP_HOME`, `SWARM_CONFIG_HOME`, `SWARM_HOME`, `HARNESS_WHICH=claude:codex`, `HARNESS_HC=fixtures/fake-hc.cjs`).

**Produces:** `harnessesHome()`, `harnessFile(name)`, `loadHarness(name) -> harness` (throws Usage with line on bad TOML), `loadAll() -> {harnesses:[...], errors:[{name,error,line}]}`, `saveHarness(h)` (sets `meta.created` once, `meta.updated` now, writes TOML atomically), `builtinRows()` (`{name, builtin:true, installed}` via `which`/`HARNESS_WHICH`), `writeProgramsEntry(name, base)` / `removeProgramsEntry(name)` on `$HERDR_APP_HOME/programs.json` (`programs.<name> = {name, icon:"icons/<base>.svg", run:["herdr-harness","exec",name]}`, other keys untouched, invalid JSON → warning on stderr, no write).

Commands: `list [--json]` (built-ins then virtual; virtual rows carry `base, host, links, tested, error`), `show <name> [--json|--command]`, `preview --json '<draft>' [-- flags]`, `set <name> --json '{...}'` (merge over existing, validate, refuse built-in/reserved clash), `rm <name> [--force]` (links check comes in Task 4; here: removes file + programs entry), `duplicate <old> <new>`, `help`.

- [ ] Tests: `set claude-qwen --json <task example>` writes the file with `[endpoint]`/`[models]`/`[env]`/`[meta]` and `programs.json` gains `programs["claude-qwen"].run`; `set claude` fails with "reserved"; `set x --json '{"base":"pi",...}'` fails "no adapter"; `list --json` shows `claude` built-in installed and the virtual row `host:"localhost:4000"`; a file with bad TOML appears in `list --json` as `{name, error, line}` and `show` of it exits 1; `show --command` equals Task 2's string; `preview --json` with an unsaved draft prints the same; `duplicate` copies with new name and fresh `meta`; `rm` deletes the file and the programs entry.
- [ ] Red → implement → green. Commit `feat(harness): store and CLI (list, show, preview, set, rm, duplicate)`.

### Task 4: Links: links, rename, relink, safe rm

**Files:** Modify `bin/herdr-harness.cjs`; tests in `test/harness-commands.test.mjs` (write role files, template JSON and swarm.json fixtures under the env homes; fake hc state with a terminal labelled `harness=claude-qwen`, `harness.rev=…`).

**Produces:** `findLinks(name) -> {roles:[{role,file}], templates:[{template,file}], swarms:[{id,title,status,kind:"override"|"member",member?}], terminals:[{address,name,rev,outdated}]}` reading `$SWARM_CONFIG_HOME/roles/*.md` front matter `harness:`, `$SWARM_CONFIG_HOME/templates/*.json` `default_harness`, `$SWARM_HOME/*/swarm.json` (`harness_override`, `members[*].harness`, live/paused only), and `hc ls --json --label harness=<name>` then `hc get` for labels (`outdated = labels["harness.rev"] !== meta.updated`). `rewriteLinks(from, to)` edits those files in place (roles, templates, swarm.json of live swarms). Commands: `links <name> [--json]`, `rename <old> <new>` (validate new, move file, bump `meta.updated`, rewrite links, programs entry), `relink <from> <to>`, `rm` refuses with the list unless `--force`.

- [ ] Tests: links finds one role, one template, one running swarm override and one terminal (outdated when revs differ); `rm` refused "linked by: role worker, template feature-team, …" exit 2; `relink claude-qwen claude-kimi` rewrites role front matter and template and the swarm.json; `rename` moves the file and rewrites links; `rm --force` works while linked.
- [ ] Red → implement → green. Commit `feat(harness): links, rename, relink, safe delete`.

### Task 5: exec

**Files:** Modify `bin/herdr-harness.cjs`; create `fixtures/fake-security.cjs` (prints `fake-secret` for `-s herdr/claude-qwen -w`, exits 44 otherwise); create `fixtures/fake-claude.sh` (prints `env | grep -E '^(ANTHROPIC_|API_TIMEOUT|HERDR_HARNESS)' ; echo "argv: $*"`); tests in `test/harness-commands.test.mjs`.

**Produces:** `resolveSecret(spec) -> string` (env: `process.env[name]` or Usage "LITELLM_KEY is not set"; keychain: `HARNESS_KEYCHAIN_CMD` or `security find-generic-password -s <item> -w` / `secret-tool lookup service <item>`, Usage on non-zero "keychain item <item> not found or access denied"), `cmdExec(name, flags)`: load + errors → Usage; binary missing on PATH → Usage "base harness claude is not installed"; build env from `launchPlan`; label own terminal when `HC_TERMINAL_ID` (`hc label <id> harness=<name> harness.rev=<updated>`, failure ignored); then `process.execve(bin, [bin, ...args], env)`; if `process.execve` is missing, `spawnSync` with `stdio: "inherit"` and exit with its code. `HARNESS_EXEC_PATH` env prepends to PATH in tests so `fake-claude.sh` is found as `claude`.

- [ ] Tests: `exec claude-qwen -- --model x` with `LITELLM_KEY=sekrit` runs the fake claude and its stdout has `ANTHROPIC_AUTH_TOKEN=sekrit`, `ANTHROPIC_BASE_URL=http://localhost:4000`, `argv: --model x`, and the CLI's own stdout/stderr never contain `sekrit`; unset env var → exit 1, stderr "LITELLM_KEY is not set", fake claude not run; keychain with `HARNESS_KEYCHAIN_CMD` → token `fake-secret`; missing item → exit 1 "not found or access denied"; `HC_TERMINAL_ID=t1` → fake hc log has `label t1 harness=claude-qwen harness.rev=<updated>`; base binary missing → exit 1 "not installed".
- [ ] Red → implement → green. Commit `feat(harness): exec resolves secrets, labels the terminal, execs the base binary`.

### Task 6: test and models

**Files:** Create `fixtures/fake-gateway.cjs` (HTTP server on a free port, prints `{"port":N}` on stdout; `GET /v1/models` → `{data:[{id:"qwen3-coder-480b"},{id:"kimi-k2"}]}`; `POST /v1/messages` → Anthropic-shaped `{id, type:"message", role:"assistant", model:<request model>, content:[{type:"text",text:"ok"}], stop_reason:"end_turn", usage:{input_tokens:1,output_tokens:1}}`; `POST /v1/chat/completions` → OpenAI-shaped; requires header `x-api-key` or `authorization` to equal `Bearer sekrit`/`sekrit` else 401 `{"error":{"message":"bad key"}}`; appends each request `{method, path, model, auth: Boolean}` to `FAKE_GATEWAY_LOG`); modify `bin/herdr-harness.cjs`; tests.

**Produces:** `endpointUrl(base_url, path) -> string` (strips trailing slashes, joins `/v1/...`), `cmdModels(name, {json})` (GET `/v1/models`, 5 s `AbortSignal.timeout`, headers from the key: `x-api-key` and `Authorization: Bearer`, `anthropic-version: 2023-06-01`; prints ids or `{models:[...]}`), `cmdTest(name, {json})` (claude base: POST `/v1/messages` `{model: main, max_tokens: 1, messages:[{role:"user",content:"ping"}]}`; codex base: POST `/v1/chat/completions` `{model, max_tokens:1, messages}`; 10 s timeout; result `{ok, status, ms, model, error?}`; non-JSON or non-matching body → `error` = status + first 300 chars; exit 1 when not ok), and `meta.tested = ISO` + `meta.test_ok = bool` written back after a test (so `list` can warn "never tested"/"failing").

- [ ] Tests (start the gateway in `before`, kill in `after`): `models --json` → `["qwen3-coder-480b","kimi-k2"]` and the gateway saw `/v1/models`; base_url with trailing slash → same; `test --json` ok with `status 200`, `model "qwen3-coder-480b"`, `ms` a number, and the file now has `test_ok = true`; wrong key → `ok:false, status:401`, error contains "bad key", exit 1; unreachable port → `ok:false`, error mentions connect; `list --json` row shows `tested` and `test_ok`.
- [ ] Red → implement → green. Commit `feat(harness): test connection and fetch models`.

### Task 7: Swarm CLI uses virtual harnesses

**Files:** Modify `bin/swarm.cjs` (`loadHarnesses`, `cmdAdd`, `cmdStart`, `cmdRestart`, `cmdHarnesses`, `cmdTemplates set`, `loadTemplates`, `parseArgv VALUE_FLAGS` + `harness-all`); tests in `test/cli-commands.test.mjs` and `test/roles-logic.test.mjs`.

**Produces:** `loadVirtualHarnesses() -> {[name]: {command:"herdr-harness exec <name> --", virtual:true, base, main_model, modelFlag/args/keys copied from BUILTIN_HARNESSES[base], binary:"herdr-harness"}}` reading `$HERDR_HARNESSES_HOME`/`~/.herdr/harnesses/*.toml` with a tiny front-matter-free TOML read (reuse: copy `parseToml` into swarm.cjs? No: swarm.cjs shells out `herdr-harness list --json` when the binary exists (`SWARM_HARNESS_CLI` override), else reads no virtual harnesses) — ruling: shell out, one parser; `loadHarnesses()` merges built-ins, overrides, then virtual (virtual names cannot shadow built-ins). `resolveHarness({flag, role, meta, template}) -> name` implementing override → role (`default` skipped) → `template.default_harness` → `claude`. `cmdStart` accepts `--harness-all <name>` (validated, stored as `meta.harness_override`, applied to the coordinator and every roster member); `cmdAdd`/`cmdRestart` use `resolveHarness`; `templates set --json {default_harness}` validated and kept; `templates --json` rows include `default_harness`; `harnesses --json` rows include `virtual, base, main_model`; a role with `harness: default` is allowed by `config set`.

- [ ] Tests (fake `herdr-harness` via `SWARM_HARNESS_CLI=fixtures/fake-harness-cli.cjs` printing a fixed `list --json`): `harnesses --json` includes `claude-qwen` with `virtual:true`; `add w1 --harness claude-qwen` runs a template whose `command:` starts with `herdr-harness exec claude-qwen -- ` and labels `swarm.harness=claude-qwen`; role `harness: default` + template `default_harness: claude-qwen` → member command uses claude-qwen; `start "x" --harness-all claude-qwen --template pair` stores `harness_override` and the coordinator template command uses it; role harness `claude-kimi` not in the list → `add` exit 2 naming `claude-kimi`; `templates set t --json '{"default_harness":"nope"}'` refused.
- [ ] Red → implement → green. Commit `feat(swarm): virtual harnesses, template default_harness, start --harness-all`.

### Task 8: Harnesses mod

**Files:** Create `mods/harnesses/mod.json` (`{place:"none", title:"Harnesses", size:380, palette:[{title:"Harnesses", command:"tab.new", args:{name:"Harnesses", mod:"harnesses"}, words:"harness endpoint model litellm openrouter"}]}`), `mods/harnesses/icon.svg`, `mods/harnesses/logic.js`, `mods/harnesses/main.js`, `test/harness-mod-logic.test.mjs`.

**Produces (logic.js, pure):** `hostOf(url) -> "localhost:4000"`, `draftFromHarness(h) -> draft` and `draftToJson(draft) -> object` (strings from input states already read), `listRows(list) -> {builtin:[], virtual:[{name, base, host, links, warn: "never tested"|"failing"|null, error}]}`, `linkLines(links) -> [{kind, label, open: {command,args}|null, outdated}]` (role → `tab.new {name:"Swarm", mod:"swarm", props:{tab:"config"}}`, swarm → `{props:{swarm:id}}`, terminal → `pane.focus {terminal}`), `varsFor(base) -> {base_url, api_key, main, fast}` (adapter var names for the "sets …" hints: claude from Task 2's table; codex shows "provider config").

**main.js:** View with state `{list, selected, draft, models, testing, testResult, preview, links, confirm}`; loads via `cli(["list","--json"])` (CLI at `~/.local/bin/herdr-harness` then PATH), `watchFolder(~/.herdr/harnesses)` loop, `setShared("harnesses.rev", Date.now())` after every write; left column 300 px per artboard D; editor fields as the spec lists; "↻ fetch" runs `models <name>` (saved harnesses only; unsaved draft → `preview`-style `models --json '<draft>'`: add `--json <draft>` support to `models`/`test` in the CLI for drafts); preview via `preview --json <draft>` debounced 300 ms with `cx.timer`; Save → `set`; Duplicate → `duplicate`; Delete → `links` then `rm` or the blocked dialog with "Switch links to <chips>" → `relink` then `rm`; Rename inline (name field on a saved harness) → `rename`; Test connection → `test --json <draft or name>`; Open agent pane → `run("terminal.open", {argv:["herdr-harness","exec",name], place:"tab"})`; Linked-to box → `links --json`, Open ↗ runs the link's command, "Restart members" → for each swarm member link `swarm restart <member> --swarm <id>` sequentially; opencode/pi segments show "soon" and are not selectable.

- [ ] Logic tests red → green. Build main.js; `herdr-app check ~/.config/herdr-app/mods/harnesses` passes after copying; `herdr-app shot` of the tab for the visual check. Commit `feat(harnesses): Harnesses tab mod`.

### Task 9: Swarm mod links

**Files:** Modify `mods/swarm/main.js` (`roleEditor`, `templatesSection`, `newSwarmView`, `startSwarm`, `configView`, `addView`), `mods/swarm/logic.js` (`roleRows` → `known` also true for virtual rows; add `harnessChips(harnesses) -> [{name, label, virtual}]` ordering built-in, virtual, then `{name:"default", label:"template default"}`), `test/mod-logic.test.mjs`.

- [ ] Role editor Harness chips from `harnessChips`; role rows: red pill when `!known`; templates get a "default harness" chip row (`templates set … default_harness`); New swarm gets "Harness for this swarm" (per role | each virtual harness) → `--harness-all`; "Manage harnesses ↗" (Config footer and the editor's Harness field) → `run("tab.new", {name:"Harnesses", mod:"harnesses"})`; `shared("harnesses.rev")` change → `loadConfig()`.
- [ ] Logic tests; `herdr-app check` on the swarm mod. Commit `feat(swarm-mod): virtual harness links, template default, run override`.

### Task 10: Install, keys, docs, end-to-end

**Files:** Modify `install.sh` (copy `mods/harnesses`, CLI → `~/.local/bin/herdr-harness`, `herdr-app check` it, add `cmd-shift-h` → `{"command":"tab.new","args":{"name":"Harnesses","mod":"harnesses"}}` to `keys.json` `global` when the key is free unless `--no-keys`), `uninstall.sh` (remove mod, CLI, key, programs.json entries via `herdr-harness rm --force`? No: leave harness files; remove only the key and `programs.<name>` entries whose `run[0]==="herdr-harness"`), `README.md` (Features bullet, "Virtual harnesses" section with the TOML, CLI table, caveats: env keys must be visible to herdr-core, keychain works regardless), `RECIPE.md` (Harnesses mod section), `skills/swarm/SKILL.md` (one line: roles may name a virtual harness).

- [ ] Run `sh install.sh`; `herdr-harness set claude-fake --json` pointing at `fixtures/fake-gateway.cjs` on a live port with `api_key: {from:"env", name:"FAKE_KEY"}`; `FAKE_KEY=sekrit herdr-harness test claude-fake` green; `FAKE_KEY=sekrit herdr-harness exec claude-fake -- -p "say ok"` makes real Claude Code call the fake gateway (gateway log shows `model: qwen3-coder-480b`); open the Harnesses tab and screenshot; `swarm config set worker --json '{"harness":"claude-fake"}'` then `swarm harnesses` shows it; remove the fixture harness afterwards. Full suite green. Commit `feat: install harnesses mod and CLI, docs, key binding`.

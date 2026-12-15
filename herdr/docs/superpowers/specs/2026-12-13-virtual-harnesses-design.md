# Virtual harnesses for Herdr — design

Date: 2026-12-13. Source: the owner's tech task "Virtual harnesses for herdr" (pasted into the session the same day) and artboard D of the Swarm design canvas. This document records what the task fixes and the rulings taken on its open questions; the task text remains the requirements.

## Intent

A virtual harness is a saved launch profile: a base harness (Claude Code first) pointed at a custom API endpoint with custom models, so Claude Code's agent loop runs on models served by LiteLLM, OpenRouter or a self-hosted gateway. It is a standalone Herdr feature: defined once in a Harnesses tab, linked by name from a swarm role, a swarm template default, a whole swarm run, or a plain agent pane. The agent gets the right environment without the person typing it, and the person sees a failed connection or a missing model before any agent starts.

## Goals, non-goals

Goals: the task's six user stories and eleven acceptance criteria. Non-goals (from the task): a Settings page, running or proxying the gateway, hot-swapping a running agent's endpoint, storing API key values. Anti-goal: an API key value in any file, command preview, pane title, label or log.

## Approaches considered

1. **Mod writes TOML, Swarm reads it, launch logic in a shell wrapper.** Rejected: two writers (mod and CLI) of one folder, and a shell wrapper cannot resolve a keychain item without printing it or keeping a subshell as the terminal's program.
2. **One CLI (`herdr-harness`) owns the files and the launch; the mod and the Swarm CLI call it (chosen).** One place validates, resolves secrets and builds the command; `process.execve` (Node 26) replaces the CLI process with the base binary, so Herdr sees `claude` as the terminal's program and its status detection keeps working. The mod never touches a key.
3. **Harness settings copied into roles/templates at link time.** Rejected by the task: links are by name and resolved at start, so a change propagates to new members.

## Rulings on the task's open questions

- **Files live in `~/.herdr/harnesses/<name>.toml`** (artboard D shows this path), beside the Swarm config in `~/.herdr/swarm`. `HERDR_HARNESSES_HOME` overrides it. The task's `~/.config/herdr-app/harnesses/` is not used: nothing needs the app's folder, and the CLI must work from any shell.
- **Opening a pane that runs a command:** `terminal.open {argv, folder, place}` is an app command (`herdr-app commands` lists it), so "Open agent pane with it" runs `terminal.open {argv: ["herdr-harness","exec",name], place: "tab"}`. No typing into a shell.
- **Adapters:** claude (v1) and codex (via `-c model_providers.<name>.base_url/env_key`, `-c model_provider`, `-m`) ship; opencode and pi appear in the base control as "soon" and a harness with those bases is refused with a clear message until their mapping is confirmed.
- **Role model override:** the role's model overrides the main model only (passed as the base's model flag, which wins over the environment); the fast model always comes from the harness.
- **Restart members:** respawn through `swarm restart <name>` one at a time (the Swarm CLI already restarts from its member registry); plain panes cannot be restarted (no brief) and are only listed as outdated.
- **Palette entries are possible** (`mod.json` `palette`, already used by Swarm), so the Harnesses tab also gets one; the task's "not supported" note is out of date.
- **Live terminals using a harness are found by label:** `herdr-harness exec` labels its own terminal `harness=<name>` and `harness.rev=<updated stamp>` when `HC_TERMINAL_ID` is set. Outdated = the label's rev differs from the file's `meta.updated`.
- **Herdr's agent menu:** saving a harness also writes an entry under `programs.<name>` in `~/.config/herdr-app/programs.json` (`run: ["herdr-harness","exec",name]`, the base's icon) so the harness shows in Herdr's own "new agent" menu; deleting removes it. Only that key is touched.
- **Preview for an unsaved draft:** `herdr-harness preview --json '<draft>'` prints the command the same code path `show --command` uses, so the UI preview and the CLI agree by construction.

## Data

`~/.herdr/harnesses/<name>.toml` exactly as the task's example (`name`, `base`, `version = 1`, `[endpoint] base_url, api_key = {from = env|keychain|none, name|item}`, `[models] main, fast`, `[env]`, `[meta] created, updated`). The CLI carries its own minimal TOML reader/writer for this subset (strings, integers, booleans, inline tables, tables) and reports the line of a syntax error. Names: `[a-z][a-z0-9-]*`, max 32, not a built-in harness name (claude, codex, pi, opencode, cursor-agent, goose) nor `default`/`none`.

Links by name on the using side: role front matter `harness: <name>` (existing field; the value `default` means "template default"); template JSON `default_harness`; swarm run state `harness_override` in `swarm.json`; live terminals by the `harness` label.

Resolution at member start: `harness_override` → role harness (unless `default`) → the swarm's template `default_harness` → built-in claude.

## Launch

`herdr-harness exec <name> [--] <caller flags>`: loads the harness, refuses when the base binary is missing, the env variable is unset, or the keychain item is missing (`security find-generic-password -s <item> -w` on macOS, `secret-tool lookup service <item>` on Linux); builds the environment (adapter variables, then `[env]`, over the inherited environment), labels its terminal, then `process.execve(binary, [binary, ...flags], env)`. Secrets exist only in that process's environment. `show --command` and `preview` print the dry-run string with `$NAME` for env keys and `$(keychain:<item>)` for keychain keys, shell-quoted.

The Swarm CLI's harness table gains the virtual harnesses: each becomes `{command: "herdr-harness exec <name> --", ...base's flags/keys, virtual: true, base, main_model}`; `launchCommand` then appends the model flag and the kind's args as today.

## CLI

`herdr-harness list [--json]`, `show <name> [--command|--json]`, `preview --json <draft>`, `set <name> --json <fields>` (create or update, validates, refuses clashes, bumps `meta.updated`, writes programs.json), `rm <name> [--force]` (refused while linked unless `--force`), `rename <old> <new>` (rewrites every link), `duplicate <old> <new>`, `relink <from> <to>` (switch every link), `links <name> [--json]`, `exec <name> -- <flags>`, `test <name> [--json]` (POST `/v1/messages` max_tokens 1 for claude bases; shows status, latency, model; non-Anthropic bodies: raw status plus 300 chars), `models <name> [--json]` (GET `/v1/models`, 5 s timeout), `help`. Env knobs for tests: `HERDR_HARNESSES_HOME`, `SWARM_CONFIG_HOME`, `SWARM_HOME`, `HERDR_APP_HOME`, `HARNESS_WHICH`, `HARNESS_KEYCHAIN_CMD`, `HARNESS_HC`, `HC_TERMINAL_ID`.

## UI: Harnesses tab (artboard D)

Mod `mods/harnesses/` opened as a tab (`tab.new {name: "Harnesses", mod: "harnesses"}`) from the palette, from Swarm's "Manage harnesses ↗" links and from a `keys.json` global key (`cmd-shift-h`, added by install.sh when free; `--no-keys` skips). Left column (300 px): Built-in (name, installed/not found), Virtual (name, `<base> → <host>`, N links or unused, warning chip when never tested or failing), "+ New virtual harness". Editor: Name; "Based on harness" segmented (claude, codex, opencode soon, pi soon); Base API URL with "sets ANTHROPIC_BASE_URL"; API key: env `$NAME` / Keychain item / none, "never written to config"; Main model with "↻ fetch · N found" chips and free text; Fast model with "same as main"; Extra environment table; command preview; Linked to box (roles, templates, swarms, terminals, each with Open ↗ and "outdated" where it applies, plus Restart members); footer: Test connection with result, Open agent pane with it, Save; header: Duplicate, Delete (blocked with the list of links and "Switch links to…").

Swarm mod: role editor Harness chips list built-in, then virtual, then "template default"; a role whose harness is unknown shows a red chip and `swarm add/start` refuse it; Config templates get a "default harness" row; New swarm gets "Harness for this swarm": per role, or one virtual harness for the run (`swarm start --harness-all <name>`); "Manage harnesses ↗" links in Config and in the editor.

## Left to the builder

Exact gpui-kit layout within the mockup's structure; debounce of the preview call; the fake gateway for tests; wording of toasts.

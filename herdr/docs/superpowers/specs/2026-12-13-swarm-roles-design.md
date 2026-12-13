# Swarm roles: declarative, harness-agnostic swarms

Date: 2026-12-13. Status: approved in conversation ("yep, lets do local implementation, to be able to review"). Local only until reviewed: no push.

## Intent

Make a swarm's shape declarative. A **config** says which roles exist and, per role, the harness
(Claude Code, Codex, pi, OpenCode, cursor-agent, goose), the model, extra launch args and the
initial role prompt. The panel shows the config in a **Config** tab and edits it in place. The
coordinator then says `swarm add parser --role worker` and the config decides what that is.
Any harness can coordinate too: the panel's **Start swarm** box launches the coordinator itself.

## Goals

- One file per role in `~/.herdr/swarm/roles/<role>.md`: YAML-ish frontmatter (`harness`, `model`,
  `args`, `description`) and the prompt as the Markdown body. Built-in defaults for
  `coordinator`, `worker`, `verifier`, `monitor`; a missing file means the built-in; any custom
  role name (`^[a-z][a-z0-9_-]{0,31}$`) is allowed.
- A built-in **harness table** (overridable in `~/.herdr/swarm/harnesses.json`): command, model
  flag, safe default args for a worker and a coordinator. Launch always goes through a herdr-core
  template so the first message (role prompt + protocol + brief) is typed after the agent is ready,
  the same way for every harness.
- `swarm add` honors the role's harness/model/args; `--harness`, `--model`, `--args` override.
- `swarm start "<task>"` creates the swarm and launches the coordinator in its configured
  harness as a Herdr tab, then opens the panel beside it.
- Panel **Config** tab: Start swarm box; role rows (name, harness, model, default/custom badge);
  edit a role in a window (harness picker of installed harnesses, model, args, prompt editor,
  Save / Reset to default / Delete for custom roles); add a role.
- Members rows show the harness.
- `hc` failures surface as errors (a sandboxed worker that cannot reach hc must not look like an
  empty roster).

## Non-goals

- Several named presets (one config set for now; the file layout allows presets later).
- Verifying every harness end to end. Verified: Claude and Codex (the restrictive one). pi,
  OpenCode, cursor-agent, goose ship with best-known defaults, marked as such.
- Per-harness slash commands. `/swarm` stays for Claude Code; everyone else starts from the panel
  or `swarm start`.

## Constraints and facts (spiked)

- herdr-core template: `~/.config/herdr-core/templates/<name>.md`, frontmatter `name`,
  `description`, `command` (shell-like string, quotes honored); `hc run <template> "<task>"` sends
  `<body>\n<task>` as the first message once the agent is ready (`first_message.sent`).
- Codex workspace-write sandbox denies writes to `~/.herdr` and the hc socket. Works with
  `-c sandbox_workspace_write.writable_roots=["~/.herdr"] -c sandbox_workspace_write.network_access=true`.
  Codex under hc needs `--no-daemon`.
- Herdr detects status for claude, codex, pi, opencode, cursor; goose shows no status.
- Mods write only under `~/.config/herdr-app`; config writes go through the CLI (`swarm config set`).

## Harness table (built-in defaults)

| harness | command | model flag | worker args | coordinator args |
|---|---|---|---|---|
| claude | `claude` | `--model M` | `--allowedTools "Bash(swarm post:*) Bash(swarm board:*) Bash(swarm members:*) Bash(swarm protocol:*)"` | `--allowedTools "Bash(swarm:*) Bash(hc wait:*) Bash(hc read:*) Bash(hc get:*) Bash(hc ls:*)"` |
| codex | `codex --no-daemon` | `-m M` | `-a never -s workspace-write -c sandbox_workspace_write.network_access=true -c sandbox_workspace_write.writable_roots=["<home>/.herdr"]` | same |
| pi | `pi` | `--model M` | (none: pi does not prompt) | (none) |
| opencode | `env OPENCODE_CONFIG_CONTENT='{"permission":{"bash":{"swarm *":"allow"}}}' opencode` | `-m M` | (env above) | `{"permission":{"bash":{"swarm *":"allow","hc *":"allow"}}}` |
| cursor-agent | `cursor-agent` | `--model M` | `-f` | `-f` |
| goose | `goose session` | env `GOOSE_MODEL=M` | (none) | (none) |

Users override any cell in `harnesses.json` (same shape, merged over the built-ins).

## CLI additions

- `swarm config [--json]`: every role (built-in and custom) with harness, model, source.
  `swarm config show <role>`: the file as it applies (frontmatter + prompt).
  `swarm config set <role> --json '{"harness","model","args","description","prompt"}'` writes the
  file (validated: role name, harness known). `swarm config reset <role>` deletes a built-in's
  override; `swarm config rm <role>` deletes a custom role.
- `swarm harnesses [--json]`: the merged table with `installed: boolean` (`command -v`).
- `swarm add … [--harness H] [--args "…"]`: resolves the role; writes a per-launch template
  `swarm-<name>-<pid>.md` (command = harness command + model flag + args; body = role prompt +
  `protocolText("worker")`), `hc run … <template> "<identity header + brief>"`, removes the
  template; labels add `swarm.harness=<h>`. The identity header: `You are @<name> in swarm "<title>" (<id>).`
- `swarm start "<task>" [--cwd DIR] [--title T]`: `new` without a caller terminal, then launches the
  `coordinator` role the same way (template body = coordinator prompt + protocol; task =
  `Swarm "<title>" (<id>) already exists; do not run swarm new. Task: <task>`), labels it
  coordinator, records `meta.coordinator`, `herdr-app do terminal.keep {terminal, place: "tab"}`
  + `tab.rename`, then opens the panel beside it. Prints the address.
- Worker and coordinator protocol texts stop assuming Claude; the coordinator text says
  `swarm new` only when no swarm exists yet.

## Panel: Config tab

- Header tabs: Board / Members / **Config**.
- Start swarm: an input "Describe the task…" and a **Start** button → `exec(cli, ["start", text, "--cwd", <focused pane cwd or home>])`; a spinner while it runs; errors toast.
- Roles list (30px rows): name (12.5px medium), harness pill, model (dim), `default`/`custom`
  (10.5px dim), hover → Edit. `+ Add role` row.
- Edit window (`openOverlay kind: "window"`, key `swarm-role`, 560×520): role name (read-only, or
  an Input for a new role), harness as chips (installed from `swarm harnesses --json`; uninstalled
  ones dimmed with "not installed"), Model and Args inputs, Prompt as `TextareaState` (rows 12),
  buttons Reset to default (built-ins with an override) / Delete (custom) / Cancel / Save.
  Save → `exec(cli, ["config", "set", role, "--json", json])`, then the list reloads
  (`watchFolder(~/.herdr/swarm)`).
- Members rows: harness name after the role pill (from the `swarm.harness` label).

## Approaches considered

1. Argv table only inside the CLI (prompt as a CLI argument per harness). Rejected: goose has no
   prompt argument, readiness differs per TUI, and the table would be code, not config.
2. herdr-core templates generated from role files (chosen): hc already types the first message
   after readiness for any agent, config stays declarative, and roles are plain Markdown.
3. A board inside the workspace to satisfy sandboxes. Rejected: the writable-root override is
   enough and keeps one board location.

## Done when

- `node --test` green; `herdr-app check` passes.
- `swarm config` lists four built-ins; editing `worker` from the panel to `codex` writes
  `~/.herdr/swarm/roles/worker.md`; `swarm add w1 -- brief` then starts a Codex worker whose first
  message starts with the worker prompt, and `swarm post "@w1 …"` reaches it; the worker's
  `swarm post "DONE …"` lands on the board from inside the sandbox.
- **Start swarm** from the panel with the default config launches a Claude coordinator in a new
  tab, labeled `swarm.role=coordinator`, with the panel beside it.
- A role file with an unknown harness is reported, not launched.

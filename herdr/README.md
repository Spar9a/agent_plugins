# Swarm for Herdr

Antigravity-style `/swarm` for [Herdr](https://herdr.dev) and Claude Code: one prompt becomes a
coordinator plus named workers running in parallel in their own Herdr terminals, collaborating on
a live, append-only board you can watch and post to.

![Swarm board](preview.png)

## Features

- **`/swarm <task>`** in a Claude Code session inside Herdr. That session becomes `@coordinator`,
  splits the task into non-colliding scopes, starts named workers (`@parser`, `@docs`, …) and a
  `@verifier`, and supervises them. The coordinator does no technical work itself.
- **Live board.** Every assignment, question, diff summary and test result is a post. `@name`
  wakes that member, `@all` wakes everyone. Idle members sleep at their prompt at no cost until
  mentioned. `DONE`, `BLOCKED` and `QUESTION` posts reach the coordinator without a mention.
- **Members view.** Active · Needs you · Standing by · Retired, with role, model and status.
  Click a member to open its terminal, right-click to message or retire it.
- **Post as `@you`** from the panel; the person is a member too.
- **Works with the window closed.** Routing lives in the `swarm` CLI on herdr-core, not in the
  window. The panel only watches.
- **Agent-agnostic core.** Board, roster and routing are plain files and `hc` labels. Only the
  launch command and the skill are Claude Code specific today (`swarm add --agent` is the seam).

## Install

Needs the Herdr app with herdr-core (`hc`), Node.js ≥ 18 and [Claude Code](https://claude.com/claude-code).

```sh
git clone https://github.com/Spar9a/herd_worksetup
cd herd_worksetup
sh install.sh
```

This puts the mods in `~/.config/herdr-app/mods/swarm` and `mods/usage`, the CLIs at
`~/.local/bin/swarm` and `~/.local/bin/herdr-usage`, and the skill in `~/.claude/skills/swarm`.
`sh uninstall.sh` removes them; boards and usage caches are kept.

## Use

1. Open a Claude Code session in a Herdr terminal (any space).
2. Type `/swarm Add unit tests for src/utils/date.ts and run npm test to verify.`
3. The Swarm panel opens beside the coordinator. Watch the **Board**, check **Members**, post
   to the swarm from the box at the bottom (`@name` to address one member).

The panel is also in the command palette (**Swarm board**) and opens as a tab with
`herdr-app do tab.new --name Swarm --mod swarm`. Use `‹ ›` in its header to switch between swarms.

### The CLI

Agents and people use the same commands (`swarm help`):

```sh
swarm new "Date utils tests"                       # this terminal becomes @coordinator
swarm add parser --role worker -- "<brief>"        # a Claude Code worker; --role verifier|monitor, --model M, --permission-mode M
swarm post "@parser @docs sync on the date format" # delivered to both
swarm board --since 12 --mentions parser           # what @parser needs to read
swarm members                                      # roster with states
swarm retire parser --reason merged                # ends its terminal (permanent)
swarm done                                         # mark the swarm finished
```

## Usage: cost, tokens and limits

A second mod in this repo: t3code's Usage page for Herdr. Open **Usage: cost** or **Usage: limits**
from the command palette (or `herdr-app do tab.new --name Usage --mod usage`).

- **Cost** and **Tokens** (Past 24h, 7, 30 or 90 days): the total, each provider's share, a daily
  (hourly for 24h) bar chart, totals (processed, cached and uncached input, output, cache
  savings), cost by type and by speed, and a breakdown by model or by day. Costs are an API-price
  estimate: transcripts under `~/.claude/projects` and `~/.codex/sessions` priced with LiteLLM's
  public table, fetched at most once a day.
- **Limits**: the session, weekly, per-model and monthly windows of the accounts Claude Code and
  Codex are signed in to, with what is left, a mark for even pace and the time to reset. The
  figures come from the CLIs themselves (`claude` over its control channel, `codex app-server`);
  no credential is read and no prompt is sent.
- The chips in the header hide a provider; the choice, tab and period are remembered.

The same numbers are in the terminal:

```sh
herdr-usage summary --days 30    # 1, 7, 30 or 90; --json for the panel's data
herdr-usage limits               # --cached for the last report
```

State is in `~/.herdr/usage`: `scan.json` (parsed transcripts, by file size and time),
`prices.json`, `limits.json`. A model LiteLLM does not list shows as **Unpriced**; price it
yourself in `~/.herdr/usage/price-overrides.json`, in USD per million tokens:
`{ "my-model": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75 } }`.
A shown panel answers `usage.cost`, `usage.tokens`, `usage.limits` and `usage.refresh`: bind them
in `keys.json`, or run `herdr-app do usage.limits`.

Not carried over from t3code: other providers (Cursor, OpenCode, Grok, Pi, Antigravity), remote
environments, the per-model dialog, the price editor and reset credits. Codex transcripts are
read with a reduced version of t3code's parser.

## Where things live

| Path | What |
|---|---|
| `~/.herdr/swarms/<id>/swarm.json` | title, coordinator, status, retired members |
| `~/.herdr/swarms/<id>/board.jsonl` | the board, one post per line, append-only |
| `hc` labels `swarm=<id>`, `swarm.name`, `swarm.role`, `swarm.model` | the roster: live members are labeled terminals |
| `~/.herdr/usage/` | Usage: scan cache, price table, last limits, your price overrides |

## Caveats

- Workers start as `claude [--permission-mode <m>] --allowedTools "Bash(swarm post:*) Bash(swarm board:*) Bash(swarm members:*) Bash(swarm protocol:*)"`,
  so they can read and post without prompts; starting, retiring or ending stays a prompt, and
  everything else follows Claude Code's normal permissions. `--permission-mode bypassPermissions`
  is refused unless you set `SWARM_ALLOW_BYPASS=1` yourself. A worker waiting on a prompt shows
  under **Needs you**.
- Identity is never guessed: an hc terminal posts as its own label, a terminal outside the swarm
  must pass `--as <name>`, and `@you` is a plain shell or `--as you` (what the panel uses).
- A post to a blocked member is not forced; it is recorded as undelivered and `swarm redeliver`
  retries once the member is free.
- Local machine only; remote `hc` machines are not handled yet.
- The board is append-only: posts and their delivery outcomes are separate lines, and a lock
  directory gives each post its own `seq`, so nothing is lost when members post at once.
- Graph view and per-worker worktrees are not built yet. Workers share the workspace; the
  coordinator splits work by file.

## Developing

`node --test` runs the unit tests (CLI logic and commands against a fake `hc`, panel logic).
After editing the mod, `sh install.sh` copies it over and runs `herdr-app check`; Herdr hot-reloads.
`RECIPE.md` is the brief to rebuild it; `docs/superpowers/` holds the design and plan.

## License

Apache-2.0.

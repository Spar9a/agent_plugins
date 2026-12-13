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
`~/.local/bin/swarm` and `~/.local/bin/herdr-usage` (a link into `~/.local/share/herdr-usage`), and the skill in `~/.claude/skills/swarm`.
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

A second mod in this repo: t3code's Usage page for Herdr. Open **Usage: cost**, **Usage: tokens**
or **Usage: limits** from the command palette (or `herdr-app do tab.new --name Usage --mod usage`).

- **Cost** and **Tokens** (Past 24h, 7, 30 or 90 days): the total, each provider's share, a daily
  (hourly for 24h) bar chart, totals (processed, cached and uncached input, output, cache
  savings), cost by type and by speed, and a breakdown by model or by day. Costs are an API-price
  estimate: each agent's own history priced with LiteLLM's public table, fetched at most once a day.
- **A model's own page**: click a model for its cost, tokens, price per million, cache hit rate,
  its own chart and its cost and tokens by type.
- **Custom model prices** (the sliders button, or **Set price** on an unpriced model): your own
  USD per million tokens for a model, or map a model to another so its usage counts as that one.
- **Limits**: the session, weekly, per-model and monthly windows of each signed-in account, with
  what is left, a mark for even pace and the time to reset, plus banked reset credits. A Codex
  reset can be used from here after a confirmation; Claude's are shown, and used in Claude Code.
- **Providers**: Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi and Muse Code, named as
  t3code names them. The
  chips in the header hide one; only providers with usage show.
- **Machines**: with other machines connected in Herdr, their usage and limits are added in, each
  with its own chip. `herdr-usage` has to be installed there too.
- The tab, period, hidden providers and machines are remembered.

For a button in the sidebar footer, right of Settings, run `sh add-usage-button.sh`. Herdr's own
layouts are read-only, so it duplicates `main` as `main-usage`, adds the button there and
switches to it (a duplicate no longer follows Herdr's layout updates;
`herdr-app do layout.switch --name main` goes back). The button goes to the open Usage tab, or
opens one.

Where the numbers come from:

| Provider | Usage | Limits |
|---|---|---|
| Claude Code | `~/.claude/projects` transcripts | `claude` over its control channel |
| Codex | `~/.codex/sessions` rollouts | `codex app-server` |
| OpenCode | `~/.local/share/opencode` database and files | OpenCode Go, with its API key (asks first) |
| Pi | `~/.pi/agent/sessions` | none |
| Grok Build (legacy ACP) | `~/.grok/sessions` | none |
| Antigravity | `~/.gemini/antigravity*` conversation stores | `agy usage` (asks first) |
| Grok Build (t3code's `cursor` provider) | its dashboard API, with `CURSOR_API_KEY` from the environment (asks first) | the same, or `CURSOR_AUTH_TOKEN` |
| Muse Code | sessions under the home `muse serve` reports | none |

Nothing uses an agent's sign-in until you press **Allow** in the panel (or run
`herdr-usage access allow <provider>`); Claude Code and Codex are asked through their own CLIs,
so no credential is read for them and no prompt is sent.

The same numbers are in the terminal:

```sh
herdr-usage summary --days 30    # 1, 7, 30 or 90; --json for the panel's data
herdr-usage limits               # --cached for the last report
herdr-usage price set my-model --input 3 --output 15 --cache-read 0.3   # or --map-to <model>; price ls, price rm
herdr-usage access ls            # allow <provider>, deny <provider>
```

State is in `~/.herdr/usage`: `scan.json` (parsed transcripts, by file size and time),
`prices.json`, `limits.json`, `price-overrides.json`, `access.json`. A model LiteLLM does not
list shows as **Unpriced** until you price or map it.
A shown panel answers `usage.cost`, `usage.tokens`, `usage.limits`, `usage.day`, `usage.week`,
`usage.month`, `usage.quarter`, `usage.by-model`, `usage.by-time`, `usage.model`, `usage.prices`
and `usage.refresh`: bind them in `keys.json`, or run `herdr-app do usage.limits`.

Different from t3code: its servers are Herdr's machines; a price applies to every shown
machine rather than a chosen subset; Claude resets are not redeemed here because that needs
Claude's sign-in token; and the readers keep no cache of their own except Claude Code's and
Codex's, whose Codex parser is a reduced version of t3code's.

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

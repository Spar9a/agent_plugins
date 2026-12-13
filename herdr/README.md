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

This puts the mod in `~/.config/herdr-app/mods/swarm`, the CLI at `~/.local/bin/swarm` and the
skill in `~/.claude/skills/swarm`. `sh uninstall.sh` removes them; boards are kept.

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

## Where things live

| Path | What |
|---|---|
| `~/.herdr/swarms/<id>/swarm.json` | title, coordinator, status, retired members |
| `~/.herdr/swarms/<id>/board.jsonl` | the board, one post per line, append-only |
| `hc` labels `swarm=<id>`, `swarm.name`, `swarm.role`, `swarm.model` | the roster: live members are labeled terminals |

## Caveats

- Workers start as `claude --permission-mode <m> --allowedTools "Bash(swarm:*)"`; everything else
  follows Claude Code's normal permissions. A worker waiting on a prompt shows under **Needs you**.
- A post to a blocked member is not forced; it is recorded as undelivered and `swarm redeliver`
  retries once the member is free.
- Local machine only; remote `hc` machines are not handled yet.
- Two members posting in the same instant can share a `seq`; the board sorts by time.
- Graph view and per-worker worktrees are not built yet. Workers share the workspace; the
  coordinator splits work by file.

## Developing

`node --test` runs the unit tests (CLI logic and commands against a fake `hc`, panel logic).
After editing the mod, `sh install.sh` copies it over and runs `herdr-app check`; Herdr hot-reloads.
`RECIPE.md` is the brief to rebuild it; `docs/superpowers/` holds the design and plan.

## License

Apache-2.0.

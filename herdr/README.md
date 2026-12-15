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
- **A console, not just a board.** The header shows the swarm's state (running · 18m), its
  members and objective, with **Pause** / **Resume** and **Stop swarm**. Member cards show harness,
  model, status and what each one is doing now, with **Open pane** / **Message** / **Restart** /
  **Remove**. A member waiting on a permission prompt gets a **Needs approval** card on the board
  with **Approve** / **Deny** / **Open pane**, and a toast. **+ Add member** starts one more.
- **Swarms, templates, new swarm.** A Swarms list (active with Pause/Stop, finished with Clear),
  templates that say which roles and how many (`feature-team`, `pair`, `solo`, yours), and a
  New swarm form: task, folder, template, a roster with − n + counters, Start swarm.
- **A Swarm row in the sidebar** (your personal layout) with the active count and who is blocked;
  click it to open the Swarm tab.
- **Post as `@you`** from the panel; the person is a member too.
- **Works with the window closed.** Routing lives in the `swarm` CLI on herdr-core, not in the
  window. The panel only watches.
- **Declarative roles, any harness.** `~/.herdr/swarm/roles/<role>.md` says, per role, the
  harness (Claude Code, Codex, pi, OpenCode, cursor-agent, goose), the model, extra launch args
  and the role prompt. The panel's **Config** tab edits them in place, and **Start swarm** launches
  the coordinator in whatever harness you chose. Members launch through herdr-core templates, so
  the first message is typed after the agent is ready, the same way for every harness.

- **Virtual harnesses** — a Harnesses tab where a base harness (Claude Code, Codex) is pointed at a custom API endpoint and models (LiteLLM, OpenRouter, your own gateway). Saved as `~/.herdr/harnesses/<name>.toml`, linked by name from swarm roles, template defaults, a whole swarm run, or a plain agent pane; keys are never stored.

- **Watch** — a Watch tab and the `herdr-watch` CLI: rules that poll GitHub and GitLab through your `gh` and `glab` sign-in and start an agent for each new match, such as a pull request waiting for your review. The agent is sealed, because it reads text other people wrote: it sees a copy of the request and has no shell, network or MCP. It hands in findings and questions; Watch saves the review as pending for you, or holds it until you answer. Nothing is published without your click.

## Install

Needs the Herdr app with herdr-core (`hc`), Node.js ≥ 18 and [Claude Code](https://claude.com/claude-code).

```sh
git clone https://github.com/Spar9a/agent_plugins
cd agent_plugins/herdr
sh install.sh
```

This puts the mods in `~/.config/herdr-app/mods/swarm`, `mods/usage`, `mods/harnesses` and `mods/watch`, the CLIs at
`~/.local/bin/swarm`, `~/.local/bin/herdr-harness`, `~/.local/bin/herdr-watch` and `~/.local/bin/herdr-usage` (a link into `~/.local/share/herdr-usage`), and the skill in `~/.claude/skills/swarm`.
`sh uninstall.sh` removes them; boards and usage caches are kept.

## Use

1. Open a Claude Code session in a Herdr terminal (any space).
2. Type `/swarm Add unit tests for src/utils/date.ts and run npm test to verify.`
3. The Swarm panel opens beside the coordinator. Watch the **Board**, check **Members**, post
   to the swarm from the box at the bottom (`@name` to address one member).

**The Swarm tab.** The command palette entry **Swarm** (or `swarm open --tab`) opens the panel as a
tab of its own, like Usage: wide enough that the Board sits beside Members and Config. Open it once;
`swarm open --tab` and **Start swarm** reuse it. Beside a coordinator's terminal (`swarm open`) the
panel is narrow and shows Board / Members / Config as tabs. Use `‹ ›` in its header to switch
between swarms.

### Config: roles and harnesses

The **Config** tab (or `swarm config`) lists the roles: `coordinator`, `worker`, `verifier`,
`monitor` are built in; add your own (`reviewer`, `tester`). Click a role to set its harness,
model, args and prompt; the swarm protocol is appended to the prompt automatically. Each role is
one file:

```
~/.herdr/swarm/roles/worker.md
---
harness: codex
model: gpt-5.3-codex
args:
description: Owns one scope: the files its brief names, nothing else.
---
You are a worker. You own exactly the files your brief names …
```

Type a task in the Config tab's box and press **Start swarm**: the coordinator role starts in a new
Herdr tab (in the focused terminal's folder) with the panel beside it. From the CLI:
`swarm start "<task>" [--cwd DIR]`.

`swarm harnesses` shows the harness table and what is installed. Each harness has safe default
args for workers and coordinators (`harnesses.json` next to `roles/` overrides any field):

| harness | launch | worker defaults |
|---|---|---|
| claude | `claude --model M` | `--allowedTools "Bash(swarm post:*) Bash(swarm board:*) …"` |
| codex | `codex --no-daemon -m M` | `-a never -s workspace-write`, network on, `~/.herdr` writable |
| pi | `pi --model M` | none (pi does not prompt) |
| opencode | `opencode -m M` | `OPENCODE_CONFIG_CONTENT` allowing `swarm *` |
| cursor-agent | `cursor-agent --model M` | `-f` |
| goose | `GOOSE_MODEL=M goose session` | none; Herdr shows no status for goose |

### The CLI

Agents and people use the same commands (`swarm help`). Lifecycle: `swarm pause` holds posts
(and interrupts working members), `swarm resume` delivers them, `swarm stop` ends everyone,
`swarm restart <name>` relaunches a member with its brief, `swarm approve|deny <name>` answers a
blocked member's prompt with that harness's keys, `swarm remove <name>`, `swarm archive --finished`.
Roles carry `count`, `reports_to`, `auto_approve_edits`, `auto_approve_shell`, and prompts may use
`{name} {objective} {coordinator} {swarm} {title}`. `swarm templates` manages rosters;
`swarm start "<task>" --template feature-team` tells the coordinator exactly whom to add.

```sh
swarm new "Date utils tests"                       # this terminal becomes @coordinator
swarm start "Add tests for src/date.ts"            # or: a new swarm whose coordinator is launched from its role
swarm add parser --role worker -- "<brief>"        # a member from its role's harness/model/prompt; --harness, --model, --args override
swarm config [show|set|reset|rm] <role>            # the roles; swarm harnesses: the harness table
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

## The graph: design a swarm, watch it run

**Graph** (next to the status pill in a wide Swarm tab, or the Graph tab in a narrow pane) draws one swarm as a map: the coordinator at the root, members hanging off it by elbow lines, each card with status, task, harness · model and branch state. Drag cards to arrange, scroll to pan, pinch or ± to zoom; click a card for Open, Message, Merge or Approve. Members the plan names but nobody started yet show dimmed as "planned".

**New swarm** uses the same canvas to design the swarm before it runs. Role chips add members under the coordinator; selecting a member opens its settings: name, role, harness (role default, built-in or virtual), model, a one-line goal, and three kinds of connection to other members:

| Line | Meaning |
|---|---|
| **reports to** | who receives the member's DONE / BLOCKED / QUESTION when nobody is mentioned (default: the coordinator; exactly one) |
| **verifies** | the verifier that also receives the member's DONE |
| **merges** | the integrator that also receives the member's DONE |

The lines are the swarm's wiring, not a drawing: `swarm post` routes along them, each member's first message says who hears from it and whose work it verifies or merges, and the coordinator's Roster section lists the connections. Templates loaded on the canvas can be edited and saved back as a template (**Save as template**), plan included; `feature-team`, `pair` and `pipeline` get their wiring derived from the roster (every worker verified by each verifier and merged by each integrator). Start swarm passes the plan to `swarm start --plan`.

```
swarm start "<task>" --plan '{"members":[…],"edges":[…]}' | --plan plan.json
swarm add <name> -- "<brief>"                      role, harness, model and connections come from the plan when <name> is in it
swarm add <name> --reports-to X --verified-by V --merged-by I -- "<brief>"   an ad-hoc member with its own wiring
swarm plan [--json]                                the swarm's plan as it stands: started and planned members, every edge
swarm templates set <name> --json '{"plan": {…}}'  a template that is a graph
```

A plan is `{ members: [{ name, role, harness, model, goal }], edges: [{ from, to, kind: "reports" | "verifies" | "merges" }] }`; edges point from the member to whoever hears from it. Validation refuses unknown roles, duplicate or reserved names, edges to unknown members, more than one reports target, and reports cycles.

## Worktrees, merging and the loop

In a git folder every member works in its own worktree on its own branch, so parallel workers never collide:

| What | Where |
|---|---|
| Integration branch | `swarm/<id>/integration`, cut from your current branch when the swarm starts; checked out in `~/.herdr/swarms/<id>/wt/_integration` (the coordinator's cwd when `swarm start` launched it) |
| Member branch | `swarm/<id>/<name>`, cut from the integration tip; worktree `~/.herdr/swarms/<id>/wt/<name>` (the member's cwd) |
| Your checkout | untouched: only branches and worktree metadata are added to the repo |

```
swarm branches                    each member's branch: ↑ahead ↓behind the integration branch, merged, dirty
swarm merge <name> [--keep] [--to NAME]   merge a member's branch into the integration branch (no fast-forward)
swarm finish [--title T] [--no-pr] [--force]   push the integration branch, open the PR into the base branch, mark done
swarm open-all                    a tab for every member that has none
```

`merge` never resolves a conflict for you. By default it aborts and posts `CONFLICT @coordinator` with the files; with `--keep` the conflicted merge stays in the integration worktree for whoever runs it to fix and commit. Which way to go is the agents' call: the coordinator protocol lists three (ask the worker to rebase and post DONE again; resolve in the integration worktree; hand the branch to an `integrator`). The built-in `pipeline` template (worker ×2, integrator ×1) is for the last option.

**The loop.** The coordinator protocol says the swarm is not finished until `swarm finish` has opened the pull request: after every `hc wait` it reads the board, merges what is DONE, verifies on the integration branch, assigns what is left, and waits again, stopping only when a member is blocked on you. Hand it a goal with a verify command and come back to a PR. `finish` refuses while a live worker's branch is unmerged (`--force` leaves them out) and needs an `origin` remote and `gh`; `--no-pr` marks the swarm done leaving the branch. In the console, member cards show the branch state with a **Merge** action; the Members column shows the integration branch, the PR link, **Open all panes** and **Finish → PR**; the New swarm form has a "git worktree per member" checkbox (worktrees are off automatically outside a git repository, or with `swarm start --no-worktrees`).

`swarm archive` removes a finished swarm's worktrees (it refuses a live swarm unless `--force`); the branches stay until you delete them. An `integrator` runs in the integration worktree itself, not on a branch of its own. A swarm started in a subfolder of a repo keeps that subfolder as every member's cwd inside its worktree. If the swarm started from a detached HEAD, `swarm finish --base <branch>` names the PR's base.

## Virtual harnesses

A virtual harness is a saved launch profile: Claude Code (or Codex) run against another endpoint with other models. Open the **Harnesses** tab (the button in the sidebar footer, right of Usage; palette: Harnesses; `cmd-shift-h` if install.sh found the key free; or "Manage harnesses ↗" in Swarm's Config), press **+ New virtual harness**, fill it in, **Test connection**, **Save**. One TOML file per harness:

```toml
name = "claude-qwen"
base = "claude"               # claude | codex (opencode and pi follow once their settings are confirmed)
version = 1

[endpoint]
base_url = "http://localhost:4000"
api_key = { from = "env", name = "LITELLM_KEY" }   # or { from = "keychain", item = "herdr/claude-qwen" } or { from = "none" }

[models]
main = "qwen3-coder-480b"
fast = "qwen3-coder-30b"      # optional

[env]
API_TIMEOUT_MS = "600000"
```

Linking is by name, resolved when an agent starts, so changing the endpoint once reaches every new member:

| Link | Where | How |
|---|---|---|
| Swarm role | role editor → Harness chips (built-in, virtual, "template default") | `swarm config set worker --json '{"harness":"claude-qwen"}'` |
| Template default | Config → template → "default harness" | `swarm templates set feature-team --json '{"default_harness":"claude-qwen"}'` |
| One swarm run | New swarm → "Harness for this swarm" | `swarm start "…" --harness-all claude-qwen` |
| Plain agent pane | Harnesses tab → "Open agent pane with it", or Herdr's agent menu (the harness is added to `programs.json`) | `herdr-harness exec claude-qwen` in any terminal |

Resolution order for a member: swarm override → role harness → template default → built-in claude. The role's model, when set, overrides the harness's main model (`--model` wins over the environment); the fast model always comes from the harness.

What `herdr-harness exec` does: loads the file, resolves the key (an environment variable, or `security find-generic-password -s <item> -w` on macOS / `secret-tool lookup service <item>` on Linux), exports `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL` and your extra variables, labels the terminal `harness=<name>`, and replaces itself with `claude` (so Herdr still sees Claude Code). Codex gets `-c model_providers.<name>.base_url/env_key`, `-c model_provider=<name>` and `-m`. The key exists only in that process's environment: not in the file, the command preview (`$LITELLM_KEY`), labels or logs.

```
herdr-harness list [--json]              built-in and virtual harnesses with status
herdr-harness show <name> --command      the launch command, keys as $NAME (same as the tab's preview)
herdr-harness set <name> --json '{…}'    create or update
herdr-harness test <name>                one request to the main model: status, latency, model
herdr-harness models <name>              GET /v1/models
herdr-harness links <name>               roles, templates, swarms and terminals using it (and which are outdated)
herdr-harness relink <from> <to>         switch every link; rename <old> <new>; duplicate; rm (refused while linked)
herdr-harness exec <name> -- <flags>     run the base harness on this endpoint
herdr-harness key status|set|rm <item>   the keychain item behind { from = "keychain" }; set prompts (or reads stdin)
```

**Keys in the keychain.** Pick "keychain item" in the editor and name the service (for example `z-ai-coding`). The row under it says whether the item exists and offers **Store key…** (a masked field; the value goes to macOS `security add-generic-password` and nowhere else), **Replace key…** and **Remove key**. By hand, either of these stores it, prompting for the key so nothing lands in your shell history:

```
herdr-harness key set z-ai-coding
security add-generic-password -a "$USER" -s z-ai-coding -w     # -U replaces an existing item
```

The harness reads it at launch with `security find-generic-password -s <item> -w` (Linux: `secret-tool lookup service <item>`), so the account you stored it under does not matter.

Editing a harness marks running agents that use it **outdated** in the Linked to box; **Restart members** restarts swarm members one at a time on the new settings. Deleting a linked harness is blocked; the dialog lists the links and offers to switch them to another harness first.

## Watch: rules for GitHub and GitLab

A rule says what to look for on a connection and what an agent does with each new match. The loop polls the rules. The agent is sealed and cannot post; nothing is published until you press the button.

```sh
herdr-watch connect github                          # your gh sign-in; --host for GitHub Enterprise
herdr-watch connect gitlab --host git.example.com   # your glab sign-in
herdr-watch rule set review --json '{"connection":"github","prompt":"Review {url}. Report only defects you would defend."}'
herdr-watch start                                   # the loop, in a herdr-core terminal that outlives the window
```

The **Watch** tab (palette: Watch) does the same: connections, rules, Start / Stop, and the runs. A connection stores a name, the host and your user name; the token stays with `gh` or `glab`.

For a row in the sidebar, add a block to your personal layout's sidebar column: `{ "id": "watch-nav", "type": "block", "size": { "px": 30 }, "content": { "mod": "watch", "props": { "part": "nav" } } }`.

One file per rule:

```
~/.herdr/watch/rules/review.md
---
connection: github
query: is:open is:pr draft:false review-requested:@me
every: 5m
harness: claude
post: pending
max_parallel: 2
enabled: true
---
Review {url}. Read the diff and the changed files. Report only the defects you would defend to the author.
```

| Key | Meaning |
|---|---|
| `query` | GitHub: search syntax, as in the search box. GitLab: an API list path, such as `merge_requests?scope=all&state=opened&reviewer_username={me}`. Empty: requests waiting for your review. |
| `every` | how often the query runs (`90s`, `5m`, `1h`; one minute at least). The poll is one `gh api` or `glab api` call and uses no model. |
| `harness`, `model`, `args` | how the agent starts: Claude Code, or a harness of the Swarm config that is based on it. Watch cannot seal another kind of agent and refuses it. `args` adds launch flags. |
| `post` | what happens to a result that has no questions: `pending` (default) or `never`. |
| `max_parallel` | how many agents of this rule work at once; further matches wait. |
| the text under the header | the agent's first message. `{url}` `{repo}` `{number}` `{author}` are filled in, and the protocol is appended. The title is not: it is the author's free text, and the agent reads it as data. |

The first poll of a query starts nothing: what is already open is listed in the rule as skipped, each with **Run** (`herdr-watch run <rule> <url>`). After that, each new match starts one agent, in its own tab of a "Watch" space.

**The gate.** The agent writes `outcome.json` (a summary, comments on added lines, and questions) in its folder. The loop collects it; so does the open Watch tab, and `herdr-watch report <run>` does it by hand. Then:

| Result | `post` | What happens |
|---|---|---|
| has questions | any | nothing is posted; the run shows **needs you** with the questions and an answer box. Your answer is typed to the agent, and it writes the file again. |
| no questions | `pending` | GitHub: a pending review. GitLab: draft notes. Only you see them; **Submit review** (or the forge's own button) publishes. |
| no questions | `never` | kept in the run; **Post now** and **Save as pending** are there when you want them. |

Publishing is always your click. It is a comment review: Watch never approves and never requests changes.

A question is whatever the agent decides only you can answer, for example whether a change to a database is allowed. Say in the rule's prompt what must be asked.

```sh
herdr-watch status                       # the loop, connections, rules and the last runs
herdr-watch answer <run> -- "<text>"     # answer a run's questions
herdr-watch post <run> [--pending]       # publish a kept or pending review, or save it as pending
herdr-watch dismiss <run>                # end the agent and close the run
herdr-watch tick [<rule>]                # one pass now
```

- When a comment's line is outside the diff, the forge refuses it. Watch then puts that finding into the review text as `path:line`.
**Prompt injection.** A pull request is text that someone else wrote, and the agent reads all of it. So the agent that reads it can do nothing else:

- **Sealed agent.** `herdr-watch` fetches the request through `gh` or `glab` and lays it out in the run's own folder: `request.json` (title, description, author, changed files), `diff.patch`, and the full new text of each changed file as `files/<path>.txt`. The agent starts there as `claude --restricted --strict-mcp-config --disable-slash-commands` with the tools Read, Grep, Glob, Write and Edit. It has no shell, no network, no MCP servers, no skills and none of your settings, and its file tools stop at that folder. It cannot run the request's code, call `gh`, or read your files.
- **`.txt` copies.** A request can add a `CLAUDE.md` or a `.claude` folder. Under their own names the agent would load them as its instructions; as `.txt` they are text to review.
- **Checked output.** Before anything goes to the forge, the CLI drops comments on files the request does not change and makes the text inert outside code: HTML, images, links to other sites, `@mentions`, lines that start with `/` (GitLab quick actions) and `suggestion` blocks. The run's card lists what was changed.
- **No automatic publishing.** A result becomes a pending review that only you see, or stays in the run.
- **State out of reach.** `run.json` (which request the review goes to) and the rules are outside the agent's folder.

What is left: a request can still talk the agent into a wrong or soft review. Read the review before you submit it.

- A slash command such as `/pr-review` does not run in a sealed agent, and the agent sees the changed files only, not the rest of the repository. At most 50 changed files are copied, each up to 400 KB; `request.json` says which are missing.
- Flags that turn permission prompts off are refused in a rule's `args`, as in Swarm.
- A match gets one run. A new push to the same request does not start another; use **Run** in the rule.
- A query returns its first 50 matches.

## Where things live

| Path | What |
|---|---|
| `~/.herdr/swarms/<id>/swarm.json` | title, coordinator, status, retired members |
| `~/.herdr/swarms/<id>/board.jsonl` | the board, one post per line, append-only |
| `hc` labels `swarm=<id>`, `swarm.name`, `swarm.role`, `swarm.harness`, `swarm.model` | the roster: live members are labeled terminals |
| `~/.herdr/swarm/roles/<role>.md`, `~/.herdr/swarm/harnesses.json` | the config: roles and harness overrides |
| `~/.herdr/usage/` | Usage: scan cache, price table, last limits, your price overrides |
| `~/.herdr/watch/connections.json`, `rules/<name>.md` | Watch: connections (name, host, user) and rules |
| `~/.herdr/watch/state.json`, `runs/<id>/` | Watch: what each rule has seen; a run's `run.json`, and `box/`: the copy of the request the agent reads and the `outcome.json` it writes |
| `hc` labels `watch=loop`, `watch=run`, `watch.run`, `watch.rule` | Watch: the loop's terminal and each run's agent |

## Caveats

- Members run with herdr-core's environment, not your interactive shell's: an agent that needs an
  API key or login exported only in `.zshrc` will start and then fail to answer. Log the agent in
  once (`pi /login`, `codex login`) or export the key where login shells see it.
- Codex: a "Hooks need review" dialog at start is not yet recognized by Herdr as `blocked`
  (the member shows as starting); answer it once in its terminal. Pick a model your Codex account
  allows in the `worker` role, or the worker errors on its first turn. Herdr lacks status for goose.
- "Not installed" in the Config tab is advisory: it checks the PATH Herdr's app sees, which can be
  narrower than your shell's. A launch is attempted anyway and herdr-core resolves the binary in
  its own environment; a missing one fails there with hc's message.
- The coordinator's allowlist lets it run `swarm add` and `swarm config set` without a prompt, so
  it can change role config. Anything that turns an agent's permission prompts off
  (`bypassPermissions`, `--dangerously-skip-permissions`, Codex `danger-full-access`, `--yolo`,
  `--auto`) is refused in role args and launch flags unless you set `SWARM_ALLOW_BYPASS=1`.

- Workers start as `claude [--permission-mode <m>] --allowedTools "Bash(swarm post:*) Bash(swarm board:*) Bash(swarm members:*) Bash(swarm protocol:*)"`,
  so they can read and post without prompts; starting, retiring or ending stays a prompt, and
  everything else follows Claude Code's normal permissions. `--permission-mode bypassPermissions`
  is refused unless you set `SWARM_ALLOW_BYPASS=1` yourself. A worker waiting on a prompt shows
  under **Needs you**.
- Identity is never guessed: an hc terminal posts as its own label, a terminal outside the swarm
  must pass `--as <name>`, and `@you` is a plain shell or `--as you` (what the panel uses).
- A post to a blocked member is not forced; it is recorded as undelivered and `swarm redeliver`
  retries once the member is free.
- Approve / Deny press keys in the member's terminal (Claude: Enter / Esc; Codex, pi, cursor-agent:
  y / n); read the card before approving. Spend and budget show as "—" until the usage data is wired in.
- Local machine only; remote `hc` machines are not handled yet.
- The board is append-only: posts and their delivery outcomes are separate lines, and a lock
  directory gives each post its own `seq`, so nothing is lost when members post at once.
- Graph view and per-worker worktrees are not built yet. Workers share the workspace; the
  coordinator splits work by file.

- **Env keys and herdr-core.** Swarm members start under herdr-core, which has its own environment: a key held in `{ from = "env" }` must be visible to `hc`'s daemon (start Herdr from a shell that exports it), or use `{ from = "keychain" }`, which is read at launch regardless. `exec` refuses before starting an agent when the variable is unset or the keychain item is missing.
- **Claude Code and other logins.** With `ANTHROPIC_AUTH_TOKEN` set, Claude Code uses it instead of the claude.ai login and says so on start; connectors from your claude.ai organization are off in that pane. `exec` drops an inherited `ANTHROPIC_API_KEY` from that pane so only the harness's key reaches the endpoint. With `api_key = { from = "none" }` nothing is dropped: Claude Code's own login (or an `ANTHROPIC_API_KEY` from your shell) is what the endpoint receives, so use `none` only for gateways you trust with it.
- **Codex workers and worktrees.** Codex's `workspace-write` sandbox allows writes under the worktree and `~/.herdr`, but a commit inside a worktree writes to the main repository's `.git`, which is outside both. Until that is verified and the writable roots are widened, run Codex members with `--no-worktrees` or add `-c 'sandbox_workspace_write.writable_roots=["<repo>/.git"]'` to their role args.
- **Unattended git.** Workers commit in their worktrees with `git add -A && git commit`; with Claude Code that is a shell permission prompt unless the role has auto-approve shell on (Config → role → auto-approve shell), or its args allow `Bash(git:*)`.
- **Deleting a harness** is refused while a role, a template or a live swarm points at it (`relink` switches them). Running agent panes are listed but do not block: they keep their environment until restarted.

## Developing

`node --test` runs the unit tests (CLI logic and commands against a fake `hc`, panel logic).
After editing the mod, `sh install.sh` copies it over and runs `herdr-app check`; Herdr hot-reloads.
`RECIPE.md` is the brief to rebuild it; `docs/superpowers/` holds the design and plan.

## License

Apache-2.0.

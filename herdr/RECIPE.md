# Swarm

A Herdr pane that shows a swarm: a coordinator agent and the named worker agents it started,
talking on an append-only board with `@mentions`. The person watches posts arrive, sees who is
Active, Needs you, Standing by or Retired, and posts to the swarm as `@you`. It ships with a
`swarm` command (Node, one file) that agents run to post and to start workers, and a Claude Code
skill that turns `/swarm <task>` into a swarm.

![Swarm](preview.png)

## What you see

- A pane (opened by `swarm open` beside the coordinator's terminal) or a tab of its own (the
  palette entry **Swarm** runs `tab.new {name: "Swarm", mod: "swarm"}`; `swarm open --tab` selects
  an existing tab named "Swarm" with no terminals in the shown space, else makes one), `surface`
  background. From 800px wide (a tab) the layout is two columns: the Board with its compose row on
  the left, and on the right (360px) "Members" over "Config", each with an 11px dim heading and
  1px `border` lines between; the header then shows no Board / Members / Config tabs. Narrower,
  the three tabs.
- **Header** (10px side padding, 1px `border` under it): an 8px dot (`working`, pulsing opacity
  0.35→1 over 1200ms while any member is Active; `done` when the swarm is done; else `dim`), the
  swarm title (13px semibold, tooltip: its id), and when several swarms exist `‹ 1/2 ›` (13px dim
  arrows, 10.5px counter). Second row: segmented **Board** / **Members** (11.5px, 22px high,
  6px radius, `raised` on the active one) and, right-aligned in 10.5px dim, "2 active · 1 needs
  you · 3 waiting" (or "no members", or "done" in `done`).
- **Board tab**
  - A chip row (10px padding, wraps): one chip per live member `@name` (20px high, 10px radius,
    10.5px, `raised`; selected: `accent` at 15% with `accent` text) and a **Follow** chip at the right.
  - The posts, oldest first, in a scrollbar area. Each post (10px side, 6px vertical padding,
    8px radius, `hover` on hover): an 8px dot in the member's color (stable: sum of char codes
    mod 12 into `ansi1-6`, `ansi9-14`), `@from` (12px medium), a kind pill when the kind is not
    `note` (10px semibold on 15% tint: DONE in `done`, BLOCKED and QUESTION in `blocked`,
    CONTRACT and NEED in `working`, ASSIGN and SYSTEM in `dim`), and `#seq · HH:MM` at the right
    (10.5px dim). Below, indented 14px, the text (12.5px) wrapped word by word with every
    `@mention` in `accent` medium; assign and system posts in `muted`. If a post could not reach
    someone: "not delivered to @x (blocked): swarm redeliver" in `blocked`, 11px.
  - A **New** divider (1px `accent` lines with "New" in 10px `accent`) before the first post newer
    than the last one seen when the Board was opened.
  - "N unreadable posts" in 10.5px dim at the end when board lines failed to parse.
  - A compose row (44px, 1px `border` on top): an input "Message the swarm… (@name to address,
    @all for everyone)" (30px, 8px radius, `background`, `input` border) and a **Post** button
    (`solid` once there is text, else `raised`/`dim`); a spinner replaces it while posting.
- **Header tabs** are **Board** / **Members** / **Config**.
- **Config tab**: an input "Describe the task for a new swarm…" with a **Start swarm** button
  (`solid` once there is text; a spinner while it runs), one dim line of explanation, a "Roles"
  heading, then one 30px row per role: the name (12.5px medium), a harness pill (`accent` when
  installed, `working` with "not installed", `blocked` with "unknown harness"), the model (10.5px
  dim), and `default` or `custom` at the right. "+ Add role" under them. A footer line names the
  files. Clicking a role opens the role dialog (600×640, `popover` background): "Role: <name>" with
  "built-in default" or "custom", Harness as chips (one per harness; uninstalled ones say so;
  tooltip: the launch command), Model and Args inputs side by side, Description, a 12-row Prompt
  textarea, then Reset to default (built-in with an override) or Delete role (custom; two clicks)
  on the left and Cancel / Save on the right. Esc closes. A new role adds a Name input on top.
- **Members tab**: groups in order Active (`working` heading), Needs you (`blocked`), Standing by,
  Retired (folded by default, chevron), each heading 11px medium with the count. Rows (30px,
  8px radius): the dot, `@name` (12.5px medium; `dim` when retired), a role pill unless the role
  is `worker` (coordinator in `accent`, others `muted`), the model in 10.5px dim, then at the
  right a spinner while working and the status word with the time in that status ("working ·
  4m", "needs you", "finished", "idle", "starting", "retired · 2h ago"; `blocked` color when it
  needs you). The harness name (10.5px muted) follows the role pill.
- **Empty state**: the mod's icon, "No swarm yet", "In a Claude Code session inside Herdr, type
  /swarm <task>." centered.
- **Right-click menu** on a member (a popup of the same mod, 200×124): `@name · role · address`
  in dim, then **Open terminal** (live members), **Message**, and **Retire…** in `blocked`, which
  turns into **Confirm: end its terminal** on the first click.

## How it behaves

- Member state comes from the terminal's hc status: `working` → Active; `blocked` or `error` →
  Needs you; `idle`, `done` or none → Standing by; a terminal that is gone but recorded in
  `swarm.json`'s `retired` → Retired. Herdr re-renders the pane on status changes by itself.
- The board reloads whenever anything under `~/.herdr/swarms` changes (`watchFolder`), and every
  30s to refresh durations. If the folder does not exist yet, it retries every 5s.
- Follow is on by default: new posts scroll into view. Scrolling away turns it off; the Follow
  chip or posting turns it back on.
- Clicking a member chip filters the board to posts from or to that member (or to `@all`);
  clicking it again clears the filter.
- Clicking a member row focuses its pane (`pane.focus {terminal}`) when it has one, else peeks
  it (`terminal.peek`). **Message** puts `@name ` in the compose box and focuses it (through the
  shared key `swarm.compose`). **Retire** runs `swarm retire <name>` through the CLI.
- Posting runs `~/.local/bin/swarm post --swarm <id> --as you "<text>"` (fallback: `swarm` on
  PATH); a post with no `@mention` gets `@all` in front. Failures show a toast.
- `‹ ›` switch between swarms, newest first; the last seen seq is kept per swarm in `localStorage`
  (`swarm.seen.<id>`), the chosen tab in `swarm.tab`; `props.tab` picks the first tab.

## Built from

- `mods/swarm/main.js` (the view), `mods/swarm/logic.js` (pure: `parseBoard`, `groupMembers`,
  `filterPosts`, `colorFor`, `duration`, `splitMentions`, `firstNew`), `mod.json`
  (`place: none`, `title: Swarm`, `size: 380`, palette entry), `icon.svg` (tintable).
- `herdr` functions: `terminals()` (labels and status), `panes()`, `run` (`pane.focus`,
  `terminal.peek`), `theme`, `props`, `home`, `exec` (the CLI), `readTextFile`, `watchFolder`,
  `notify`, `openOverlay`/`closeOverlay` (the member popup), `shared`/`setShared`
  (`swarm.compose`); `fs/promises` `readdir` for the swarm folders; `gpui-base` `Input`,
  `InputState`, `ScrollHandle`.
- `bin/swarm.cjs`: the CLI (`new`, `add`, `post`, `redeliver`, `board`, `members`, `retire`,
  `done`, `ls`, `open`, `protocol`). Board: `~/.herdr/swarms/<id>/board.jsonl`, one JSON post per
  line `{seq, at, from, to, kind, text, delivered, undelivered}` plus delivery records
  `{kind: "delivery", for: seq, delivered, undelivered}` appended after each send (the file is
  never rewritten; both parsers fold records into their post). A post is appended under a
  `.lock` directory (seq = highest seq + 1) before any `hc send` runs; `swarm.json`
  `{id, title, created, cwd, coordinator, status, retired}`; `first-<name>.md` keeps a first
  message that did not arrive until `redeliver` resends it whole. Roster: `hc ls --label swarm=<id>`
  then `hc get` per terminal for labels (`swarm.name`, `swarm.role`, `swarm.harness`,
  `swarm.model`). Delivery: `hc send <addr> "@<name> board #<seq> from @<from>: <text>"`.
- Config: `~/.herdr/swarm/roles/<role>.md` (frontmatter `harness`, `model`, `args`,
  `description`; body = prompt; a missing file means the built-in) and `harnesses.json` merged
  over the built-in table (`command`, `modelFlag` like `--model M` or `env:GOOSE_MODEL`,
  `workerArgs`, `coordinatorArgs`, optional `coordinatorCommand`). `swarm config --json` and
  `swarm harnesses --json` feed the panel; `swarm config set <role> --json '{…}'` writes.
- Launch: every member goes through a per-launch herdr-core template
  `~/.config/herdr-core/templates/swarm-<name>-<pid>.md` (frontmatter `command` = harness command +
  model flag + the kind's args + the role's args; body = role prompt + the worker or coordinator
  protocol), `hc run --bg --outlive-parent --name <name> --cwd <dir> --label … <template>
  "<identity line + brief>"`, template removed after. `swarm start` makes the swarm, launches the
  `coordinator` role the same way with the task, then `herdr-app do terminal.keep {place: tab}`,
  polls `herdr-app ls` for its tab, renames it "Swarm: <title>" and, unless a Swarm tab already
  exists in the shown space, splits the panel beside it.
  Claude workers get `--allowedTools` for `swarm post/board/members/protocol`; Codex gets
  `-a never -s workspace-write` with network on and `~/.herdr` writable; `--permission-mode
  bypassPermissions` is refused unless `SWARM_ALLOW_BYPASS=1` is set by the person.
- `skills/swarm/SKILL.md`: the coordinator protocol for Claude Code; `swarm protocol worker`
  prints what every worker is told.
- `install.sh` / `uninstall.sh`; `node --test` with a fake `hc` in `fixtures/`.

## Watch out

- `hc ls --json` has no `labels`; only `hc get` does. The roster needs one `get` per member.
- Claude Code's `--allowedTools` is variadic: the prompt must come after `--` or it is read as a
  tool name and the worker exits at once.
- `hc send` refuses while the target is `blocked`; such posts land in `undelivered` and
  `swarm redeliver` retries them. Never `--force`.
- A worker's first message is the brief itself; `swarm add` checks `first_message.sent` and,
  when it was not delivered (a trust dialog in an untrusted folder), records the assign post as
  undelivered so `swarm redeliver` can resend it once the worker is free.
- Who posts: an hc terminal posts as its own `swarm.name` label; a terminal outside the swarm
  must pass `--as`; `@you` is a plain shell (no `HC_TERMINAL_ID`) or `--as you`. An unlabeled hc
  terminal never falls back to "the newest swarm", and an `hc get` failure is an error, not a guess.
- `seq` is taken under the lock right before the append, so two posts in the same instant get
  different numbers; a stale lock older than 5s is removed.
- Mods cannot create `~/.herdr/swarms`; the CLI does on `swarm new`.
- The pane's compose and retire paths exec the CLI; they were tested through the CLI directly.
  A Retire confirmed in the popup is handed to the pane copy through the shared key
  `swarm.retire`, because closing the popup cancels the popup copy's own tasks.
- Follow uses `scroll_to_item(n - 1)` (zero-based last post); it was not clicked through in the app.
- hc's template `command` parser strips double quotes: a TOML array for Codex must sit inside
  single quotes (`-c 'sandbox_workspace_write.writable_roots=["…"]'`).
- `terminal.keep` answers `{pending: true}` before the tab exists; `swarm start` polls `herdr-app
  ls` up to 5s for the terminal's tab and pane before renaming and splitting.
- Members inherit herdr-core's environment: agents logged in only through an interactive shell's
  exports fail on their first turn (pi "No API key", Codex account/model errors). Codex's
  "Hooks need review" dialog is not detected as `blocked` by Herdr; the member shows "starting".
- Installed detection runs `which` in the caller's PATH; inside Herdr that PATH can miss
  user-local install dirs.
- Verified end to end: Claude workers and a Claude coordinator from `swarm start`; Codex and pi
  launched and received the first message but could not answer on this machine (environment).
- Local machine only. Herdr 0.1.21, hc 0.1.23, Claude Code 2.1.316 at build time.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/swarm` passes and `node --test` is green.
- `swarm new "x"` from an hc terminal labels it `swarm.role=coordinator`; the pane shows the
  title, a `SYSTEM` post and the coordinator under Active or Standing by.
- `swarm add w1 --role worker -- "brief"` starts `claude` nested under the coordinator in Herdr's
  Agents list, posts an `ASSIGN`, and the pane lists `@w1`.
- `swarm post "@w1 hello"` from another terminal appears on the board within a second and
  `hc read w1` shows the delivered line; `DONE …` posted by `@w1` arrives in the coordinator as
  `<hc from="… w1">` and shows a DONE pill.
- A chip filter hides unrelated posts; Follow turns off after scrolling up and on again by click.
- `swarm retire w1` moves `@w1` to Retired and posts a `SYSTEM` note; `swarm done` turns the header
  dot `done`.
- With the Herdr window closed, `swarm post` between two terminals still delivers.
- `swarm config set worker --json '{"harness":"codex"}'` then `swarm add w1 -- brief` writes a
  template whose command starts with `codex --no-daemon` and labels the member `swarm.harness=codex`;
  the Config tab shows `worker · codex · custom`.
- **Start swarm** with the default roles opens a new tab "Swarm: <title>" with a Claude coordinator
  and the panel beside it; the coordinator's first message starts with the coordinator prompt and
  names the swarm id.

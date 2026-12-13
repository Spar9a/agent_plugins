# Swarm

A Herdr pane that shows a swarm: a coordinator agent and the named worker agents it started,
talking on an append-only board with `@mentions`. The person watches posts arrive, sees who is
Active, Needs you, Standing by or Retired, and posts to the swarm as `@you`. It ships with a
`swarm` command (Node, one file) that agents run to post and to start workers, and a Claude Code
skill that turns `/swarm <task>` into a swarm.

![Swarm](preview.png)

## What you see

- A pane (opened by `swarm open` beside the coordinator's terminal, `tab.new {mod: "swarm"}`,
  or the palette entry **Swarm board** via `mod.open`), `surface` background.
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
- **Members tab**: groups in order Active (`working` heading), Needs you (`blocked`), Standing by,
  Retired (folded by default, chevron), each heading 11px medium with the count. Rows (30px,
  8px radius): the dot, `@name` (12.5px medium; `dim` when retired), a role pill unless the role
  is `worker` (coordinator in `accent`, others `muted`), the model in 10.5px dim, then at the
  right a spinner while working and the status word with the time in that status ("working ·
  4m", "needs you", "finished", "idle", "starting", "retired · 2h ago"; `blocked` color when it
  needs you).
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
  line `{seq, at, from, to, kind, text, delivered, undelivered}`; `swarm.json`
  `{id, title, created, cwd, coordinator, status, retired}`. Roster: `hc ls --label swarm=<id>`
  then `hc get` per terminal for labels (`swarm.name`, `swarm.role`, `swarm.model`). Delivery:
  `hc send <addr> "@<name> board #<seq> from @<from>: <text>"`. Workers:
  `hc run --bg --outlive-parent --name <name> --cwd <dir> --label … -- claude [--model M]
  [--permission-mode M] --allowedTools "Bash(swarm:*)" -- "<worker protocol + brief>"`.
- `skills/swarm/SKILL.md`: the coordinator protocol for Claude Code; `swarm protocol worker`
  prints what every worker is told.
- `install.sh` / `uninstall.sh`; `node --test` with a fake `hc` in `fixtures/`.

## Watch out

- `hc ls --json` has no `labels`; only `hc get` does. The roster needs one `get` per member.
- Claude Code's `--allowedTools` is variadic: the prompt must come after `--` or it is read as a
  tool name and the worker exits at once.
- `hc send` refuses while the target is `blocked`; such posts land in `undelivered` and
  `swarm redeliver` retries them. Never `--force`.
- A worker's first message is the brief itself; `swarm add` checks `first_message.sent` and
  warns when it was not delivered (a trust dialog in an untrusted folder).
- `seq` is the line count plus one at append time; two simultaneous posts can collide. The pane
  sorts by `at` then `seq`.
- Mods cannot create `~/.herdr/swarms`; the CLI does on `swarm new`.
- The pane's compose and retire paths exec the CLI; they were tested through the CLI directly.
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

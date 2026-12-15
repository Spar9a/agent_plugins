# Swarm

A Herdr pane that shows a swarm: a coordinator agent and the named worker agents it started,
talking on an append-only board with `@mentions`. The person watches posts arrive, sees who is
Active, Needs you, Standing by or Retired, and posts to the swarm as `@you`. It ships with a
`swarm` command (Node, one file) that agents run to post and to start workers, and a Claude Code
skill that turns `/swarm <task>` into a swarm.

![Swarm](preview.png)

## What you see

The 2026-12-13 console pass follows the mockup's Herdr-app pages (running swarm, config, new swarm);
the TUI pages were left out. Where the mockup shows dollars, the panel shows "—".

- A pane (opened by `swarm open` beside the coordinator's terminal) or a tab of its own (the
  palette entry **Swarm** runs `tab.new {name: "Swarm", mod: "swarm"}`; `swarm open --tab` selects
  an existing tab named "Swarm" with no terminals in the shown space, else makes one), `surface`
  background. From 800px wide (a tab) the layout is two columns: the Board with its compose row on
  the left, and on the right (360px) "Members" over "Config", each with an 11px dim heading and
  1px `border` lines between; the header then shows no Board / Members / Config tabs. Narrower,
  the three tabs.
- **Header** (12px side padding, 1px `border` under it): the title (14px semibold) with a chevron
  that opens a popup listing every swarm (status dot, title, "running · 3 members"; pick to switch),
  a status pill (`running` in `working` with a pulsing dot while anyone works, `paused` / `stopped`
  / `failed` in `blocked`, `done` in `done`; "· 18m" since start, or since it finished), "N members
  · —", then at the right `‹ i/n ›`, **Pause** / **Resume** (small plain button), **Stop swarm**
  (danger; a second click confirms) and, in a wide pane, **+ New**. Under it the objective (12px
  muted, one line). Narrow panes add a strip: **Board** / **Members N** / **Config** / **Swarms**
  and a "+ New" link.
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
- **Config**: "Roles" with "+ Add role"; one 32px row per role (chevron, name, harness pill
  (`accent` installed, `working` not installed, `blocked` unknown), model tag, "×count · default|custom")
  that expands in place into the editor: Name (new roles), Members (count), Reports to (chips:
  coordinator and the other roles), Harness chips, Model and Args, Description, Role prompt
  textarea with the variable list, "auto-approve edits" / "auto-approve shell" checkboxes, Reset
  to default or Delete role, Cancel, Save. One expanded at a time. Then "Templates": one row per
  template (name, roster as "worker ×2 · verifier ×1", default|custom) that expands to − n +
  per role, "add role:" chips for roles not in it, and Delete for custom ones; "+ New template".
- **Approval cards** at the end of the board, one per member whose status is `blocked` or `error`
  (not stored on the board): amber border, dot, `@name`, a NEEDS APPROVAL (or ERROR) pill, the
  member's current task line or "waiting for your answer in its terminal", then **Approve**
  (accent) / **Deny** / "Open pane". The chip reads "Following" while Follow is on.
- **Right column** (wide) tabs **Members N** / **Config** / **Swarms** with **+ Add member** at the
  right (a dialog: name, model override, role chips, harness override chips, brief textarea, Add).
- **Member cards** (two lines, 8px radius, `raised` when selected): dot, `@name`, role pill unless
  worker, harness and model tags, status word at the right (`working` green with a spinner,
  `blocked`/`error` in `blocked`, `idle` dim, `finished` dim); second line the current task
  (hc `status.msg`) · "—". Clicking selects it and shows **Open pane** / **Message** / **Restart**
  / **Remove** (second click confirms). Groups Active / Needs you / Standing by, and a folded
  Retired.
- **Swarms**: "Active N" with **+ New** at the right; one card per live or paused swarm (dot, title,
  "running · 18m", "folder · N members · k blocked"; selected: **Open board** / **Pause** or
  **Resume** / **Stop**); "Finished N" with **Clear finished** (✓ `done`, ■ `blocked` for stopped
  and failed); a footer "Board history in ~/.herdr/swarms/".
- **New swarm** (the main area, also when no swarm exists): "New swarm" with a Cancel link when a
  swarm is shown, one line of explanation, Task textarea, Folder input (prefilled with the last
  focused terminal's folder), Template chips, a Roster box (coordinator "always 1", then one row per
  role with harness and model tags and − n + buttons; an empty roster says the coordinator works
  alone), "Edit roles in Config", an "open in its own tab" checkbox, "N members" and **Start swarm**.
- **Members tab** (narrow): groups in order Active (`working` heading), Needs you (`blocked`), Standing by,
  Retired (folded by default, chevron), each heading 11px medium with the count. Rows (30px,
  8px radius): the dot, `@name` (12.5px medium; `dim` when retired), a role pill unless the role
  is `worker` (coordinator in `accent`, others `muted`), the model in 10.5px dim, then at the
  right a spinner while working and the status word with the time in that status ("working ·
  4m", "needs you", "finished", "idle", "starting", "retired · 2h ago"; `blocked` color when it
  needs you). The harness name (10.5px muted) follows the role pill.
- **Empty state**: the mod's icon, "No swarm yet", "In a Claude Code session inside Herdr, type
  /swarm <task>." centered.
- **Sidebar row** (`props.view: "sidebar"`, a 36px block above the sidebar footer in the personal
  layout): the Swarm icon, "Swarm", "N active" or "no swarm", and a `blocked` pill "k blocked" or
  "n working" in `working`; click opens the Swarm tab.
- **Toast** when a member turns blocked: "@name needs approval", the swarm title and task; clicking
  it focuses or peeks the member's terminal.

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
- `bin/swarm.cjs`: the CLI (`new`, `start`, `add`, `post`, `redeliver`, `board`, `members`,
  `retire`/`remove`, `restart`, `approve`/`deny`, `pause`/`resume`, `stop`, `done`, `archive`, `ls`,
  `open`, `config`, `templates`, `harnesses`, `layout`, `protocol`). `swarm.json` also holds
  `objective`, `template`, `roster`, `members` (role, harness, model, args, brief, cwd, reports_to,
  address) and `archived`; statuses `live | paused | stopped | done | failed`. Templates:
  `~/.herdr/swarm/templates/<name>.json` `{description, roster:[{role,count}]}`. Role frontmatter
  also carries `count`, `reports_to`, `auto_approve_edits`, `auto_approve_shell`; prompts take
  `{name} {objective} {coordinator} {swarm} {title}`. Approve/Deny press the harness's keys
  (`approveKeys`/`denyKeys`); `pause` holds deliveries (posts get all recipients in `undelivered`)
  and interrupts working non-coordinator members; `resume` redelivers. Board: `~/.herdr/swarms/<id>/board.jsonl`, one JSON post per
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

## Graph and the plan editor

Two canvases share one renderer (`graphLayout`, `elbow`, `connector`, `planToGraph` in `logic.js`). **Graph** (main view toggle Board | Graph, or the Graph tab when narrow): a `div().relative()` filled with absolutely positioned cards (`NODE_W` 236 × `NODE_H` 92, scaled by zoom), elbow connectors for the reports tree (a div with `border_l` + `border_b` + `rounded_bl`), and L-shaped connectors with a small label pill for verifies (done color) and merges (working color) links; same-column links loop out on the right. Drag: `on_mouse_down` on a card stores the drag, the root's `on_window_mouse_move` / `on_window_mouse_up` move and release it; a press on empty canvas pans; `on_scroll_wheel` pans; `on_pinch` zooms; positions, pan and zoom persist in `localStorage` under `swarm.graph.<id>`. Nodes come from `swarm plan --json` merged with live terminals; planned members render at 55 % opacity. Bottom-left strip: running · needs input · standing by · retired; bottom-right: − 100% + ⤢.

**New swarm** replaces the roster list with the same canvas at 480 px: `add:` chips per role (`withNode`), a × on each card (`withoutNode`), and a settings panel under the canvas for the selected card: name (Enter renames, `setMember`), role chips, harness chips (role default, built-in, virtual), model, goal, and Reports to / Verified by / Merged by chips (`setReports`, `toggleEdge`). Template chips load `template.plan` or `planFromRosterLite(roster)`; **Save as template** writes `templates set <name> --json {plan}`; Start swarm sends `--plan <json>` (and `--template solo` when the canvas is empty).

## Branches (worktrees)

For swarms whose `swarm.json` has `git.worktrees`, the console asks `swarm branches --json` on every reload. Member cards get a third line in the branch's color: `w1 ↑2 ↓0 · not merged`, `· merged`, `· uncommitted changes`, or `· branch missing`, and a **Merge** action while the branch has unmerged commits. Under the member groups an "Integration" box shows `integration · N commits ahead of main`, the PR link once `finish` opened one (click runs `open <url>`), **Open all panes** (`swarm open-all`) and **Finish → PR** (confirm; `--force` when branches are unmerged, the label says so). The New swarm form has a "git worktree per member" checkbox that passes `--no-worktrees` when off.

## Harnesses mod (`mods/harnesses/`)

A second tab, opened with `tab.new {name: "Harnesses", mod: "harnesses"}` (palette entry, Swarm's "Manage harnesses ↗" links, a global key). Left column 300 px: "Harnesses / Shared by Swarm and any agent you start", a Built-in list (claude, codex, pi, opencode, cursor-agent, goose with installed / not found pills from `herdr-harness list --json`), a Virtual list (name, `<base> → <host>`, "N links" or "unused", a pill "never tested" / "failing" / "error"), and "+ New virtual harness". Right: the editor — Name; Based on harness segmented chips (claude, codex; opencode and pi shown as "soon" and not selectable); Base API URL with "sets ANTHROPIC_BASE_URL" under it; API key source chips (env variable / keychain item / none) with the variable or item field and "sets ANTHROPIC_AUTH_TOKEN · never written to config"; Main model with "↻ fetch models" (chips of the endpoint's ids appear under both model fields); Fast model; Extra environment table (variable, value, ×, + Add variable); Command (read-only preview from `herdr-harness preview --json`, debounced 300 ms); Linked to box (`herdr-harness links --json`: roles, templates, swarms, agent panes, each with Open ↗, "outdated" pills and a Restart members button); footer Test connection (+ result "✓ 200 OK · 21 ms · model"), Open agent pane with it (`terminal.open {argv: ["herdr-harness","exec",name], place: "tab"}`), Save (`herdr-harness set`, or `rename` + `set` when the name changed). Header: Duplicate, Delete (confirm; when the CLI refuses because of links, a red box lists them with "Switch them to:" chips → `relink` then `rm`). After every write `setShared("harnesses.rev", Date.now())` so the Swarm mod reloads its config. The mod never reads a key: `test`, `models` and `exec` resolve it inside the CLI.

The Swarm mod's additions: Harness chips in the role editor (built-in, then virtual, then "template default"; a red "missing" pill when the role names a harness that no longer exists), a "default harness:" chip row inside each expanded template, "Harness for this swarm" in New swarm (per role | all on <virtual>) which passes `--harness-all`, and "Manage harnesses ↗" links.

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
- The approval card was not seen with a real blocked member on the build machine (its Claude
  permissions allowed every command tried); its data comes from `approvalCards` (unit-tested) and
  the hc status word.
- `this.input` (the compose state) shadowed a helper named `input`; helpers are `textInput`.
- The coordinator's tab opens in the space the window shows, whatever `--cwd` says
  (`terminal.keep` has no space argument).
- The sidebar row keeps its own swarm list (it reads and watches `~/.herdr/swarms` itself); the
  switcher popup reads the shared `swarm.list` the pane publishes, since it is always opened from one.
- `swarm stop` ends a coordinator only when `swarm start` launched it (`coordinator_launched`); a
  coordinator that is the person's own session (`swarm new`) just loses its swarm labels.
- `swarm pause` records whom it interrupted; `swarm resume` tells them to continue.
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

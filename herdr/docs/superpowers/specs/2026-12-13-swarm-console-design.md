# Swarm console: the mockup's Herdr-app pages, phases 1 and 2

Date: 2026-12-13. Status: approved in conversation ("skip the TUI, the shipped mod is approved way of
implementation"). Source: the four Herdr-app pages of `herdr — Swarm management plugin.html`
(running swarm, swarm config, new swarm, Harnesses tab). The TUI pages are out. Local branch
`feat/roles`, no push until reviewed.

## Scope of this round

Phase 1 (parity with the running-swarm, new-swarm and swarms pages) and phase 2 (templates, role
fields, pause/resume), plus the sidebar entry through the person's cloned layout. Out of this
round: worktrees per member, Merge branches, Open all panes, virtual harnesses and the Harnesses
tab, spend and budget (shown as "—" where the mockup shows dollars).

## Data (CLI owns it)

- `swarm.json` gains: `objective` (the task text), `template`, `roster` (`[{role, count}]`),
  `status` ∈ `live | paused | stopped | done | failed`, `members: { [name]: { role, harness, model,
  args, brief, cwd, reports_to, address, started } }` (written by `add`/`start`; `restart` reads it),
  `archived: true` after Clear finished.
- Templates: `~/.herdr/swarm/templates/<name>.json` = `{ description, roster: [{role, count}] }`.
  Built-ins: `feature-team` (worker×2, verifier×1, monitor×1), `pair` (worker×1, verifier×1),
  `solo` (no members: the coordinator works alone). The coordinator is always one and is not in a roster.
- Role fields (frontmatter): `count` (default members in a roster, default 1), `reports_to`
  (default `coordinator`), `auto_approve_edits`, `auto_approve_shell` (`true|false`, default false).
  Prompt variables substituted at launch: `{name}`, `{objective}`, `{coordinator}`, `{swarm}`, `{title}`.
- Harness table gains `autoEditsArgs`, `autoShellArgs`, `approveKeys`, `denyKeys`:
  claude: `--permission-mode acceptEdits`, `--allowedTools "Bash(*)"`, `enter`, `esc`;
  codex: (sandbox already auto-edits) "", `-a never` (already default), `y`, `n`;
  pi: "", "", `y`, `n`; opencode: "", "", `enter`, `esc`; cursor-agent: "", `-f`, `y`, `n`; goose: "", "", `y`, `n`.
  The bypass gate is unchanged: `auto_approve_shell` for claude is `Bash(*)`, not bypassPermissions.

## CLI additions

- `swarm stop`: `hc kill` + `hc rm` every live member except the coordinator, then the coordinator;
  status `stopped`; system post. `swarm pause`: status `paused`, `hc interrupt` every working member,
  system post; while paused `post` appends with all recipients in `undelivered` and sends nothing.
  `swarm resume`: status `live`, then redeliver. `swarm restart <name>`: kill+rm, launch again from
  `members[name]` (same role, harness, model, args, brief, cwd), new address recorded, system post.
  `swarm remove <name>`: alias of retire. `swarm approve <name>` / `swarm deny <name>`: only when the
  member is `blocked`; `hc keys <addr> <keys…>` from the harness table; system post "@you approved
  @name". `swarm templates [--json] | set <name> --json | rm <name>`. `swarm start … --template T
  --roster "worker=2,verifier=1" [--no-tab]`: the coordinator's first message ends with a Roster
  section ("Start these members with swarm add, naming them <role>-1, <role>-2…: …"); `--roster`
  overrides the template's. `swarm ls --json`: id, title, objective, status, created, finished,
  cwd, template, members count, archived. `swarm archive <id>|--finished`: marks finished swarms
  archived (hidden from the panel; files stay). `swarm new` records `objective` = title.
- `swarm members --json` gains `task` (hc `status.msg`), `reports_to`, `brief` presence.
- Coordinator protocol: when the first message has a Roster section, start exactly those members
  (names `<role>-1`…), each with a real brief, before posting the plan.

## Panel (mod)

Wide (≥800px, the Swarm tab) and narrow (beside a terminal) share pieces; narrow keeps the tab strip.

- **Header**: title with ⌄ (click: a popup listing swarms, newest first, with status dots; pick to
  switch), status pill (`running` green / `paused` yellow / `stopped` red / `done` blue / `failed` red,
  "· 18m" since created, or since finished), "N members · —", the objective line (12.5px muted,
  truncated to two lines). Right: ‹ i/n ›, **Pause** / **Resume**, **Stop swarm** (second click
  confirms; `blocked` color), **+ New** when wide.
- **Board**: as today, plus for every member whose hc status is `blocked` an approval card at the
  end (not stored): amber border, "@name  NEEDS APPROVAL", the member's `status.msg` or "waiting for
  your answer in its terminal", buttons **Approve** (solid accent) / **Deny** / **Open pane**. Approve
  and Deny run `swarm approve|deny <name>`; the card disappears when the member leaves `blocked`.
  The Follow chip reads "Following" when on.
- **Right column** (wide) / tabs (narrow): **Members N** | **Config** | **Swarms**, and **+ Add member**
  at the right. Member card (two lines): dot, `@name`, harness pill, model pill, status word at the
  right (`working` green, `blocked` amber, `idle` dim, `finished` dim); second line: current task
  (`status.msg`, truncated) · "—". Clicking a card selects it and shows **Open pane** / **Message** /
  **Restart** / **Remove** (Remove confirms). Retired members under a folded "Retired" group.
- **Add member** dialog: name, role (chips from config), harness/model overrides (optional), brief
  textarea, **Add** → `swarm add`.
- **Config** (inline, as the mockup): "Roles" with "+ Add role"; each role a row (name, harness pill,
  model pill, `×count · default|custom`) that expands in place into the editor: Name (new roles),
  Members (count), Reports to (chips of roles), Harness (chips), Model, Role prompt (textarea; a
  line listing the variables), checkboxes auto-approve edits / auto-approve shell, Save, Reset to
  default / Delete. One expanded at a time. Below: **Templates**: each template with its roster as
  `worker ×2 · verifier ×1`; edit counts with − + ; "+ New template"; Delete for custom ones.
- **Swarms**: Active (live, paused): title, "Nm · —", "cwd basename · N members · k blocked",
  **Open** (switch the panel to it) / **Pause**|**Resume** / **Stop**. Finished (done ✓ blue,
  stopped ■ red, failed ■ red): title, cwd, when; "Clear finished" → `swarm archive --finished`.
  **+ New** switches the main area to the New swarm form.
- **New swarm** (main area; also the view when no swarm exists): "New swarm" heading and one line,
  Task textarea, Folder (Input, prefilled with the last focused terminal's folder), Template chips,
  Roster rows from the template (dot, role, harness pill, model pill, − n +), checkbox "open in its
  own tab" (default on), **Start swarm** → `swarm start <task> --cwd <folder> --template <t>
  --roster <…>`; then the panel shows the new swarm's board.
- **Toasts**: when a member turns `blocked`, `notify({ title: "@name needs approval", body: swarm
  title · task, action: pane.focus/terminal.peek })`, once per transition.
- **Sidebar entry**: `props.view === "sidebar"`: one row "⬡ Swarm · N active · M blocked" (blocked
  in `blocked` color); click → `swarm open --tab` through the CLI. `install.sh` adds a 36px block
  `{ "id": "swarm-bar", "content": { "mod": "swarm", "props": { "view": "sidebar" } } }` above the
  footer row of the person's active personal layout (one with `cloned_from`); if the active layout
  is shipped, it clones `main` as `main-swarm` first and switches to it. Idempotent.

## Done when

- Tests green; `herdr-app check` passes.
- A Claude swarm started from the New swarm form with `feature-team` shows a coordinator that
  starts worker-1, worker-2, verifier-1, monitor-1 with briefs; the header shows running · members;
  a blocked member shows an approval card and a toast; Approve lets it continue; Pause interrupts
  working members and holds posts; Resume delivers them; Stop ends all members; the Swarms tab
  lists it under Finished; the sidebar row counts match.

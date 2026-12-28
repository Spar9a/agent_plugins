# agent_plugins

Master copy of my agent skills, agents and Claude Code plugins. Clone it to
`~/git-reps/agent_plugins` and point `sources.skills` and `sources.agents` in
`~/.config/skillshare/config.yaml` at its `skills/` and `agents/` folders;
Skillshare then syncs them into the AI tools on that machine.

- `skills/`  - Skillshare skills source (`skillshare sync`)
  - `grilling`, `grill-me`, `to-spec`, `to-questionnaire`, `setup-matt-pocock-skills` and
    `spec-review` - installed from [mattpocock/skills](https://github.com/mattpocock/skills). MIT,
    see `licenses/mattpocock-skills-LICENSE`. `spec-review` is upstream's `code-review` with another
    name, because Claude Code has its own `/code-review`; update it with
    `skillshare update spec-review --merge -g`, which keeps the name
- `agents/`  - Skillshare agents source (`skillshare sync agents`)
- `plugins/` - Claude Code plugins installed through Skillshare; after an edit run
  `skillshare plugin update <name> -g` and restart Claude Code
  - `pstack` - our fork of Lauren Tan's pstack; see `plugins/pstack/UPSTREAM.md`
  - `continual-learning` - Claude Code port of Cursor's continual-learning; see its `README.md`
  - `avanzel` - uses the Avanzel library as Claude Code's memory, separately from continual-learning; see its `README.md`
- `herdr/`   - Swarm, Usage and Harnesses mods for the Herdr app, with their CLIs and the
  `/swarm` and `/council` skills; install with `sh herdr/install.sh`. Apache-2.0, see `herdr/LICENSE`.
  The skills live only here, not in `skills/`, because they need the `swarm` CLI
- `hooks/`   - agent hooks installed through Skillshare; after an edit run the `add` line again with
  `--replace`, then sync
  - `thermo-review-on-pr.yaml` - when Claude Code opens a PR with `gh pr create`, it runs the
    thermo-nuclear review on it and reports the findings in the chat
  - `clickhouse-sql-check.yaml` - when Claude Code changes a `.sql` file, it checks ClickHouse SQL
    with the `altinity-expert-clickhouse-*` skills in `skills/`, installed from
    [Altinity/altinity-skills](https://github.com/Altinity/altinity-skills/tree/main/altinity-expert-clickhouse)

```bash
skillshare hooks add thermo-review-on-pr --file ~/git-reps/agent_plugins/hooks/thermo-review-on-pr.yaml -g
skillshare hooks add clickhouse-sql-check --file ~/git-reps/agent_plugins/hooks/clickhouse-sql-check.yaml -g
skillshare hooks sync -g
```

GitHub carries changes between machines: `skillshare push -m "..."` to publish,
`skillshare pull` to fetch and sync.

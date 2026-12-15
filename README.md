# agent_plugins

Master copy of my agent skills, agents and Claude Code plugins. Clone it to
`~/git-reps/agent_plugins` and point `sources.skills` and `sources.agents` in
`~/.config/skillshare/config.yaml` at its `skills/` and `agents/` folders;
Skillshare then syncs them into the AI tools on that machine.

- `skills/`  - Skillshare skills source (`skillshare sync`)
- `agents/`  - Skillshare agents source (`skillshare sync agents`)
- `plugins/` - Claude Code plugins installed through Skillshare; after an edit run
  `skillshare plugin update <name> -g` and restart Claude Code
  - `pstack` - our fork of Lauren Tan's pstack; see `plugins/pstack/UPSTREAM.md`
  - `continual-learning` - Claude Code port of Cursor's continual-learning; see its `README.md`
  - `avanzel` - uses the Avanzel library as Claude Code's memory, separately from continual-learning; see its `README.md`

GitHub carries changes between machines: `skillshare push -m "..."` to publish,
`skillshare pull` to fetch and sync.

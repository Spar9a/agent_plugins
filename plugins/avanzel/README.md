# Avanzel for Claude Code

Uses the [Avanzel](https://github.com/Spar9a/avanzel) library as Claude Code's memory.

- **Before** (`SessionStart` hook): tells Claude to read the library overview and the project's context before it works.
- **After** (`Stop` hook): after 10 turns and at least 120 minutes since the last run in the project, has the `avanzel:library-updater` subagent save what the sessions missed, at most 5 notes a run. The first run reads only the current session.
- **By hand:** `/avanzel:save` reads the project's 5 newest sessions.

Where no MCP server named `avanzel` is set up in Claude Code, both hooks do nothing. Connect it in Avanzel under Settings → Agents; this plugin doesn't add the server, so it never appears twice.

## With continual-learning

The two plugins are independent and can run together. `continual-learning` writes only the project's `AGENTS.md` or `CLAUDE.md`, which other developers read. This one writes only to the library and never edits a project file. Each keeps its own state.

## Install

`skillshare plugin add <this folder> --target claude -g`; after edits, `skillshare plugin update avanzel -g`. Needs `bun` on PATH.

`AVANZEL_PLUGIN_MIN_TURNS` and `AVANZEL_PLUGIN_MIN_MINUTES` change the cadence.

The `Stop` hook's cadence is based on [cursor/plugins continual-learning](https://github.com/cursor/plugins/tree/main/continual-learning) (MIT, see `LICENSE`).

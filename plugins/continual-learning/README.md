# Continual Learning (Claude Code port)

Port of [cursor/plugins continual-learning](https://github.com/cursor/plugins/tree/main/continual-learning) (v1.0.0, commit `0a7e681`, Eric Zakariasson, MIT) to Claude Code. Kept in `Spar9a/agent_plugins` and installed with Skillshare: `skillshare plugin add <this folder> --target claude -g`; after edits, `skillshare plugin update continual-learning -g`.

It keeps the project's memory file up to date from Claude Code transcripts:

- A `Stop` hook counts your turns and, when the cadence is reached, asks Claude to run the updater.
- The `continual-learning` skill (`/continual-learning:continual-learning`) runs it by hand.
- The `continual-learning:agents-memory-updater` subagent mines new or changed transcripts in `~/.claude/projects/<slug>/` and updates `## Learned User Preferences` and `## Learned Workspace Facts`.

## What changed from upstream

| Upstream (Cursor) | This port |
| --- | --- |
| `stop` hook input `status`, `loop_count`, `generation_id` | `Stop` input `stop_hook_active`: a stop caused by the hook's own continuation is not a turn. No generation de-duplication. |
| Output `{"followup_message": ...}` | Output `{"decision": "block", "reason": ...}`, which makes Claude continue with the message. |
| State in the repo at `.cursor/hooks/state/` | State in `${CLAUDE_PLUGIN_DATA}/<slug>/state.json` and `index.json`, so the repo only sees the memory file change. |
| The subagent reads and refreshes the transcript index | The hook refreshes the index when it fires and passes the new or changed transcripts to the subagent, because Claude Code asks before an agent writes under `~/.claude`. A manual run mines the 5 newest transcripts. |
| Transcripts in `~/.cursor/projects/<slug>/agent-transcripts/` | `~/.claude/projects/<slug>/*.jsonl` |
| Always `AGENTS.md` | The file Claude Code loads: `AGENTS.md` when `CLAUDE.md` imports `@AGENTS.md` or there is no `CLAUDE.md`, else `CLAUDE.md`. Other content in it is left untouched. |

## Trigger cadence

Default: at least 10 completed turns, at least 120 minutes since the last run, and the transcript changed since then. The first eligible stop in a project triggers once 10 turns are reached.

Env overrides, same as upstream: `CONTINUAL_LEARNING_MIN_TURNS`, `CONTINUAL_LEARNING_MIN_MINUTES`, `CONTINUAL_LEARNING_TRIAL_MODE`, `CONTINUAL_LEARNING_TRIAL_MIN_TURNS` (default 3), `CONTINUAL_LEARNING_TRIAL_MIN_MINUTES` (default 15), `CONTINUAL_LEARNING_TRIAL_DURATION_MINUTES` (default 1440), and the legacy `CONTINUOUS_LEARNING_*` names.

Needs `bun` on PATH.

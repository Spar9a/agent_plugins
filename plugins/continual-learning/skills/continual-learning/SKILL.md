---
name: continual-learning
description: Orchestrate continual learning by delegating transcript mining and memory-file (AGENTS.md or CLAUDE.md) updates to `agents-memory-updater`.
disable-model-invocation: true
---

# Continual Learning

Keep the project's memory file current by delegating the memory update flow to one subagent.

## Trigger

Use when the user asks to mine prior chats, maintain `AGENTS.md`/`CLAUDE.md` learned sections, or run the continual-learning loop.

## Workflow

1. Spawn the `continual-learning:agents-memory-updater` subagent with the Agent tool. Pass the project folder; with no transcript list it mines the 5 newest transcripts of this project.
2. Return the updater result.

## Guardrails

- Keep the parent skill orchestration-only.
- Do not mine transcripts or edit files in the parent flow.
- Do not bypass the subagent.

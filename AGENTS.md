## Learned User Preferences

- Code should explain itself; keep a comment only where the code is hard to understand or something tricky happens.
- Share the agent stack (skills, agents, plugins, hooks) through Skillshare rather than per-repo config files.
- Review tooling must earn trust before it is automated: findings need verifiable evidence, and nothing is posted to GitHub automatically yet.
- Prefer review triggers at PR open over hooks that run on every commit or push.

## Learned Workspace Facts

- This repo is the Skillshare source for the agent stack: `skills/`, `agents/`, `plugins/` (pstack fork, continual-learning, avanzel) and `hooks/`; `README.md` has the install and sync commands.
- The repo is public on GitHub (`Spar9a/agent_plugins`), so work org names and machine-specific lists stay out of it.
- `hooks/thermo-review-on-pr.yaml` runs the thermo-nuclear review when Claude Code opens a PR with `gh pr create`; it replaced an earlier pre-push unslop git hook, which was dropped.
- `skills/pr-review/` is the manual PR review skill (`/pr-review <PR URL>`): per-lens finder subagents, a script anchor check, a verifier subagent, then an HTML heatmap report and draft comments under `~/.local/state/pr-review/`.
- The pr-review rubric lives in `skills/pr-review/categories.json` (categories with a lens and a fixed heat 1-3); tune the review there.
- A global `core.hooksPath` breaks `lefthook install`; Skillshare git hooks use config-based hooks instead, which need Git 2.54+.
- `~/.local/bin/git` links to Homebrew Git 2.55 because Apple Git 2.50 silently skips config-based hooks; tools calling `/usr/bin/git` directly also skip them.
- pstack's `unslop` skill covers prose only and `no-comments` covers comments only; neither is a general code-slop cleaner.

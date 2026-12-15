# pstack: our fork

This plugin is ours. We change it freely; upstream does not update it.

- **Based on:** Lauren Tan's (poteto) pstack v0.15.51, from
  https://github.com/cursor/plugins/tree/0a7e681e52d45436846fd182ca728e7d5b5f7435/harness/pstack/claude-code
  (copied 2026-12-15). `LICENSE` (MIT) is upstream's and must stay.
- **Version scheme:** `<upstream version>-spar9a.<n>`. Raise `n` in
  `.claude-plugin/plugin.json` with each change of ours.
- **Plugin name stays `pstack`**, so skills and agents keep the `pstack:` prefix and
  `~/.claude/rules/pstack-models.md` still applies.
- **Install after a change:** `skillshare plugin update pstack -g`, then restart Claude Code.
- **Take an upstream change on purpose:** diff a newer
  `cursor/plugins` `harness/pstack/claude-code` against this folder and port what we want.

## Our changes

- 0.15.51-spar9a.1 (2026-12-15): manifest names us as owner and this repo as home. No
  behaviour change.

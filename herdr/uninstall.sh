#!/bin/sh
# Removes what install.sh put in place. Board files under ~/.herdr/swarms and your config under ~/.herdr/swarm are kept.
set -eu
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
for f in "$herdr_home"/layouts/*.json; do
  [ -f "$f" ] || continue
  if [ -x "$HOME/.local/bin/swarm" ]; then "$HOME/.local/bin/swarm" layout rm-sidebar --layout "$f" 2>/dev/null | grep -v "no Swarm row\|shipped\|no \"sidebar\"" || true; fi
done
rm -rf "$herdr_home/mods/swarm" "$herdr_home/mods/usage" "$claude_home/skills/swarm" "$HOME/.local/share/herdr-usage"
rm -f "$HOME/.local/bin/swarm" "$HOME/.local/bin/herdr-usage"
echo "Removed the Swarm and Usage mods, their CLIs and the /swarm skill. Boards stay in ~/.herdr/swarms, config in ~/.herdr/swarm."

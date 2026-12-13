#!/bin/sh
# Removes what install.sh put in place. Boards under ~/.herdr/swarms and usage state under ~/.herdr/usage are kept.
set -eu
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
rm -rf "$herdr_home/mods/swarm" "$herdr_home/mods/usage" "$claude_home/skills/swarm"
rm -f "$HOME/.local/bin/swarm" "$HOME/.local/bin/herdr-usage"
rm -rf "$HOME/.local/share/herdr-usage"
echo "Removed the Swarm and Usage mods, their CLIs and the /swarm skill. Boards stay in ~/.herdr/swarms, usage caches in ~/.herdr/usage."

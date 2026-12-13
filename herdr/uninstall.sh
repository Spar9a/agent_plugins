#!/bin/sh
# Removes what install.sh put in place. Board files under ~/.herdr/swarms are kept.
set -eu
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
rm -rf "$herdr_home/mods/swarm" "$claude_home/skills/swarm"
rm -f "$HOME/.local/bin/swarm"
echo "Removed the Swarm mod, the swarm CLI and the /swarm skill. Boards stay in ~/.herdr/swarms."

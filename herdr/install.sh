#!/bin/sh
# Installs the Swarm mod into Herdr, the swarm CLI into ~/.local/bin and the /swarm skill into Claude Code.
set -eu
root="$(cd "$(dirname "$0")" && pwd)"
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
mkdir -p "$herdr_home/mods/swarm" "$HOME/.local/bin" "$claude_home/skills/swarm"
cp "$root/mods/swarm/main.js" "$root/mods/swarm/logic.js" "$root/mods/swarm/mod.json" "$root/mods/swarm/icon.svg" "$herdr_home/mods/swarm/"
cp "$root/bin/swarm.cjs" "$HOME/.local/bin/swarm" && chmod +x "$HOME/.local/bin/swarm"
cp "$root/skills/swarm/SKILL.md" "$claude_home/skills/swarm/"
if command -v herdr-app >/dev/null 2>&1; then herdr-app check "$herdr_home/mods/swarm"; fi
echo "Installed: $herdr_home/mods/swarm, $HOME/.local/bin/swarm, $claude_home/skills/swarm"

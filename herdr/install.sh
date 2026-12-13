#!/bin/sh
# Installs Swarm for Herdr:
#   the Swarm mod      -> $HERDR_APP_HOME (default ~/.config/herdr-app)/mods/swarm
#   the swarm CLI      -> ~/.local/bin/swarm
#   the /swarm skill   -> $CLAUDE_CONFIG_DIR (default ~/.claude)/skills/swarm
# Safe to run again. Nothing else on the machine is touched.
set -eu
root="$(cd "$(dirname "$0")" && pwd)"
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
bin="$HOME/.local/bin"

for tool in hc node; do
  command -v "$tool" >/dev/null 2>&1 || { echo "install.sh: $tool not found on PATH. Herdr (herdr.dev) and Node.js >= 18 are required." >&2; exit 1; }
done
command -v herdr-app >/dev/null 2>&1 || echo "install.sh: herdr-app not on PATH; the mod is copied but not checked. Open Herdr once, then run this again." >&2

mkdir -p "$herdr_home/mods/swarm" "$bin" "$claude_home/skills/swarm"
cp "$root/mods/swarm/main.js" "$root/mods/swarm/logic.js" "$root/mods/swarm/mod.json" "$root/mods/swarm/icon.svg" "$herdr_home/mods/swarm/"
cp "$root/bin/swarm.cjs" "$bin/swarm" && chmod +x "$bin/swarm"
cp "$root/skills/swarm/SKILL.md" "$claude_home/skills/swarm/"

if command -v herdr-app >/dev/null 2>&1; then herdr-app check "$herdr_home/mods/swarm" 2>&1 | grep -v "^WARN" || true; fi
case ":$PATH:" in *":$bin:"*) ;; *) echo "install.sh: add $bin to your PATH so agents can run \`swarm\` (the mod finds it there anyway)." >&2 ;; esac

echo "Installed:"
echo "  mod    $herdr_home/mods/swarm   (palette: Swarm board; herdr-app do tab.new --name Swarm --mod swarm)"
echo "  cli    $bin/swarm              (swarm help)"
echo "  skill  $claude_home/skills/swarm  (/swarm <task> in Claude Code inside Herdr)"

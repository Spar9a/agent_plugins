#!/bin/sh
# Installs Swarm and Usage for Herdr:
#   the Swarm mod      -> $HERDR_APP_HOME (default ~/.config/herdr-app)/mods/swarm
#   the swarm CLI      -> ~/.local/bin/swarm
#   the /swarm skill   -> $CLAUDE_CONFIG_DIR (default ~/.claude)/skills/swarm
#   the Usage mod      -> $HERDR_APP_HOME/mods/usage
#   the usage CLI      -> ~/.local/bin/herdr-usage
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

mkdir -p "$herdr_home/mods/swarm" "$herdr_home/mods/usage" "$bin" "$claude_home/skills/swarm"
cp "$root/mods/swarm/main.js" "$root/mods/swarm/logic.js" "$root/mods/swarm/mod.json" "$root/mods/swarm/icon.svg" "$herdr_home/mods/swarm/"
cp "$root/bin/swarm.cjs" "$bin/swarm" && chmod +x "$bin/swarm"
cp "$root/skills/swarm/SKILL.md" "$claude_home/skills/swarm/"
cp "$root/mods/usage/main.js" "$root/mods/usage/logic.js" "$root/mods/usage/mod.json" "$root/mods/usage/icon.svg" "$root/mods/usage/refresh.svg" "$herdr_home/mods/usage/"
cp "$root/bin/usage.cjs" "$bin/herdr-usage" && chmod +x "$bin/herdr-usage"

if command -v herdr-app >/dev/null 2>&1; then
  for mod in swarm usage; do herdr-app check "$herdr_home/mods/$mod" 2>&1 | grep -v "^WARN" || true; done
fi
case ":$PATH:" in *":$bin:"*) ;; *) echo "install.sh: add $bin to your PATH so agents can run \`swarm\` (the mod finds it there anyway)." >&2 ;; esac

echo "Installed:"
echo "  mod    $herdr_home/mods/swarm   (palette: Swarm board; herdr-app do tab.new --name Swarm --mod swarm)"
echo "  cli    $bin/swarm              (swarm help)"
echo "  skill  $claude_home/skills/swarm  (/swarm <task> in Claude Code inside Herdr)"
echo "  mod    $herdr_home/mods/usage   (palette: Usage: cost, Usage: limits; herdr-app do tab.new --name Usage --mod usage)"
echo "  cli    $bin/herdr-usage        (herdr-usage help)"

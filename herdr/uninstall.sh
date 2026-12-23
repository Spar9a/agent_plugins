#!/bin/sh
# Removes what install.sh put in place. Board files under ~/.herdr/swarms and your config under ~/.herdr/swarm are kept.
set -eu
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
for f in "$herdr_home"/layouts/*.json; do
  [ -f "$f" ] || continue
  if [ -x "$HOME/.local/bin/swarm" ]; then "$HOME/.local/bin/swarm" layout rm-sidebar --layout "$f" 2>/dev/null | grep -v "no Swarm row\|shipped\|no \"sidebar\"" || true; fi
  if [ -x "$HOME/.local/bin/herdr-harness" ]; then "$HOME/.local/bin/herdr-harness" layout rm-button --layout "$f" 2>/dev/null | grep -v "no Harnesses button\|shipped" || true; fi
done
# The Harnesses and Zed keys and the agent-menu entries herdr-harness wrote; the harness files in ~/.herdr/harnesses are kept.
node - "$herdr_home" <<'JS' || true
const fs = require("fs"), path = require("path"); const home = process.argv[2];
const edit = (f, fn) => { if (!fs.existsSync(f)) return; let d; try { d = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return; } if (fn(d)) fs.writeFileSync(f, JSON.stringify(d, null, 2) + "\n"); };
edit(path.join(home, "keys.json"), (k) => { let n = 0; for (const [key, v] of Object.entries(k.global ?? {})) if (v && typeof v === "object" && (v.args?.mod === "harnesses" || v.args?.name === "zed")) { delete k.global[key]; n++; } return n > 0; });
edit(path.join(home, "programs.json"), (p) => { let n = 0; for (const [name, v] of Object.entries(p.programs ?? {})) if (Array.isArray(v?.run) && v.run[0] === "herdr-harness") { delete p.programs[name]; n++; } return n > 0; });
JS
rm -rf "$herdr_home/mods/swarm" "$herdr_home/mods/usage" "$herdr_home/mods/harnesses" "$herdr_home/mods/zed" "$claude_home/skills/swarm" "$HOME/.local/share/herdr-usage"
rm -rf "$claude_home/skills/council"
rm -f "$HOME/.local/bin/swarm" "$HOME/.local/bin/herdr-usage" "$HOME/.local/bin/herdr-harness"
echo "Removed the Swarm, Usage, Harnesses and Zed mods, their CLIs and the /swarm and /council skills. Boards stay in ~/.herdr/swarms, config in ~/.herdr/swarm, harnesses in ~/.herdr/harnesses."

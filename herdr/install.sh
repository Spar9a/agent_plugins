#!/bin/sh
# Installs Swarm for Herdr and the Usage mod:
#   mods               -> $HERDR_APP_HOME (default ~/.config/herdr-app)/mods/{swarm,usage}
#   the swarm CLI      -> ~/.local/bin/swarm
#   the usage CLI      -> ~/.local/share/herdr-usage, linked as ~/.local/bin/herdr-usage
#   the /swarm skill   -> $CLAUDE_CONFIG_DIR (default ~/.claude)/skills/swarm
#   the Harnesses mod  -> mods/harnesses, and its CLI -> ~/.local/bin/herdr-harness
#   the Watch mod      -> mods/watch, and its CLI -> ~/.local/bin/herdr-watch (it loads the swarm CLI from beside itself)
#   a "Swarm" row above the sidebar footer and a Harnesses button in it, in your personal layout (clones `main` as `main-swarm` if you use a shipped one)
#   cmd-shift-h (ctrl-shift-h off macOS) -> the Harnesses tab, when that key is free in keys.json
# Safe to run again. Pass --no-layout to leave layouts alone, --no-keys to leave keys.json alone.
set -eu
root="$(cd "$(dirname "$0")" && pwd)"
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
bin="$HOME/.local/bin"
with_layout=1
with_keys=1
for arg in "$@"; do case "$arg" in --no-layout) with_layout=0 ;; --no-keys) with_keys=0 ;; *) echo "Usage: sh install.sh [--no-layout] [--no-keys]" >&2; exit 2 ;; esac; done

for tool in hc node; do
  command -v "$tool" >/dev/null 2>&1 || { echo "install.sh: $tool not found on PATH. Herdr (herdr.dev) and Node.js >= 18 are required." >&2; exit 1; }
done
command -v herdr-app >/dev/null 2>&1 || echo "install.sh: herdr-app not on PATH; mods are copied but not checked and no layout is changed. Open Herdr once, then run this again." >&2

mkdir -p "$herdr_home/mods/swarm" "$herdr_home/mods/usage" "$herdr_home/mods/harnesses" "$herdr_home/mods/watch" "$bin" "$claude_home/skills/swarm"
cp "$root/mods/swarm/main.js" "$root/mods/swarm/logic.js" "$root/mods/swarm/mod.json" "$root/mods/swarm/icon.svg" "$herdr_home/mods/swarm/"
cp "$root/mods/harnesses/main.js" "$root/mods/harnesses/logic.js" "$root/mods/harnesses/mod.json" "$root/mods/harnesses/icon.svg" "$herdr_home/mods/harnesses/"
cp "$root/bin/herdr-harness.cjs" "$bin/herdr-harness" && chmod +x "$bin/herdr-harness"
cp "$root/mods/usage/main.js" "$root/mods/usage/logic.js" "$root/mods/usage/mod.json" "$root/mods/usage/icon.svg" "$root/mods/usage/refresh.svg" "$root/mods/usage/sliders.svg" "$herdr_home/mods/usage/"
cp "$root/bin/swarm.cjs" "$bin/swarm" && chmod +x "$bin/swarm"
cp "$root/mods/watch/main.js" "$root/mods/watch/logic.js" "$root/mods/watch/mod.json" "$root/mods/watch/icon.svg" "$herdr_home/mods/watch/"
cp "$root/bin/watch.cjs" "$bin/herdr-watch" && chmod +x "$bin/herdr-watch"
# The usage CLI loads its provider readers from beside itself, so it lives in its own folder.
usage_home="$HOME/.local/share/herdr-usage"
rm -rf "$usage_home" && mkdir -p "$usage_home/usage-providers"
cp "$root/bin/usage.cjs" "$usage_home/" && chmod +x "$usage_home/usage.cjs"
cp "$root"/bin/usage-providers/*.cjs "$usage_home/usage-providers/"
rm -f "$bin/herdr-usage" && ln -s "$usage_home/usage.cjs" "$bin/herdr-usage"
cp "$root/skills/swarm/SKILL.md" "$claude_home/skills/swarm/"

if command -v herdr-app >/dev/null 2>&1; then
  for mod in swarm usage harnesses watch; do
    out="$(herdr-app check "$herdr_home/mods/$mod" 2>&1)"; rc=$?
    printf '%s\n' "$out" | grep -v "^WARN" || true
    [ "$rc" -eq 0 ] || { echo "install.sh: herdr-app check failed for $mod" >&2; exit 1; }
  done
  if [ "$with_layout" -eq 1 ]; then
    # The Swarm sidebar row goes into the layout the window shows, if it is a personal (cloned) one.
    active="$(herdr-app status 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).layout||"")}catch{}})')"
    target="$herdr_home/layouts/${active:-main}.json"
    if [ -n "$active" ] && node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(l.cloned_from?0:1)' "$target" 2>/dev/null; then
      "$bin/swarm" layout add-sidebar --layout "$target"
      "$bin/herdr-harness" layout add-button --layout "$target"
    elif [ -n "$active" ]; then
      if [ ! -f "$herdr_home/layouts/main-swarm.json" ]; then herdr-app do layout.clone '{"name":"main","as":"main-swarm"}' >/dev/null; fi
      "$bin/swarm" layout add-sidebar --layout "$herdr_home/layouts/main-swarm.json"
      "$bin/herdr-harness" layout add-button --layout "$herdr_home/layouts/main-swarm.json"
      herdr-app do layout.switch '{"name":"main-swarm"}' >/dev/null
      echo "install.sh: switched to the layout main-swarm (a clone of main with the Swarm row); ctrl-shift-l cycles layouts."
    else
      echo "install.sh: Herdr window not reachable; run again with Herdr open to add the sidebar row, or pass --no-layout." >&2
    fi
  fi
fi
if [ "$with_keys" -eq 1 ]; then
  # One global key for the Harnesses tab, only when it is free; editing keys.json makes the file yours (Herdr stops updating its defaults).
  node - "$herdr_home/keys.json" <<'JS' || true
const fs = require("fs"); const f = process.argv[2];
const key = process.platform === "darwin" ? "cmd-shift-h" : "ctrl-shift-h";
// No keys.json yet means Herdr has not written its defaults: a sparse file here would become the person's whole key map.
if (!fs.existsSync(f)) { console.log(`install.sh: no keys.json yet (open Herdr once); to bind the Harnesses tab add to its "global" section: "${key}": {"command":"tab.new","args":{"name":"Harnesses","mod":"harnesses"}}`); process.exit(0); }
let keys; try { keys = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { console.error("install.sh: keys.json is not valid JSON; not adding a key"); process.exit(0); }
keys.global = keys.global ?? {};
const have = keys.global[key];
const mine = (v) => v && typeof v === "object" && v.args?.mod === "harnesses";
if (have && !mine(have)) { console.log(`install.sh: ${key} is already bound (${JSON.stringify(have)}); bind the Harnesses tab yourself: {"command":"tab.new","args":{"name":"Harnesses","mod":"harnesses"}}`); process.exit(0); }
if (!have) { keys.global[key] = { command: "tab.new", args: { name: "Harnesses", mod: "harnesses" } }; fs.writeFileSync(f, JSON.stringify(keys, null, 2) + "\n"); console.log(`install.sh: ${key} opens the Harnesses tab (keys.json global)`); }
JS
fi
case ":$PATH:" in *":$bin:"*) ;; *) echo "install.sh: add $bin to your PATH so agents can run \`swarm\` (the mod finds it there anyway)." >&2 ;; esac

echo "Installed:"
echo "  mod    $herdr_home/mods/swarm   (palette: Swarm; herdr-app do tab.new --name Swarm --mod swarm)"
echo "  mod    $herdr_home/mods/usage   (palette: Usage: cost, tokens, limits; herdr-app do tab.new --name Usage --mod usage)"
echo "  cli    $bin/swarm              (swarm help)"
echo "  cli    $bin/herdr-usage        (herdr-usage help)"
echo "  mod    $herdr_home/mods/harnesses (palette: Harnesses; herdr-app do tab.new --name Harnesses --mod harnesses)"
echo "  cli    $bin/herdr-harness      (herdr-harness help; files in ~/.herdr/harnesses)"
echo "  mod    $herdr_home/mods/watch     (palette: Watch; herdr-app do tab.new --name Watch --mod watch)"
echo "  cli    $bin/herdr-watch        (herdr-watch help; files in ~/.herdr/watch)"
echo "  skill  $claude_home/skills/swarm  (/swarm <task> in Claude Code inside Herdr)"

#!/bin/sh
# Puts a Usage button in the sidebar footer, right of Settings.
# Herdr's own layouts are read-only, so this duplicates the layout you name (default: main) as
# "<name>-usage", adds the button there and switches to it. Go back with:
#   herdr-app do layout.switch --name main
set -eu
from="${1:-main}"
to="$from-usage"
herdr_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
file="$herdr_home/layouts/$to.json"
[ -d "$herdr_home/mods/usage" ] || { echo "add-usage-button.sh: run install.sh first." >&2; exit 1; }
if [ ! -f "$file" ]; then herdr-app do layout.clone --name "$from" --as "$to" >/dev/null; fi
node - "$file" <<'JS'
const fs = require("fs");
const file = process.argv[2];
const layout = JSON.parse(fs.readFileSync(file, "utf8"));
const find = (node, id, parent = null) => {
  if (node.id === id) return { node, parent };
  for (const child of node.children ?? []) { const hit = find(child, id, node); if (hit) return hit; }
  return null;
};
if (find(layout, "usage-button")) { console.log("The button is already there."); process.exit(0); }
const foot = find(layout, "sidebar-footer");
if (!foot || !foot.parent) { console.error("This layout has no sidebar-footer block to put the button in."); process.exit(1); }
const { node, parent } = foot;
const row = {
  id: "sidebar-footer-row", type: "row", size: node.size, resizable: false,
  children: [
    { ...node, size: { weight: 1 } },
    { id: "usage-button", type: "block", size: { px: 34 }, content: { mod: "usage", props: { view: "button" } } },
  ],
};
parent.children[parent.children.indexOf(node)] = row;
fs.writeFileSync(file, JSON.stringify(layout, null, 2) + "\n");
console.log(`Added the Usage button to ${file}`);
JS
herdr-app do layout.switch --name "$to" >/dev/null
[ -f "$herdr_home/layouts/$to.error" ] && { echo "add-usage-button.sh: $(cat "$herdr_home/layouts/$to.error")" >&2; exit 1; }
echo "Now showing the \"$to\" layout."

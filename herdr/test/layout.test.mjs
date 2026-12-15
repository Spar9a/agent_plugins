import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "..", "bin", "swarm.cjs");
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

const layout = () => ({
  id: "root", type: "row", cloned_from: { name: "main", version: "0.1.21" },
  children: [
    { id: "sidebar", type: "column", size: { px: 268 }, children: [
      { id: "sidebar-top", type: "block", size: { px: 46 }, content: { mod: "sheet-side", props: { part: "top" } } },
      { id: "sidebar-lists", type: "column", children: [] },
      { id: "sidebar-footer-row", type: "row", size: { px: 32 }, children: [{ id: "sidebar-footer", type: "block", content: { mod: "sheet-side", props: { part: "foot" } } }] },
    ] },
    { id: "work", type: "column", children: [] },
  ],
});

test("layout add-sidebar inserts one Swarm block above the footer, once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-layout-"));
  const file = path.join(dir, "main-usage.json");
  fs.writeFileSync(file, JSON.stringify(layout(), null, 2));
  const r = run(["layout", "add-sidebar", "--layout", file]);
  assert.equal(r.status, 0, r.stderr);
  const l = JSON.parse(fs.readFileSync(file, "utf8"));
  const sidebar = l.children[0].children;
  const ids = sidebar.map((n) => n.id);
  assert.deepEqual(ids, ["sidebar-top", "sidebar-lists", "swarm-bar", "sidebar-footer-row"]);
  const bar = sidebar[2];
  assert.deepEqual(bar, { id: "swarm-bar", type: "block", size: { px: 36 }, content: { mod: "swarm", props: { view: "sidebar" } } });
  const again = run(["layout", "add-sidebar", "--layout", file]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already/);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).children[0].children.length, 4);
  const rm = run(["layout", "rm-sidebar", "--layout", file]);
  assert.equal(rm.status, 0, rm.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).children[0].children.map((n) => n.id), ["sidebar-top", "sidebar-lists", "sidebar-footer-row"]);
});

test("layout add-sidebar refuses a shipped layout and a layout without a sidebar", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm-layout-"));
  const shipped = path.join(dir, "main.json");
  const l = layout(); delete l.cloned_from;
  fs.writeFileSync(shipped, JSON.stringify(l));
  const r = run(["layout", "add-sidebar", "--layout", shipped]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /shipped|clone/i);
  const odd = path.join(dir, "odd.json");
  fs.writeFileSync(odd, JSON.stringify({ id: "root", type: "row", cloned_from: { name: "x" }, children: [] }));
  assert.equal(run(["layout", "add-sidebar", "--layout", odd]).status, 2);
});

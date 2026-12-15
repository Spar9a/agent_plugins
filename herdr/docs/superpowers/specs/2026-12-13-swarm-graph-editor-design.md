# Swarm graph editor — design

Date: 2026-12-13. the owner: "use our graph as a visual way of setup of a swarm and how it interacts between". Builds on the Graph spike (`spike/graph`, Fleet-style canvas of one swarm).

## Intent

The swarm is designed as a picture: nodes are members (role, harness, model, optional goal), lines are how they interact. Start turns the picture into the swarm; the running graph is the same picture with live status. The lines are not decoration: they decide where reports go and what each member is told about the others.

## Plan

```json
{ "members": [ { "name": "worker-1", "role": "worker", "harness": "claude-qwen", "model": "", "goal": "the parser" } ],
  "edges":   [ { "from": "worker-1", "to": "coordinator", "kind": "reports" },
               { "from": "worker-1", "to": "verifier-1", "kind": "verifies" },
               { "from": "worker-1", "to": "integrator-1", "kind": "merges" } ] }
```

- `reports`: who receives a member's DONE / BLOCKED / QUESTION when no one is mentioned (default: coordinator; exactly one per member). `verifies`: the verifier that also receives the member's DONE. `merges`: the integrator that also receives it. Edges point from the member to the one who hears from it.
- A template may hold a `plan`; its `roster` is derived from it (role counts) so older code and the roster-only path keep working. `templates set --json {plan}` validates it. `swarm start --plan '<json>'` or `--plan <file>` (or `--template` with a plan) stores `meta.plan`; the coordinator's Roster section lists the members with their harness, model, goal and connections in words.
- `swarm add <name>` fills role, harness, model and connections from `meta.plan` when the name is in it; flags override. Ad-hoc members take `--reports-to`, `--verified-by`, `--merged-by` (repeatable, comma lists). The member registry stores `reports_to` and `edges`; `swarm plan --json` returns the effective plan (registry first, then unstarted planned members) for the graph.
- Routing: `post()` routes an unaddressed DONE to the member's `reports` target plus its verifiers and mergers, and an unaddressed BLOCKED / QUESTION to the `reports` target; the coordinator is the fallback. Protocol text tells each member whom it reports to and who hears its DONE.

## Editor (New swarm)

The roster list becomes a canvas. The coordinator node is fixed. Role chips add a node under the coordinator (name `<role>-n`, reporting to the coordinator). Drag arranges. Selecting a node opens its inline settings: name, role, harness and model chips, goal, and three connection rows (reports to, verified by, merged by) as chips of the other nodes; × removes the node. Template chips load a saved graph; "Save as template" stores the plan; Start swarm passes `--plan`. Edges are drawn as elbows: reports in the accent color, verifies in the "done" color, merges in the "working" color, labelled at the corner.

## Live graph

Same renderer; nodes from the registry and terminals, edges from `swarm plan --json`; planned members not yet started show as dashed cards.

## Rulings

- A verifier is connected to the members it verifies by edges from each of them; it has no count. The old `pair` / `feature-team` rosters still work: `planFromRoster` connects every verifier to every worker and every integrator to every worker.
- Edges are stored on the member side (`edges: [{to, kind}]`) so a member added later can be connected without rewriting others.
- The CLI keeps `--roster`; the editor always sends `--plan`.

## Non-goals

Free-form edges without meaning, more than one `reports` target, cycles (refused by validation), and changing a running member's connections (restart it with new flags).

# Swarm Graph Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Plans (members + typed edges) that the CLI validates, stores in templates and swarms, uses for routing and protocol text, and that the console edits on a canvas before start and shows live after.

**Architecture:** Pure plan logic in `bin/swarm.cjs` (exported), I/O in the commands, canvas editor in `mods/swarm/main.js` with helpers in `logic.js`.

**Spec:** `docs/superpowers/specs/2026-12-13-swarm-graph-editor-design.md`.

## Global Constraints
- Existing swarms, templates and the roster path keep working unchanged.
- Edge kinds are exactly `reports`, `verifies`, `merges`; one `reports` edge per member; no self edges; no cycles among `reports` edges.
- Bare `node --test`; fixtures in `fixtures/`; branch local until the owner reviews.

## Review Focus
1. A plan whose member name clashes with a role name or `coordinator` → refused. (T1)
2. `swarm add` of a name not in the plan still works with role defaults and reports to the coordinator. (T2)
3. A DONE from a member whose verifier has retired → delivered to the remaining recipients, verifier listed as unknown, no crash. (T2)
4. A template with a plan loaded into the editor, then a node deleted → the derived roster shrinks; start sends the edited plan, not the template's. (T3)
5. The live graph for an old swarm without a plan shows coordinator → member edges from `reports_to`. (T3)

---

### Task 1: plan model (pure)
Files: `bin/swarm.cjs` (`EDGE_KINDS`, `normalizePlan(plan, roles) -> plan` (throws Usage with every problem), `planFromRoster(roster)`, `rosterFromPlan(plan)`, `routeFor(members, from, kind) -> string[]` where members is `{name: {reports_to, edges}}`, `connectionsText(plan, name)`, `planText(plan)`), tests in `test/roles-logic.test.mjs`.
- [ ] Tests: `planFromRoster([{worker,2},{verifier,1},{integrator,1}])` gives worker-1, worker-2, verifier-1, integrator-1; edges: each worker reports coordinator, verifies verifier-1, merges integrator-1; verifier-1 and integrator-1 report to coordinator. `rosterFromPlan` inverts to counts. `normalizePlan` refuses: unknown role, duplicate name, name `coordinator`, invalid name, edge to unknown member, self edge, two `reports` edges, a `reports` cycle, unknown kind; fills a missing `reports` edge to coordinator. `routeFor(members,"w1","done")` → `["v1","i1","coordinator"]` ordered reports-first? Ruling: reports target first, then verifiers, then mergers; `"blocked"` → `["coordinator"]`; a member without entry → `["coordinator"]`. `connectionsText` reads "You report to @coordinator. Your DONE also reaches @verifier-1 (verifies your work) and @integrator-1 (merges your branch)." `planText` lists each member with role, harness/model when set, goal, and connections.
- [ ] Red → green. Commit `feat(swarm): plan model — members and typed edges`.

### Task 2: plans in templates, start, add, routing, protocol, `swarm plan`
Files: `bin/swarm.cjs` (`cmdTemplates set` accepts `plan`, list returns `plan`; `cmdStart --plan` (json or file) / template plan; Roster section from `planText`; `cmdAdd` reads the plan entry + `--reports-to/--verified-by/--merged-by`; registry `reports_to`, `edges`; `post()` uses `routeFor` over the registry; `protocolText` gets `connections` text; `cmdPlan [--json]`; `cmdMembers --json` includes `reports_to`, `edges`), tests in `test/cli-commands.test.mjs`.
- [ ] Tests: `templates set t --json '{"plan":…}'` stores plan and derived roster, refuses a bad plan; `start --plan` stores `meta.plan`, the first message lists "@verifier-1 … verifies @worker-1"; `start --template pipeline` (roster-only) yields `meta.plan` via `planFromRoster`; `add worker-1 -- brief` after a plan start → labels/registry have harness from the plan, `reports_to coordinator`, `edges` with verifier-1 and integrator-1, task text names them; `add free -- brief --reports-to worker-1 --verified-by verifier-1`; a DONE posted by worker-1 with no mention → delivered to verifier-1, integrator-1 and coordinator (live), unknown names skipped; BLOCKED → reports target only; `plan --json` returns members+edges incl. unstarted planned ones with `planned: true`; old swarm without plan: `plan --json` edges from `reports_to`.
- [ ] Red → green. Commit `feat(swarm): plans drive start, add, routing and protocol`.

### Task 3: editor canvas and live edges
Files: `mods/swarm/logic.js` (`planNodes(plan, live)`, `edgeStyle(kind)`, `nextName(plan, role)`, `withNode/withoutNode/setEdge(plan, …)` pure plan edits), `mods/swarm/main.js` (New swarm: canvas replaces the roster; role chips; node settings panel; connection chips; template load/save (`templates set <name> --json {plan, description}`); start sends `--plan`; live graph edges from `swarm plan --json`; dashed planned cards), `test/mod-logic.test.mjs`.
- [ ] Logic tests; `herdr-app check`; screenshots of the editor with a pipeline plan and of a live graph. Commit `feat(swarm-mod): graph editor for new swarms; live graph shows plan edges`.

### Task 4: docs and run
Files: `README.md` (Plans and the graph), `RECIPE.md`, `skills/swarm/SKILL.md`.
- [ ] Full suite green; a fake-hc dry run of `start --plan` + `add` + routed DONE. Commit `docs: swarm plans and the graph editor`.

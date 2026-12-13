# Swarm worktrees and the self-loop — design

Date: 2026-12-13. the owner's request: "worktree support, with self-resolved merge conditions, by coordinator or by separate reviewer, so we may pass the goal to swarm and it works in self-loop until the finish." Decision: the swarm ends with a pull request into the base branch; inside the loop, how branches are merged and who resolves conflicts is up to the agents.

## Intent

Each member works in its own git worktree on its own branch, so parallel workers never collide on files. Finished branches are merged into a swarm integration branch; conflicts are resolved by an agent (the coordinator, a worker asked to rebase, or an integrator role), never by the person. The coordinator loops (plan, assign, wait, merge, verify, assign) until the goal's verify passes, then opens the PR. The person hands over a goal and comes back to a PR.

## Approaches considered

1. **Workers share one checkout, coordinator serializes edits.** Rejected: that is today's state; file ownership by brief is fragile and blocks true parallelism.
2. **Worktree per member + integration branch + merge mechanics in the CLI; merge policy left to the agents (chosen).** The CLI gives deterministic, testable primitives (`merge` reports conflicts, `branches` reports state, `finish` opens the PR); the protocol tells the coordinator its options and that the swarm is not finished until the PR exists.
3. **Enforced policy (always rebase-before-DONE, or always integrator).** Rejected by the owner: "up to agents how it merged and how to coordinate".

## Mechanics (rulings)

- **When:** worktrees are on when the swarm's folder is inside a git repository, off otherwise; `swarm start --no-worktrees` and the New swarm checkbox turn them off. `swarm.json` gets `git: { repo, base, integration, worktrees }`.
- **Where:** `~/.herdr/swarms/<id>/wt/<name>` for members, `~/.herdr/swarms/<id>/wt/_integration` for the integration branch. Nothing is written inside the person's repo except branches and worktree metadata.
- **Branches:** integration `swarm/<id>/integration` from the base branch's HEAD at start (git refuses `swarm/<id>` next to `swarm/<id>/<name>`); member branches `swarm/<id>/<name>` from the integration tip when the member is added. A member added with an explicit `--cwd` gets no worktree.
- **Coordinator cwd:** a coordinator that `swarm start` launches runs in the integration worktree; a coordinator that is the person's own session (`swarm new`) stays where it is. `swarm merge` always runs inside the integration worktree, so any member may run it.
- **`swarm merge <name> [--keep] [--to NAME]`:** `git merge --no-ff --no-edit swarm/<id>/<name>` in the integration worktree. Success: system post `MERGED @name …`. Conflict: by default the merge is aborted and a system post `CONFLICT @<to|coordinator>` lists the files (exit 1); with `--keep` the conflicted merge stays in the integration worktree for whoever runs it to resolve and commit. Whether to rebase the worker, resolve in place, or hand it to an integrator is the caller's choice.
- **`swarm branches [--json]`:** per member: branch, ahead/behind the integration branch, merged (ancestor), dirty, last subject; plus integration ahead of base and the PR URL once there is one.
- **`swarm finish [--title T] [--no-pr] [--force]`:** refuses while a live worker's branch is unmerged or the integration worktree is dirty (unless `--force`); pushes `swarm/<id>` to `origin`; `gh pr create --base <base> --head swarm/<id>` with the objective and the board's DONE lines as the body; stores `pr` in `swarm.json`; marks the swarm done. Without a remote or `gh`, `--no-pr` marks done and prints the branch to push. `SWARM_GIT` and `SWARM_GH` override the binaries for tests.
- **`swarm open-all`:** gives every live member without a pane a tab (`terminal.keep`), the mockup's "Open all panes".
- **Cleanup:** `swarm archive` removes the swarm's worktrees (`git worktree remove --force`); branches stay. `stop` leaves worktrees so work can be salvaged.
- **Roles and templates:** a built-in `integrator` role (owns the integration branch: merges, resolves conflicts, runs the verify command there) and a built-in `pipeline` template (worker ×2, integrator ×1). The coordinator may ignore both and merge itself.
- **Protocol:** workers learn their branch and worktree, commit as they go, never merge or switch branches, and rebase on request. The coordinator learns the mechanics, its three options on a conflict, and the loop rule: after every `hc wait` read the board, merge what is done, verify on the integration branch, assign what is left; the swarm is finished only when `swarm finish` has opened the PR; stop at the prompt before that only when blocked on the person.
- **Console:** member cards show branch state (`↑n ↓m`, merged, dirty) and a Merge action; the Members column shows the integration branch's state and the PR link; the header gets "Open all panes" and "Finish → PR"; the New swarm form gets a worktrees checkbox (on for git folders).

## Non-goals

No automatic conflict resolution by the CLI; no rebase policy; no deletion of branches; no support for non-git folders beyond turning worktrees off.

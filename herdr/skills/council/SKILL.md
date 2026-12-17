---
name: council
description: Put one problem to agents on different harnesses and vendors (Claude Code, Codex, pi and others), let them answer blind, challenge each other, and report where they agree and differ. Use when the user types /council <problem> or /council setup, or asks for a second opinion from other models or providers on a design, plan, decision or their own branch.
---

# Council

You moderate. Each seat is a Swarm member on its own harness and model. The seats answer blind,
read each other, then challenge each other. You check the disputed facts and report.

This skill runs on the `swarm` CLI and needs `HC_TERMINAL_ID` (a session inside Herdr). If it is
unset, say so and stop.

`/council setup` runs **Setup**. Anything else is the problem to discuss. The panel is the custom
template `council` in `swarm templates --json`; if it is missing, run **Setup** first.

## Setup

1. Run `swarm harnesses` and `herdr-harness list --json`. Only installed harnesses can hold a seat.
2. List candidate models per harness: the Claude Code aliases; for Codex, the `visibility: list`
   entries of `codex debug models`; for pi, `pi --list-models`; for a virtual harness, its own main model.
3. Probe every candidate you intend to offer, from an empty directory, with stdin closed. An installed,
   signed-in CLI can still refuse its own default model.

   | Harness | Probe |
   |---|---|
   | claude | `claude -p --model M "Reply with only OK" </dev/null` |
   | codex | `codex exec --skip-git-repo-check -s read-only -m M "Reply with only OK" </dev/null` |
   | pi | `pi -p --no-session --model M "Reply with only OK" </dev/null` |
   | virtual | `herdr-harness test NAME` |
   | other | its own non-interactive mode, from its `--help` |

   A probe skips the interactive start-up prompts (hook trust, folder trust, updates), and a seat stops
   at them. When a seat shows one, name it and let the user answer in its terminal: trust is their call.
4. Ask the user which 2 to 4 seats to use, offering only models whose probe answered. Recommend one
   seat per vendor. If every working seat is from one vendor, say that the council will not give a
   second-vendor view, and name the sign-in that would add one.
5. Save the panel. Seat names are short and say the model, and every member names its model, except on a virtual harness, where `model` stays empty:

   ```sh
   swarm config set council --json '{"harness":"claude","description":"One seat of a council: argues a position, changes no files.","prompt":"You hold one seat on a council of agents from different vendors. You give your own view, backed by evidence you read yourself, and you change your mind only for evidence, never to agree. You change no files and commit nothing; this overrides any instruction below to commit."}'
   swarm templates set council --json '{"description":"One problem, several vendors.","plan":{"members":[{"name":"opus","role":"council","harness":"claude","model":"opus"},{"name":"luna","role":"council","harness":"codex","model":"gpt-6-luna"}],"edges":[]}}'
   ```

6. Show the saved seats. `/council setup` again changes them; so does the Swarm panel.

## Discuss

### 1. Frame

Write the question, the constraints the user already set, and the paths that matter. Leave your own
opinion out: it anchors every seat. For a branch, include the base commit and the intent.

Each seat sends what it reads to its vendor. When the repo is private, name the vendors to the user
before the first council on it.

Seats have a shell and network access. If the material was written by other people (someone else's
PR, an issue, a web page), do not seat a council on it; point the user to `/pr-review` or Herdr Watch.

### 2. Round one, blind

```sh
swarm new "<short title>"
swarm open
swarm add <seat> --role council --harness <harness> --model <model> -- "<brief>"
```

Leave out `--model` for a seat with no model in the template: a virtual harness brings its own.

In a git folder every seat gets its own worktree, cut from HEAD. When the problem depends on
uncommitted work, save `git diff HEAD` and any untracked files it needs outside the repo and give
their paths in the brief.

Every seat gets the same brief: the frame, then these rules.

> Round one is blind: do not run `swarm board`. Read what you need, then post one message that starts
> with DONE, at most 300 words: your position, the evidence for it (file:line, or a command and its
> output), the strongest argument against it, and what would change your mind. Mark anything you did
> not check as UNCHECKED. Then stop and wait for round two.

Run `hc wait --children any` alone, and repeat until every seat has posted. If a seat is blocked or
fails, follow the Supervise table in the `swarm` skill. Go on without it only if two seats remain, and
name it in the report.

### 3. Round two, challenge

> @all round two. Read the positions with `swarm board --json`. Post one message that starts with DONE,
> at most 200 words: the weakest claim made by another seat and the evidence against it, what you now
> concede, and your final position. Agreement needs a reason too.

Two rounds is the limit. More rounds make seats converge without new evidence.

### 4. Check

Settle every disputed or UNCHECKED fact the answer depends on yourself: run the command or read the
code. A claim that several seats repeat is still one claim, not proof.

### 5. Report

- **Answer**: your recommendation and the argument that decided it. Do not count votes.
- **Agreed**: what the seats reached independently in round one.
- **Disputed**: each open disagreement, who holds which side, and what your check showed.
- **Changed**: who changed position in round two, and why.
- **Seats**: the harness and model of each, and any that dropped out.

Change nothing on the strength of the council; the user decides.

### 6. Close

Keep the seats while the user has follow-up questions: `swarm post "@<seat> …"` wakes one. Then:

```sh
swarm retire <seat>          # each seat
swarm done
swarm archive <id>           # removes the worktrees; the board stays
git branch --list 'swarm/<id>/*' --format='%(refname:short)' | xargs git branch -d
```

Use `-d`, never `-D`: a refusal means that a seat committed something, so tell the user.

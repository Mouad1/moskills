# moskills leads the workflow next to superpowers

Status: approved by the user on 2026-12-02 (option 3), then made smaller on the same day. Size: project. Branch: `feat/session-start-priority`, based on `feat/measure-after`.

## Problem

In a long real session, superpowers ran every stage. No moskills skill fired. Evals or files on the machine show each cause:

1. Superpowers injects its `using-superpowers` skill at session start, after `/clear` and after a compaction. The text has about 3,600 characters. It tells the model to invoke a skill on a 1% chance.
2. The global `CLAUDE.md` of the user names only superpowers skills.
3. The moskills session-start text was advisory. It said that another skill pack can drive ideation or planning.
4. The `preview` description told the model to let another brainstorming skill finish.
5. The moskills standard named superpowers first for three stages. The project `CLAUDE.md` imports that table.

## Goal

In an initialised project, the moskills skill runs each moment that moskills covers. A superpowers skill runs only for a moment that moskills does not cover.

## Options

| | 1. Hook only | 2. CLAUDE.md only | 3. Both, each for one job |
| --- | --- | --- | --- |
| Where the rule is | session-start hook text | the managed standard, imported by the project `CLAUDE.md` | the standard holds the rule; the hook repeats it and adds the next step |
| Rank against superpowers | equal: both are hook text | higher: superpowers says that `CLAUDE.md` wins over skills | higher |
| Knows the project state | yes | no | yes |
| Present after a compaction | yes, injected again | yes, `CLAUDE.md` stays loaded | yes |
| Main risk | loses when the global `CLAUDE.md` names superpowers | static; no next step; no reminder at the moment of drift | two places to keep consistent |

The user approved option 3.

## What changed after the approval

A second line of work built most of option 3 at the same time (PR #112 to PR #121, tip `feat/measure-after`):

- The standard keeps its stages, and `"driver"` in `.moskills.json` is the switch (`moskills`, `superpowers`, `ask`).
- The managed block of the project `CLAUDE.md` has a `Skill routing:` line.
- The session start prints a routing line when superpowers is installed and enabled. It names the moskills skill of each stage.
- `moskills doctor` and `moskills init` report the two packs and the driver.
- `evals/env-triggers.cjs --standard` runs each case in a project with the standard.

That work measured the 14 `routing` cases in a project with the standard. moskills ran 38 of 42 runs, and 39 of 42 with a global `CLAUDE.md` that names superpowers. No superpowers skill ran in 84 runs (`docs/evals.md`).

So this branch does not repeat that work. It is based on `feat/measure-after`, and these parts of the first design are gone:

- The lead block with seven lines. The routing line does that job.
- The detection of superpowers in the shell. `lib/driver.cjs` does that job.
- The `pack order:` line of doctor and the section for the global `CLAUDE.md`. The numbers show that a global `CLAUDE.md` that names superpowers does not move a project with the standard.
- The bullet in `base.md` for `/diagnose` and `/gatekeeper`. The routing line names both.

## Design of this branch

```mermaid
flowchart LR
  S[Session start, clear, compact, resume] --> H{moskills context hook}
  H -->|no .moskills.json| Q[saved plan only, or silent]
  H -->|MOSKILLS_LEAD=0, or superpowers not enabled| P[saved plan only]
  H -->|driver superpowers or ask| R[saved plan + routing line]
  H -->|driver moskills| L[saved plan + routing line + Next step line]
```

The diagram shows what the session-start hook prints in each case.

### 1. One `Next step:` line

When the routing line says that the driver is `moskills`, the hook adds one line after it. The line comes from the saved state:

| State | Next-step line |
| --- | --- |
| Notes empty | No scope is recorded. Start with `moskills:preview`. |
| Notes filled, no run | A plan is recorded without a run. Start the run, then build with `moskills:tdd` or `moskills:modular-build`. |
| Run with open tasks | Run `<id>`, task `<id>` is next. Build it with `moskills:tdd`. |
| Run with all tasks proven, not accepted | All tasks of run `<id>` have proof. Invoke `moskills:gatekeeper`. |
| Run accepted | no line |

The routing line and this line have 1,200 characters at most. A test holds that limit.

### 2. One more off switch

`MOSKILLS_LEAD=0` removes the routing line and the `Next step:` line for one user or one session. `MOSKILLS_NO_CONTEXT=1` still silences the whole hook. `moskills driver superpowers` gives the stages to superpowers.

### 3. Evals with saved state and a compaction

`evals/env-triggers.cjs` has these additions:

- The harness copies a `project/` folder next to a `case.yaml` into the run folder. It holds saved notes or a plan.
- A `setup-prompts.txt` next to a `case.yaml` lists earlier turns of the same session. A `/compact` line compacts. The harness grades only the last prompt.
- The harness sends the prompts of one session one by one. Prompts sent all at once lose the prompt after `/compact`.
- `--moskills DIR` names the checkout whose CLI does the init of `--standard`. `--min-pass N` sets the exit code for a threshold. The report has a `led by:` line.

Five new cases have the tag `lead`:

- a vague idea;
- "build it" after an approved plan;
- a build in several parts;
- "is it done?";
- a turn after a compaction.

### Outside a moskills project

The hook stays silent (rule MSK-008, accepted). `moskills init` is the opt-in.

## Not in scope

- Packs other than superpowers.
- A change to the user's global `CLAUDE.md` or to the plugin cache.
- A release, a version bump, an npm publish.
- A per-prompt reminder.

## Proof

### Unit tests

- `tests/context-hook.test.cjs`: the `Next step:` line for each state, the cases without the line, the size limit.
- `tests/env-triggers.test.cjs`: the harness additions, with a stub `claude` that drops a prompt sent too early.

The full suite passes on the instabox VM.

### Evals

Setup: both plugins installed, a project with the standard, a global `CLAUDE.md` that names superpowers, 3 runs per case. "Before" is the plugin of `feat/measure-after`. "After" is this branch.

| Cases | Target | Before | After |
| --- | --- | --- | --- |
| 5 `lead` cases | moskills leads at least 12 of 15 runs | 13 of 15 | 14 of 15 |
| `lead-after-compact` | at least 2 of 3 | 2 of 3 | 3 of 3 |
| A superpowers skill ran | no run | no run | no run |
| 3 `quiet` cases | no skill in 9 of 9 runs | not measured | 9 of 9 |

Claude Code recorded $11.87 for 48 sessions against a $15 budget. The cost includes two canceled starts. See `docs/evals.md` for the results by case.

What the result means:

- The goal is met before this branch. The routing line and the standard make moskills lead, also with saved state and after a compaction.
- Three runs per case are too few to establish a gain from the `Next step:` line. The line adds about 30 tokens and gives the next step for the saved project state.
- The first design planned 294 runs for about $35. Most of them were not necessary, because the `routing` cases had their numbers.

Not measured: a long session with many turns, and `/clear`.

## Rules

Draft rules MSK-024 to MSK-028 in `docs/rules.md`.

## Calls made by the author

- Silent outside a moskills project.
- The branch is based on `feat/measure-after`, not on `main`, because the two lines of work change the same files.
- The lead block, the doctor line and the section for the global `CLAUDE.md` are gone. The numbers show no need for them.
- The line starts with `Next step:`, because the saved plan already has a `Next:` line.

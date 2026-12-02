# moskills leads the workflow next to superpowers

Status: approved by the user on 2026-12-02 (option 3). Size: project. Branch: `feat/session-start-priority`.

## Problem

In a long real session, superpowers ran every stage. No moskills skill fired. Evals or files on the machine show each cause:

1. Superpowers injects its `using-superpowers` skill at session start, after `/clear` and after a compaction. The text is 3,192 characters. It tells the model to invoke a skill on a 1% chance.
2. The global `CLAUDE.md` of the user names only superpowers skills.
3. The moskills session-start text was advisory. It said that another skill pack can drive ideation or planning.
4. The `preview` description told the model to let another brainstorming skill finish.
5. The moskills standard named superpowers first for three stages. The project `CLAUDE.md` imports that table.

PR #112 landed on `main` during this design. It fixed causes 3, 4 and 5, and it added the `"driver"` setting in `.moskills.json`. This spec builds on it. No eval measured #112.

Baseline (`docs/evals.md`, 2026-11-30): moskills leads 18 of 42 runs, and 15 of 42 when the global `CLAUDE.md` names superpowers. Those runs used a folder without `moskills init`, so the hook and the standard were silent. No measure exists for an initialised project.

## Goal

In an initialised project, the moskills skill runs each moment that moskills covers. A superpowers skill runs only for a moment that moskills does not cover.

## Options

| | 1. Hook only | 2. CLAUDE.md only | 3. Both, each for one job |
| --- | --- | --- | --- |
| Where the rule is | session-start hook text | the managed standard, imported by the project `CLAUDE.md` | the standard holds the rule; the hook points to it and adds the next step |
| Rank against superpowers | equal: both are hook text | higher: superpowers says that `CLAUDE.md` wins over skills | higher |
| Knows the project state | yes | no | yes |
| Present after a compaction | yes, injected again | yes, `CLAUDE.md` stays loaded | yes |
| Main risk | loses when the global `CLAUDE.md` names superpowers | static; no next step; no reminder at the moment of drift | two places to keep consistent |

The user approved option 3. After #112, `main` is option 2. This branch adds the hook layer and the proof.

## Design

```mermaid
flowchart LR
  S[Session start, clear, compact, resume] --> H{moskills context hook}
  H -->|no .moskills.json| Q[saved plan only, or silent]
  H -->|driver superpowers, MOSKILLS_LEAD=0, or superpowers not enabled| P[saved plan only]
  H -->|driver moskills and superpowers enabled| L[lead block + saved plan]
  L --> M[model]
  C[project CLAUDE.md: Stages and gates] --> M
  G[global CLAUDE.md snippet, pasted by the user] --> M
  M --> K[moskills skill for a covered moment]
```

The diagram shows the three places that state the rule, and when the hook prints the lead block.

### 1. The rule: "Stages and gates" in `base.md`

The table of #112 stays. One bullet is new. It names the superpowers skills that moskills replaces outside the table:

- a bug or a failed check: `/diagnose`, not `superpowers:systematic-debugging`;
- a check before work is called done: `/gatekeeper`, not `superpowers:verification-before-completion` or `superpowers:finishing-a-development-branch`.

### 2. The switch: `"driver"` in `.moskills.json`

- `moskills` is the default, also when the line is absent. `superpowers` gives the stages to the helper skills.
- `moskills sync` keeps the value. Before this branch, `sync` removed the line.
- `MOSKILLS_LEAD=0` turns off the lead block for one user or one session. `MOSKILLS_NO_CONTEXT=1` still silences the whole hook.

### 3. The hook: `moskills context --event SessionStart`

The hook entry has no matcher, so it runs at startup, resume, clear and compact. That stays. Superpowers does not inject at resume.

The hook prints the lead block only when three conditions are true. The folder has `.moskills.json`, the driver is `moskills`, and superpowers is enabled. The block comes before the saved plan lines. `UserPromptSubmit` output does not change.

Superpowers counts as enabled when `plugins/installed_plugins.json` in the Claude config folder has a `superpowers@` key, and no settings file sets it to `false`. The CLI reads the project `settings.local.json`, then the project `settings.json`, then the user `settings.json`. The first file that names the plugin decides. The check uses `grep` and `sed` only.

The block has three parts, 1,200 characters at most (about 300 tokens). A test holds that limit. Superpowers injects about 3,400 characters.

1. The rule, in one sentence, with its source: "Stages and gates" in `.claude/standard/base.md`, a project instruction.
2. Seven short lines: moment, moskills skill, the superpowers skill that it replaces.
3. One `Next step:` line chosen from the project state:

| State | Next-step line |
| --- | --- |
| Notes empty | No scope is recorded. Start with `moskills:preview`. |
| Notes filled, no run | A plan is recorded without a run. Start the run, then build with `moskills:tdd` or `moskills:modular-build`. |
| Run with open tasks | Run `<id>`, task `<id>` is next. Build it with `moskills:tdd`. |
| Run with all tasks proven, not accepted | All tasks of run `<id>` have proof. Invoke `moskills:gatekeeper`. |
| Run accepted, or Node absent | no line |

### 4. The global `CLAUDE.md`

moskills never edits it. `moskills doctor` prints one more line, `pack order:`. When the global `CLAUDE.md` names superpowers and does not name `.claude/standard/base.md`, doctor prints a warning and this snippet. The exit code of doctor does not change.

```markdown
## Skill packs: which one leads
In a project that has `.moskills.json`, moskills leads: follow "Stages and gates" in `.claude/standard/base.md` there.
Use a superpowers skill only for a moment that those stages do not cover. In other projects, the superpowers rules apply.
```

### Outside a moskills project

The hook stays silent (rule MSK-008, accepted). The plugin made a public promise to stay quiet in projects that did not opt in. `moskills init` is the opt-in.

## Not in scope

- Packs other than superpowers.
- A change to the user's global `CLAUDE.md` or to the plugin cache.
- A release, a version bump, an npm publish.
- A per-prompt lead reminder.
- New `when_to_use` lines. They wait for eval results that show a request with no skill.

## Proof

### Unit tests

- `tests/context-hook.test.cjs`: lead block present, absent, next-step line per state, size limit, opt-outs, order of the settings files.
- `tests/standard-routing.test.cjs`: the new bullet in `base.md`; `sync` keeps the driver.
- `tests/doctor-locks.test.cjs`: the `pack order:` line, the snippet, the eval fixture that holds the snippet.
- `tests/env-triggers.test.cjs`: the harness additions, with a stub `claude`.

### Evals

`evals/env-triggers.cjs` has four additions:

- `--init-project` runs `moskills init` in each run folder, so the standard and the hook are active. `--moskills DIR` names the checkout whose CLI does the init.
- The harness copies a `project/` folder next to a `case.yaml` into the run folder. It holds the saved notes or a plan.
- A `setup-prompts.txt` next to a `case.yaml` lists earlier turns of the same session. A `/compact` line compacts. The harness grades only the last prompt.
- `--min-pass N` sets the exit code for a threshold. The report has a `led by:` line.

Five new cases have the tag `lead`:

- a vague idea;
- "build it" after an approved plan;
- a build in several parts;
- "is it done?";
- a turn after a compaction.

They run with the 14 `routing` cases and the 3 `quiet` cases.

| Setup | Plugin and init | Global CLAUDE.md | Cases | Runs |
| --- | --- | --- | --- | --- |
| A before | `main` (#112: the rule in `CLAUDE.md` only) | none | routing + lead | 57 |
| B before | `main` | names superpowers | routing + lead | 57 |
| C after | branch | none | routing + lead + quiet | 66 |
| D after | branch | names superpowers | routing + lead | 57 |
| E after | branch | names superpowers + snippet | routing + lead | 57 |

Each case runs 3 times. All setups have both plugins enabled, in a project made by `moskills init`. Setups A and B also show what #112 does alone.

Cost: 294 runs, about $35 at API prices. The user did not approve API spend for this. The runs wait for a credential that does not bill the API, or for an approval.

Targets, for setups C and E:

- moskills leads at least 34 of 42 `routing` runs (baseline 18 and 15, outside a project).
- moskills leads at least 12 of 15 `lead` runs, and at least 2 of 3 after a compaction.
- The `quiet` cases call no skill in 9 of 9 runs.

Setup D has no target. It shows whether the snippet is necessary.

Which layer stays: if setups A and B already reach the targets, the hook loses its seven lines. It keeps the rule sentence and the next-step line.

Risk: `/compact` in a `claude -p` session with `--input-format stream-json` has no test with a real session yet. The report prints how many runs compacted. If none compacts, the case moves to `--resume`, and the report says so.

## Rules

Draft rules MSK-024 to MSK-031 in `docs/rules.md`.

## Calls made by the author

- Silent outside a moskills project.
- The switch is the `"driver"` line of #112, not a new `"lead"` line. The lead block has one more off switch, `MOSKILLS_LEAD=0`.
- The rule stays in `base.md`. A separate `lead.md` file would repeat the table of #112.
- `diagnose` is in the lead block. The request did not list it, but the baseline lost the bug stage.
- No new command. One doctor line.
- The hook does not read the session-start source. The text is the same for each source.
- The lead line starts with `Next step:`, because the saved plan already has a `Next:` line.

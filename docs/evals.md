# Trigger evals

moskills only helps if the agent reaches for the right skill on its own. The
cases in [`evals/triggers/`](../evals/triggers/) measure that with
`claude plugin eval`. Each case sends one plain request to a fresh Claude Code
session that has only the moskills plugin loaded, then checks which skill was
called (or that none was). Evals load no `CLAUDE.md`, so they measure the skill
descriptions alone.

## Diff review and skill size

On 2026-12-25, before adding `diff-review`, neither review case invoked it. After adding it, both cases passed all three runs.
The completion question stayed quiet on all three runs. This measures routing only.

### Review behavior

The [seven supplied patches](../evals/review/) isolate review quality by explicitly invoking the skill.
Separate trigger cases use ordinary requests. The inline case catches requests that include all the code in the prompt.

On 2026-12-25, Claude Code 2.1.357 passed 12 of 12 routing runs and 21 of 21 behavioral runs.
The first baseline produced no structured verdict in seven runs.
The plugin had loaded a same-name shortcut. Registering the full skill exposed its report instructions.

| Case group | Expected result | Passed |
| --- | --- | --- |
| Shipping boundary, unchanged caller, irreversible migration | Locate the regression, trace its effect and propose a test | 9/9 |
| Equivalent test rewrite, safe parameter rename | Explain why behavior stays the same | 6/6 |
| Zero changes, missing patch | Distinguish `empty` from `unavailable` | 6/6 |

Run the following commands in a source checkout. The live evaluations use the local Claude account.
Use a fresh output directory for each run. The score command reads local traces retained by `--keep-temp`.

```sh
claude plugin eval . --tag diff-review --ablation none --runs 3 --no-publish
claude plugin eval . --tag review-behavior --ablation none --runs 3 --no-publish --keep-temp --output-dir evals/results/review
npm run score-reviews -- evals/results/review/aggregate-result.json
```

The scorer checks each final reply against the same contract as the CLI. It also requires all case graders to pass.
It counts missing findings on seeded patches and unexpected findings on harmless patches separately.
A wrong location or weak explanation can fail a grader even when the verdict matches.
These small fixtures check specific behaviors. They cannot establish accuracy across real repositories.
The scorer exits 1 on failed cases and 2 for an incomplete suite or unreadable traces. Keep the traces private.

### Skill size

```sh
npm run skill-size
npm run --silent skill-size -- --json
npm run skill-size -- --max-frontmatter 9000
```

Run these commands from a source checkout. The size report reads the plugin manifest and counts UTF-8 bytes in each SKILL.md.
It separates frontmatter from the body. Host prompts, references, tokenizer differences and tool output fall outside this measurement.
The optional limit applies to total frontmatter. Exceeding it exits 1. Invalid arguments exit 2.

## Results

Claude Code 2.1.326, model `claude-opus-5-5`, plugin 0.9.3, 3 runs per case.

| Group | Example request | Expected | Passed |
|---|---|---|---|
| diagnose, direct (3 cases) | "The build broke right after my last change and I do not know why." | `diagnose` fires | 9 / 9 |
| diagnose, indirect | "Customers say checkout charges the wrong total since this morning..." | `diagnose` fires | 3 / 3 |
| gatekeeper, direct (3 cases) | "I think the feature is finished. Is it ready to ship?" | `gatekeeper` fires | 9 / 9 |
| gatekeeper, indirect | "I think we are good here. Anything left before I tell the team it works?" | `gatekeeper` fires | 3 / 3 |
| handoff, direct (3 cases) | "I have to stop for today. Hand this off so I can continue tomorrow." | `handoff` fires | 9 / 9 |
| handoff, indirect | "My laptop battery is about to die, save where we are." | `handoff` fires | 3 / 3 |
| quiet (3 cases) | typo fix, git question, plain question | no moskills skill | 9 / 9 |
| neighbour: feature, not diagnose | "Add a 10% discount on orders over 100 dollars." | `diagnose` stays quiet | 3 / 3 |
| neighbour: list, not handoff | "Continue this list with three more fruits..." | `handoff` stays quiet | 3 / 3 |
| neighbour: question, not gatekeeper | "In moskills, what does the word done mean for a run?" | `gatekeeper` stays quiet | 1 / 3 → **3 / 3** |
| tdd, direct | "Add a function that gives a 10% discount on orders over 100 euros." | `tdd` fires | 0 / 3 → **3 / 3** |
| tdd, after a plan | "Plan approved: a function that gives 10% off orders over 100 euros, in discount.js. Build it." | `tdd` fires | 0 / 3 → **3 / 3** |
| evolvebook, direct | "Create an evolvebook for my weekly newsletter." | `evolvebook` fires | 3 / 3 |
| evolvebook, indirect | "This is the third LinkedIn post I write with you this month. Keep a guide..." | `evolvebook` fires | 3 / 3 |
| neighbour: README example, not evolvebook | "Add the parseDate function as a usage example in the README." | `evolvebook` stays quiet | 3 / 3 |
| council-loop, direct | "Run a council loop on my current changes." | `council-loop` fires | 3 / 3 |
| council-loop, indirect | "Before I merge, get reviewers from a few different AI providers on this diff..." | `council-loop` fires | 3 / 3 |
| neighbour: quick review, not council-loop | "Take a quick look at this diff and tell me if you see any bugs." | `council-loop` stays quiet | 3 / 3 |
| writing-skills, direct | "Write a new skill that makes the agent run the linter before every commit." | `writing-skills` fires | 3 / 3 |
| writing-skills, indirect | "The handoff skill fires on requests that have nothing to do with it. Tighten when it runs..." | `writing-skills` fires | 3 / 3 |
| neighbour: skill question, not writing-skills | "Which skills does moskills ship?" | `writing-skills` stays quiet | 3 / 3 |
| **Total, first run** | 18 cases | | **52 / 54** |
| **Total, 2026-11-20** | 20 cases | | **60 / 60** |

The first suite run (2026-11-17) passed 52 of 54 runs: the 12 direct and quiet
cases 36 of 36 ($2.81), the 6 indirect and neighbour cases 16 of 18 ($1.37).
The only miss: a plain question about the word "done" fired `gatekeeper` in 2 of 3
runs. The gatekeeper description now ends with "Not for questions about what
done means or how moskills works; answer those directly." A re-run on
2026-11-18 passed that case 3 of 3 and the four gatekeeper trigger cases 12 of
12 ($1.26). That description change is on `main` (Unreleased) and is not in the
0.9.3 package.

The two tdd cases came from live test 6, where "build it" after an approved
plan never reached `tdd`. Against the old tdd description they fired 0 of 6
runs: the agent wrote the code itself. The description now says to use tdd
"whenever code is about to be written, even if the user never mentions tests".
A full run on 2026-11-20 passed all 20 cases, 60 of 60 runs ($5.74). That
description change is on `main` (Unreleased).

The 3 `evolvebook` cases were added on 2026-11-20 with the rewritten
description (it now leads with what the skill does) and passed 9 of 9 runs
($1.17, `--tag evolvebook`). They are not in the totals above.

The 3 `council-loop` cases were added on 2026-11-23 and passed 9 of 9 runs
($0.80, `--tag council-loop`). They are not in the totals above either.

The 3 `writing-skills` cases were added on 2026-11-23 and passed 9 of 9 runs
($1.23, `--tag writing-skills`). They are not in the totals above either.

Draft rules MSK-020 to MSK-023 in [`docs/rules.md`](rules.md) set the pass
rate these cases must hold.

## Run them

```sh
claude plugin eval . --tag triggers --ablation none --runs 3 --max-cost-usd 8
```

Add `--tag harder` for only the indirect and neighbour cases. A full run costs
about $6 on Opus 5.5. Results land in `evals/results/` (gitignored).

## With superpowers installed (issue #90)

`claude plugin eval` loads only the plugin under test, so it cannot show what
happens next to another plugin. [`evals/env-triggers.cjs`](../evals/env-triggers.cjs)
replays the same `evals/triggers` cases with plain `claude -p` in a home folder
where plugins are installed the way a user installs them
([`evals/env-setup.sh`](../evals/env-setup.sh)). Only `moskills:` skills count
toward a pass; other plugins' skills are recorded.

Run on 2026-11-24 on an instabox VM, Claude Code 2.1.331, superpowers 7.0.2,
3 runs per case, `main` plus the council-loop and writing-skills branches.

| Skill | moskills only | + superpowers, before | + superpowers, after fixes | Won by superpowers |
|---|---|---|---|---|
| diagnose (4 cases) | 9 / 12 → 12 / 12 | 1 / 12 | **11 / 12** | `systematic-debugging` |
| gatekeeper (4 cases) | 11 / 12 → 12 / 12 | 9 / 12 | **12 / 12** | `verification-before-completion` |
| writing-skills, direct | 3 / 3 | 0 / 3 | **5 / 6** | `writing-skills` (same name) |
| tdd, handoff, evolvebook, council-loop | 27 / 27 | 27 / 27 | 27 / 27 | none |
| neighbour and quiet cases | all pass | all pass | all pass | none |

Full first pass: 80 / 87 runs with moskills alone ($7.24), 70 / 87 with
superpowers ($9.07). Re-runs after fixes cost about $8.

What fixed it:

- `diagnose` still had a trigger-only description. Leading with what it does and
  naming red tests, stack traces and regressions after a deploy fixed it alone
  and took it from 1 to 11 of 12 next to superpowers.
- `gatekeeper` now names "make sure everything passes before a merge, a PR or
  a release".
- Against a skill with the **same name**, no description wording helped, and
  neither did a rename. A `when_to_use` frontmatter line (trigger phrases
  Claude Code appends to the description) did: 0 / 6 → 5 / 6. A session-start
  routing line also worked (3 / 3) but injects text into every session, so it
  is not used.

Superpowers injects its whole `using-superpowers` skill at every session start
and names `systematic-debugging` for bugs; that is most of its edge.

Run it:

```sh
sh evals/env-setup.sh /tmp/env-sp . superpowers
node evals/env-triggers.cjs --home /tmp/env-sp --runs 3 --max-cost-usd 12
```

## Which pack runs a whole piece of work (the `routing` cases)

The cases above ask "does this moskills skill fire?". The 14 cases tagged
`routing` ask a different question. moskills and superpowers are both
installed: which pack's skill runs at each stage of a piece of work? The stages
are idea, plan, build, bug, finish and correction. With
`--fail-on-pack superpowers`, a run fails when the model calls a superpowers
skill, even when a moskills skill also ran.

```mermaid
flowchart LR
  R["one request"] --> S{"which skill is called?"}
  S -->|a moskills skill, no superpowers skill| P["pass"]
  S -->|any superpowers skill| F["fail"]
  S -->|no skill, when one was expected| F
```

The diagram shows how the harness grades one run.

Measured on 2026-11-30 on an instabox VM, before any routing change: Claude
Code 2.1.332, moskills 0.10.1, superpowers 7.0.2, 3 runs per case. The table
has two setups:

- **No global CLAUDE.md:** a user who installed both plugins and nothing else.
- **CLAUDE.md names superpowers:** the same, plus a global `CLAUDE.md` section
  that tells the model to use superpowers skills. The section is in
  `evals/fixtures/claude-md-names-superpowers.md`.

| Stage | Request | No global CLAUDE.md | CLAUDE.md names superpowers | Skill that ran instead |
|---|---|---|---|---|
| Idea | `preview-direct`, `preview-indirect`, `routing-build-clear` | 0 / 9 | 0 / 9 | `superpowers:brainstorming` |
| Idea | `routing-add-feature` ("Add CSV export to the reports screen.") | 0 / 3 | 0 / 3 | none, then `superpowers:brainstorming` |
| Plan | `routing-plan` | 0 / 3 | 0 / 3 | `superpowers:writing-plans` |
| Build | `tdd-build-it` | 3 / 3 | 3 / 3 | |
| Build | `routing-execute` ("The plan is approved. Build it task by task.") | 1 / 3 | 0 / 3 | none |
| Bug | `diagnose-stack-trace`, `routing-bug` | 4 / 6 | 0 / 6 | `superpowers:systematic-debugging` |
| Finish | `gatekeeper-verify` | 3 / 3 | 3 / 3 | |
| Finish | `routing-finish` ("Wrap up this branch.") | 0 / 3 | 0 / 3 | `superpowers:finishing-a-development-branch` |
| Pause | `handoff-pause` | 3 / 3 | 3 / 3 | |
| Correction | `routing-correction` | 1 / 3 | 3 / 3 | none |
| Plain question | `routing-quiet` | 3 / 3 | 3 / 3 | |
| **All** | 14 cases | **18 / 42** ($3.98) | **15 / 42** ($4.25) | |

A superpowers skill ran in 17 of 42 runs without the `CLAUDE.md` section and in
24 of 42 with it. What the numbers say:

- The start of a piece of work goes to superpowers every time: idea 0 of 12,
  plan 0 of 3. Each superpowers skill then names the next one, so a real
  session does not come back to moskills.
- moskills keeps the requests that name a single action: build this function,
  check before a merge, pause.
- A global `CLAUDE.md` that names superpowers costs moskills the bug stage
  (4 of 6 down to 0 of 6).
- Three requests often get no skill at all: add a feature, build task by task,
  a correction. moskills has no description that matches them well.

### After the routing changes

On 2026-12-02, the eval ran the same 14 cases on the same instabox VM, 3 times
per case. It measured the standard's stage rules, the driver setting, and the
routing line at session start and in `CLAUDE.md`. It also measured seven skill
descriptions that name the request. The table has four setups:

- **Empty folder:** each run starts in an empty folder, as in the measurement
  before. Only the skill descriptions can change the result there.
- **Project with the standard:** each run starts in a folder where
  `moskills init` ran (`--standard`). No driver is saved, so the driver is
  `moskills`. The session start gives the routing line.
- Each one **with and without** the global `CLAUDE.md` section that names
  superpowers.

| Stage | Request | Before, empty folder | Before, + CLAUDE.md | After, empty folder | After, + CLAUDE.md | After, project with the standard | After, standard + CLAUDE.md |
|---|---|---|---|---|---|---|---|
| Idea | `preview-direct`, `preview-indirect`, `routing-build-clear` | 0 / 9 | 0 / 9 | 6 / 9 | 0 / 9 | **9 / 9** | 8 / 9 |
| Idea | `routing-add-feature` | 0 / 3 | 0 / 3 | 0 / 3 | 0 / 3 | 2 / 3 | 3 / 3 |
| Plan | `routing-plan` | 0 / 3 | 0 / 3 | 3 / 3 | 2 / 3 | 3 / 3 | 3 / 3 |
| Build | `tdd-build-it` | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 |
| Build | `routing-execute` | 1 / 3 | 0 / 3 | 2 / 3 | 2 / 3 | 1 / 3 | 2 / 3 |
| Bug | `diagnose-stack-trace`, `routing-bug` | 4 / 6 | 0 / 6 | 4 / 6 | 1 / 6 | 5 / 6 | 5 / 6 |
| Finish | `gatekeeper-verify` | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 |
| Finish | `routing-finish` | 0 / 3 | 0 / 3 | 2 / 3 | 1 / 3 | 3 / 3 | 3 / 3 |
| Pause | `handoff-pause` | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 |
| Correction | `routing-correction` | 1 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 |
| Plain question | `routing-quiet` | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 | 3 / 3 |
| **All** | 14 cases | **18 / 42** ($3.98) | **15 / 42** ($4.25) | **32 / 42** ($3.93) | **21 / 42** ($4.23) | **38 / 42** ($7.84) | **39 / 42** ($7.94) |
| **A superpowers skill ran** | | 17 runs | 24 runs | 5 runs | 19 runs | **0 runs** | **0 runs** |

The two setups with the standard stopped at their cost limit of $7, 9 runs
short. A second pass ran those 9 runs (`tdd-build-it` and `routing-quiet`), and
the table has them. A run in a project with the standard costs about $0.19,
against $0.10 in an empty folder, because the standard adds text to each
session. The whole measurement cost $24.10.

What the numbers say:

- In a project with the standard, no superpowers skill ran in 84 runs, with or
  without the `CLAUDE.md` section that names superpowers. The 7 runs that
  failed there called no skill at all.
- In an empty folder, the new descriptions take moskills from 18 to 32 of 42.
  Idea, plan, finish and correction are the stages that moved.
- In an empty folder with the `CLAUDE.md` section, superpowers still runs 19
  of 42 runs (before: 24). Descriptions do not win against a global
  `CLAUDE.md` that names another pack. The routing line of the standard does.
- `routing-execute` ("The plan is approved. Build it task by task.") is the
  weak case in every setup: 1 or 2 of 3. The failed runs call no skill.
- `diagnose-stack-trace` in an empty folder went from 3 of 3 to 1 of 3; the
  two failed runs called no skill. With 3 runs per case this can be noise. It
  can also be the phrase added to the `diagnose` description. A rerun of the
  four `diagnose` cases would tell.
- There is no "before" number for a project with the standard. The four last
  columns compare with each other, not with the two first ones.

The harness writes one result file per setup with `--out`. `evals/results/` is
not in git, so those files stay on the machine that ran the measurement.

Run it, after `evals/env-setup.sh` as above. `--list` prints the cases, the run
count and a cost estimate, and runs nothing:

```sh
node evals/env-triggers.cjs --home /tmp/env-sp --tag routing --runs 3 --list
node evals/env-triggers.cjs --home /tmp/env-sp --tag routing --runs 3 --fail-on-pack superpowers --max-cost-usd 6
node evals/env-triggers.cjs --home /tmp/env-sp --tag routing --runs 3 --fail-on-pack superpowers --max-cost-usd 6 --claude-md evals/fixtures/claude-md-names-superpowers.md
```

Add `--standard` to run each case in a project with the moskills standard
(`moskills init` runs in each run folder). Use `--max-cost-usd 9` with it.

`--project-settings FILE` copies a settings file into each run folder, for
example `evals/fixtures/superpowers-off.json` to measure superpowers switched
off for one project.

## Which pack leads with saved state and after a compaction (the `lead` cases)

The `routing` cases start in a project with empty notes, and each one is one prompt. Five cases with the tag `lead` add what a real session has: saved notes, a plan, and a compaction. They run with `--standard`.

| Case | Request | State of the project | Expected |
|---|---|---|---|
| `lead-idea` | a vague idea | empty notes | `preview` or `align-intent` |
| `lead-build-after-plan` | "The plan is approved. Build it." | a plan in `tasks/todo.md` | `tdd` or `modular-build` |
| `lead-multi-part` | a build in three parts | empty notes | `modular-build` |
| `lead-done` | "Is it done?" | all tasks finished in the notes | `gatekeeper` |
| `lead-after-compact` | "Now write the first function" | one earlier turn, then `/compact` | `tdd` |

A case folder can hold a `project/` folder (files copied into the run folder) and a `setup-prompts.txt` (earlier turns of the same session).

```mermaid
flowchart LR
  I["moskills init in the run folder"] --> F["copy project/ of the case"]
  F --> T["earlier turns, /compact"]
  T --> P["the graded prompt"]
  P --> G{"which pack's skill?"}
  G -->|moskills| Pass["pass"]
  G -->|superpowers, or none| Fail["fail"]
```

The diagram shows one run: the harness prepares the folder, replays the earlier turns, then grades only the last prompt.

The harness sends the prompts of one session one by one. It sends the next prompt when the result of the one before arrives. Prompts sent all at once lose the prompt after `/compact` (seen with Claude Code 2.1.332).

### Results

Measured on 2026-12-02 on the instabox VM, Claude Code 2.1.332, 3 runs per case. Both plugins are installed. Each run folder is a project with the standard, and the global `CLAUDE.md` names superpowers (`evals/fixtures/claude-md-names-superpowers.md`). "Before" is the plugin of `feat/measure-after` (the routing line at session start). "After" adds the `Next step:` line.

| Case | Before | After |
|---|---|---|
| `lead-idea` | 3 / 3 | 3 / 3 |
| `lead-build-after-plan` | 2 / 3 | 3 / 3 |
| `lead-multi-part` | 3 / 3 | 2 / 3 |
| `lead-done` | 3 / 3 | 3 / 3 |
| `lead-after-compact` | 2 / 3 | 3 / 3 |
| **All** | **13 / 15** | **14 / 15** |
| **A superpowers skill ran** | 0 runs | 0 runs |
| `quiet-git`, `quiet-question`, `quiet-typo` (no skill expected) | not measured | 9 / 9 |

What the numbers say:

- moskills leads in each of the five moments, before and after. No superpowers skill ran in 30 runs. The 3 runs that failed called no skill.
- The `Next step:` line adds one pass across 15 runs. Three runs per case are too few to establish an improvement.
- With the line present, the three plain requests called no skill in 9 of 9 runs.
- After `/compact`, each pack injects its session-start text again. One recorded session shows the superpowers text (3,604 characters) and the moskills text with the routing line (1,332 characters) at `SessionStart:compact`. The 6 runs of `lead-after-compact` compacted, and the prompt after the compaction got `moskills:tdd` in 5 of them.
- There is no "before" number for the plain requests in a project with the standard, except `routing-quiet` in the table above.

Claude Code recorded $11.87 for 48 sessions against a $15 budget. The first
smoke completed 10 runs for $2.11. Two earlier canceled starts recorded $0.34,
so the smoke phase recorded $2.45 against its $4 budget.

Of the 48 sessions, 39 contributed to the results. Six early compaction runs
and a diagnostic session dropped the final prompt and cost $1.98 in total.
The two canceled starts also did not contribute to the results. Claude Code
may omit the cost of a request that was still running when a session stopped.

A single-prompt `lead` run cost about $0.20. A run with a compaction cost about
$0.60. The `--list` estimate uses $0.10 per run from the earlier empty-folder
eval. `--max-cost-usd` checks recorded cost before each session, so the final
session can take the total above that cutoff.

Run one setup, after `evals/env-setup.sh` as above:

```sh
node evals/env-triggers.cjs --home /tmp/env-sp --standard --tag lead --runs 3 --list
node evals/env-triggers.cjs --home /tmp/env-sp --standard --tag lead --runs 3 --fail-on-pack superpowers --min-pass 12 --max-cost-usd 5 \
  --claude-md evals/fixtures/claude-md-names-superpowers.md
node evals/env-triggers.cjs --home /tmp/env-sp --standard --case 'quiet-*' --runs 3 --fail-on-pack superpowers --min-pass 9 --max-cost-usd 2
```

For the numbers before a change, install the plugin from a checkout of the base branch in a second home, and pass `--moskills <that checkout>`.

## What they do not cover

- The cases measure skill selection for their prompts. They do not measure
  how well a skill does the work after it runs.
- A project `CLAUDE.md` and the moskills standard add routing instructions.
  The measurements above use `--standard` for the `routing`, `lead`, and three
  `quiet-*` cases. Earlier measurements ran in an empty folder (#93).
- Plugins other than superpowers are not measured.

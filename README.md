# moskills

[![CI](https://github.com/Mouad1/moskills/actions/workflows/npm-checks.yml/badge.svg?branch=main)](https://github.com/Mouad1/moskills/actions/workflows/npm-checks.yml)
[![npm](https://img.shields.io/npm/v/moskills)](https://www.npmjs.com/package/moskills)
[![trigger evals](https://img.shields.io/badge/trigger%20evals-63%20cases-brightgreen)](docs/evals.md)

Rules, skills and hooks that make an AI coding agent agree on the work, prove each step, and stop before it says "done".

- You ask in plain words. The agent picks the skill.
- Each step has a gate: a check, a screenshot or your approval.
- A changed file makes the proof stale, and moskills refuses the commit.

It works as a Claude Code plugin. OpenCode V2 gets native commands and a plugin. Codex, Antigravity and other agents use the CLI.

![How a task moves through moskills, and what starts each skill](docs/diagrams/moskills-flow.png)

## Before and after: what actually happens

Each guard stops a real way AI coding sessions break down.

| Guard | Before | After |
|---|---|---|
| **Visual proof (`--shot`)** | An agent claims it checked the UI with no image, an old image, or a blank crash screen. | The gate rejects missing, stale, blank, transparent, or fake images. moskills saves only the image hash, so proof stays portable. |
| **Red-first test proof** | An agent runs a trivial check like `true`, and every task still looks green. | `run-state wrap` tracks prior real failures and prints `seen failing: yes` or `never`. It also scrubs secrets before saving. |
| **SHA-256 trust fence** | Cloned `STATE.md` or `run.json` files mix hidden orders into the same prompt block as trusted commands. | Context hooks lock project text inside a unique SHA-256 fence across Claude Code, OpenCode, and Antigravity. Trusted commands stay outside. |
| **Strict CLI and skill lint** | A flag typo like `--autocomplete` exits zero without finishing the task, and docs drift from code. | Unknown flags fail before changing state and suggest the closest flag. Automated lint checks shipped skills and docs for drift and hidden hazards. |
| **Finished-product spec check** | Project specs cover the happy path only and miss reload, empty states, retries, or setup errors. | `/preview` and the independent builder check those five edge cases and require one "Must not break" rule before coding. |
| **Git commit gate** | Code changes after a test runs, and stale work reaches Git. | The Git pre-commit hook checks staged files against recorded proof and blocks the commit until checks pass again. |

## Install

**Claude Code**, inside Claude Code:

```text
/plugin marketplace add Mouad1/moskills
/plugin install moskills@moskills
/moskills-init
```

**OpenCode V2**, in a terminal:

```sh
npm install -g moskills
cd your-project && moskills init --opencode
```

**Other agents**, in a terminal:

```sh
npm install -g moskills
cd your-project && moskills init --agents
```

`--opencode` implies `--agents`. It writes native `.opencode/commands/`, an
auto-discovered soft-gate plugin in `.opencode/plugins/moskills/`, project skills
in `.agents/skills/`, and the managed `AGENTS.md` block. It does not edit
`opencode.json(c)` and does not copy a second set of skills. Start a new
OpenCode session after `init` or `sync` so it loads the new commands and plugin.

Run `init` once per project. Then ask the agent: "Build this feature" or "Fix this bug". Updates, uninstall and the file list are in the [install guide](docs/install.md); host details are in [hosts](docs/hosts.md).

## What starts each skill

| Starts | Skill | What it does |
|---|---|---|
| Always on (hooks) | Context | Puts the scope (SHA-256 fenced as data) and the next step into every prompt and after compaction. |
| Always on (hooks) | Commit gate | Refuses `git commit` when a proof is missing, failed or stale. |
| Always on (hooks) | Version notice | Says at session start when a newer moskills exists. |
| Always on (hooks) | Visual flag | Marks a task after a UI edit. A verified `--shot` screenshot or your look is then required. |
| Agent picks it | `/preview` | Turns a vague idea into a spec and a one-page PRD that you approve. |
| Agent picks it | `/align-intent` | Fixes the goal, scope, success criteria and rule IDs before code. |
| Agent picks it | `/tdd` | Writes a failing test, then the code, and records the proof. |
| Agent picks it | `/diagnose` | Reproduces a bug and finds the root cause before any fix. |
| Agent picks it | `/diff-review` | Finds regressions in a patch and shows which changed files match current proof. |
| Agent picks it | `/gatekeeper` | Answers "is it done?" with the checks: Finished or Still not done. |
| Agent picks it | `/handoff` | Saves the exact next step so the next session can continue. |
| Agent picks it | `/checkpoint` | Records progress, evidence and blockers after a milestone. |
| Agent picks it | `/modular-build` | Builds an app one module at a time. You accept each module. |
| Agent picks it | `/design-system` | Keeps one `design.md` with the colours, type and spacing of the UI. |
| Agent picks it | `/playground` | Makes one HTML page with sliders when you must change a value to see a result. |
| Agent picks it | `/system-map` | Maps modules and dependencies before a change to unfamiliar code. |
| Agent picks it | `/shared-language` | Keeps one term per concept in a glossary that the lint checks. |
| Agent picks it | `/learn` | Turns a correction into a rule in `tasks/lessons.md`. |
| Agent picks it | `/project-dna` | Records a decision and a replay prompt to build the same thing again. |
| You ask | `/council-loop` | Asks reviewers from other model providers and loops until they agree. |
| You ask | `/compress-input` | Makes the agent reply in fewer words. |
| You ask | `/writing-skills` | Writes or changes a skill, with trigger tests and evals. |
| You ask | `/evolvebook` | Keeps one guide per kind of job that improves on each run. |

"Agent picks it" means the agent starts the skill from your words or from the situation. A slash command starts any skill directly. The [trigger evals](docs/evals.md) test each "Agent picks it" skill on a direct request and an indirect request.

Note on `/council-loop`: how the agent reaches the other providers depends on the host. Some hosts have a delegate tool for other models, and other hosts use each provider's CLI. The report says how many providers took part.

## Review a change

Ask "What bugs could still slip through this diff?" The agent checks callers, removed tests and failure paths.
Each finding gives a location, an input and a regression test.

To inspect the evidence directly, run one of these commands from the project root.

```sh
# Local edits, including staged and untracked files
moskills run-state diff-report

# Only commits on this branch since it split from origin/main
moskills run-state diff-report --base origin/main --pr
```

The [report](docs/command-reference.md#diff-review) lists missing proof even when the run passed.
It works offline. Check that the local target ref is current before sharing the report.

## Check a skill report

Run `moskills contract list` to see the ten supported skills. Check a single report with the following commands.

```sh
moskills contract show diff-review
moskills contract check diff-review review.md --json
```

The [output contract](docs/command-reference.md#skill-output-contracts) catches missing evidence fields and incomplete findings.
A valid report can still describe a failure. The [Claude review check](docs/hosts.md#claude-code-review-check) is optional.

## Scenario 1: a new project without a UI

```mermaid
flowchart LR
  A[Idea] -->|/preview| B[Spec you approve]
  B -->|/align-intent| C[Scope and rules]
  C -->|/tdd| D[Code with proof]
  D -->|/gatekeeper| E[Done]
  E -->|/handoff| F[Next session]
```

| You say | What starts | What happens |
|---|---|---|
| "I want a CLI that renames photos by date." | `/preview` | The agent asks one question at a time and writes a spec. You approve it. |
| "Pin down what done means for the first version." | `/align-intent` | The agent writes the goal, the non-goals and the rules with their checks. |
| "Build it." | `/tdd` | Each task starts with a failing test. The check result is recorded. |
| (You edit a file after the test ran.) | Commit gate | The proof is stale. The commit is refused until the test runs again. |
| "The build broke." | `/diagnose` | The agent finds the root cause before it changes code. |
| "Is it done?" | `/gatekeeper` | The agent runs the checks and reports Finished or Still not done. |
| "Save where we are, I must stop." | `/handoff` | The next session starts at the exact next step. |

## Scenario 2: a project with a UI

```mermaid
flowchart LR
  A[App idea] -->|/modular-build| B[Module list]
  B -->|/design-system| C[design.md]
  C -->|/tdd| D[One module built]
  D -->|visual flag| E[Screenshot or your look]
  E -->|/gatekeeper| F[Module accepted]
  F -->|next module| D
```

| You say | What starts | What happens |
|---|---|---|
| "Build a booking app: auth, calendar, payments." | `/modular-build` | The agent splits the app into modules. You accept the order. |
| "Pick the colours and spacing for the app." | `/design-system` | The agent writes one `design.md`. The UI code uses only those values. |
| "Build the calendar module." | `/tdd` | Tests first, then the code, with recorded proof. |
| (The agent edits a UI file.) | Visual flag | The task needs a screenshot or your look before it is done. |
| "I can't picture how the price changes with the duration." | `/playground` | The agent makes one HTML page with sliders for the price inputs. |
| "Is the calendar module done?" | `/gatekeeper` | Every check and the visual check must pass. Then you accept the module. |
| "No, we always use pnpm here." | `/learn` | The agent records the rule in `tasks/lessons.md`. |

## Clear output: STE80 and the output ladder

Agents often write long, vague text, or draw a diagram where one sentence is enough. moskills gives them two rules for everything that they write for a reader.

### STE80: short, literal text

STE80 is a subset of ASD-STE100, the Simplified Technical English of aircraft maintenance manuals.

- A step has 20 words or fewer. Other sentences have 25 words or fewer.
- A step gives one action, in the imperative and the active voice.
- One term names one concept. The project glossary lists the words to avoid.

```text
Before: It might be a good idea to run the tests again once the config has been updated, just to be safe.
After:  Update the config. Then run the tests again.
```

STE80 applies to specs, plans, handoffs, reports, PR descriptions and skill steps. It does not apply to chat replies or code.

### The output ladder: text first, a picture only when it helps

The agent starts with text. It goes up one rung only when a named trigger applies.

| Rung | Trigger | Output | Example request |
|---|---|---|---|
| 1. Text | Default | STE80 text | "Is the calendar module done?" |
| 2. Diagram | 3 or more connected parts: a flow, a structure, dependencies | Mermaid diagram and text | "How do the modules depend on each other?" |
| 3. Page | You must change a value to see the result | One HTML page with sliders (`/playground`) | "I can't picture how the price changes with the duration." |
| 4. Animation | A change over time that a still picture cannot show | Not available yet | — |

When two rungs apply, the agent uses the lower rung. Each diagram or page comes with text that gives the conclusion.

### The check

`moskills ste-lint` checks any Markdown file against the STE80 rules:

```sh
moskills ste-lint --glossary docs/glossary.md docs/*.md
```

`/preview`, `/handoff`, `/checkpoint`, `/gatekeeper` and `/project-dna` run this check on the files that they write. The moskills skills, standard and README pass it too. Details: [STE80 and the output ladder](docs/ste80.md).

## What `init` adds to your project

- **Rules** in `.claude/standard/`, imported by `CLAUDE.md`. `moskills sync` upgrades them.
- **Skills and commands** in `.claude/skills/` and `.claude/commands/`.
- **OpenCode V2** with `--opencode`: commands in `.opencode/commands/`, a soft-gate plugin in `.opencode/plugins/moskills/`, skills in `.agents/skills/`, and the `AGENTS.md` block.
- **Your files**, created once and never overwritten: `docs/prd.md`, `docs/rules.md`, `.claude/STATE.md` and `tasks/`.
- **Guards**: a Git pre-commit hook, the Claude Code hooks above, and the OpenCode plugin when enabled.

`moskills doctor` reports drift. `moskills status` prints the goal, the finished work, the blockers and the next step.

## More docs

- [Quick start](docs/quick-start.md), [command reference](docs/command-reference.md), [install guide](docs/install.md)
- [Architecture](docs/architecture.md), [agent hosts](docs/hosts.md), [Live Flow](docs/trace.md), [diagrams](docs/diagrams/README.md), [STE80 writing rules](docs/ste80.md)
- [Trigger evals](docs/evals.md), [changelog](CHANGELOG.md), [roadmap](docs/roadmap.md)

Do not push directly to the default branch. Push a branch and open a pull request. Run `npm test` before you do.

Built by [Mouad Belghiti](https://belghitis.com).

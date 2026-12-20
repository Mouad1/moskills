# Command Reference

moskills installs slash commands into `.claude/commands/`. Each command points to a matching skill in `.claude/skills/`. OpenCode V2 projects can also get native `.opencode/commands/` files with `moskills init --opencode`; see [agent hosts](hosts.md). Agents without slash commands (Antigravity, Codex) pick the same skills from their descriptions; see [Terminal commands](#terminal-commands-moskills-cli) for the `moskills` command itself.

## /preview

Purpose: turn a vague idea into a concrete written spec before any code is written.

Use when a feature request, spike, or product idea needs to be explored before locking intent or starting implementation.

Flow:

```text
Explore context -> Detect frontend -> Clarify -> Propose approaches -> Present design -> Write spec -> Hand off to /align-intent
```

Visual Companion: when the project is frontend (Angular, React, Vue, HTML/CSS), a browser-based mockup server starts automatically using the bundled scripts in `.claude/skills/preview/scripts/`. No external plugins required. For backend projects it is offered with consent.

Session resume: if a previous session is alive (`.preview/*/state/server-info`), it is resumed instead of starting fresh.

Expected output:

```text
Date:
Topic:
Chosen Approach:
Architecture:
Components:
Data Flow:
Error Handling:
Testing:
Non-goals:
Open Questions:
```

Rules:

- One question per message.
- No code until spec is approved.
- Decompose multi-subsystem scope before speccing.
- Next step after approval is always `/align-intent`.

## /design-system

Purpose: keep one design file (`design.md`) that every screen and component follows, checked by a tool and turned into code values.

Use when choosing colors, type, spacing, the app shell, a component list, or a screen's layout and states.

Parts, built in order: `tokens`, `shell`, `components`, `screen <name>`. `/preview` reads `design.md` before any mockup and writes the user's picks back into it.

| Command | Purpose |
|---|---|
| `moskills design init` | Write a `design.md` skeleton with starter tokens (never overwrites) |
| `moskills design check [--complete] [--json]` | Check color values, WCAG contrast pairs (light and dark), and that screens only use declared components; exit 1 on errors |
| `moskills design css [--out <file>]` | CSS variables from the tokens: `:root`, a `prefers-color-scheme: dark` block, and a `[data-theme="dark"]` override |

## /align-intent

Purpose: prevent coding before agreement.

Use when requirements, scope, inputs, outputs, constraints, success criteria, or non-goals are unclear.

Expected output:

```text
Input:
Action:
Output:
Success:
Non-goals:
Risks:
```

Rules:

- Ask targeted questions.
- Prefer multiple-choice questions when practical.
- Stop when the intent model is clear enough to guide implementation.
- Update `.claude/STATE.md` when durable context changes.

## /shared-language

Purpose: create a shared glossary for devs, agents, and domain experts.

Use when project jargon, business terms, acronyms, or repeated explanations are slowing the work down.

Expected output:

```text
Term:
Meaning:
Use When:
Avoid Saying:
Code Names:
Example:
```

Rules:

- Do not invent domain terms.
- Mark uncertain meanings as unknown.
- Use the shared language in code names and tests when it is clear.

## /system-map

Purpose: show module relationships before changing code.

Use when architecture, module boundaries, dependency direction, or data flow matters.

Expected output:

```text
View:
Scope:
Modules:
Data Flow:
External Dependencies:
Risk Areas:
Recommended Change Boundary:
```

Modes:

- Zoom-Out: map major modules and system-level relationships.
- Zoom-In: map one module, its public surface, inputs, outputs, dependencies, and risks.

## /tdd

Purpose: create a fast feedback loop while building behavior.

Use when a feature, bugfix, or behavior change can be protected by tests.

Flow:

```text
Red -> Green -> Refactor
```

Rules:

- Write the failing test first when testing is practical.
- Confirm the test fails for the right reason.
- Implement the smallest fix.
- Run the test again before claiming success.
- When the behavior adds an entry point or data that a user owns, add the abuse cases: no identity, another user's ID, invalid input sent past the UI, a single-use token used twice ([security](security.md)).

## /diagnose

Purpose: debug from evidence instead of guessing.

Use for bugs, failing tests, broken builds, regressions, or unexpected behavior.

Expected output:

```text
Symptom:
Reproduction:
Evidence:
Root Cause:
Fix:
Verification:
```

Rules:

- Reproduce before fixing.
- Test one hypothesis at a time.
- Use `/tdd` when a regression test can capture the issue.

## /checkpoint

Purpose: record a factual audit trail during work.

Use during long work, after meaningful file changes, before context changes, or before handing work back to another agent.

Expected output:

```text
Date:
Working:
Current:
Blocker:
Git Delta:
Commands Run:
Next:
```

Rules:

- Keep entries short and factual.
- Say `none` when there is no blocker.
- Never claim tests passed unless command output was observed.

## /gatekeeper

Purpose: validate work before completion.

Use before saying work is done, fixed, complete, or ready.

Expected output:

```text
Intent Model Checked:
Commands Run:
Feedback Loops:
Passing:
Failing:
Unknown:
Regression Risk:
Final Decision:
```

Rules:

- Run available checks when safe.
- Compare observed results against the active intent model.
- Report failing and unknown checks clearly.
- Do not treat unknown checks as passing.

## /council-loop

Purpose: a code change leaves the loop with every reviewer approving, or with the open disagreement escalated to the user.

Use when code changes need high-confidence multi-model review, before or after filing a pull request, or when the user says "council", "council loop", "council-loop", "multi-model review", or asks for consensus code review.

Flow:

```text
Scope & Baseline -> Convene Council (Parallel Dispatch) -> Triage Findings & Run Checks -> Loop Delta Until Agreement -> Consensus Report
```

How it works:

- Picks the strongest reasoning model from 3 distinct providers at run time: `orchestrator_capabilities` in T3 Code; elsewhere one native subagent for the host provider and each other provider's own CLI in read-only mode. With fewer than 3 providers it names the missing ones and records `Providers: N of 3`.
- Dispatches read-only reviewer delegates in parallel to review the exact merge-base to working-tree diff and intent.
- Delegates return structured findings with stable IDs (`[D1-1]`), severity (`blocker`, `should`, `nit`), score out of 10, and verdict (`APPROVE` or `CHANGES`).
- The primary agent acts as the Council Chair: verifies findings independently, makes minimal targeted fixes, refutes invalid feedback with evidence, declines out-of-scope nits, and arbitrates conflicting opinions.
- Subsequent rounds review only delta diffs and open findings until all delegates agree, up to a strict budget (default 3 rounds, max 5 for security/concurrency).
- Deadlocks or budget expirations are escalated to the human user with a balanced 2-3 line summary.

Expected output (Council Review table and findings ledger):

```markdown
## Council review

Rounds: 2
Providers: 3 of 3
Status: Consensus Reached

| Delegate | Provider | Model | Round 1 | Round 2 | Final Verdict |
| --- | --- | --- | --- | --- | --- |
| Delegate 1 | Anthropic | <model id as reported> | 7/10 (CHANGES) | 9/10 (APPROVE) | Approved |
| Delegate 2 | OpenAI | <model id as reported> | 8/10 (CHANGES) | 10/10 (APPROVE) | Approved |
| Delegate 3 | Google | <model id as reported> | 7/10 (CHANGES) | 9/10 (APPROVE) | Approved |

### Findings Ledger
- [D1-1] [blocker] auth.ts:42 Session expiry unhandled -> Resolved: added expiry check.
- [D2-1] [should] cache.ts:15 Key collision on null -> Resolved: sanitized key generation.
- [D3-1] [nit] utils.ts:88 Suggests extra helper -> Declined: out of scope, inline code is clear.
```

Rules:

- Minimal diffs: fix only real bugs and regressions; fight aggressively against scope creep.
- Run tests and verification checks before every review round; never send broken code.
- Record truthful scores: never fabricate approval or guess missing scores.
- Reviewers are strictly read-only; delegates must never edit files or launch subagents.

## /playground

Purpose: the user changes a value on one page and sees the result, with no build and no server.

Use when the reader must change a value to understand the result: comparing options, a trade-off, or how a parameter changes an output. This is rung 3 of the output ladder in `docs/ste80.md`.

Flow:

```text
One insight -> 1 to 5 inputs -> one static HTML file in .moskills/scratch/ -> user opens it
```

Rules:

- One self-contained file: inline CSS and vanilla JavaScript, no build, no network.
- Pages older than 7 days are deleted at each new write; `.moskills/scratch/` is gitignored.
- A durable design or app screens belong to `/preview`.

## /writing-skills

Purpose: every new or changed skill ships with a baseline failure it fixes and proof that it fires on the right requests and stays quiet on its neighbours.

Use when creating new skills, formalizing repeatable workflows into skills, or verifying skill compliance before deployment.

Flow:

```text
Baseline Test Case (RED) -> Minimal Skill Spec (GREEN) -> Close Loopholes & Rationalizations (REFACTOR)
```

How it works:

- Treats process documentation as code: writes a concrete pressure scenario first and watches an unguided agent fail or rationalize shortcuts.
- Drafts a minimal `SKILL.md` specifying degrees of freedom (high for heuristics, medium for parameterized patterns, low/deterministic for fragile commands).
- Integrates cross-provider principles: Anthropic context-window economy (concise is key), OpenAI explicit delimiters and positive framing, and Gemini PTCF task decomposition.
- Pairs the skill with a companion slash command (unless the skill is its own `/command`), tests for its description and primary goal, and three trigger cases: direct, indirect, and a neighbour it must stay quiet on.

Rules:

- See the complete [Skill Creation & Architecture Guide](writing-skills-guide.md) for lifecycle diagrams, section breakdown, and cross-provider details.
- Never ship a skill without testing it against a baseline scenario first.
- Keep frontmatter descriptions under 1024 characters, written in the third person.
- Each skill must have exactly one measurable Primary Goal.

## /modular-build

Purpose: build one module at a time, and start the next only when the current one is proven and accepted.

Use when an app or large feature is built in parts (screens, services, layers).

How it works:

- Each module is one run: `run-state init --id module-<name> ... --after module-<previous>`.
  The engine refuses to start a module until the previous one is done.
- Checks go through `run-state wrap`; `/gatekeeper` validates; you accept with `run-state accept`.
- `run-state done --id module-<name>` exits 0 only when every task has current proof and your acceptance still holds.
- `run-state list` shows every module and whether it is done. The module plan lives under `## Modules` in `tasks/todo.md`.

Expected output per module:

```text
module-<name>: done
module-<name>: still not done - <reasons from run-state done>
```

## /compress-input

Purpose: make agent communication short and direct.

Use when updates are too verbose or the user asks for compressed communication.

Modes: lite, full, ultra, wenyan.

Default mode is `full`.

Inspired by `JuliusBrussee/caveman`. This local skill keeps the communication rules under a neutral command name. It does not install the real plugin, statusline, hooks, or MCP middleware.

Core rule:

```text
Output tokens only. Reasoning stays intact.
```

Helper workflows:

- `compress-commit`: terse Conventional Commit messages.
- `compress-review`: one-line PR review comments.
- `compress-stats`: summarize estimated communication savings when metrics exist.
- `compress-file <file>`: shorten memory or instruction files while preserving code, paths, URLs, and exact technical terms.

Rules:

- Drop filler.
- Keep technical terms exact.
- Say current state and next action.
- Preserve code, commands, paths, URLs, identifiers, and error text exactly.
- Switch back to normal detail for security warnings, irreversible actions, legal risk, user confusion, or complex tradeoffs.

## /learn

Purpose: turn corrections into rules so the same mistake never happens twice.

Use when the user corrects the agent, a diagnosis ends with a root cause, a review rejects an approach, or the user states a preference that should apply everywhere.

Promotion path:

```text
tasks/lessons.md (Seen: 1) -> Seen: 3+ -> project CLAUDE.md
Scope: personal -> ~/.claude/CLAUDE.md
Scope: stack or universal -> proposed change to moskills
```

Rules:

- One imperative, testable rule per entry; raise `Seen` instead of duplicating.
- Promotion needs the user's approval; capture does not.
- Do not store secrets.

## /handoff

Purpose: compact current work so another agent can continue.

Use before pausing, switching agents, or handing work back after a long session.

Expected output:

```text
Goal:
Current State:
Decisions:
Files Changed:
Commands Run:
Blockers:
Next Steps:
```

## /project-dna

Purpose: track implementation decisions and produce reproducible recipes.

Use after building a feature, completing a configuration, or making a significant architectural decision — so the exact same work can be reproduced in one shot by a fresh agent.

Triggers:

- Manual: `track this`, `DNA this`, `log this`, `wrap up this feature`
- Automatic: before `git commit` or `git push`

Expected output per entry:

```text
Context:
Decisions:
Validations / ACs:
Steps:
Config:
Outputs:
Replay Prompt:
```

Rules:

- Every entry ends with a self-contained Replay Prompt.
- Never write actual secret values — use `[SECRET: VAR_NAME]` placeholders.
- Steps must be precise enough for a fresh agent with zero context to follow.
- One entry per feature or decision boundary.

## /evolvebook

Purpose: turn one kind of job into a guide that improves every run. Anatomy
and lifecycle diagrams: [evolvebook.md](evolvebook.md).

| Command | Does |
|---|---|
| `/evolvebook` or `/evolvebook list` | Show every book: examples, runs, last used, where |
| `/evolvebook setup` | Choose the Home (asked automatically the first time) |
| `/evolvebook new <job>` | Create: one message (found examples + 3 questions), one summary, "ok" |
| `/evolvebook use <job>` | Run: Pick, Brief, Plan, Repeat check, Make, Check, Close. Usually automatic |
| `/evolvebook link` | Symlink your books into Claude Code, Codex and Antigravity |
| `/evolvebook export <job>` | One self-contained file for ChatGPT or Claude web |

Growing needs no command: "add this as a good example", "never do X again".

Close output (every run):

```text
Add this as an Example?
Anything that went wrong?
```

Rules:

- One message per question round; every question has a default; "you decide" is always valid.
- The repeat check and the Done list are written by the helper, never by hand.
- Nothing enters Examples, the Never list or the Toolbox without the user's yes.
- Read and write only inside the Home and the project `.evolvebooks/`.

## Terminal commands (moskills CLI)

Available as `moskills` after the one-line install
(`curl -fsSL https://raw.githubusercontent.com/Mouad1/moskills/main/install.sh | sh`), or inside Claude Code through
`/moskills-init`, `/moskills-sync` and `/moskills-doctor`.

Machine:

| Command | Purpose |
|---|---|
| `moskills setup [--yes]` | Guided first run: link agents, replace old copies, daily updates. Safe to repeat |
| `moskills status [--verbose]` | Outside projects: version, install folder, linked agents, command on PATH, daily update |
| `moskills link [--replace]` | Link the skills into every detected agent; `--replace` backs up old folders first |
| `moskills unlink` | Remove only the links moskills created |
| `moskills self-update` | Pull the latest `main` (clean git install only), then re-link |
| `moskills schedule-update` | macOS: run `self-update` daily at 09:15 |
| `moskills uninstall [--yes]` | Remove links, daily update and the standalone install |

Project (add `--target <path>`, default is the current folder):

| Command | Purpose |
|---|---|
| `moskills init [--agents] [--opencode] [--no-opencode-plugin] [--no-hooks]` | Install the standard; `--agents` adds `.agents/skills/` and `AGENTS.md`; `--opencode` adds native OpenCode V2 commands and a soft-gate plugin (implies `--agents`); `--no-opencode-plugin` keeps the commands but skips that plugin; `--no-hooks` installs no Git hook (pre-commit and post-checkout) and saves `"hooks": false` in `.moskills.json`. When superpowers is installed too, the output ends with the same skill-pack lines as `doctor` |
| `moskills sync [--agents] [--opencode] [--no-opencode-plugin] [--force]` | Upgrade managed files to the installed version. Keeps the profile fields of `.moskills.json` and, when the project has a profile, writes its plugins into `enabledPlugins` in `.claude/settings.json` ([profiles](profiles.md)) |
| `moskills sync --local` | Install or update only the managed files that git ignores in this checkout: a new worktree, or a checkout after a plugin update. Changes no tracked file, keeps edited files, never fails, and prints one line only when a file changed. `notice` and the Git post-checkout hook run it; `MOSKILLS_NO_AUTOSYNC=1` turns those two triggers off |
| `moskills driver [moskills\|superpowers\|ask]` | Show or save the skill pack that does the work of the stages in this project (`"driver"` in `.moskills.json`). `moskills`: the moskills skill does each stage (the default). `superpowers`: the superpowers helper does each stage and the moskills gates stay. `ask`: the agent asks the user at each stage. When moskills and superpowers are both installed and no driver is saved, the session start tells the agent to ask the user once. `sync` keeps the saved value |
| `moskills driver --superpowers-off` / `--superpowers-on` | Switch the superpowers plugin off for this project only: `enabledPlugins` gets `false` for it in `.claude/settings.json`, and every other setting stays. `--superpowers-on` removes that line. A new session applies the change. Refused when the saved driver is `superpowers` or `ask`, when superpowers is not installed, when the settings file is not valid JSON, and when `.claude/settings.local.json` says the opposite |
| `moskills doctor` | Report drift (version, edited or missing managed files) and, per gate, whether it is a `hard` lock (git pre-commit, CI), `soft` (a host plugin hook, named Claude Code or OpenCode) or `missing`. Fails when runs exist and a plain git commit is not checked for proof, and when the pre-commit hook is the one of 0.12.1 or older. Prints a `local sync:` line and, in a clone with more than one checkout, a `worktrees:` line with counts plus one line for each other checkout that is not current (information only). Prints the `secret-scan` lock, fails when an env file tracked by git holds a secret value, and warns when `.env` is not ignored. Also checks the installed plugins against the project profile and fails on a missing, extra or out-of-range plugin or an unknown preset; proposes a preset when the project has no profile ([profiles](profiles.md)). When moskills and superpowers are both installed, it prints `skill packs:` and `driver:` lines with the two commands the user can run: save a driver, or switch superpowers off for this project. Fails when the saved driver is `superpowers` or `ask` and superpowers is not installed or is switched off |
| `moskills status [--verbose]` | Five advisory saved-note lines, plus the active run's progress when a run exists; `--verbose` also shows installation details |
| `moskills context [--event <name>]` | The same five lines for the agent's context; with `--event UserPromptSubmit` or `SessionStart`, Claude Code hook JSON. Silent when nothing is recorded or `MOSKILLS_NO_CONTEXT=1`. At session start, in a project with `.moskills.json` next to an enabled superpowers plugin, it adds the routing line (which pack does each stage) and, when the driver is `moskills`, one `Next step:` line for the saved state. `MOSKILLS_LEAD=0` turns those two lines off |
| `moskills notice [--hook]` | Session start: first runs `sync --local`, then prints one line when files changed, the project version differs from the installed one, or a newer moskills is on GitHub (checked daily) |
| `moskills version-check [--hook] [--release <x.y.z>]` | Local `VERSION` vs origin's default branch, commits behind, latest tag (never fails). `--release` also reads npm and exits 1 when the version is not new, its tag exists, or the checkout is behind |
| `moskills ste-lint [--warn] [--avoid <term>=<use>] [--glossary <file>] <file\|dir>...` | STE80 writing rules for Markdown: S1/S2 sentence length and S7 avoided terms are errors (exit 1 unless `--warn`); S3–S6 are warnings. `--glossary` reads `shared-language` entries (`Term:` / `Avoid Saying:`) |
| `moskills release-notes [<version>] [--check] [--cut <version>]` | Print the GitHub release text for a version from its `CHANGELOG.md` section: headings one level up, an install line (npm packages), a compare link to the previous tag. `--check` exits 1 when the section is missing or empty; `--cut` renames `## Unreleased` to the version ([release notes](release-notes.md)) |
| `moskills secret-scan [--staged\|--tracked-env\|--scanner]` | Refuse a commit that adds a secret; the Git pre-commit guard runs it on the staged lines. Built-in patterns always run, gitleaks too when installed. Values are never printed in full. `--tracked-env` scans env files that git tracks (doctor runs it). Skip one line with a `moskills-allow-secret` comment; skip the check with `MOSKILLS_NO_SECRET_SCAN=1` ([security](security.md)) |
| `moskills plugin-autoupdate [--check]` | Turn on (or check) Claude Code auto-update for the moskills marketplace |

Many projects (one runner server, [install](install.md#many-projects-fleet-sync)):

| Command | Purpose |
|---|---|
| `moskills fleet sync --registry <file\|git URL> [--dry-run] [--only owner/name]` | For each project of `moskills-fleet.json` that is behind the npm `latest` version: sync it in a clone in the cache folder, push the branch `chore/moskills-sync-v<version>` and open one pull request. Prints one line for each project. Refuses to run when the install is not the npm `latest` version. `--dry-run` prints the actions and pushes nothing. Exits 1 when an entry has an error |
| `moskills fleet schedule --registry <git URL>` | Linux: write a systemd user timer that runs `npx -y --prefer-online moskills@latest fleet sync` daily at 07:30. Prints the two setup steps for a person (`loginctl enable-linger`, the GitHub token) |

Project status reads saved notes without changing files or checking evidence:

```text
Goal: Build quote tool
Finished (recorded): Draft calculator
Still not done: Customer review
Blocker: unknown
Next: Review prices
```

```mermaid
flowchart LR
    State[Saved STATE.md] --> Summary[Five advisory lines]
    Todo[tasks/todo.md fills missing fields] --> Summary
```

A `.moskills.json` file or any saved note enables project status. It prefers
`.claude/STATE.md`, falls back to root `STATE.md` when absent, and uses
`tasks/todo.md` for missing fields. Use `moskills status --target "path with spaces"`
from another folder. Without a project marker or notes, the original installation
status remains available.

Recognized headings are `Goal`, `Finished` (or `Finished (recorded)`),
`Still not done`, `Blocker`, and `Next` (or `Next action`). Inside `Current run`
or `Agreed scope`, colon labels also work: `Goal`, `Request`, `Request / outcome`,
`Request / agreed outcome`, `Blocker`, `Next`, `Next action`, or legacy
`Next action / blocker`. The legacy label supplies Next only. Every heading ends
the preceding section; validation tables, fenced code and checkpoint text are
ignored. There is no date-based selection of a current task.

Empty template placeholders and repeated recognized sections or labels yield
`unknown` for affected fields. An ambiguous goal prevents using any other fields
from that note, so historical work cannot fill a current task. Different nonempty goals across the two notes
produce unknown task fields and ask to reconcile saved goals. An explicit
blocker is required; silence stays unknown. Each value is limited to 240 bytes,
with terminal control characters removed and list items joined by semicolons.
`Finished (recorded)` repeats saved claims; it does not verify tests, evidence,
gates or task completion. Keep current notes concise and remove ambiguous
historical sections before relying on this summary.

Evolvebooks (the same helper the `/evolvebook` skill uses):

| Command | Purpose |
|---|---|
| `moskills evolvebook setup [--default \| --home <path> \| --obsidian <vault> \| --project-only]` | Choose the Home; one question without a flag |
| `moskills evolvebook where` | Home, where it comes from, project books |
| `moskills evolvebook list` | All books, rebuilt index |
| `moskills evolvebook new <job> [--project] [--choices a,b,c]` | Create a book's files |
| `moskills evolvebook repeat <job> k=v ...` | Repeat check of a plan against the Done list |
| `moskills evolvebook record <job> "<what>" k=v ... [--steps "a; b"]` | Add a run to the Done list |
| `moskills evolvebook example <job> --verdict good\|bad --title <t> --why <w>` | Add an Example (refuses secrets) |
| `moskills evolvebook never <job> --never <x> --instead <y>` | Add a Never-list rule |
| `moskills evolvebook mistake <job> --title <t> --rule <r>` | Add a Mistake, or raise `Seen` when the title exists |
| `moskills evolvebook suggest <job>` | Promotions due (Never list, Toolbox) |
| `moskills evolvebook link` / `unlink` | Symlink books into installed agents / remove those links |
| `moskills evolvebook export <job>` | One file for web chats |

Dashboard (local, plug-in panels — see `docs/panel-host.md`):

| Command | Purpose |
|---|---|
| `moskills dashboard [--target <dir>] [--panels <dir>]... [--port <n>] [--title <t>] [--no-core]` | Start the panel host on 127.0.0.1 (default port 4050) |

Run-State & Evidence Engine (verifiable progress; SHA-256 hashes detect changes to checked files):

| Command | Purpose |
|---|---|
| `moskills run-state init --id <id> --goal <g> [--scope <files>] [--tasks <t1,t2>] [--after <id>] [--rules <ids>]` | Initialize run record, brief, and event history, and record this run as the active one shown in the Run proof block; `--after` refuses unless that run is done; `--rules` names the business rules (from `docs/rules.md`) this run must prove. `--scope` takes files only; a folder is refused, because the scope is hashed file by file. The output lists the id of each task (`task-1`, `task-2`, …); every `--task` option takes that id, or the task name when one task has that name |
| `moskills run-state check --id <id> --check <cid> --cmd <cmd> [--files <files>]` | Execute check, compute file hashes, and save evidence |
| `moskills run-state complete --id <id> --task <tid> --checks <cid1,cid2>` | Verify evidence and mark task finished |
| `moskills run-state resume --id <id>` | Record this run as the active one, invalidate stale proof from file modifications, and print the proof brief (goal, scope, each check, rules, acceptance, and the re-run command). A check marked current is not re-run |
| `moskills run-state status --id <id>` | Print the same proof brief as `resume` and `done` (each check is current, or stale, failing, or missing with its re-run command) and refresh the Run proof block for the active run. Does not retarget the block and does not write `run.json` |
| `moskills run-state accept --id <id> --by <user> [--notes <text>]` | Record human acceptance bound to current scope hashes |
| `moskills run-state wrap --id <id> [--task <tid>] [--check <cid>] [--files <files>] [--auto-complete] -- <command>` | Run a command, stream its output, and record it as evidence |
| `moskills run-state impact --id <id> --files <files>` | List tasks and checks affected by changed files, including through imports |
| `moskills run-state review --id <id> --task <tid> --passed <true\|false> [--findings <f1,f2>] [--by <name>]` | Record a review verdict against the task's review budget |
| `moskills run-state auto-review --id <id> --task <tid> --cmd <cmd>` | Run a challenger check and record its verdict (exit 2 when the budget is exhausted) |
| `moskills run-state grant-budget --id <id> --task <tid> [--count <n>]` | Give an exhausted task more review passes |
| `moskills run-state lease --id <id> --task <tid> --agent <aid> [--ttl <ms>]` | Hold a task for one agent for a limited time |
| `moskills run-state heartbeat --id <id> --task <tid> --agent <aid> --lease <lid>` | Renew a held lease |
| `moskills run-state release --id <id> --task <tid> --agent <aid> --lease <lid>` | Release a held lease |
| `moskills run-state next-tasks --id <id>` | List every task whose prerequisites are finished |
| `moskills run-state claim-task --id <id> --agent <aid> [--task <tid>] [--ttl <ms>]` | Claim the next ready task under the run lock |
| `moskills run-state ingest-evidence --id <id> --check <cid> --source <name> --status <passed\|failed> [--code <n>] [--output <text>] [--files <files>]` | Record evidence produced elsewhere, such as CI |
| `moskills run-state require-visual --id <id> [--task <tid>] [--files <files>]` | Mark a task as changing the UI. `done` then needs current proof under check `visual-<tid>` over those files (`ingest-evidence --source screenshot --files ...`), or acceptance recorded after them. With the plugin, editing a UI file (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.css`, `.scss`, `.sass`, `.less`, `.html`) does this for the newest run's current task; `MOSKILLS_NO_VISUAL_GATE=1` turns that off |
| `moskills run-state link --id <id> --task <tid> --rules <ids>` | Link business rule IDs from `docs/rules.md` to the task whose proof proves them |
| `moskills run-state scope --id <id> --task <tid> --files <a.js,b.js>` | Give one task its own files. Its checks hash only those, so another task's edit leaves its proof current. A finished task reopens; a file new to the run joins the run scope and sends an accepted result back to pending |
| `moskills run-state rules [--json] [--print]` | Show each rule's proof status (proven, stale, failing, unproven, draft, retired) across all runs and rewrite the Proof status block in `docs/rules.md` (`--print` leaves the file alone) |
| `moskills run-state done --id <id> [--json]` | Print the proof brief and exit 0 only when every task has current proof and acceptance still holds, and every UI task has visual proof; otherwise list what is missing. Current proof is not a re-run. With `init --rules` or linked rules, it also refuses while a rule is missing from `docs/rules.md`, still draft, retired, or proven by no task. Proof paths are relative to the project; an older absolute path is rewritten when the file hashes still match |
| `moskills run-state list [--json]` | List every run (module) with progress and done state |
| `moskills design <init\|check\|css>` | One checked design file; see [/design-system](#design-system) |
| `moskills run-state notes [--id <id>] [--print]` | Refresh the Run proof block for the active run (`--print` shows the `--id` run without writing). Other run commands refresh that same block |
| `moskills run-state dashboard --id <id> [--port <n>]` | Open the local dashboard (default port 4040) |

Leases and claiming coordinate agents that share one filesystem. They are not a network service.


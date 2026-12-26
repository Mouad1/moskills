# Lifecycle

Project Start -> /shared-language

New Feature -> /preview -> /align-intent -> /system-map -> Coding Phase with /tdd or /diagnose and /checkpoint -> /gatekeeper -> Done

moskills is built around a small workflow loop. Each step gives the agent one clear job and leaves durable context in the project when needed.

For compatibility with the first release flow, this lifecycle is still valid:

```text
New Feature -> /preview -> /align-intent -> /system-map -> Coding Phase with /checkpoint -> /gatekeeper -> Done
```

## 0. /shared-language

Use `/shared-language` near the start of a project, or whenever terms are confusing.

It turns project jargon into a glossary the user, domain expert, and agent can share. This helps names in code match the language used in the project.

## 1. New Feature

Start with the user request, issue, bug report, or change idea. Keep the initial scope visible. Do not treat unclear requirements as permission to guess.

## 1.5 /preview

Use `/preview` when the idea is still vague. It explores scope, proposes approaches, and produces a written spec before any intent is locked or code is written.

The spec is saved to `docs/specs/YYYY-MM-DD-<topic>.md` and committed. After user approval the skill hands off to `/align-intent`.

## 2. /align-intent

Use `/align-intent` before coding when the goal, inputs, outputs, constraints, success criteria, or non-goals are unclear.

The command produces a compact logic model:

```text
Input:
Action:
Output:
Success:
Non-goals:
Risks:
```

## 2.5 /evolvebook use (if a book matches)

When the job matches an evolvebook (a guide for one kind of job, see
[evolvebook.md](evolvebook.md)), the agent announces it and runs its steps:
Pick, Brief, Plan, Repeat check. Making, Check and Close then ride on the
steps below: the Toolbox during coding, the book's `check.md` inside
`/gatekeeper`, and the Done list and Mistakes list at the end (`/learn`
writes to the active book).

```text
/align-intent -> /evolvebook use: Pick -> Brief -> Plan -> Repeat check -> /system-map -> Make -> /gatekeeper (Check) -> Close -> Done
```

## 3. /system-map

Use `/system-map` when the work touches multiple files, modules, data flows, or ownership boundaries.

The command identifies the relevant modules, dependencies, risk areas, and recommended change boundary before edits begin.

## 4. Coding Phase with /checkpoint

Use `/tdd` for behavior changes that can be tested. The loop is red, green, refactor.

Use `/diagnose` for bugs, failing tests, broken builds, or unexpected behavior. Reproduce first, find root cause, then fix.

Use `/checkpoint` during longer work, after meaningful changes, or before context may be lost.

The command records current state, changed files, blockers, commands run, and next steps in `.claude/STATE.md`.

## 5. /gatekeeper

Use `/gatekeeper` before reporting completion.

The command compares observed checks against the active intent model and separates passing, failing, and unknown results.

## 6. Done

Call the work done only after validation output has been observed and any remaining unknowns or risks are reported.

## Git pre-commit hook

The Git pre-commit hook is installed by default in Git repositories. It runs for every agent and for a commit from the terminal, in every worktree of the clone. Pass `--no-hooks` to skip installing it. `MOSKILLS_NO_COMMIT_GATE=1` turns the proof check off. A commit it lets through without current proof is still recorded in the run, and an accepted result goes back to pending.

```text
git commit -> .git/hooks/pre-commit -> agent-guard.sh of the moskills install -> allow or block commit
```

The hook checks staged files for conflict markers and selected risky placeholder phrases. It also enforces the run-proof gate: a commit is refused while a staged file in a run's scope has missing, failed, or stale proof. It does not replace `/gatekeeper`; it is a last local guard before commit. In a checkout without `.moskills.json` the hook checks nothing.

## Upgrading many projects

`moskills fleet sync` opens one pull request for each project of a list that is behind the npm `latest` version. See "Many projects: fleet sync" in `docs/install.md`.

## Handoff

Use `/handoff` when another agent may need to continue the work. It writes goal, decisions, changed files, commands run, blockers, and next steps into durable context.

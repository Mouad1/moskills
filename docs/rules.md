# Business rules: moskills

> One rule per row: what moskills must guarantee, how we measure it, and the test that proves it. `docs/prd.md` refers to these IDs. Format guide: `templates/project/docs/rules.md`.

## Rules

| ID | Rule | Expected (measurable) | Proof | State | Source |
| --- | --- | --- | --- | --- | --- |
| MSK-001 | When init runs on a project that already has its own files, moskills shall keep them unchanged. | A seeded file edited by the user is byte-identical after a second init | `tests/prd-rules-templates.test.cjs` "init seeds both files once and keeps edits" | accepted | PRD journey 4 |
| MSK-002 | When a checked file changes after its check passed, run-state shall mark the proof stale and reopen the task. | Task status unfinished, stale true, after one edit | `tests/run-state.test.cjs` test 4 | accepted | PRD goal 2 |
| MSK-003 | The run shall count as done only when every task has current passing proof and the user's acceptance holds. | `run-state done` exits 1 until both hold, 0 after | `tests/modular-build.test.cjs` "done fails until every task has current proof and the user accepted" | accepted | PRD goal 2 |
| MSK-004 | When a scoped file changes after acceptance, run-state shall reset acceptance to pending. | acceptance status pending after one edit | `tests/run-state.test.cjs` test 7 | accepted | PRD goal 2 |
| MSK-005 | When a run exists and a changed file has stale proof, the commit gate shall deny `git commit`, naming the task, the file and the re-run command. | deny JSON with task id, file and `run-state wrap` | `tests/commit-gate.test.cjs` "denies a commit when a changed file made the proof stale" | accepted | PRD goal 1 |
| MSK-006 | If the commit gate cannot read its input, then it shall block the command. | deny JSON and exit 2 on invalid JSON | `tests/commit-gate.test.cjs` "bad input does not fail open" | accepted | PRD constraints |
| MSK-007 | When a task changes a UI file, `run-state done` shall refuse until visual proof covers the file or the user accepts after the change. | done exits 1 naming the file; 0 after `visual-<task>` proof | `tests/visual-gate.test.cjs` "require-visual blocks done until visual proof covers the UI files" | accepted | PRD journey 3 |
| MSK-008 | Where no moskills project is present, the context hook shall print nothing. | empty stdout outside a project | `tests/context-hook.test.cjs` "silent outside a project" | accepted | PRD constraints |
| MSK-009 | When a managed file is deleted, sync shall restore it. | file present again after `moskills sync` | `tests/run-tests.sh` `test_sync_restores_deleted_managed_file` | accepted | PRD journey 4 |
| MSK-010 | While a run declares rules, `run-state done` shall refuse until each rule is accepted and linked to a task with current proof. | done exits 1 listing draft, unknown or unlinked rules | `tests/run-state-rules.test.cjs` "done refuses until every declared rule is accepted and proven by a task" | accepted | PRD journey 1 |
| MSK-011 | When the git pre-commit hook checks proof, it shall judge the staged content of each file, not the working tree. | stale blob staged with proven bytes on disk: `git commit` exits non-zero naming the task; proven blob staged with an unstaged edit: commit lands | `tests/commit-gate.test.cjs` "git commit checks the staged content, not the working tree" | accepted | PRD goal 1 |
| MSK-012 | When runs exist in a git project and the pre-commit hook cannot check proof, doctor shall fail and name the fix. | `moskills doctor` exits non-zero; `lock commit-proof:` line is soft or missing with its reason | `tests/doctor-locks.test.cjs` "runs exist and the commit gate is not hard: doctor fails" | accepted | PRD goal 1 |
| MSK-013 | When `MOSKILLS_NO_COMMIT_GATE=1` lets a commit through without current proof, the git pre-commit hook shall record it in the run and reset an accepted result to pending. | `COMMIT_GATE_BYPASSED` event; `run-state done` exits 1 with human acceptance pending, even after the working tree returns to the proven bytes | `tests/commit-gate.test.cjs` "a bypassed stale commit is recorded and resets human acceptance" | draft | live test 6 |
| MSK-020 | When the user asks whether work is done or ready to ship, the agent shall invoke the gatekeeper skill. | gatekeeper Skill call in ≥ 8/9 runs across the 3 cases (≥ 0.9) | `evals/triggers/gatekeeper-*` via `claude plugin eval . --tag gatekeeper` | draft | Fable review 3 |
| MSK-021 | When the user pauses, resumes, or moves to a new session, the agent shall invoke the handoff skill. | handoff Skill call in ≥ 8/9 runs across the 3 cases (≥ 0.9) | `evals/triggers/handoff-*` via `claude plugin eval . --tag handoff` | draft | Fable review 3 |
| MSK-022 | When the user reports a failing test, a stack trace, or a broken build, the agent shall invoke the diagnose skill. | diagnose Skill call in ≥ 7/9 runs across the 3 cases (≥ 0.8) | `evals/triggers/diagnose-*` via `claude plugin eval . --tag diagnose` | draft | Fable review 3 |
| MSK-023 | When the request is a typo fix or a plain question, the agent shall invoke no moskills skill. | 0 Skill calls in 9/9 runs across the 3 cases | `evals/triggers/quiet-*` via `claude plugin eval . --tag negative` | draft | Fable review 3 |
| MSK-024 | Where a project has `.moskills.json`, the driver `moskills` and superpowers enabled, the session-start hook shall print one `Next step:` line for the saved state, after the routing line. | One line for each state: empty notes, plan without a run, open task, all tasks proven | `tests/context-hook.test.cjs` "next step: one line for each project state, after the routing line" | draft | spec 2026-12-02-moskills-leads |
| MSK-025 | If the driver is `superpowers` or `ask`, `MOSKILLS_LEAD=0` is set, superpowers is not enabled, or the event is not the session start, then the hook shall print no `Next step:` line. | No line in each of those cases; `MOSKILLS_LEAD=0` also removes the routing line | `tests/context-hook.test.cjs` "next step: only at session start, and only when moskills does the stages next to superpowers" | draft | spec 2026-12-02-moskills-leads |
| MSK-026 | The routing line and the `Next step:` line shall stay small. | 1,200 characters or fewer with the longest next-step line | `tests/context-hook.test.cjs` "routing line and next step: 1,200 characters or fewer" | draft | spec 2026-12-02-moskills-leads |
| MSK-027 | While both packs are enabled in a moskills project, the agent shall invoke the moskills skill in the five `lead` cases. | moskills leads ≥ 12/15 `lead` runs and ≥ 2/3 after a compaction, with a global `CLAUDE.md` that names superpowers. Measured 2026-12-02: 14/15 and 3/3, no superpowers skill | `evals/env-triggers.cjs --standard --tag lead --fail-on-pack superpowers --min-pass 12` (`docs/evals.md`) | draft | spec 2026-12-02-moskills-leads |
| MSK-028 | While both packs are enabled in a moskills project, a typo fix or a plain question shall invoke no skill. | 0 Skill calls of any pack in 9/9 runs across the 3 `quiet` cases. Measured 2026-12-02: 9/9 | `evals/env-triggers.cjs --standard --case 'quiet-*' --fail-on-pack superpowers --min-pass 9` (`docs/evals.md`) | draft | spec 2026-12-02-moskills-leads |

## Proof status

Generated from run-state by `moskills run-state rules`; do not edit between the markers.

<!-- moskills:rules:begin -->
<!-- moskills:rules:end -->
